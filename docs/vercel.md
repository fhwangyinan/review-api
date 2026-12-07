# Vercel 部署

[文档导航](README.md) · [上游 API](upstream.md) · [接口](api.md) · [排错](troubleshooting.md)

本项目可以作为 **Vercel Node.js Function** 部署。函数复用现有匹配、鉴权、分页和表情处理，通过独立的上游 API 获取数据。

```text
客户端 → 评论服务（Vercel 项目）→ 上游 API（独立部署）
```

如果上游也使用 Vercel，应创建两个不同项目，分别导入两个仓库。`WYY_API_BASE_URL` 填上游项目地址，客户端使用评论项目地址。

## 1. 准备可访问的上游

先部署配套上游，获取根地址，例如 `https://api.example.com`。可参考维护者的文档：

- [上游 Vercel 部署说明](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#vercel-一键部署)
- [上游 Docker 部署说明](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#docker-部署说明)
- [上游在线文档](https://neteasecloudmusicapienhanced.js.org/)

上游必须从 Vercel 网络可达。Docker 内部的 `http://api-enhanced:3000`、NAS 局域网地址和 `localhost` 不能直接填写；需要提供可访问的入口，或另行部署。测试方式见 [上游验证](upstream.md#验证上游)。

## 2. Fork 并导入项目

1. Fork **本项目**，保留仓库根目录的 `vercel.json`、`api/`、`src/` 和 `public/`。
2. 登录 Vercel，选择 **Add New → Project**，导入自己的 fork。
3. 项目名可自定义，例如 `music-review-api`。
4. **Framework Preset** 选择 **Other**，**Root Directory** 使用仓库根目录，不要选择 `api`、`src` 或 `dist`。
5. 仓库配置会指定安装、构建、输出目录和函数路由，通常无需手动覆盖：

| 设置             | 仓库指定值                             |
| ---------------- | -------------------------------------- |
| Install Command  | `npm ci`                               |
| Build Command    | `npm run build`                        |
| Output Directory | `public`                               |
| 函数入口         | `api/index.mjs`                        |
| 函数运行时       | Node.js 22，由 `api/package.json` 固定 |

`public` 是空的静态输出目录，不是网页项目；请求会交给函数处理。TypeScript 在构建阶段编译为 JavaScript，平台负责启动函数，不需要运行 `npm start`、Docker 或手动绑定端口。配置格式见 [Vercel 官方文档](https://vercel.com/docs/project-configuration/vercel-json)。

## 3. 添加环境变量

首次部署前在导入页面填写变量，或进入项目的 **Settings → Environment Variables** 配置：

| 名称                           | 是否必填 | 说明                                                   |
| ------------------------------ | -------- | ------------------------------------------------------ |
| `WYY_API_BASE_URL`             | **是**   | 第一步得到的上游根地址，例如 `https://api.example.com` |
| `API_USERNAME`、`API_PASSWORD` | 否       | 访问令牌输入，默认都为空                               |
| `REVIEW_API_MAP_EMOJI`         | 否       | 默认开启；`false` 关闭表情映射                         |
| `REVIEW_API_REQUEST_TIMEOUT_MS` | 否 | 单次上游请求上限，默认 `5000` 毫秒 |
| `REVIEW_API_SOURCE_TIMEOUT_MS` | 否 | 单个来源累计预算，默认 `12000` 毫秒 |
| `REVIEW_API_TOTAL_TIMEOUT_MS` | 否 | 完整查询累计预算，默认 `30000` 毫秒 |
| `CURSOR_SECRET`                | 否       | 非空、稳定的分页签名密钥，多实例使用相同值             |
| `SONG_ALIASES_JSON`            | 否       | 自定义曲目别名 JSON 文本                               |

选择需要使用的环境，至少覆盖 **Production**；预览部署需要查询时，也为 **Preview** 设置对应变量。修改变量后重新部署，新值才会进入新的部署。环境管理方式见 [Vercel 文档](https://vercel.com/docs/environment-variables)。

填写运行时变量名 `API_USERNAME` / `API_PASSWORD`，不要使用 Docker Compose 的 `REVIEW_API_USERNAME` / `REVIEW_API_PASSWORD`。不需要设置 `PORT`，也不读取 `config.conf` 或 `SONG_ALIASES_FILE`；别名使用 `SONG_ALIASES_JSON`。完整格式见 [配置参考](configuration.md)。

上游地址不要填评论项目自己的域名，也不要添加 `/comments` 或 `/search`。缺少上游、地址无效或别名 JSON 无效时，函数会返回 HTTP `500` 配置错误。

## 4. 部署并验证

点击 **Deploy**，等待构建完成。获得项目域名后，测试入口：

```bash
curl -i 'https://your-review-api.vercel.app/comments'
```

替换为自己的域名。配置有效时，未开启鉴权返回 `400` / `title is required`；开启鉴权且缺少令牌时返回 `403`。这说明评论入口已启动，再查询真实歌曲验证上游：

```bash
curl -G 'https://your-review-api.vercel.app/comments' \
  --data-urlencode 'title=歌曲名称' \
  --data-urlencode 'artist=艺人名称' \
  --data-urlencode 'duration=241'
```

`duration` 使用秒数。开启鉴权时按 [鉴权说明](api.md#鉴权) 携带令牌；计算使用 `WYY_API_BASE_URL` 的实际上游地址，不使用评论项目域名。

客户端使用完整的 `https://你的域名/comments`。旧版客户端继续使用根路径 `/` 和旧参数。无需手动添加 `/api/index`，仓库路由会将公开路径交给同一个函数，保留查询参数；未知路径返回 `404`。

## 5. 绑定自己的域名

建议为评论项目使用独立子域名，例如 `review.example.com`，上游可使用另一个域名 `api.example.com`。先确认默认域名上的服务正常，再添加自己的域名。

1. 在 **评论项目 → Settings → Domains** 添加 `review.example.com`，绑定生产环境。
2. 在当前 DNS 服务商添加 Vercel 面板显示的记录。子域名通常是 CNAME，根域名通常是 A 记录；记录值以该项目面板为准，不照抄网上的通用 IP 或 CNAME。
3. 如果面板要求验证所有权，按提示添加 TXT 记录；只改对应主机名的记录即可，不必为使用 Vercel 迁移整套 DNS。
4. 等待域名配置有效和 HTTPS 证书就绪，再访问 `https://review.example.com/comments`。
5. 验证查询后，将客户端接口改成 `https://review.example.com/comments`。证书验证、记录和状态说明见 [Vercel 自定义域名文档](https://vercel.com/docs/domains/working-with-domains/add-a-domain)。

填写子域名记录时，主机名通常为 `review`，记录值是面板提供的目标主机，不包含 `https://` 或接口路径。若只变更评论服务域名，上游地址不变，访问令牌不需要重算；若上游也更换域名，则按 [上游域名说明](domains.md#评论域名与上游域名) 更新配置。

### DNS 托管在 Cloudflare 时

指向 Vercel 的记录先使用 **DNS only（灰云）**，让请求直接进入 Vercel。灰云只使用 Cloudflare DNS，不经过 Cloudflare HTTP 代理；它与 Workers Custom Domain 的配置不同，见 [两种域名配置的区别](domains.md#先区分两种域名接入)。

Vercel 不推荐在其部署前叠加其他反向代理，原因和要求见 [官方说明](https://vercel.com/kb/guide/can-i-use-a-proxy-on-top-of-my-vercel-deployment)。因此本教程不将“开启橙云”作为默认加速步骤；先建立可用的直接访问基线，再按实际需要评估额外代理。

### 选择函数地域

绑定域名不会自动改变函数的执行地域。可以在 **Settings → Functions → Function Regions** 选择地域，或在自己的 `vercel.json` 中合并以下字段：

```json
{
  "regions": ["hkg1"]
}
```

这只是单地域示例，不要覆盖已有构建、函数和 rewrites 配置。香港 `hkg1`、新加坡 `sin1`、东京 `hnd1` 可作为亚洲部署的测试候选；应结合上游所在位置与实际网络选择，而不是只看地理距离。[地域列表](https://vercel.com/docs/regions)

当前 Hobby 方案只支持一个函数地域，不要照抄多地域数组。修改后重新部署，并在部署详情确认实际地域。若上游也部署在 Vercel，两个项目的地域需一起评估：评论函数靠近用户，但与上游相距很远时，完整查询反而可能更慢。限制与配置以 [Vercel 地域文档](https://vercel.com/docs/functions/configuring-functions/region) 为准。

仓库不预设某个地区；国内访问效果请按 [域名与访问优化](domains.md) 分别测量入口和完整查询，自定义域名不是大陆加速保证。

## 更新与运行行为

同步 fork 并更新生产分支后，Vercel 的 Git 集成会创建新部署。变量变更后使用 **Redeploy** 重新部署；上游项目独立维护。域名与地域设置见 [自定义域名](#5-绑定自己的域名)。

函数的内存缓存用于加速，冷启动或扩容后会重新查询上游。游标包含签名和选中的歌曲来源，同一上游与签名配置下可跨实例翻页。更换上游、鉴权或签名密钥后，重新获取第一页。

默认在实例内短期缓存搜索和评论，热评为 60 秒、最新评论为 15 秒，无需额外服务或配置。缓存可随实例回收丢失；不同实例仍会分别访问上游，不是整个 Vercel 项目的全局限速。与上游缓存的配合及有效期见 [缓存说明](configuration.md#缓存与请求预算)。

评论响应设置 `Cache-Control: no-store`，不要求共享存储或数据库。Vercel 函数上限配置为 60 秒，应用默认使用单次请求 5 秒、单个来源 12 秒、整个查询 30 秒的预算；可通过三个环境变量调整，见 [三层超时](configuration.md#三层超时)。提高平台时限不会自动改变应用预算。实际额度、流量和执行限制以 [Vercel Functions Limits](https://vercel.com/docs/functions/limitations) 为准。

## 常见问题

| 表现                            | 检查                                                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 返回 Vercel 登录页或保护页面    | 检查评论项目或上游的 Deployment Protection，确认客户端能访问所用部署；见 [官方说明](https://vercel.com/docs/deployment-protection) |
| `WYY_API_BASE_URL is required`  | 在对应部署环境添加上游地址并重新部署                                                                                               |
| `Invalid service configuration` | 检查上游是否为 HTTP(S) 根地址、别名 JSON 是否有效                                                                                  |
| 平台 `404` 而非接口响应         | 确认导入的是本项目、根目录正确、Other 预设以及 `vercel.json` 没有被覆盖                                                            |
| 找不到 `dist/vercel.js`         | 检查 Build Command 是否运行 `npm run build`，以及构建日志是否成功                                                                  |
| 没有评论或出现 `502` / `504`    | 分别检查评论项目与上游项目日志、网络和上游冷启动；见 [排错指南](troubleshooting.md)                                                |
| 变量改了仍是旧行为              | 核对 Production / Preview 环境，并重新部署对应版本                                                                                 |

本项目提供部署配置并使用官方构建器与本地运行时验证；自己的在线项目仍需按以上步骤部署后验证网络与平台设置。

## 可选多来源部署

默认保持单来源。QQ 与酷狗各部署为独立服务，再在评论服务中配置地址及查询顺序；完整步骤、支持的接口与限制见 [多来源与独立上游部署](sources.md)。Vercel 的 Root Directory 分别选择 `upstreams/qq` 与 `upstreams/kugou`，评论服务继续使用仓库根目录。

多来源评论数量阈值默认开启，值为 `100`。在项目 Environment Variables 中设置 `REVIEW_API_MIN_COMMENTS` 可调整，设 `0` 关闭；修改后重新部署。完整选源、计数口径和额外请求说明见 [评论数量阈值](sources.md#评论数量阈值)。

日志可配置 `REVIEW_API_LOG_LEVEL`、`REVIEW_API_LOG_FORMAT` 和 `REVIEW_API_LOG_QUERY`，推荐结构化 JSON；通过响应头 `X-Request-ID` 关联事件。文件滚动变量只适用于 Node.js/Docker，云端保留由平台管理，详见 [日志与保留](logging.md)。
