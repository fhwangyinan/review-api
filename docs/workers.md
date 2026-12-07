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
| `REVIEW_API_REQUEST_TIMEOUT_MS` | 否 | 单次上游请求上限，默认 `5000` 毫秒 |
| `REVIEW_API_SOURCE_TIMEOUT_MS` | 否 | 单个来源累计预算，默认 `12000` 毫秒 |
| `REVIEW_API_TOTAL_TIMEOUT_MS` | 否 | 完整查询累计预算，默认 `30000` 毫秒 |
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

客户端使用 `https://你的Worker地址/comments`。令牌计算使用 `WYY_API_BASE_URL` 的实际上游地址，不使用 Worker 域名，见 [鉴权](api.md#鉴权)。旧客户端使用根路径和旧参数。自定义域名的详细步骤见下文。

## 5. 绑定自己的域名

准备一个自己控制的域名，先按 [Cloudflare 站点接入说明](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/) 将其接入并确认区域为 **Active**。常规 Free / Pro 接入使用 Cloudflare 托管 DNS，切换名称服务器前应核对已有网站、邮件等记录。

为评论服务选择一个未占用的子域名，例如 `review.example.com`：

1. 打开 **Workers & Pages → 当前 Worker → Settings → Domains & Routes**。
2. 选择 **Add → Custom Domain**，填写 `review.example.com`，不加 `https://` 或路径。
3. 确认绑定，Cloudflare 会管理对应 DNS 记录并申请证书；等待状态就绪后再测试 HTTPS。
4. 访问 `https://review.example.com/comments`，确认与原 Worker 入口返回一致，再改客户端地址。

目标主机名不能已有冲突的 CNAME。优先使用新的子域名；需要迁移已有主机名时，先明确原记录用途，再调整对应记录。完整约束与步骤见 [Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。

不要用手工 CNAME 指向 `*.workers.dev` 代替 Custom Domain 绑定。这里由 Worker 接管该主机名，不能照搬 Vercel 的灰云直连方案；见 [域名接入区别](domains.md#先区分两种域名接入)。

### 通过 Git 维护域名

如果希望路由也保存在自己的 fork 中，可将以下字段合并到 `wrangler.jsonc`，保留原有入口、名称和其他设置，再重新部署：

```json
{
  "routes": [
    {
      "pattern": "review.example.com",
      "custom_domain": true
    }
  ]
}
```

将示例换成自己的域名，Custom Domain 的 `pattern` 是主机名，不加 `/*`。绑定后，客户端仍使用完整的 `/comments` 路径。改变评论服务域名不要求修改 `WYY_API_BASE_URL`；上游配置继续指向独立上游。

### 国内访问与执行位置

自定义域名提供独立的访问入口，是否改善国内可达性和速度，需要在实际运营商网络测量。普通 Workers 域名绑定不会自动启用大陆节点；[Cloudflare China Network](https://developers.cloudflare.com/china-network/) 是单独的 Enterprise 订阅产品。

Worker 的执行位置由平台调度，DNS 接入与执行位置不是同一配置。对频繁请求上游的服务，可按 [Workers Placement](https://developers.cloudflare.com/workers/configuration/placement/) 评估是否调整执行位置，并比较完整查询耗时；本仓库不默认开启额外放置策略。

入口与上游的分段测量、证书和域名排错见 [域名与访问优化](domains.md)。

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

短期缓存搜索和评论无需配置额外服务，重启或实例回收后可以丢失。缓存不能限制所有实例的总请求量，具体有效期与上游缓存配合见 [缓存说明](configuration.md#缓存与请求预算)。

Workers 计划存在 CPU、子请求和请求量限制，复杂冷缓存查询不保证总能落在免费额度内。部署后查看 Metrics、CPU time 与运行日志；具体额度见 [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)。上游平台也可能存在网络、冷启动和请求限制，按对应平台文档配置，错误排查见 [排错指南](troubleshooting.md)。

## 可选多来源部署

默认保持单来源。QQ 与酷狗各部署为独立服务，再在评论服务中配置地址及查询顺序；完整步骤、支持的接口与限制见 [多来源与独立上游部署](sources.md)。Vercel 的 Root Directory 分别选择 `upstreams/qq` 与 `upstreams/kugou`，评论服务继续使用仓库根目录。

多来源评论数量阈值默认开启，值为 `100`。在 Worker 变量中设置 `REVIEW_API_MIN_COMMENTS` 可调整，设 `0` 关闭；修改后保存并重新部署。完整规则见 [评论数量阈值](sources.md#评论数量阈值)。

日志可配置 `REVIEW_API_LOG_LEVEL`、`REVIEW_API_LOG_FORMAT` 和 `REVIEW_API_LOG_QUERY`，推荐结构化 JSON；通过响应头 `X-Request-ID` 关联事件。文件滚动变量只适用于 Node.js/Docker，云端保留由平台管理，详见 [日志与保留](logging.md)。
