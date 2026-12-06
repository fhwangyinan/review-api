# 日志与保留

[文档导航](README.md) · [配置](configuration.md) · [Docker](docker.md) · [排错](troubleshooting.md)

日志用来区分曲目匹配失败、评论数量不足、上游故障和查询超时。Node.js、Docker、Vercel 与 Workers 使用相同的应用日志格式；文件滚动只在 Node.js / Docker 中启用。

## 常用配置

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `REVIEW_API_LOG_LEVEL` | `info` | `debug`、`info`、`warn`、`error` 或 `silent`，忽略大小写 |
| `REVIEW_API_LOG_FORMAT` | `text` | `text` 便于阅读；`json` 用于结构化查询 |
| `REVIEW_API_LOG_QUERY` | `true` | 记录歌名、艺人、专辑和搜索关键词；`false` 关闭名称记录，保留时长、ID、评分与耗时 |
| `REVIEW_API_LOG_DIR` | Node.js 未设置；Compose 为 `/app/logs` | 文件日志目录，留空关闭落盘，控制台日志仍按级别输出 |
| `REVIEW_API_LOG_RETENTION_DAYS` | `7` | 文件按最后写入时间最多保留多少个 24 小时，范围 `1–3650` |
| `REVIEW_API_LOG_MAX_SIZE_MB` | `10` | 单个文件最大 MiB 数，范围 `1–1024` |
| `REVIEW_API_LOG_MAX_FILES` | `20` | 目录中本应用日志的最大文件数，范围 `1–1000` |

前三项适用于所有入口；后四项只由 Node.js / Docker 的命令行入口读取。文件选项只在配置了日志目录时生效，时间、大小与数量须为正整数。`silent` 关闭应用运行日志，部署平台自己的访问日志仍由平台控制。

`info` 记录请求参数、匹配阶段、曲目 ID、评论条数、选源和结果。`debug` 再补充搜索关键词、缓存命中、共享请求、上游路径/状态/耗时、候选评分与版本证据。排查结束后可改回 `info`，减少日志量。

## 用请求 ID 排查

每个 HTTP 请求由服务生成独立 ID，响应头为 `X-Request-ID`，日志字段为 `requestId`；浏览器可通过 CORS 读取它。服务不采用客户端传入的同名头作为自己的日志 ID。

用 `curl -i` 查看响应头，再搜索对应 ID。日志中的 `source` / `targetSource` 区分来源，`phase=prefetch` 表示预取。共享后台工作的详细日志属于发起者；等待者的 `lookup.shared`、`upstream.shared` 或 `comments.shared` 中会记录 `ownerRequestId`，可继续关联原请求。

| 事件 | 重点查看 |
| --- | --- |
| `request.started` / `request.completed` | 请求参数、HTTP 状态、总处理耗时、是否取消、最终来源 |
| `lookup.match` | 普通搜索/扩展搜索/最终阶段，候选数、通过数、匹配原因及主要候选分数 |
| `lookup.candidates`（debug） | 最多五个候选的曲目 ID、名称、版本、歌名/艺人/专辑分、时长差与是否通过资格校验 |
| `lookup.search` / `lookup.upstream`（debug，失败为 warn） | 搜索关键词、路径、候选数、HTTP/业务状态、剩余预算 |
| `provider.response` / `provider.failed` | QQ/酷狗实际 HTTP 路径、状态或异常类别、耗时 |
| `upstream.cache_hit` / `upstream.shared`（debug） | 是否复用缓存或其他请求，帮助判断是否真的访问了上游 |
| `source.result` / `source.below_minimum` | 每个来源的结果、列表计数、可用的独立总数与阈值；低于数量阈值不是匹配失败 |
| `source.selected` / `source.best_available` | 选中的来源、比较用计数与选择原因；后者表示所有来源未达标后采用已有最多结果，包含是否出现部分故障 |
| `comments.result` / `comments.total` | 实际歌曲 ID、本页条数、列表计数、分页状态及独立总数是否读取失败 |
| `comments.recovery` / `comments.failed` | 评论页为空或上游失败引起的恢复，以及最终失败 |

例如 JSON 日志可能包含：

```json
{"time":"2026-12-06T10:00:00.000Z","level":"info","event":"source.below_minimum","requestId":"示例请求ID","targetSource":"netease","count":20,"minComments":100}
{"time":"2026-12-06T10:00:00.200Z","level":"info","event":"source.selected","requestId":"示例请求ID","selectedSource":"qq","comments":20,"total":500,"page":1,"minComments":100}
```

`durationMs` 为处理耗时，歌曲 `duration` 与 `durationGap` 单位为秒。上游 HTTP 200 不代表业务成功；日志另有 `businessCode`、`valid` 和 `failureKind`。日志不改变评分、请求预算、来源优先级或缓存策略；`debug` 不会额外发起网络请求。

单个请求的应用诊断日志限制在约 150 条，超出时有 `log.truncated`，并保留结束事件；候选最多五个、字符串长度和单条记录也有上限。后台预取结束日志可能晚于主请求返回。

## Docker / NAS 文件滚动

新版 [Compose](../compose.yaml) 与 [NAS 模板](../examples/compose.nas.yaml) 默认启用：

- 控制台日志，可用 `docker compose logs` 查看。
- `/app/logs` 下的文件日志，持久化到项目的 `review-logs` 命名卷。
- 默认最多保留 7 天、单文件 10 MiB、最多 20 个文件；任一限制先到就先清理旧文件，因此大流量下不保证保留完整 7 天。

默认文件占用约最多 200 MiB，加上有界写入队列及文件系统开销。按 UTC 日期或大小分段，文件名形如 `review-api-2026-12-06-进程号-随机标识-000001.log`。启动时、切换文件时以及运行中每分钟检查过期文件；只有本应用命名规则下的普通日志文件会被清理。每个实例使用独立日志目录，避免多个进程同时清理同一目录。

Compose 的 `.env` 可写：

```dotenv
REVIEW_API_LOG_LEVEL=debug
REVIEW_API_LOG_FORMAT=json
REVIEW_API_LOG_RETENTION_DAYS=14
REVIEW_API_LOG_MAX_SIZE_MB=10
REVIEW_API_LOG_MAX_FILES=30
```

修改后执行 `docker compose up -d review-api`。NAS 在 `review-api.environment` 中修改对应值并重新部署。旧 YAML 升级时，需要合并新版变量、`review-api.volumes` 和底部的顶层 `volumes`；仅更新镜像不会替旧文件添加命名卷。容器重建保留日志卷，删除卷会同时删除其中的日志。

查看控制台与文件：

```bash
docker compose logs --since=30m --tail=200 review-api
docker compose exec review-api ls -lh /app/logs
```

导出主服务的日志目录到本机当前目录：

```bash
docker compose cp review-api:/app/logs ./review-api-logs
```

`REVIEW_API_LOG_DIR=` 可关闭文件日志；标准 Compose 对这个变量使用允许显式空值的插值。NAS 将该值改为 `""`。需要保存到宿主机可见目录时，将 `review-logs:/app/logs` 改为自己的目录绑定，先确保容器 UID/GID `1000:1000` 可写；默认命名卷由镜像提供所需目录权限。

默认模板还为四个容器的控制台使用 Docker `json-file` 滚动：每容器单文件 10 MB、最多 3 个。这是 Docker 自身的容量限制，和应用文件日志的保留天数分别生效；`REVIEW_API_LOG_RETENTION_DAYS` 不会清理 api-enhanced、QQ 或酷狗上游自己的日志。不要直接修改 Docker 管理的日志文件。

目录无法创建或后续写入失败时，应用输出 `file_log.unavailable` / `file_log.write_failed` 并继续使用控制台，评论接口继续工作；修复目录或磁盘问题后重启服务恢复文件写入。文件副本采用有界异步队列；磁盘跟不上时可出现 `file_log.queue_full`，优先保持请求响应，正常关闭时尝试写完已排队内容。强制杀进程或异常断电仍可能丢失未写入的尾部日志。

## Node.js

默认只输出到控制台。需要文件保留时，在进程环境或 `--env-file` 中配置：

```dotenv
REVIEW_API_LOG_DIR=./logs
REVIEW_API_LOG_RETENTION_DAYS=7
REVIEW_API_LOG_MAX_SIZE_MB=10
REVIEW_API_LOG_MAX_FILES=20
```

相对目录基于启动时的工作目录。停止服务时使用正常的 `SIGTERM` / `SIGINT`，让服务尝试完成日志写入；修改配置后重启进程。

模块接入可使用 `createReviewApi({ logger: new Logger(logOptions({...})) })`，从包入口导入 `Logger` 与 `logOptions`。原有 `log(message)` 回调保持兼容，其输出由调用方负责管理；新的结构化诊断使用 `logger`。

## Vercel / Cloudflare Workers

仅配置 `REVIEW_API_LOG_LEVEL`、`REVIEW_API_LOG_FORMAT` 和 `REVIEW_API_LOG_QUERY`，推荐 `json`；修改运行时变量后重新部署。JSON 模式在托管入口使用对象日志，便于平台提取字段。Node.js / Docker 的文件日志变量在这里不生效，也不能用它们改变平台的日志保留期。

- Vercel：在项目 Logs 按部署、级别、`requestId` 或事件搜索，日志可用历史由账号方案和平台限制决定，见 [Vercel Runtime Logs](https://vercel.com/docs/logs/runtime)。
- Workers：使用 Observability 或实时日志，仓库已启用 `observability`；采样、留存与外部导出见 [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)。

需要更长的云端历史时，使用平台提供的日志导出/外部接收能力；本项目不引入额外数据库或日志服务。

## 名称与敏感信息

应用诊断不会输出令牌、密码、Cookie、签名游标、完整请求/上游 URL 或评论正文；异常记录类别、可用的连接错误代码及已知配置错误名称，不输出上游异常的原始消息。名称默认记录以便匹配排错，关闭 `REVIEW_API_LOG_QUERY` 后也会移除候选名称和搜索关键词。

这些规则适用于本项目生成的应用诊断。平台访问日志、反向代理、api-enhanced 与其他独立上游的日志由各自配置控制；报错时可提供请求 ID、曲目参数、HTTP 状态和筛选后的相关日志。
