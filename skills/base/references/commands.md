# dbb Command Reference

## 配置与凭据

- 多 profile 配置，扁平顶层字段：`defaultProfile`、`profiles`、`guard`、`output`、`audit`。
- 发现顺序：`--config` > `$DBB_CONFIG` > `./dbb.config.json` > 用户配置（Windows `%APPDATA%\dbb\config.json`，其它 `~/.config/dbb/config.json`）。当前目录 `.env` 自动加载。
- **数据命令必须显式指定 profile**：`--profile` / `$DBB_PROFILE`；`defaultProfile` 只用于 `config` / `profile` 的展示。缺省时数据命令报 CONFIG 错误。
- profile 字段：`host`（默认 localhost）、`port`（默认 3306，范围 1-65535）、`user`（必填）、`password` / `passwordEnv`、`defaultDatabase`、`databases`（白名单）、`ssl`。
- `databases` 省略时，白名单退化为"当前隐式数据库"（有 defaultDatabase 或 --db 时就是它，否则为空 = 不允许任何库）；`"*"` 表示全放行；数组表示只允许列出的库。
- 环境变量优先级高于配置文件：`DBB_PROFILE`、`DBB_HOST`、`DBB_PORT`、`DBB_USER`、`DBB_PASSWORD`、`DBB_DATABASE`；TLS：`DBB_SSL`、`DBB_SSL_CA`、`DBB_SSL_CERT`、`DBB_SSL_KEY`、`DBB_SSL_REJECT_UNAUTHORIZED`；审计标签 `DBB_AUDIT_TAG`；旧别名 `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE`。
- `passwordEnv` 指向的环境变量未设置且没有其它密码来源时报 CONFIG 错误；不要把密码写进配置。
- `dbb doctor` 的 `data.rows` 里有 `config` / `connection` / `default database` / `database allow-list` / `guard` 检查项。

配置样例（占位符，无真实值）：

```json
{
  "defaultProfile": "<PROFILE>",
  "profiles": {
    "<PROFILE>": {
      "host": "<db-host>",
      "port": 3306,
      "user": "<user>",
      "passwordEnv": "<PASSWORD_ENV>",
      "defaultDatabase": "<DB>",
      "databases": ["<DB>"],
      "ssl": { "enabled": false, "rejectUnauthorized": true }
    }
  },
  "guard": {
    "defaultLimit": 1000,
    "maxLimit": 10000,
    "fullScanRowThreshold": 10000,
    "maxRowBytes": 1048576,
    "maxTotalBytes": 16777216,
    "preExplain": true
  },
  "output": { "format": "auto", "maxColWidth": 60 },
  "audit": { "enabled": true, "path": "<audit-log-path>" }
}
```

`guard` 默认值：`defaultLimit=1000`、`maxLimit=10000`、`fullScanRowThreshold=10000`、`preExplain=true`、`queryTimeoutMs=30000`、`explainTimeoutMs=5000`、`acquireTimeoutMs=5000`、`maxRowBytes=1048576`（1MB）、`maxTotalBytes=16777216`（16MB）。

## 只读守卫（每次 SQL 执行前）

1. `parseSQL`：AST 解析；空 SQL → `PARSE_FAILED`；多语句 → `REJECTED`；`/*!...*/` / `/*M!...*/` 可执行注释 → `REJECTED`。
2. `checkAst`：拒绝 `SELECT ... INTO OUTFILE/DUMPFILE`、锁定读（`FOR UPDATE` / `LOCK IN SHARE MODE` 等），以及 `sleep` / `benchmark` / `load_file` / `sys_exec` / `sys_eval` / `get_lock` 等函数。
3. `checkDatabaseAccess`：SQL 里显式写的库名必须在 profile 的 `databases` 白名单内。
4. `statement-gate`：只放行 `SELECT` / `EXPLAIN` / `SHOW` / `DESCRIBE`；其余类型（INSERT/UPDATE/DELETE/DDL/事务/SET/USE/GRANT...）→ `REJECTED`。
5. `rewriteLimitIfNeeded`（仅 SELECT）：无 LIMIT → 补 `defaultLimit`；LIMIT 非数字或形式不支持 → `REJECTED`；LIMIT > `maxLimit` → 压到 `maxLimit`；需要重写且带优化器 hint → `REJECTED`。
6. `preExplain`（仅 SELECT 且 `preExplain=true` 且未给 `--no-explain`）：先跑 EXPLAIN；全表扫（`type=all`）且预估行数 > `fullScanRowThreshold` → `REJECTED`。EXPLAIN 本身失败只写 warning 并继续。

守卫在**连接数据库之前**完成；`--dry-run` 只跑守卫 + EXPLAIN，不执行查询也不取数。

## 命令

所有命令共享：`-p/--profile <name>`、`-c/--config <path>`、`-d/--db <name>`、`--format auto|table|json|csv|tsv`、`--timeout <ms>`、`--audit-log <path>`、`-v/--verbose`。`config` / `profile` 不接受 `-p/--db/--limit/--timeout/-f/--no-explain/--dry-run/--audit-log`。

### `dbb query <sql|-> [--limit N] [--no-explain] [--dry-run] [-f|--file <path>]`

- SQL 三种输入方式：位置参数、`-` 从 stdin（stdin 被管道接入时自动读取）、`-f/--file`（与位置参数互斥）。
- `--limit` 正整数，覆盖 `guard.defaultLimit`，不能超过 `guard.maxLimit`；`--timeout` 正整数，覆盖 `guard.queryTimeoutMs`。
- `--no-explain` 跳过 EXPLAIN 预检；`--dry-run` 只做守卫 + EXPLAIN。
- `SHOW` 开头的 SQL 会被拒绝，提示改用 `dbs` / `tables` / `describe`。
- `data` 顶层：`sql`（守卫改写后的 SQL）、`columns`、`rows`、`rowCount`、`truncated`（bool）、`limitApplied`（数字）、`estimatedRows`（可选）、`dryRun`（可选）、`warnings`（可选）。
- `limitApplied` 是实际生效的 LIMIT；`estimatedRows` 来自 EXPLAIN 各 plan 行 `rows` 的最大值。

### `dbb explain <sql|-> [-f|--file <path>]`

- 只接受 SELECT；其它类型（含 SHOW / DESCRIBE）→ `REJECTED`。
- `--limit` 有效（影响守卫改写）；`--no-explain` / `--dry-run` 无效。
- `sql` 字段输出为 `EXPLAIN <改写后的 SQL>`；`columns` / `rows` 是 EXPLAIN 计划；`limitApplied` 可选。

### `dbb tables`

- 列出所选数据库的 `SHOW TABLES` 结果，`rows[]` 只有 `table` 一列。
- 必须选库：`--db` 或 profile 的 `defaultDatabase`；都没有报 USAGE 错误。
- 不接受 `--limit` / `--file` / `--dry-run` / `--no-explain`。

### `dbb describe <table|database.table>`

- 构造 `DESCRIBE \`table\``；表名/库名只允许字母、数字、下划线、`$`，长度 ≤ 64。
- `--db` 与 `database.table` 前缀同时出现且不一致 → USAGE 错误。
- 必须选库；`rows` / `columns` 是 DESCRIBE 原生结果。

### `dbb dbs`

- 执行 `SHOW DATABASES`，按 profile 的 `databases` 白名单过滤后排序，`rows[]` 只有 `database` 一列。
- 不接受 `--db`（它列所有允许的库）；不接受 SQL 类 flag。

### `dbb doctor`

- 检查项：`config`、`connection`（`SELECT VERSION(), CURRENT_USER()`）、`databases`（`SHOW DATABASES` 失败时为 warn）、`default database`（账号不可见则 fail）、`database allow-list`（白名单里的库是否可见）、`guard`（limit / fullScan / preExplain 摘要）。
- `data.healthy` 为 true 当且仅当 exitCode=0；连接失败会提前返回。

### `dbb profile list`

- 列出所有 profile 的 `name / default / host / port / user / defaultDatabase / databases / ssl`，**不显示密码**。
- 输出 JSON 为 `{ ok:true, command:"profile", action:"list", configPath, defaultProfile, profiles, durationMs }`。

### `dbb config <path|remove-db|remove-profile>`

- `dbb config path`：显示生效配置路径。
- `dbb config remove-db <profile> <database>`：**本地配置写操作**，从白名单删库；返回 `remainingDatabases` / `defaultDatabase`。库不在白名单 → CONFIG 错误。
- `dbb config remove-profile <profile>`：**本地配置写操作**，删除整个 profile；返回 `remainingProfiles` / `defaultProfile`。
- 输出 JSON 为 `{ ok:true, command:"config", action, configPath, ..., durationMs }`，不走统一信封。

## 输出与退出码

成功信封（数据命令）：

```json
{
  "ok": true,
  "command": "query",
  "profile": "<PROFILE>",
  "database": "<DB>",
  "sql": "SELECT ... LIMIT 1000",
  "columns": [{ "name": "id", "type": "..." }],
  "rows": [{ "id": 1 }],
  "rowCount": 1,
  "truncated": false,
  "limitApplied": 1000,
  "durationMs": 120
}
```

失败信封：

```json
{ "ok": false, "command": "query", "code": "REJECTED", "reason": "Statement type \"UPDATE\" is not allowed...", "durationMs": 40 }
```

| 退出码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 数据库错误（`DB`）、连接错误（`CONNECTION`）、未知错误 |
| 2 | 用法 / 配置错误（`USAGE` / `CONFIG`） |
| 3 | 守卫拒绝（`REJECTED` / `PARSE_FAILED`） |
| 4 | 超时（查询超时 / 连接获取超时） |
| 130 | 中断 |

错误码：`REJECTED`、`PARSE_FAILED`、`TIMEOUT`、`CONNECTION`、`DB`、`CONFIG`、`USAGE`、`UNKNOWN`。

`--format`：`auto|table|json|csv|tsv`；`auto` 在 TTY 下为 table，管道为 json。csv/tsv 导出 `columns` 指定列，适合重定向到文件。`dry-run` 在 table 模式打印 SQL / Database / Limit applied / Estimated rows / `Not executed (dry run).`。

## 常用组合

```bash
dbb profile list
dbb doctor --profile <PROFILE> --format json
dbb dbs --profile <PROFILE> --format json
dbb tables --profile <PROFILE> --format json
dbb describe <DB>.<TABLE> --profile <PROFILE> --format json

# 先看风险，再取数
dbb query 'select * from <TABLE> where created_at >= now() - interval 7 day' --dry-run --profile <PROFILE> --format json
dbb query 'select id, name from <TABLE> where created_at >= now() - interval 7 day' --limit 100 --profile <PROFILE> --format json

# 从文件读 SQL 导出 CSV
dbb query -f report.sql --profile <PROFILE> --format csv > report.csv

# 执行计划
dbb explain 'select * from <TABLE> where id = 1' --profile <PROFILE> --format json
```
