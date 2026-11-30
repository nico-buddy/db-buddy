# dbb Troubleshooting

## 先跑 doctor

```bash
dbb doctor --profile <PROFILE> --format json
```

按 `data.rows[].check/status/detail` 定位（`status` 为 `ok` / `warn` / `fail`）：

| check | fail / warn 时的常见原因 |
|---|---|
| config | `environment only` 表示没有配置文件，靠环境变量提供连接信息，正常；`dbb config path` 确认路径 |
| connection | 连不上、账号/密码错、主机不可达；`detail` 是驱动原始错误（`sqlMessage` 优先） |
| databases | `SHOW DATABASES` 失败 → warn，说明账号权限有限，不影响单点查询 |
| default database | 未配置 → warn；配了但账号不可见 → fail（exit 1） |
| database allow-list | `all databases allowed` 是 warn；列出不可见/无法验证的库也是 warn，不是 fail |
| guard | 固定为 ok，显示 `limit=default/max, fullScan=阈值, preExplain=布尔` |

连接失败会提前返回，后面的检查不会执行。

## 按错误码/退出码

### `USAGE` / `CONFIG` / exit 2

- `No profile specified. Use --profile <name> or set DBB_PROFILE...`：**数据命令必须显式指定 profile**；`defaultProfile` 不会自动生效。先 `dbb profile list`。
- `Unknown profile "<name>"`：profile 名拼错或配置里没定义。
- `Missing MySQL user`：profile 里没 `user`，也没 `DBB_USER` / `MYSQL_USER`。
- `Environment variable <X> referenced by ...passwordEnv is not set`：指向的变量没设；设变量或改用其它密码来源（不要把密码写进配置）。
- `profiles.<name>.defaultDatabase ... is not in its databases allow-list`：默认库不在白名单里，改配置。
- flag 用错命令：`--file` 只对 query/explain、`--dry-run/--no-explain` 只对 query、`--limit` 只对 query/explain、`--db` 不能用于 dbs、`config`/`profile` 不能带 `-p/--db/--limit/--timeout/-f/--dry-run/--no-explain/--audit-log`。
- `--limit` / `--timeout` 必须正整数；`describe` 表名/库名只能字母数字下划线 `$`，且前缀与 `--db` 不能冲突。
- 注意：exit 2 且 `--format json` 时错误 envelope 在 **stdout**；table/csv 时在 **stderr**。

### `REJECTED` / `PARSE_FAILED` / exit 3

守卫在连库前拒绝，常见 `reason`：

- `Statement type "INSERT"/"UPDATE"/... is not allowed`：写语句、DDL、事务控制等都不放行。
- `Multiple statements in a single query are not allowed`：`;` 分隔多语句不支持。
- `MySQL/MariaDB executable comments (/*!...*/ or /*M!...*/) are not allowed`：可执行注释是 AST 绕过向量。
- `Forbidden operation detected: SELECT ... INTO OUTFILE/DUMPFILE` / `SELECT ... FOR UPDATE`：禁写文件与锁定读。
- `Forbidden function detected: "sleep"/"benchmark"/...`：潜在副作用/DoS 函数。
- `Database "<DB>" is not allowed`：SQL 里显式写的库不在 profile 白名单；`dbs` 只列白名单内的库。
- `Unsupported LIMIT expression / form`：只接受数字 LIMIT（`LIMIT n`、`LIMIT offset,n`、`LIMIT n OFFSET m`）；变量/表达式不支持。
- `Optimizer hints (/*+ ... */) cannot be preserved when dbb rewrites LIMIT`：需要改写 LIMIT 时带 hint 会被拒绝；自己写显式 `LIMIT <= maxLimit` 或去掉 hint。
- `Query would scan too many rows (N estimated) with a full table scan`：EXPLAIN 预估全表扫且超过 `fullScanRowThreshold`；加索引或收窄 WHERE。
- `The explain command only accepts SELECT queries`：`explain` 只接 SELECT。
- `SHOW is not accepted by query; use dbb dbs, dbb tables, or dbb describe`。
- `Failed to parse SQL: ...` / `SQL is empty`：语法错误或空输入，`PARSE_FAILED` 同样 exit 3。
- 处理原则：这些是安全策略，不要用改代码、拆语句或换客户端的方式绕过。

### `TIMEOUT` / exit 4

- `Query timed out`：超过 `guard.queryTimeoutMs`（默认 30s）；`--timeout <ms>` 临时调大，长期改 `guard.queryTimeoutMs`。
- `Timed out waiting for a MySQL connection from the pool after Nms`：连接池获取超时（`guard.acquireTimeoutMs` 默认 5s），通常是并发/连接数问题。
- EXPLAIN 预检超时（`guard.explainTimeoutMs` 默认 5s）只会降级为 warning，不会导致 exit 4。
- 反复超时先收窄条件、加索引，而不是无限调大超时。

### `CONNECTION` / `DB` / exit 1

- `ECONNREFUSED` / `ENOTFOUND` / `EAI_AGAIN` → `CONNECTION`：主机/端口错、内网不通、DNS 问题。
- `ER_ACCESS_DENIED` → `CONNECTION`：账号或密码错；检查 `DBB_PASSWORD` / `passwordEnv` 来源，不要打印密码。
- `ER_*` / `PROTOCOL_*` → `DB`：SQL 执行期错误（表不存在、字段拼错、语法错误等），`describeError` 优先取 `sqlMessage`。
- `5xx` 类没有对应概念；数据库错误统一 exit 1，不要重试循环。

## 结果不符合预期

- **结果在顶层 `rows`，不在 `data`** — 信封含 `columns / rows / rowCount`，没有 `data.rows`。
- **`truncated=true`** — 三种原因：行数超过 `maxLimit`（默认 10000）、单字段超过 `maxRowBytes`（1MB，值写成 `[TRUNCATED]`）、总字节超过 `maxTotalBytes`（16MB）。收窄 SELECT 字段或 WHERE；调大对应 guard 配置要谨慎。
- **`limitApplied=1000` 但 SQL 里没写 LIMIT** — 守卫自动补的（默认 `guard.defaultLimit`）；`--limit` 只能覆盖它且不能超过 `maxLimit`。
- **已有 LIMIT 却变了** — 超过 `maxLimit` 会被压到 `maxLimit`，`limitApplied` 反映实际值。
- **`estimatedRows` 缺失** — 没开 `preExplain`、用了 `--no-explain`、或 EXPLAIN 预检失败降级（此时会有 warning）。
- **`dbs` 少了很多库** — 只列 profile 白名单内且账号可见的库；白名单为空数组时什么都不列。
- **`tables` 报 `No database selected`** — 用 `--db` 或在 profile 配 `defaultDatabase`。
- **写 SQL 被拒但用户坚持要写** — CLI 与账号都只读；明确说明不支持，不要用其它工具绕。
- **`--dry-run` 没有行** — 正常，dry-run 只输出 `limitApplied` / `estimatedRows` / `warnings` / `sql`。

## 配置与凭据

- 发现顺序：`--config` > `$DBB_CONFIG` > `./dbb.config.json` > 用户配置（`%APPDATA%\dbb\config.json` / `~/.config/dbb/config.json`）。
- 在项目目录外运行读不到 `./dbb.config.json` → 报缺 profile / 缺 host；用 `--config` 或 `DBB_CONFIG` 显式指定。
- 环境变量始终压过配置文件：`DBB_*` 优先，`MYSQL_*` 是旧别名兜底。
- 当前目录 `.env` 自动加载；`DBB_AUDIT_TAG` 写入审计日志的 `tag` 字段。
- **不要读取/打印**配置、`.env`、环境变量里的密码；排查认证只看 `doctor` 与 `profile list`。
- `config remove-db` / `config remove-profile` 会改配置文件（本地写），执行前确认。

## CLI 不可用

```bash
dbb --version
# command not found:
npm link
# 或直接用绝对路径:
node D:/workspace/tools/dbBuddy/dist/cli.js --version
```

源码改动后重新构建：`npm run build`。插件方式安装的 CLI 在插件 `bin/`，启用插件后自动进 PATH。
