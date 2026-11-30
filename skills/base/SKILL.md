---
name: db-query-playbook
description: "只读查询 MySQL：受控执行 SELECT / EXPLAIN / SHOW / DESCRIBE，列库、列表、看表结构、看执行计划、体检配置与权限，带 SQL 守卫（禁写语句、禁注释绕过、库白名单、LIMIT 上限、全表扫描预检）与 --dry-run。Use this skill when the user asks to query a MySQL database, 查数据库/查表/查数据, 看表结构/describe table, 看执行计划/EXPLAIN, 列数据库或表, 用 dbb 跑只读 SQL, check DB connectivity/profile/permissions, 或需要 dry-run 预估 SQL 风险。所有 DB 读取统一走 dbb CLI。Do NOT trigger for writes, transactions, stored procedures, or non-MySQL databases."
agent_created: true
---

# DB Read Playbook（通用基线）

`dbb` CLI 的**路由层**：决定用哪个命令、选哪个 profile、SQL 怎么过守卫、结果怎么读。本 skill 不实现数据库客户端；所有 MySQL 读取统一走 `dbb`。

> 这是随工具分发的通用说明书，不要在里面写自己的场景。各团队的实例地址、只读账号、库白名单不同，写在同目录的 `scenarios/` 里（见文末「本地场景」）。

## ⚠️ 强制前置（gate）

**任何数据库读取任务，先加载本 skill，再走决策树；不要自己拼 mysql 客户端或绕过守卫。**

- 先确认 CLI 可用：`dbb --version`。插件方式安装时 `dbb` 随包分发在插件的 `bin/`，插件启用后自动进 PATH，无需 npm link。若命令丢失，说明插件未启用或 PATH 未刷新；从源码安装时才需要 `npm run build && npm link`。
- 首次使用或环境可疑：`dbb doctor --profile <NAME> --format json`，看 `data.rows` 里 config / connection / default database / database allow-list / guard 各项；`healthy=true` 表示全通过。
- **数据命令必须显式指定 profile**：`--profile <name>` 或 `DBB_PROFILE`。配置里的 `defaultProfile` 只用于 `config` / `profile` 辅助命令的展示，不会自动用于 `query` / `tables` 等。
- **SQL 只读是两层保证**：本地 SQL 守卫（只放行 SELECT / EXPLAIN / SHOW / DESCRIBE）+ profile 里的只读数据库账号。两层都要配好；不要假设 CLI 能替代账号权限。
- **本地写操作**：`config remove-db` / `config remove-profile` 会改配置文件。SQL 命令本身对数据库只读，没有 create/update/delete/事务/存储过程命令。
- 凭据发现顺序：环境变量 > 配置文件（`passwordEnv`）；不要把密码写进配置或回显。排查只跑 `doctor` / `profile list`。

## dbb 调用约定

| 用途 | 命令 |
|---|---|
| 执行只读 SQL | `dbb query '<SQL>' --profile <NAME> --format json` |
| 从 stdin / 文件读 SQL | `dbb query - --profile <NAME>` / `dbb query -f report.sql --profile <NAME>` |
| 列数据库 | `dbb dbs --profile <NAME> --format json` |
| 列表 | `dbb tables --profile <NAME> --format json` |
| 表结构 | `dbb describe <table\|db.table> --profile <NAME> --format json` |
| 执行计划 | `dbb explain '<SELECT>' --profile <NAME> --format json` |
| 只看守卫与 EXPLAIN | `dbb query '<SQL>' --dry-run --profile <NAME> --format json` |
| 环境检查 | `dbb doctor --profile <NAME> --format json` |
| 列出环境 | `dbb profile list` |

通用 flag：`-p/--profile`、`-c/--config`、`-d/--db`、`--format auto|table|json|csv|tsv`、`--timeout <ms>`、`--audit-log <path>`、`-v/--verbose`。命令专属：`--limit`（query/explain）、`-f/--file`（query/explain）、`--no-explain`（query）、`--dry-run`（query）。

**没有 `--start` 翻页 flag**：分页靠 SQL 自己的 `LIMIT offset, count`。`--limit` 是"没有 LIMIT 时补多少"，上限由 `guard.maxLimit` 决定（默认 10000）。

## 决策树

```
用户给的是什么?
├── "有哪些库"          → dbs --profile <NAME>
├── "有哪些表"          → tables --profile <NAME> [--db <DB>]
├── "表结构/字段"       → describe <table> 或 describe <DB>.<table>
├── "为什么慢/走索引吗" → explain '<SELECT>' --profile <NAME>
├── 明确 SELECT         → query '<SQL>' --profile <NAME>
├── 长 SQL / 文件里     → query -f <path> 或 echo '<SQL>' | dbb query - --profile <NAME>
├── 不确定会不会全表扫   → query '<SQL>' --dry-run --profile <NAME> --format json
│                          （只看 limitApplied / estimatedRows / warnings，不取数）
├── 不知道用哪个 profile → profile list → 选一个 → 继续
└── 环境/权限问题       → doctor --profile <NAME>
```

## 输出约定

- 成功 JSON：`{ ok:true, command, profile, database, sql?, columns, rows, rowCount, truncated?, limitApplied?, estimatedRows?, dryRun?, databases?, healthy?, warnings?, durationMs }`。**数据在顶层 `rows`，不在 `data`**。
- `config` / `profile` 命令不走统一信封：JSON 直接是 `{ ok:true, command, action, ..., durationMs }`。
- 失败 JSON：`{ ok:false, command, code, reason, durationMs }`。
- 错误码：`REJECTED` / `PARSE_FAILED`（exit 3）、`TIMEOUT`（4）、`CONFIG` / `USAGE`（2）、`CONNECTION` / `DB` / `UNKNOWN`（1）。
- 退出码：`0` 成功、`1` 数据库/连接错误、`2` 用法/配置、`3` 守卫拒绝、`4` 超时、`130` 中断。
- `warnings` 同时写 stderr 并出现在 JSON 中，属正常（如全表扫描预估、EXPLAIN 预检失败降级、审计写入失败）。
- 截断时 `truncated=true`，stdout 仍是可解析 JSON；被超大的字段值写成 `[TRUNCATED]`。
- `dryRun=true` 时 `rows` 为空、`rowCount=0`，只有 `sql` / `limitApplied` / `estimatedRows` / `warnings`。
- 错误输出位置：`--format json` 时错误 envelope 走 **stdout**；其它格式走 **stderr**。以退出码为准。

## Common Pitfalls

1. **必须显式 profile** — 数据命令缺 `--profile` / `DBB_PROFILE` 会 CONFIG 错误（exit 2），`defaultProfile` 帮不了你。先 `profile list`。
2. **只读是设计边界** — 只放行 SELECT / EXPLAIN / SHOW / DESCRIBE；INSERT/UPDATE/DELETE/DDL/事务/存储过程/多语句都会在连库前被守卫拒绝（exit 3）。不要用别的方式绕。
3. **`query` 不接受 `SHOW`** — `SHOW TABLES` / `SHOW DATABASES` 走 `tables` / `dbs`；`query` 里出现 SHOW 会被守卫拒绝并提示替代命令。
4. **`--limit` 不是 LIMIT 子句的替代品** — 它是无 LIMIT 时补的上限（默认 1000，硬上限 `guard.maxLimit` 默认 10000）；已有 LIMIT 且 ≤ maxLimit 时保持原样，超过则被压到 maxLimit。
5. **LIMIT 必须是数字** — 非数字 LIMIT 表达式、不支持的 LIMIT 形式、带优化器 hint 且需要重写 LIMIT 的 SQL 都会被拒绝（hint 会被 sqlify 丢弃，CLI 选择拒绝而不是改变执行计划）。
6. **结果可能被截断** — `truncated=true` 不代表查询失败：可能是行数超过 `maxLimit`、单字段超过 `maxRowBytes`（1MB，写成 `[TRUNCATED]`）、或总字节超过 `maxTotalBytes`（16MB）。要更多数据请收窄 SELECT 字段/条件。
7. **`dbs` / `tables` / `describe` 不走 query** — 它们内部构造 SHOW / DESCRIBE 语句，仍过守卫与库白名单；`describe` 只接受 `table` 或 `db.table`（标识符只允许字母数字下划线 `$`）。
8. **库白名单是硬约束** — `databases` 之外的库（包括 SQL 里写的 `db.table`）会被拒绝（exit 3）。`dbs` 只会列出白名单内且账号可见的库。
9. **EXPLAIN 预检会拦截大表扫** — `preExplain=true` 时 SELECT 先跑 EXPLAIN；全表扫（`type=all`）且预估行数 > `fullScanRowThreshold`（默认 10000）会 REJECTED。加索引或收窄条件，不要直接关掉预检了事。
10. **EXPLAIN 失败只降级** — 预检本身失败会写 warning 并继续（只保留静态 LIMIT 约束）；不是所有 SELECT 都有 `estimatedRows`。
11. **`--dry-run` 不连库取数** — 只跑守卫与 EXPLAIN；用于评估风险，不会返回行。
12. **凭据只看 doctor** — 优先 `DBB_PASSWORD` / `passwordEnv`；不要打印配置里的密码。

## Examples

```bash
dbb profile list
dbb doctor --profile <NAME> --format json
dbb dbs --profile <NAME> --format json
dbb tables --profile <NAME> --format json
dbb describe <TABLE> --profile <NAME> --format json
dbb describe <DB>.<TABLE> --profile <NAME> --format json
dbb explain 'select * from <TABLE> where id = 1' --profile <NAME> --format json
dbb query 'select id, name from <TABLE> limit 5' --profile <NAME> --format json
echo 'select count(*) from <TABLE>' | dbb query - --profile <NAME>
dbb query -f report.sql --profile <NAME> --format csv > report.csv
dbb query 'select * from <TABLE>' --dry-run --profile <NAME> --format json
dbb query 'select * from <TABLE>' --no-explain --profile <NAME> --format json
dbb config path
```

## Related

- 完整命令参数、守卫规则、信封与退出码见同目录 `references/`。
- Jira issue 走 jira-query playbook；Confluence 内容走 confluence-query playbook。

## 本地场景（可选）

本 skill 的 `scenarios/` 目录用于存放使用者自己的场景，安装和更新都不会覆盖它。

处理请求前：

1. 若 `scenarios/INDEX.md` 存在，读取它并按「触发条件」匹配当前问题；
2. 读取匹配到的场景文件，按其中的约定执行；
3. 目录不存在、索引为空或无匹配时，忽略本节，按上面的通用流程处理。

场景文件与通用说明不一致时，以场景文件为准——它更贴近使用者的实际环境。

维护场景目录（不需要任何额外工具）：

在本 skill 所在目录新建 `scenarios/`，写 `INDEX.md` 登记触发条件与场景文件，再写对应场景文件即可。目录不存在时忽略本节。

注意：从官方 marketplace 安装的插件，其目录由工具托管，插件更新会整体替换。若需要定制内容跨更新保留，请将整个 skill 目录复制到你自己的位置，用 buddy-kit 管理（场景目录在 build/update 时原样保留）。
