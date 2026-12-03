# Cloudflare Workers 部署

[返回 README](../README.md) · [接口](api.md) · [配置](configuration.md) · [排错](troubleshooting.md)

Worker 负责评论匹配和对外接口，通过 `WYY_API_BASE_URL` 请求独立的 api-enhanced。先准备一个可以从 Cloudflare 网络访问的 api-enhanced 服务，再部署本项目。Worker 不能代替 api-enhanced；上游部署方法见 [Docker 教程](docker.md) 和 [api-enhanced 文档](https://github.com/neteasecloudmusicapienhanced/api-enhanced)。

```text
客户端 → Worker → api-enhanced → 网易云
```

## Fork 后自动部署

1. 在 GitHub Fork 本仓库。
2. 登录 Cloudflare，进入 **Workers & Pages**，创建应用，选择导入 Git 仓库（Import a repository）。授权 GitHub 集成访问自己的 fork，并选中该仓库。
3. 选择 **Workers** 部署流程，生产分支使用 `main`。本项目是 HTTP Worker，不是 Pages 静态站点，没有静态输出目录。
4. Worker 名称填写 `music-review-api`，与仓库 [wrangler.jsonc](../wrangler.jsonc) 的 `name` 一致。需要其他名字时，同时修改两处。
5. 填写构建设置：

| 设置                      | 值                        |
| ------------------------- | ------------------------- |
| 根目录 / Root directory   | 留空或 `.`                |
| 构建命令 / Build command  | `npm ci && npm run check` |
| 部署命令 / Deploy command | `npm run deploy`          |
| 构建变量 `NODE_VERSION`   | `22`                      |

6. 开始部署。Git 集成负责部署授权，无需把 Cloudflare API Token 提交到仓库。成功后复制控制台提供的 `workers.dev` 地址，并继续设置下面必填的上游变量。

界面名称可能因控制台语言变化，以 [GitHub 集成](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/) 和 [构建配置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) 官方说明为准。

## 运行时配置

进入 Worker 的 **Settings → Variables and Secrets**，先添加必填的上游地址，再按需添加其他变量并保存/部署。这些是运行时配置，不能只放在构建环境的 Build variables 中。

| 配置                           | 建议                                                 |
| ------------------------------ | ---------------------------------------------------- |
| `WYY_API_BASE_URL`             | **必填**，如 `https://your-api-enhanced.example.com` |
| `API_USERNAME`、`API_PASSWORD` | 分享给朋友时可使用访问令牌；密码设为 Secret          |
| `CURSOR_SECRET`                | 可选 Secret，使用非空随机字符串并保持稳定            |
| `REVIEW_API_MAP_EMOJI`         | `false` 关闭映射，默认开启                           |
| `SONG_ALIASES_JSON`            | JSON 文本形式的自定义别名                            |

未设置或留空的 `WYY_API_BASE_URL` 会得到 HTTP `500` 配置错误，不会自动访问网易云。Cookie 与登录由 api-enhanced 管理。

格式、默认值和优先级见 [完整配置表](configuration.md)。Worker 不读取 `config.conf`、`SONG_ALIASES_FILE` 或生产环境中的本地 `.env`。

`wrangler.jsonc` 使用 `keep_vars: true`，未在配置文件中声明的控制台变量可在后续部署时保留。不要在 fork 中提交密码或分页密钥。Secret 的管理方式见 [官方说明](https://developers.cloudflare.com/workers/configuration/secrets/)。

## 验证与接入

```bash
curl -i 'https://music-review-api.example.workers.dev/comments'
```

把示例域名替换成自己的地址。先完成上游变量配置，未开启鉴权时应得到 `400` 和 `title is required`；开启后应得到 `403` 和 `missing token`。这两种结果都说明 Worker 入口可以访问。

再使用 [README 请求示例](../README.md#发送请求)，添加真实歌名、艺人和秒数。开启鉴权时按 [接口文档](api.md#鉴权) 携带令牌。计算令牌使用实际配置的 api-enhanced 地址作为上游标识，不使用 Worker 域名。

客户端应将完整的 `/comments` 地址作为接口端点。若客户端只支持旧接口，则使用域名根路径 `/` 及旧参数。自定义域名可在 Worker 的域名/路由设置中添加，见 [Cloudflare Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。

## 更新代码

在 GitHub fork 页面选择 **Sync fork → Update branch**。连接生产分支的 Cloudflare 会重新构建部署。若 fork 修改了 `wrangler.jsonc` 名称，合并上游更新时保留自己的名称。

Docker 镜像发布流程不参与 Worker 部署，也不需要手动运行容器发布工作流。生产变量修改与 Git 源码更新是两件事，排错时分别检查构建日志和 Worker 运行日志。

## 本地开发或命令行部署

安装 Node.js 22 或更新版本，在仓库根目录执行：

```bash
npm ci
cp examples/worker.dev.vars.example .dev.vars
npm run dev
```

先编辑 `.dev.vars` 的 `WYY_API_BASE_URL`，本地开发可用 `http://127.0.0.1:3000`，生产必须是 Cloudflare 可访问的地址。再访问终端显示的本地地址（通常是 `http://localhost:8787/comments`）。`.dev.vars` 已被 Git 忽略，只供本地开发使用。不要将它视为生产变量的同步机制。

从本机直接部署：

```bash
npx wrangler login
npm run deploy
```

首次使用 CLI 时选择自己的账户；需要更名时先修改 `wrangler.jsonc`。通过 CLI 添加 Secret 可以执行 `npx wrangler secret put API_PASSWORD`；其他 Secret 同理。

## 免费计划与运行限制

本项目不依赖 KV、D1、R2 或 Durable Objects。匹配缓存只在实例内存中，实例回收会重新查找；分页游标可跨实例校验，同一配置的实例不需要共享内存。

Workers 计划存在 CPU、子请求、每日请求等限制，复杂的冷缓存匹配不保证总能落在免费额度内。等待上游响应与 CPU 执行是不同指标，应在 Metrics 查看 CPU time、请求量和资源超限错误；上游延迟或风控也可能导致超时。额度以 [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) 为准。

外部上游需要从 Cloudflare 网络访问，不能填写只在家中可达的 `192.168.x.x`、Docker 服务名或 `localhost` 地址。`workers.dev` 在不同地区的网络可达性也可能不同，可先测试域名本身，再检查上游请求。
