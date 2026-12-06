# 歌曲评论接口

为播放器和本地曲库提供歌曲评论匹配接口。根据歌名、艺人、专辑和时长识别曲目，支持多来源评论、跨语言别名、热评与最新评论、分页、访问令牌和表情映射。

推荐使用 **Docker Compose**，支持 Linux 服务器、NAS 和 Docker Desktop，镜像提供 `linux/amd64`、`linux/arm64`。也可部署到 Cloudflare Workers 或 Vercel，通过独立上游获取数据。

[Docker 快速开始](#docker-快速开始) · [Cloudflare Workers](docs/workers.md) · [Vercel](docs/vercel.md) · [完整文档](docs/README.md)

## 让 AI Agent 帮你部署

选择一种方式，展开并复制对应 Prompt。每份都先列出需要询问的信息，再给出部署步骤和验收要求；仓库地址、账号或服务器信息不完整时，让 Agent 先问你。

<details>
<summary>Docker / NAS 部署 Prompt</summary>

对应文档：[Docker](docs/docker.md) · [NAS](docs/nas/README.md) · [上游与来源](docs/sources.md)

```text
请帮我在装有 Docker 的 NAS 或 Linux 机器上部署歌曲评论接口，并连接 api-enhanced、QQ 和酷狗三个独立上游。

先问我，不要自己猜：
1. 要部署的项目或 fork 的 Git 仓库地址是什么？如果当前目录已有项目，先列出其远程地址让我核对。
2. 部署在哪台机器上，是什么 NAS 系统或 Linux？你能直接操作终端、通过 SSH 连接，还是需要我在 NAS 图形界面操作？
3. 配置放在哪个目录？评论接口用哪个宿主机端口（默认 8383），只在局域网用还是需要外网访问？
4. 三个上游是否全部部署在这台机器上？有可复用的上游时，分别给出类型和根地址；已有同项目容器时，先确认是升级还是新建。
5. 要不要访问鉴权和自定义域名？需要域名时，问清主机名、现有反向代理和证书管理方式。
6. 用哪首歌验证？请我给出歌名、艺人和时长，时长单位是秒；专辑名可选。
已回答的信息列为已知项；缺少的主动问我，拿到答复后再执行相关步骤。需要我手动操作时给出具体步骤，等待我完成后继续。

请遵守：
- 密码、访问令牌等敏感值保存在本地环境文件，不打印到对话里；展示配置时脱敏。
- 只开放我选的评论服务端口；本机三个上游保持 Docker 内网访问。
- 写配置前先给我看脱敏内容；重建已有容器、调整端口或修改反向代理前先说明影响，保留原配置以便回退。

步骤：
1. 阅读 AGENTS.md、docs/docker.md、docs/sources.md、docs/configuration.md 和 docs/api.md。NAS 额外阅读 docs/nas/README.md 及对应系统教程。运行 docker info 和 docker compose version，确认引擎、Compose 与架构可用。
2. 在我指定的目录准备 compose.yaml。使用仓库模板，NAS 编辑器可用 examples/compose.nas.yaml；已有文件先备份并合并。默认四个服务为 review-api、api-enhanced、qq-api、kugou-api，沿用模板的 latest 镜像标签、pull_policy 和重启策略。
3. 写入 .env，默认值如下，按我的回答调整：
   REVIEW_API_PORT=8383
   REVIEW_API_SOURCE_ORDER=netease,qq,kugou
   REVIEW_API_MIN_COMMENTS=100
   REVIEW_API_PREFETCH=true
   REVIEW_API_MAP_EMOJI=true
   本机上游地址保留模板的 http://api-enhanced:3000、http://qq-api:3000、http://kugou-api:3000。复用外部上游时替换对应 URL，并调整不再需要的服务及 depends_on。鉴权使用 REVIEW_API_USERNAME / REVIEW_API_PASSWORD，由模板映射为应用变量，令牌按 docs/api.md 计算。
4. 依次执行 docker compose config --quiet、docker compose pull、docker compose up -d、docker compose ps。检查容器日志与三个上游的 JSON 接口；只有网页、登录页或 HTML 错误页不算上游可用。
5. 使用我提供的曲目请求 http://机器地址:端口/comments，参数为 title、artist、duration 和可选 album；开启鉴权时按文档携带令牌。确认返回实际评论及 source。有 nextCursor 时携带它和 page=2 获取第二页，确认来源不变。缺参数时的 400 只说明入口可达；空列表如实报告，结合日志检查曲目或上游。
6. 我要求外网和域名时，再按 docs/domains.md 配置反向代理与 HTTPS，并从实际访问网络复测。只需要局域网时使用局域网地址。
最后汇报配置文件位置、主接口地址、各上游连接方式、验证结果、更新与回退命令，以及哪些没有完成。
```

</details>

<details>
<summary>Cloudflare Workers 部署 Prompt</summary>

对应文档：[Workers](docs/workers.md) · [独立上游](docs/upstream.md) · [多来源](docs/sources.md) · [域名](docs/domains.md)

```text
请帮我把歌曲评论接口部署到 Cloudflare Workers，并准备 api-enhanced、QQ 和酷狗三个独立上游。Worker 负责评论匹配，通过 HTTP 访问上游。

先问我，不要自己猜：
1. 项目或 fork 的 Git 仓库地址是什么？如果已有本地仓库，先列出其远程地址让我核对。
2. 使用哪个 Cloudflare 账号，Worker 叫什么名字？已有 Worker 是更新还是新建？我希望通过 Git 自动部署还是 Wrangler CLI 部署？
3. 三个上游有哪些已经部署，根地址分别是什么？没有的要部署到 Vercel 还是 Docker 服务器？问清相应账号或服务器，不能把“上游尚未部署”当作已经完成。
4. 要不要自定义域名？需要时问清子域名、所属 Cloudflare Zone、DNS 操作权限和该主机名现有用途。
5. 要不要访问鉴权？已有部署是否需要保留原凭据和 CURSOR_SECRET？
6. 用哪首歌验证？请我提供歌名、艺人、秒数时长和可选专辑名。
已知信息先列出来；缺失项主动问我，等答复后再做依赖这些信息的操作。需要平台登录、仓库授权或手动操作时告诉我具体步骤，完成后继续。

请遵守：
- 平台令牌、密码和签名密钥使用已授权工具或 Secret 配置，不打印到对话，也不提交到仓库。
- 每个上游独立部署。评论 Worker 的 URL 和上游 URL 分别配置，保留已有其他 Worker 与域名记录。
- 部署前说明目标账号、Worker 和变更范围；覆盖已有配置或调整 DNS 前先展示脱敏后的改动。

步骤：
1. 阅读 AGENTS.md、docs/workers.md、docs/upstream.md、docs/sources.md 和 docs/configuration.md，核对仓库当前的 Node.js 要求及 wrangler.jsonc。默认入口为 src/worker.ts，默认名称为 music-review-api；更名时同步配置。
2. 先准备上游。api-enhanced 按 docs/upstream.md 链接的官方 Docker 或 Vercel 文档部署；QQ 和酷狗分别使用本仓库 upstreams/qq、upstreams/kugou 部署为 Node.js 服务。复用现有地址时检查兼容性。取得三个从 Cloudflare 网络可访问的 HTTP(S) 根地址，保留必要路径前缀。
3. 配置 Worker 的运行时变量：
   WYY_API_BASE_URL=<实际 api-enhanced 根地址>
   QQ_API_BASE_URL=<实际 QQ 上游根地址>
   KUGOU_API_BASE_URL=<实际酷狗上游根地址>
   REVIEW_API_SOURCE_ORDER=netease,qq,kugou
   REVIEW_API_MIN_COMMENTS=100
   REVIEW_API_PREFETCH=true
   REVIEW_API_MAP_EMOJI=true
   用已验证地址替换占位符。上游不能填写 localhost、NAS 局域网地址或 Docker 服务名。变量配置在运行时 Variables and Secrets，保存并部署，不能只写进构建变量。需要鉴权时配置 API_USERNAME / API_PASSWORD；需要自定义 CURSOR_SECRET 时使用稳定的非空值，并作为 Secret 保存。
4. 按选择的方式部署：Git 集成根目录为仓库根目录，构建命令 npm ci && npm run check，部署命令 npm run deploy；CLI 方式先完成目标账号授权，再安装依赖、运行 npm run check 和 npm run deploy。按 docs/workers.md 安排首次创建 Worker、变量配置和正式部署，确认最终部署包含运行时变量。
5. 等待部署成功，用我给的曲目请求 https://Worker地址/comments，传 title、artist、duration 和可选 album；需要鉴权时按 docs/api.md 携带令牌。确认有实际评论及 source；有 nextCursor 时验证第二页来源相同。分别检查 Worker 与上游日志，不能把入口 400 或合法空列表当作已经取得评论。
6. 需要域名时，先核对现有 DNS，再用 Worker Custom Domain 绑定指定子域名，等待 HTTPS 就绪后复测 /comments。按 docs/domains.md 操作，并保留原访问入口用于排错。
最后汇报 Worker 和三个上游的地址、运行时变量配置位置、验证结果、Git/CLI 更新与回退方法，以及哪些步骤没能完成。
```

</details>

<details>
<summary>Vercel 部署 Prompt</summary>

对应文档：[Vercel](docs/vercel.md) · [上游](docs/upstream.md) · [多项目部署](docs/sources.md) · [域名](docs/domains.md)

```text
请帮我在 Vercel 部署歌曲评论接口及 api-enhanced、QQ、酷狗三个独立上游。已有兼容上游可以复用；全部新建时需要四个项目。

先问我，不要自己猜：
1. 项目或 fork 的 Git 仓库地址是什么？当前目录有仓库时，先列出其远程地址让我核对。
2. 使用哪个 Vercel 账号或团队？主服务和三个上游分别用什么项目名，哪些复用已有项目，哪些新建？
3. 已有上游的类型和生产根地址分别是什么？缺失的是否都部署到这个 Vercel 团队？
4. 只需要 Production，还是 Preview 也要能查询？要不要自定义域名，需要时问清子域名和 DNS 管理方式。
5. 要不要访问鉴权？更新已有项目时是否保留原凭据和 CURSOR_SECRET？
6. 用哪首歌验收？请我给出歌名、艺人、秒数时长和可选专辑名。
已回答的先列为已知项；缺失信息主动问我，收到答复后再执行相关步骤。需要登录、授权 Git 仓库或操作 DNS 时给出明确步骤，等我完成后继续。

请遵守：
- 密码、令牌和签名密钥保存在平台环境变量中，不打印到对话，也不提交到仓库。
- 创建或更新前核对账号/团队、项目和部署环境；修改已有项目或 DNS 前先展示脱敏后的改动范围。
- 主服务和上游保持独立，先拿到上游生产地址，再配置评论服务；保留已有配置以便回退。

步骤：
1. 阅读 AGENTS.md、docs/vercel.md、docs/upstream.md、docs/sources.md 和 docs/configuration.md。核对仓库的 vercel.json、api/package.json 以及两个 upstreams 子目录配置。
2. 先部署或验证上游。api-enhanced 使用 docs/upstream.md 链接的官方 Vercel 部署方式；QQ 项目导入本仓库，Root Directory 填 upstreams/qq；酷狗填 upstreams/kugou。Node.js 和安装命令按对应目录配置。等上游就绪，确认生产 URL 返回接口 JSON，评论服务可以访问。
3. 主服务导入本仓库，Root Directory 留空或填 .，Framework Preset 选 Other。按当前配置使用 Node.js 22、Install Command 为 npm ci、Build Command 为 npm run build、Output Directory 为 public，函数入口为 api/index.mjs；仓库配置有更新时以仓库为准。
4. 给主服务配置以下环境变量，至少覆盖 Production；我要求预览查询时也配置 Preview：
   WYY_API_BASE_URL=<实际 api-enhanced 生产根地址>
   QQ_API_BASE_URL=<实际 QQ 上游生产根地址>
   KUGOU_API_BASE_URL=<实际酷狗上游生产根地址>
   REVIEW_API_SOURCE_ORDER=netease,qq,kugou
   REVIEW_API_MIN_COMMENTS=100
   REVIEW_API_PREFETCH=true
   REVIEW_API_MAP_EMOJI=true
   用已验证的根地址替换占位符，保留必要路径前缀；不要填主服务自己的 URL 或接口路径。鉴权使用 API_USERNAME / API_PASSWORD，可选 CURSOR_SECRET 使用稳定的非空值。变量变更后重新部署相应项目。
5. 等主服务部署为 Ready，核对部署提交和目标环境。用我给的曲目请求 https://主服务地址/comments，参数为 title、artist、duration 和可选 album；开启鉴权时按 docs/api.md 携带令牌。确认有实际评论及 source，有 nextCursor 时验证第二页来源不变。遇到保护页面、HTML、空列表或超时，分别检查主服务和上游日志，并说明实际验证到哪一步。
6. 需要域名时，在主服务项目添加指定域名，按该项目面板给出的 DNS 记录配置；等待验证和 HTTPS 就绪后复测。DNS 托管在 Cloudflare 时按 docs/domains.md 使用适合 Vercel 的接入方式，保留其他记录。
最后汇报四个服务的项目与地址、Production/Preview 变量对应关系、实际查询和分页结果、各项目更新与回退方法，以及哪些没能完成。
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

日志默认使用 `info`；需要候选评分和上游耗时时设置 `REVIEW_API_LOG_LEVEL=debug`。新版 Docker 模板将主服务文件日志保存到独立卷，默认保留 7 天，可通过 `REVIEW_API_LOG_RETENTION_DAYS` 调整。查看、导出及云端差异见 [日志与保留](docs/logging.md)。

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
| 域名与排错     | [域名和访问优化](docs/domains.md) · [排错指南](docs/troubleshooting.md) · [日志与保留](docs/logging.md)                                                                                       |
| 开发与模块使用 | [Node.js / npm 模块](docs/node.md) · [全部文档及示例](docs/README.md)                                                                                         |

代码使用 [MIT License](LICENSE)，第三方组件说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
