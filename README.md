# dbb — 面向人和 AI agent 的只读 MySQL CLI

低依赖的命令行工具，用受控的方式查询 MySQL。设计上只读：**只放行 SELECT / EXPLAIN / SHOW / DESCRIBE**，写语句在解析阶段就被拒绝，不会发给数据库。既能在终端被人直接使用，也能被流水线里的 AI agent 调用。

## 作为 Plugin 安装（AI agent 推荐）

CLI `undefined` 随 plugin 包一起分发在插件根目录 `bin/`，插件启用后自动进入 PATH，无需 `npm link`。同时附带 `undefined` skill，让 agent 知道在什么场景用哪个命令。

发布包由 GitHub Actions 构建（tag `v*` 或手动触发 CI），四种格式同时产出：

| 目标 | Manifest 位置 |
|---|---|
| WorkBuddy / CodeBuddy | `.codebuddy-plugin/plugin.json` |
| Claude Code | `.claude-plugin/plugin.json` |
| Cursor | `.cursor-plugin/plugin.json` |
| Agent Plugins 开放标准 | 根目录 `plugin.json` |

CI 只上传构建产物 artifact（`buddy-plugin-packages`），不推送市场仓库。想随更新保留自己的场景，请用 buddy-kit 安装：

```bash
npm install -g github:nico-buddy/buddy-kit
buddy-kit catalog add gh https://github.com/nico-buddy --scan
buddy-kit install db-query@gh
buddy-kit scenario path db-query   # 查看可写的场景目录
```

skill 的 `scenarios/` 目录归使用者所有：新建 `xxx.md` 并在 `INDEX.md` 登记触发条件即可，无需改 `SKILL.md`，安装/更新也不会覆盖它。发布包只带空模板，你本地写的场景不会被打包出去。

## 安装

需要 Node.js >= 20.12。包没有发布到 npm，从源码安装：

```bash
cd D:/workspace/tools/dbBuddy
npm install
npm run build
npm link          # 之后可直接用 dbb
```

不安装也能跑：`node dist/cli.js <命令>` 或 `npm start -- <命令>`。

## 配置

```bash
cp dbb.config.example.json dbb.config.json   # 已被 .gitignore 忽略
```

配置文件示例：

```json
{
  "defaultProfile": "dev",
  "profiles": {
    "dev": {
      "host": "127.0.0.1",
      "port": 3306,
      "user": "readonly",
      "passwordEnv": "DBB_DEV_PASSWORD",
      "defaultDatabase": "crm",
      "databases": ["crm", "oa"],
      "ssl": { "enabled": false, "rejectUnauthorized": true }
    },
    "prod": {
      "host": "db.example.com",
      "port": 3306,
      "user": "readonly",
      "passwordEnv": "DBB_PROD_PASSWORD",
      "defaultDatabase": "crm",
      "databases": ["crm", "information_schema"]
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
  "audit": { "enabled": true, "path": "dbb-audit.jsonl" }
}
```

- `passwordEnv` 引用环境变量名，不要把密码写进配置。
- `databases` 是每个 profile 的数据库白名单；`defaultDatabase` 是未指定 `--db` 时使用的库。
- `guard.defaultLimit` 给没有 LIMIT 的 SELECT 自动补 LIMIT；`maxLimit` 是上限。
- `guard.preExplain` 打开时先跑 EXPLAIN 做全表扫描预估，超过 `fullScanRowThreshold` 会告警或拦截。
- `maxRowBytes` / `maxTotalBytes` 限制单行和总输出体积，防止大字段把 agent 上下文打爆。

配置发现顺序：`--config` > `$DBB_CONFIG` > `./dbb.config.json` > 用户级配置
（Windows `%APPDATA%\dbb\config.json`，其他 `~/.config/dbb/config.json`）。

**数据命令必须显式指定 profile**（`--profile` 或 `$DBB_PROFILE`），配置里的 `defaultProfile` 只用于 `config` / `profile` 辅助命令的展示。

当前目录的 `.env` 会自动加载。

## 只读守卫

每条 SQL 在连接数据库之前经过以下闸门：

1. SQL 解析（AST）
2. AST 检查：注入、注释绕过、多语句等
3. 数据库白名单检查（只能在 profile 允许的库里查）
4. 语句类型闸门：仅 SELECT / EXPLAIN / SHOW / DESCRIBE
5. SELECT 自动补 LIMIT（受 `maxLimit` 约束）
6. 可选的 EXPLAIN 预检（全表扫描阈值）

`--dry-run` 只跑守卫和 EXPLAIN，不执行查询，也不连库取数。

## 命令

```
dbb <command> [arguments] [options]

命令：
  query <sql|->       执行只读查询（SELECT / EXPLAIN / DESCRIBE）
  tables              列出所选数据库中的表
  describe <table>    查看表结构（也支持 database.table）
  explain <sql|->     查看 SELECT 的执行计划
  dbs                 列出允许且可见的数据库
  doctor              检查配置、连通性和数据库访问权限
  profile list        列出已配置的环境（不显示密码）
  config <action>     管理 dbb.config.json

config 子命令：
  dbb config path
  dbb config remove-db <profile> <database>
  dbb config remove-profile <profile>

SQL 输入：
  直接作为参数传入、用 `-` 从 stdin 读，或用 `-f/--file` 从文件读。
  stdin 被管道接入时，query 和 explain 会自动从其中读取 SQL。

选项：
  -p, --profile <name>    环境 profile（配置定义了 profiles 时必填）
  -c, --config <path>     配置文件
  -d, --db <name>         本次调用使用的默认数据库
  -f, --file <path>       从文件读取 SQL
      --format <fmt>      auto|table|json|csv|tsv（默认 auto）
      --limit <n>         无 LIMIT 查询的默认上限
      --timeout <ms>      查询超时覆盖
      --no-explain        跳过 EXPLAIN 预检
      --dry-run           只做守卫 + EXPLAIN，不执行
      --audit-log <path>  追加一条 JSONL 审计记录
  -v, --verbose           打印堆栈
  -h, --help              帮助
  -V, --version           版本
```

## 输出格式

`--format auto|table|json|csv|tsv`（默认 `auto`：TTY 出表格，管道出 JSON）。

JSON 成功信封包含 `ok`、`command`、`profile`、`database`、`sql`、`columns`、`rows`、`rowCount`、`truncated`、`limitApplied`、`estimatedRows`、`dryRun`、`warnings`、`durationMs`。
失败信封：`{ ok:false, command, code, reason, durationMs }`，`code` 为 `CONFIG` / `USAGE` / `GUARD` / `TIMEOUT` / `CONNECTION` / `DB` / `UNKNOWN`。

超出行数、字节数或字段截断时会写 stderr warning，stdout 始终是可解析的 JSON。

## 环境变量

`DBB_PROFILE`、`DBB_HOST`、`DBB_PORT`、`DBB_USER`、`DBB_PASSWORD`、`DBB_DATABASE`
TLS：`DBB_SSL`、`DBB_SSL_CA`、`DBB_SSL_CERT`、`DBB_SSL_KEY`、`DBB_SSL_REJECT_UNAUTHORIZED`
审计标签：`DBB_AUDIT_TAG`（写入审计日志的 `tag` 字段）
旧别名：`MYSQL_HOST`、`MYSQL_PORT`、`MYSQL_USER`、`MYSQL_PASSWORD`、`MYSQL_DATABASE`

环境变量优先级高于配置文件。当前目录的 `.env` 会自动加载。

## 退出码

`0` 成功 | `1` 数据库错误 | `2` 用法/配置错误 | `3` 守卫拒绝 | `4` 超时 | `130` 中断

## 示例

```bash
dbb profile list
dbb query "select id, name from users limit 5" --profile dev
echo "select count(*) from orders" | dbb query - --profile dev
dbb query -f report.sql --format csv --profile dev > report.csv
dbb query "select * from big_table" --dry-run --profile dev --format json
dbb describe crm.users --profile prod
dbb explain "select * from users where id = 1" --profile dev
dbb config remove-db dev oa
```

## 测试

```bash
npm test            # jest，使用 fake DB，不连真实数据库
npm run typecheck   # tsc --noEmit
```

## 已知边界

- 不支持写操作、事务控制、存储过程调用。这是有意设计，保持写面为零。
- 只读保证依赖 profile 里配的只读账号 + 本地 SQL 守卫，两层都要配好。
- 审计日志失败只报 warning，不影响查询结果。
