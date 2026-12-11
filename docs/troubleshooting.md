# 排错指南

[文档导航](README.md) · [接口](api.md) · [配置](configuration.md)

## 先获取关联日志

新日志通过响应头 `X-Request-ID` 和日志字段 `requestId` 关联同一次查询。默认 `info` 包含曲目时长、匹配阶段、评论数量和最终选源；需要候选评分、缓存与上游耗时时设 `REVIEW_API_LOG_LEVEL=debug`，重建容器或重新部署后复现一次，再改回 `info`。保留天数、导出文件和平台说明见 [日志与保留](logging.md)。

## 先确认服务入口

```bash
curl -i http://localhost:8383/comments
```

地址换成自己的服务。未开启鉴权时 `400` / `title is required` 是正常结果；开启后无令牌是 `403` / `missing token`。这只是验证入口，不会查上游。连接被拒绝、TLS 失败、HTML 页面、代理 404 等应先排查端口、容器启动、域名和路由。Workers / Vercel 未配置 `WYY_API_BASE_URL` 时会返回 HTTP `500` 和缺少上游的提示，先补齐运行时变量。

分平台操作入口见 [群晖](nas/synology.md)、[飞牛](nas/fnos.md)、[绿联](nas/ugreen.md)。

Docker 日志：`docker compose logs --tail=100 review-api api-enhanced`。Workers 查看控制台运行日志和构建日志；Node.js 查看启动进程的标准输出。

## 请求成功但没有评论

检查原始响应与 `comments`，旧接口则检查 `body`，不要只看客户端提示。`200` 空数组可能来自未找到可信歌曲，也可能是选中的来源确实无可用评论。

1. 先确认客户端调用的是 `/comments`，参数为 `title`、`artist`、可选 `album` 和 `duration`。根路径 `/` 用的是另一套旧参数和匹配方式。
2. 检查完整请求中的时长。4 分 01 秒是 `241`；上游 `/search` 日志没有 `duration` 很正常，因为它由评论服务本地评分使用，不作为上游搜索参数发送。
3. 核对艺人、版本和时长是否可靠，专辑不确定时省略后对比。相同歌名并不代表同一录音，翻唱、现场、混音不应借用原版评论。
4. 在上游确认是否存在实际歌曲与评论，区分仅有翻唱、搜索目录条目缺失、地区/账号限制等情况。需要非标准译名时补充 [自定义别名](configuration.md#自定义别名)。
5. 用 curl 直接调用服务，排除客户端缓存、URL 转义和响应格式不兼容。

日志原因可能包括 `no_candidate`、`below_threshold`、`ambiguous_recording`、`matched_no_comments`。候选分数用于诊断，不代表正确概率。报问题时附服务版本、完整歌曲参数、HTTP 状态和响应，以及对应日志；分享前移除令牌、Cookie 和密码。

## “未返回有效 JSON 评论列表”或 HTTP 502

先查看实际 HTTP 响应，不要只看客户端概括。常见原因：

| 表现                                  | 检查                                                               |
| ------------------------------------- | ------------------------------------------------------------------ |
| 返回 HTML 或跳转页                    | 地址是否填成网页、登录页、网关提示；代理是否要求额外认证           |
| 根路径正常，但客户端找不到 `comments` | 是否使用了旧版 `/`，旧响应是 `{code,msg,body}`                     |
| `/comments` 收到旧参数                | 换成 `title` / `artist`，或继续使用旧根路径                        |
| 配置外部上游后失败                    | `WYY_API_BASE_URL` 应是 api-enhanced 根地址，不是评论服务本身      |
| 容器外能访问，容器内失败              | `localhost` 是否指向了错误容器；DNS、Docker 网络和上游端口是否可达 |
| 刚启动偶尔失败                        | api-enhanced 是否已经就绪；`depends_on` 不等待应用就绪             |

外部上游可单独测试：

```bash
curl -G 'http://你的上游地址:3000/search' \
  --data-urlencode 'keywords=歌曲名称 艺人名称' \
  --data-urlencode 'type=1' \
  --data-urlencode 'limit=1'
```

应是 api-enhanced 的 JSON 响应，歌曲列表位于对应搜索结果结构中。单独返回一个评论数组的服务不能充当完整的搜索/目录/评论上游。评论服务只访问配置的 api-enhanced；上游访问数据源的网络、协议或登录问题，应在 api-enhanced 一侧检查。

## HTTP 504 或 Workers 资源超限

默认单次上游请求最多 5 秒，单个来源的搜索、目录回退和评论取数共享 12 秒预算，整个查询共享 30 秒总预算。网络慢、冷启动、上游风控或冷缓存补查都可能耗尽预算。按需设置 `REVIEW_API_REQUEST_TIMEOUT_MS`、`REVIEW_API_SOURCE_TIMEOUT_MS`、`REVIEW_API_TOTAL_TIMEOUT_MS`，见 [三层超时](configuration.md#三层超时)。重复请求成功不等于第一次请求没有问题，应结合日志和部署地域检查。

Workers CPU/子请求超限与上游网络超时不同，前者可能由平台终止执行。查看 Metrics、运行日志和 [官方额度](https://developers.cloudflare.com/workers/platform/limits/)。本地 workerd 或 Node.js 测试成功不保证线上免费计划的所有复杂查询都不会超限。

## HTTP 403：令牌不匹配

令牌不是用户名或密码本身，也不是 `Basic base64(...)`。按 [鉴权文档](api.md#鉴权) 重算 SHA-256：

- Node.js / 模块默认用 `http://127.0.0.1:3000`。
- 默认双服务 Compose 用 `http://api-enhanced:3000`。
- 保留外部上游配置末尾的斜杠，计算时的字符串与运行时一致。
- Compose `.env` 用 `REVIEW_API_USERNAME` / `REVIEW_API_PASSWORD`，Workers / Node.js 用 `API_USERNAME` / `API_PASSWORD`。
- 同时存在 `token` 参数和 Bearer 时，查询参数优先；移除空的 `token=`。
- 旧接口根路径只接受 `token` 参数。

代理需要保留请求头与查询参数。改过环境变量后，Docker 应执行 `up -d` 重建；单纯 `restart` 不会把修改后的 Compose 环境注入已有容器。

## 第二页失败或评论来源变化

第二页带上一页 `nextCursor`，保持歌名、艺人、专辑、时长、排序、每页条数一致。不要更改签名游标、复用别的查询游标或跳页。`latest` 第二页起必须传游标；`hot` 也建议传，固定歌曲来源。

若部署切换了上游、鉴权或 `CURSOR_SECRET`，从第一页重取。多实例需要相同上游和签名配置。`hasMore: false` 时停止请求，不要自行推算后续游标。

## 别名、表情或配置未生效

| 问题                       | 检查                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| 表情仍是文字               | 是否在 [映射表](../src/emoji.ts) 中；是否关闭了映射；客户端是否缓存旧评论                       |
| `.env` 修改无效            | Node.js 用 `--env-file`；Workers 用运行时 Variables and Secrets；Compose 需要 YAML 显式转发变量 |
| `config.conf` 修改无效     | Node.js 当前工作目录；只支持四个键；环境变量（包括空值）优先                                    |
| 别名解析失败               | JSON 正整数歌曲 ID、字符串数组、没有注释或尾逗号                                                |
| 文件不存在/权限错误        | 先创建宿主机 JSON 文件再挂载；容器 UID 1000 需可读                                              |
| 修改后还是旧结果           | 重启 Node.js/容器，或保存部署 Worker 变量；核对请求的域名确实对应新服务                         |
| Workers 找不到本地别名文件 | Workers 只支持 `SONG_ALIASES_JSON`，不读取 `SONG_ALIASES_FILE`                                  |

## Cloudflare 构建失败

检查是否选了 Workers 流程，根目录为仓库根目录，Node.js 为 22，构建 `npm ci && npm run check`，部署 `npm run deploy`。Worker 控制台名称与 `wrangler.jsonc` 的 `name` 保持一致；不要填写静态站点输出目录。

构建成功但请求返回 `WYY_API_BASE_URL is required` 时，在 Worker 的运行时 Variables and Secrets 配置可访问的 api-enhanced 地址；不是 Build variables，也不能使用只在 NAS 局域网可达的地址。

Fork 后连接的是自己的仓库和生产分支。运行时变量与构建变量分开配置；同步 fork 后查看新部署是否成功，而不是只看 GitHub 提交是否存在。详见 [Workers 教程](workers.md)。

## 镜像下载超时

若失败发生在创建容器前，且报错包含 `ghcr.io`、`TLS handshake timeout` 或 `i/o timeout`，先检查 Docker 所在设备的下载网络。可按 [国内镜像下载](image-mirrors.md) 替换 GHCR 下载地址，检查完整仓库路径、标签、同步延迟与服务方限流。应用的三个查询超时变量只影响运行后的 API 请求，不控制镜像下载。

## 镜像没有变小或更新未生效

v1.4.1 已包含镜像瘦身。若仍使用 v1.4.0 或更早版本，需要拉取新镜像并重建容器。后续主分支的 Dockerfile 改动需要正式发布后才会进入 `latest`。自行验证当前源码可以使用 `docker build --pull -t music-review-api:local .`，不要仅拉取旧版本标签。

仓库显示的压缩下载大小、解压后的镜像大小、Docker 构建缓存和双服务总磁盘占用不是同一指标。拉取后还要 `up -d` 重建；旧镜像和 api-enhanced 的大小不会因评论服务瘦身自动减少。详见 [镜像体积说明](docker.md#镜像体积与本地构建)。

## Vercel 部署问题

导入、根目录、环境变量、路由和 Deployment Protection 相关问题见 [Vercel 教程](vercel.md#常见问题)。先区分评论项目与独立上游项目；环境变量修改后需要重新部署。

## 自定义域名失败或国内访问慢

先对照同一部署的默认域名与自定义域名，区分 DNS、证书、平台路由和上游耗时。Vercel 的 DNS 记录与 Workers Custom Domain 是两种接入方式，不能互相照搬。具体步骤、curl 分段测速及结果判断见 [域名与访问优化](domains.md)。

自定义域名不保证国内加速；入口正常但完整查询慢时，应继续检查函数地域、上游部署位置与冷启动。

## 升级后来源变化或等待时间增加

v1.5.3 起，多来源第一页默认使用 `REVIEW_API_MIN_COMMENTS=100`。前一来源有评论但总数不足时，仍会继续查询后面的来源；全部不足时选已查来源中数量最多的，同数保留优先级。日志中的 `below minimum` 表示评论数量不足，不是曲目匹配失败。

如果希望恢复有评论就停止，在评论服务中设置 `REVIEW_API_MIN_COMMENTS=0` 并重建容器或重新部署。它与 `REVIEW_API_PREFETCH` 是两个独立配置：关闭预取后仍会按数量阈值串行查询。首次查询或多个来源均未达标时等待时间可能增加；后续查询会尽量复用短期缓存。

`total` 保留所选上游列表的计数，QQ 热评池计数可能小于内部选源使用的总评论数。总数读取失败时使用已知数量下限，不会为凑够阈值拼接其他来源。规则和示例见 [评论数量阈值](sources.md#评论数量阈值)。
