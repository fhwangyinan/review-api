# Cloudflare Workers 部署

[文档导航](README.md) · [上游 API](upstream.md) · [接口](api.md) · [排错](troubleshooting.md)

将评论服务部署到 Worker，通过独立上游获取数据。需要准备 **两个独立部署**：可访问的上游 API，以及本项目的评论 Worker。

```text
客户端 → 评论 Worker → 上游 API
```

## 1. 准备上游 API

先按上游自己的文档部署并获取根地址，例如 `https://api.example.com`：

| 方式                       | 上游维护者的文档                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------- |
| Docker / 自有服务器        | [上游 Docker 部署说明](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#docker-部署说明) |
| 托管平台                   | [上游 Vercel 部署说明](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#vercel-一键部署) |
| 接口、登录、会话与环境配置 | [上游在线文档](https://neteasecloudmusicapienhanced.js.org/)                                         |
| 完整源码与部署入口         | [上游项目](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced)                             |

这些链接用于部署上游，不是本项目的 Worker 部署命令。上游兼容性、地址填写及测试方式见 [上游指南](upstream.md)。

上游必须可以从 Cloudflare 网络访问。`localhost`、NAS 局域网 IP、Docker 内部服务名及文件分享链接都不能直接填写。默认双服务 Compose 也没有暴露上游端口；复用它之前需要为上游提供 Worker 能访问的入口。

## 2. Fork 并连接 Git 仓库

1. 在 GitHub Fork 本仓库。
2. 在 Cloudflare **Workers & Pages** 中创建应用，选择导入 Git 仓库，授权访问自己的 fork。
3. 选择 Workers 部署流程，生产分支使用 `main`。本项目不是静态站点，没有输出目录。
4. Worker 名称设为 `music-review-api`，与 [wrangler.jsonc](../wrangler.jsonc) 的 `name` 一致；更名时同时修改两处。
5. 设置构建与部署：

| 设置                      | 值                        |
| ------------------------- | ------------------------- |
| 根目录 / Root directory   | 留空或 `.`                |
| 构建命令 / Build command  | `npm ci && npm run check` |
| 部署命令 / Deploy command | `npm run deploy`          |
| 构建变量 `NODE_VERSION`   | `22`                      |

开始部署，成功后复制 Cloudflare 提供的 Worker 地址。Git 集成会处理部署授权，不需要在仓库提交账户令牌。设置方式见 [Cloudflare GitHub 集成](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/) 和 [构建说明](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)。

## 3. 填写运行时变量

在 Worker 的 **Settings → Variables and Secrets** 配置并保存/部署：

| 名称                           | 是否必填 | 用途                                                   |
| ------------------------------ | -------- | ------------------------------------------------------ |
| `WYY_API_BASE_URL`             | **是**   | 第一步获得的上游根地址，例如 `https://api.example.com` |
| `API_USERNAME`、`API_PASSWORD` | 否       | 访问令牌输入，密码使用 Secret                          |
| `REVIEW_API_MAP_EMOJI`         | 否       | 默认开启；`false` 关闭文字表情映射                     |
| `CURSOR_SECRET`                | 否       | 非空、稳定的分页签名密钥，使用 Secret                  |
| `SONG_ALIASES_JSON`            | 否       | 自定义歌曲别名 JSON                                    |

`WYY_API_BASE_URL` 是**运行时变量**，不能只设置在 Build variables 中。缺失或留空会返回 HTTP `500` 与缺少上游的提示。地址不要加评论接口的 `/comments` 路径。

Worker 不读取 `config.conf`、`SONG_ALIASES_FILE` 或生产环境中的本地 `.env`。`wrangler.jsonc` 使用 `keep_vars: true`，未在文件中声明的控制台变量可在后续部署时保留。完整变量见 [配置参考](configuration.md)，Secret 操作见 [Cloudflare 文档](https://developers.cloudflare.com/workers/configuration/secrets/)。

## 4. 验证并接入客户端

替换为自己的 Worker 域名：

```bash
curl -i 'https://music-review-api.example.workers.dev/comments'
```

上游配置有效、未开启鉴权时应返回 `400` / `title is required`；开启鉴权且无令牌时返回 `403`。这只是入口检查，随后按 [实际查询示例](api.md#请求第一页) 测试真实歌曲，并将域名替换为 Worker 地址。

客户端使用 `https://你的Worker地址/comments`。令牌计算使用 `WYY_API_BASE_URL` 的实际上游地址，不使用 Worker 域名，见 [鉴权](api.md#鉴权)。旧客户端使用根路径和旧参数。需要自己的域名时，按 [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) 配置。

## 更新

在 GitHub fork 页面选择 **Sync fork → Update branch**，Cloudflare 监听的生产分支会重新构建。若自定义过 Worker 名称，同步时保留自己的名称。修改运行时变量后需保存/部署。

Worker 更新不依赖 Docker 镜像发布；上游单独维护。出现问题时分别查看 Worker 构建日志、运行日志和上游日志。

## 本地开发或命令行部署

需要 Node.js 22 或更新版本。在仓库根目录执行：

```bash
npm ci
cp examples/worker.dev.vars.example .dev.vars
```

先编辑 `.dev.vars` 的 `WYY_API_BASE_URL`，再执行：

```bash
npm run dev
```

访问终端显示的本地地址，通常为 `http://localhost:8787/comments`。本地开发可使用本机上游地址，生产要改成 Cloudflare 可访问的地址。`.dev.vars` 已被 Git 忽略，不会同步为生产变量。

从本机部署到自己的账户：

```bash
npx wrangler login
npm run deploy
```

CLI 添加 Secret 可使用 `npx wrangler secret put API_PASSWORD`，其他字段同理。模块嵌入方式见 [Node.js 与模块教程](node.md#嵌入自己的-worker)。

## 运行限制

本项目不依赖 KV、D1、R2 或 Durable Objects。内存缓存用于加速，实例回收后会重新查上游；签名配置相同时，分页可跨实例校验。

Workers 计划存在 CPU、子请求和请求量限制，复杂冷缓存查询不保证总能落在免费额度内。部署后查看 Metrics、CPU time 与运行日志；具体额度见 [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)。上游平台也可能存在网络、冷启动和请求限制，按对应平台文档配置，错误排查见 [排错指南](troubleshooting.md)。
