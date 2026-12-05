# 歌曲评论接口

为播放器和本地曲库提供歌曲评论匹配接口。根据歌名、艺人、专辑和时长识别曲目，支持多来源评论、跨语言别名、热评与最新评论、分页、访问令牌和表情映射。

推荐使用 **Docker Compose**，支持 Linux 服务器、NAS 和 Docker Desktop，镜像提供 `linux/amd64`、`linux/arm64`。也可部署到 Cloudflare Workers 或 Vercel，通过独立上游获取数据。

[Docker 快速开始](#docker-快速开始) · [Cloudflare Workers](docs/workers.md) · [Vercel](docs/vercel.md) · [完整文档](docs/README.md)

## 让 AI Agent 帮你部署

选择一种部署方式，展开并复制对应 Prompt。无需提前填完所有参数：Agent 会先检查已有环境，再主动询问缺少的信息；每份 Prompt 都包含该平台的上游部署、配置与验证要求。

<details>
<summary>Docker / NAS 部署 Prompt</summary>

对应文档：[Docker](docs/docker.md) · [NAS](docs/nas/README.md) · [上游与来源](docs/sources.md)

```text
请帮我通过 Docker Compose 部署这个歌曲评论接口项目，包含所需的独立上游。

先确认：项目或 fork 的仓库地址、目标服务器或 NAS 系统、终端/SSH 或图形界面的可用操作方式、部署目录、宿主机端口、已有部署和可复用上游，以及是否需要访问鉴权或自定义域名。
可以从当前目录、已授权连接和现有配置中读取的信息先自行核对；缺少或含糊的信息请主动问我，把当前阶段需要回答的问题合并成一小组。收到答复后再执行依赖这些信息的步骤；占位符不能作为实际配置。需要我登录或手动操作时，明确告诉我具体步骤。

阅读 README.md、AGENTS.md、docs/docker.md、docs/configuration.md、docs/sources.md 和 docs/api.md。NAS 额外阅读 docs/nas/README.md 及对应的群晖、飞牛或绿联教程。

使用仓库 compose.yaml；NAS 图形编辑器使用 examples/compose.nas.yaml。核对目标主机的架构、Docker 和 Compose 是否可用，合并现有配置并保留已有端口、鉴权、目录及其他服务。
默认部署四个服务：评论服务、api-enhanced、QQ 上游和酷狗上游。沿用模板镜像、pull_policy 和内部网络地址，只对外开放评论端口，默认 8383。复用外部上游时，按文档调整地址、服务和 depends_on。

Compose 的 .env 默认设置：
REVIEW_API_PORT=8383
REVIEW_API_SOURCE_ORDER=netease,qq,kugou
REVIEW_API_MIN_COMMENTS=100
REVIEW_API_PREFETCH=true
REVIEW_API_MAP_EMOJI=true
鉴权输入使用 REVIEW_API_USERNAME / REVIEW_API_PASSWORD，由模板映射为应用变量；需要鉴权时按 docs/api.md 生成令牌。凭据保存在本地环境文件或适当的 Secret 中。

依次执行 docker compose config --quiet、docker compose pull、docker compose up -d、docker compose ps，检查各服务日志。图形界面无法直接操作时，请给出该 NAS 系统对应的导入和启动步骤，并等待我完成后继续验证。

先验证上游 JSON，再查询真实可用曲目的 GET /comments；时长使用秒，检查 comments、source、hasMore，有 nextCursor 时验证第二页仍为同一来源。入口返回 400 不能替代完整查询验证。
如需要域名，按 docs/domains.md 配置反向代理和 HTTPS。最后交付完整 /comments 地址、配置文件位置、验证结果，以及整套服务和仅主服务的更新、回退方法；没有完成的步骤如实说明。
```

</details>

<details>
<summary>Cloudflare Workers 部署 Prompt</summary>

对应文档：[Workers](docs/workers.md) · [独立上游](docs/upstream.md) · [多来源](docs/sources.md) · [域名](docs/domains.md)

```text
请帮我把这个歌曲评论接口项目部署到 Cloudflare Workers，并准备 Worker 可访问的独立上游。

先确认：项目或 fork 的仓库地址、Cloudflare 目标账号、已有或新建的 Worker 名称、Git 自动部署或 Wrangler CLI、三个上游是否已有可用地址，以及是否需要自定义域名和访问鉴权。
先检查当前仓库及已授权的账号信息。缺少账号选择、仓库、上游部署位置或其他必要信息时，请主动分批问我，说明需要我提供什么，收到答复后再执行相关步骤。需要登录或授权时引导我完成；不要将占位符作为实际值。

阅读 README.md、AGENTS.md、docs/workers.md、docs/upstream.md、docs/sources.md、docs/configuration.md 和 docs/api.md；需要域名时阅读 docs/domains.md。

保持“客户端 → 评论 Worker → 独立 HTTP 上游”的分层结构。已有兼容上游优先复用；没有时先问我上游要部署到 Docker 服务器还是 Vercel，以及相应目标环境，再完成部署：
1. api-enhanced 按 docs/upstream.md 链接的官方仓库及部署说明准备。
2. QQ 使用本仓库 upstreams/qq，酷狗使用 upstreams/kugou，作为独立 Node.js 服务部署。
3. 验证这些服务从 Cloudflare 网络可访问并返回接口 JSON，再把它们的根地址用于 Worker 配置。

评论 Worker 使用仓库 wrangler.jsonc 的入口和名称；改名时同步配置。Git 集成按 docs/workers.md 设置根目录、构建命令和 npm run deploy；CLI 使用仓库声明的 Node.js 版本及依赖安装方式，核对目标账号后部署。
在 Worker 的运行时 Variables and Secrets 配置：
WYY_API_BASE_URL=<api-enhanced 根地址>
QQ_API_BASE_URL=<QQ 上游根地址>
KUGOU_API_BASE_URL=<酷狗上游根地址>
REVIEW_API_SOURCE_ORDER=netease,qq,kugou
REVIEW_API_MIN_COMMENTS=100
REVIEW_API_PREFETCH=true
REVIEW_API_MAP_EMOJI=true
上游地址使用实际可访问的 HTTP(S) 地址，保留必要路径前缀。运行时变量需要保存并部署，不能仅写入构建变量。需要鉴权时使用 API_USERNAME / API_PASSWORD；可选 CURSOR_SECRET 保持稳定，敏感值使用 Secret。

如果需要自定义域名，先确认域名、子域名、DNS 管理权限及现有记录，再按 docs/domains.md 使用 Worker Custom Domain 绑定并验证 HTTPS。
先检查 Worker 部署和运行日志，再用真实可用曲目验证 /comments、来源和签名游标分页；分别排查 Worker 与上游的故障。最后给出 Worker 和各上游地址、变量配置位置、验证结果、后续 Git 更新与回退方法，以及需要我手动完成的步骤。
```

</details>

<details>
<summary>Vercel 部署 Prompt</summary>

对应文档：[Vercel](docs/vercel.md) · [上游](docs/upstream.md) · [多项目部署](docs/sources.md) · [域名](docs/domains.md)

```text
请帮我把这个歌曲评论接口项目部署到 Vercel，并完成所需独立上游的部署与连接。

先确认：项目或 fork 的仓库地址、Vercel 目标账号/团队、已有项目和拟用项目名、三个上游是否已有兼容部署、Production/Preview 环境需求，以及是否需要自定义域名和访问鉴权。
先读取当前仓库和已授权平台信息。无法确定的团队、项目、上游地址及其他必要信息请主动问我，按当前阶段合并提问，收到答复后再执行相关操作。需要我登录、授权仓库或操作 DNS 时，明确说明步骤；不要把占位符当成实际值。

阅读 README.md、AGENTS.md、docs/vercel.md、docs/upstream.md、docs/sources.md、docs/configuration.md 和 docs/api.md；需要域名时阅读 docs/domains.md。

先复用已有兼容上游；全部从零部署时准备四个独立项目：
1. api-enhanced：按 docs/upstream.md 链接的上游官方 Vercel 部署说明创建，获取生产根地址。
2. QQ 上游：导入本仓库，Root Directory 为 upstreams/qq。
3. 酷狗上游：导入本仓库，Root Directory 为 upstreams/kugou。
4. 评论服务：导入本仓库根目录，Framework Preset 使用 Other，Node.js、安装、构建、输出目录和路由遵循仓库 vercel.json 与 api/package.json。
部署前核对每个项目的团队、根目录和目标环境；保持各项目独立，并确认上游允许评论服务进行服务端读取。

取得上游生产地址并验证 JSON 后，为评论项目设置运行时环境变量：
WYY_API_BASE_URL=<api-enhanced 根地址>
QQ_API_BASE_URL=<QQ 上游根地址>
KUGOU_API_BASE_URL=<酷狗上游根地址>
REVIEW_API_SOURCE_ORDER=netease,qq,kugou
REVIEW_API_MIN_COMMENTS=100
REVIEW_API_PREFETCH=true
REVIEW_API_MAP_EMOJI=true
至少配置 Production；需要预览查询时也配置 Preview。使用各上游的实际 HTTP(S) 根地址，保留必要路径前缀。需要鉴权时使用 API_USERNAME / API_PASSWORD；可选 CURSOR_SECRET 保持稳定，敏感值通过平台环境变量保存。变量修改后重新部署对应项目。

等待上游和主服务部署就绪，再测试真实可用曲目的 /comments、来源及签名游标分页。遇到登录保护页、HTML、空结果或超时时，分别检查主服务和上游的配置、部署与运行日志。
需要域名时先问清子域名及 DNS 管理权限，按 Vercel 项目给出的记录绑定并验证 HTTPS。最后交付主接口和各上游地址、项目与环境变量对应关系、验证结果，以及各项目的更新和回退方法；说明尚需我完成的登录或授权操作。
```

</details>

## Docker 快速开始

需要先安装并启动 Docker 与 Compose。

### 1. 准备配置

将仓库的 [compose.yaml](compose.yaml) 下载到一个空目录，并在该目录打开终端。NAS 图形界面可使用 [NAS 专用模板](examples/compose.nas.yaml)，操作步骤见 [群晖](docs/nas/synology.md)、[飞牛](docs/nas/fnos.md)、[绿联](docs/nas/ugreen.md) 教程。

默认配置会启动评论服务和三个独立上游，只对外开放评论服务的 `8383` 端口。无需数据库，也不需要挂载音乐目录。

### 2. 启动服务

```bash
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
```

已有上游时可以复用，具体配置见 [连接已有上游](docs/docker.md#使用已有上游)。

### 3. 查询与接入

在服务器本机测试，将示例名称和时长换成实际曲目：

```bash
curl -G 'http://localhost:8383/comments' \
  --data-urlencode 'title=歌曲名称' \
  --data-urlencode 'artist=艺人名称' \
  --data-urlencode 'duration=241'
```

`duration` 的单位是秒，例如 4 分 01 秒传 `241`。响应包含 `comments`、`source`、`hasMore` 等字段；有 `nextCursor` 时携带它获取下一页。

播放器中填写 `http://服务器或NAS地址:8383/comments`，旧版客户端按 [旧接口说明](docs/api.md) 配置。本服务提供 JSON 接口；直接访问缺少参数的 `/comments`，未开启鉴权时返回 `400` / `title is required`，表示入口已启动，仍需实际查询验证上游。

## 常用配置

在 `compose.yaml` 同目录创建 `.env`，按需填写；省略时使用默认值。可复制 [完整环境变量示例](examples/compose.env.example)。

| 变量                                          | 默认值             | 用途                                                           |
| --------------------------------------------- | ------------------ | -------------------------------------------------------------- |
| `REVIEW_API_PORT`                             | `8383`             | 宿主机端口，容器内保持 `8383`                                  |
| `REVIEW_API_SOURCE_ORDER`                     | `netease,qq,kugou` | 从左到右的来源优先级                                           |
| `REVIEW_API_MIN_COMMENTS`                     | `100`              | 评论数量阈值，设为 `0` 恢复有评论就返回                        |
| `REVIEW_API_PREFETCH`                         | `true`             | 普通搜索未命中时预取下一来源，设为 `false` 使用串行查询        |
| `REVIEW_API_MAP_EMOJI`                        | `true`             | 将已知文字表情转为 emoji，设为 `false` 关闭                    |
| `REVIEW_API_USERNAME` / `REVIEW_API_PASSWORD` | 空                 | 都为空时不鉴权；填写后按 [鉴权说明](docs/api.md#鉴权) 生成令牌 |

默认按优先级查询，当前来源总评论数达到 **100 条**就返回；不足时继续查询，全部不足时选择已查来源中评论最多的，同数保持优先级。每次只显示一个来源，翻页固定来源。计数口径和额外请求范围见 [多来源配置](docs/sources.md)。

修改 `.env` 后执行 `docker compose up -d`。上表使用 Compose 输入变量名；Workers、Vercel 和 Node.js 的配置位置及运行时变量名见 [配置参考](docs/configuration.md)。

## 更新

在原部署目录执行：

```bash
docker compose pull
docker compose up -d
```

`latest` 随正式版本发布更新，`pull_policy: always` 在启动时检查镜像，不会定时替换运行中的容器。只更新主服务、固定版本与回退方法见 [更新与回退](docs/docker.md#更新与回退)。

## 文档导航

| 需要了解       | 文档                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker / NAS   | [Docker 完整教程](docs/docker.md) · [NAS 通用说明](docs/nas/README.md) · [群晖](docs/nas/synology.md) · [飞牛](docs/nas/fnos.md) · [绿联](docs/nas/ugreen.md) |
| 云端部署       | [Cloudflare Workers](docs/workers.md) · [Vercel](docs/vercel.md)                                                                                              |
| 上游与评论来源 | [上游 API 指南](docs/upstream.md) · [多来源配置与部署](docs/sources.md)                                                                                       |
| 接口与设置     | [HTTP 接口](docs/api.md) · [配置参考](docs/configuration.md)                                                                                                  |
| 域名与排错     | [域名和访问优化](docs/domains.md) · [排错指南](docs/troubleshooting.md)                                                                                       |
| 开发与模块使用 | [Node.js / npm 模块](docs/node.md) · [全部文档及示例](docs/README.md)                                                                                         |

代码使用 [MIT License](LICENSE)，第三方组件说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
