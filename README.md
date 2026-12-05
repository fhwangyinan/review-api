# 歌曲评论接口

为播放器和本地曲库提供歌曲评论匹配接口。根据歌名、艺人、专辑和时长识别曲目，支持多来源评论、跨语言别名、热评与最新评论、分页、访问令牌和表情映射。

推荐使用 **Docker Compose**，支持 Linux 服务器、NAS 和 Docker Desktop，镜像提供 `linux/amd64`、`linux/arm64`。也可部署到 Cloudflare Workers 或 Vercel，通过独立上游获取数据。

[Docker 快速开始](#docker-快速开始) · [Cloudflare Workers](docs/workers.md) · [Vercel](docs/vercel.md) · [完整文档](docs/README.md)

## 让 AI Agent 帮你部署

展开并复制 Prompt，填写仓库地址与目标环境，即可让 AI Agent 部署评论服务及所需的独立上游。

<details>
<summary>展开部署 Prompt：Docker / NAS、Cloudflare Workers、Vercel</summary>

```text
请帮我部署这个歌曲评论接口项目，并完成独立上游的部署、配置和验证。

项目仓库：<填写本仓库或你的 fork 的 Git URL>
部署方式：<选择 Docker / Cloudflare Workers / Vercel>
目标环境：<服务器或 NAS，或已连接的 Cloudflare / Vercel 账号与项目>
已有上游和自定义域名：<填写可复用的地址和域名，没有则填“无”>

请利用已有终端和已授权的平台工具完成实际部署。先检查当前目录、目标账号和已有项目；只询问无法自动确定的必要信息，保留已有端口、鉴权、域名和其他服务配置。凭据使用环境变量或平台 Secret 保存。

一、先阅读项目
拉取上述仓库，阅读 README.md、AGENTS.md、docs/configuration.md、docs/sources.md 和对应平台文档。部署参数以仓库当前的 compose.yaml、wrangler.jsonc、vercel.json 及上游目录配置为准。

二、准备三个独立上游
保持“客户端 → 评论服务 → 独立 HTTP 上游”的分层部署。
1. api-enhanced：按 docs/upstream.md 中链接的官方仓库和 Docker / Vercel 部署说明部署，取得根地址，配置到 WYY_API_BASE_URL。
2. QQ 上游：使用本仓库 upstreams/qq，根地址配置到 QQ_API_BASE_URL。
3. 酷狗上游：使用本仓库 upstreams/kugou，根地址配置到 KUGOU_API_BASE_URL。
优先复用已有兼容部署。三个地址都应指向对应上游的 HTTP(S) 根地址，保留实际需要的路径前缀。先验证接口返回 JSON，再连接评论服务。

三、按选定平台部署
【Docker / NAS】
阅读 docs/docker.md；NAS 同时阅读 docs/nas/README.md 和对应系统教程。
使用仓库 compose.yaml；NAS 图形编辑器可使用 examples/compose.nas.yaml。默认启动评论服务、api-enhanced、QQ 和酷狗四个服务，只对外开放评论服务端口，默认 8383。保留模板中的镜像标签、pull_policy 和内部网络地址。
配置环境变量，执行 docker compose config --quiet、docker compose pull、docker compose up -d，检查容器状态及日志。

【Cloudflare Workers】
阅读 docs/workers.md 和 docs/sources.md。将本仓库的评论服务部署为 Worker，入口和名称沿用 wrangler.jsonc。
三个上游作为独立服务部署到 Docker 服务器或 Vercel；这些 Node.js 上游通过 HTTP 与 Worker 连接。为 Worker 配置从 Cloudflare 网络可访问的上游根地址。
优先按文档连接自己的 Git 仓库自动部署；使用 CLI 时按仓库要求安装依赖、检查配置并运行 npm run deploy。配置运行时变量及 Secret，保存并部署。如提供域名，按 docs/domains.md 绑定 Worker 自定义域名。

【Vercel】
阅读 docs/vercel.md 和 docs/sources.md。评论服务导入本仓库根目录，Framework Preset 使用 Other，Node.js 版本及构建设置遵循仓库配置。
QQ 和酷狗分别创建独立项目，Root Directory 为 upstreams/qq 和 upstreams/kugou；api-enhanced 按其官方文档创建独立部署。全部从零部署时共四个项目，已有上游则复用。
先取得上游生产地址，再配置评论项目的 Production 环境变量；需要预览查询时也配置 Preview。修改变量后重新部署，确认上游允许服务端访问。如提供域名，按 docs/domains.md 绑定并验证。

四、评论服务的默认配置
REVIEW_API_SOURCE_ORDER=netease,qq,kugou
REVIEW_API_MIN_COMMENTS=100
REVIEW_API_PREFETCH=true
REVIEW_API_MAP_EMOJI=true
同时填写三个上游地址。Docker 使用模板中的内部服务地址；Workers / Vercel 使用可从平台访问的独立上游地址。
来源达到评论数量阈值就返回；不足时继续查询，全部不足时选已查来源中数量最多的，同数保持优先级。设 REVIEW_API_MIN_COMMENTS=0 可恢复有评论就返回。每次只显示一个来源，第二页固定来源。
需要鉴权时按 docs/api.md 配置，并区分 Compose 的输入变量名与应用运行时变量名。

五、验证和交付
先检查部署状态、上游 JSON 响应和评论入口，再用一首可用曲目的歌名、艺人及秒数时长验证 GET /comments，检查 comments、source、hasMore；有 nextCursor 时验证第二页仍为同一来源。
未带参数的 400 只说明入口可达；用实际评论结果验证完整链路。如果遇到合法空结果、鉴权、超时或部署失败，结合日志定位并说明原因。
完成后给出评论接口的完整 /comments 地址、各上游地址、配置项、验证结果，以及更新和回退方法。说明需要我自行完成的登录或授权步骤。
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
