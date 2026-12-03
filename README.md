# 歌曲评论接口

跨语言歌曲评论匹配服务，支持 Cloudflare Workers 和 Node.js。默认直接请求网易云，不需要 NAS、Docker、数据库或单独部署 api-enhanced；也可以连接已有 api-enhanced 服务。

使用 TypeScript 实现，支持歌曲与艺人别名、繁简字、假名/韩文罗马字、时长评分、版本与录音分组、评论来源选择、空评论/服务错误回退、分页游标、鉴权和表情映射。另修复了同名但专辑 ID 不同的发行因曲序不同被误判为冲突的问题。

## Fork 后部署到 Cloudflare Workers

### 1. Fork 仓库

在 GitHub 点击仓库右上角 **Fork**。以下操作使用你自己的 fork，不需要发布 npm 包，也不需要准备服务器。

### 2. 连接 Cloudflare

1. 登录 Cloudflare 控制台，进入 **Workers & Pages**，创建应用并选择从 GitHub 导入仓库（Import a repository）。
2. 授权 Cloudflare 访问你的 fork，选中仓库，生产分支选 `main`。
3. Worker 名称使用 `music-review-api`。如果需要换名字，同时修改 fork 中 `wrangler.jsonc` 的 `name`，让两处一致。
4. 展开构建设置，填写：

| 设置 | 值 |
| --- | --- |
| 根目录 / Root directory | 留空或填 `.`（仓库根目录） |
| 构建命令 / Build command | `npm ci && npm run check` |
| 部署命令 / Deploy command | `npm run deploy` |
| 构建环境变量 `NODE_VERSION` | `22` |

5. 点击部署，等待构建成功。Cloudflare 会提供 `https://music-review-api.<你的子域>.workers.dev` 地址。

选 **Workers** 的 Git 仓库部署流程；本项目没有静态网站输出目录。部署命令会用 Wrangler 打包 TypeScript。Cloudflare 的 Git 集成会处理构建与部署授权，无需把 Cloudflare API Token 提交到 GitHub。

[Cloudflare GitHub 集成](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/) · [构建设置官方说明](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

### 3. 测试服务

将下面的域名换成你的 Workers 地址：

```bash
curl -G 'https://music-review-api.example.workers.dev/comments' \
  --data-urlencode 'title=Sunset' \
  --data-urlencode 'artist=The Midnight' \
  --data-urlencode 'album=Sunset' \
  --data-urlencode 'duration=326'
```

正常响应包含 `comments`、`total`、`hasMore`，有下一页时还会返回 `nextCursor`。播放器使用相同的 `/comments` 地址。

直接打开 `/comments` 而没有传歌名，会得到 HTTP `400` 和 `title is required`，说明服务已启动。根路径 `/` 用于兼容旧版查询参数。

### 4. 可选配置

在 Worker 的 **Settings → Variables and Secrets** 添加运行时配置，然后保存/部署。不要填到只影响构建过程的 Build variables。

| 名称 | 默认 / 用途 |
| --- | --- |
| `REVIEW_API_MAP_EMOJI` | 默认开启。设为 `false`、`0`、`off` 或 `no` 保留 `[大笑]` 等原文字标签。 |
| `API_USERNAME`、`API_PASSWORD` | 默认不启用鉴权。设置后使用下文的令牌访问；密码使用 Secret。 |
| `CURSOR_SECRET` | 可选 Secret。设置后用于签名分页游标；保持稳定即可跨实例/部署继续翻页。修改后需要重新获取第一页。 |
| `NETEASE_COOKIE` | 可选 Secret。上游需要登录或游客会话时使用。默认公开搜索与评论不要求填写。 |
| `SONG_ALIASES_JSON` | 可选歌曲别名 JSON，格式见下文。Workers 不读取本地别名文件。 |
| `WYY_API_BASE_URL` | 默认留空，直接连接网易云。填写 HTTP(S) 地址时改走已有 api-enhanced 服务。 |

`wrangler.jsonc` 已启用 `keep_vars`，没有写入配置文件的控制台运行时变量会在后续代码部署时保留。不要提交密码或 Cookie 到仓库。

### 5. 更新

在 GitHub fork 页面点击 **Sync fork → Update branch**。连接了生产分支的 Cloudflare 会自动重新构建部署。Docker 镜像发布流程不参与 Worker 部署，不需要手动运行。

## 请求接口

### `GET /comments`

| 参数 | 说明 |
| --- | --- |
| `title` | 必填，歌曲名称。 |
| `artist` | 可选，艺人署名；建议填写。 |
| `album` | 可选，专辑名称。 |
| `duration` | 可选，秒数，支持小数；建议填写以区分长短版。 |
| `sort` | `hot` 或 `latest`，默认 `hot`。 |
| `page` | 从 `1` 开始，默认 `1`。 |
| `limit` | `1–100`，默认 `20`。 |
| `cursor` | 翻页时传上页 `nextCursor`；`latest` 从第二页起必须传。 |

翻页时保留相同的歌名、艺人、专辑、时长、排序和每页条数。游标固定歌曲来源，因此不依赖同一个 Worker 实例或内存缓存。

无可信匹配返回 HTTP `200` 和空评论；上游失败返回 `502`，查找和评论回退共享六秒时限，超过时限返回 `504`。第一页热评单独出现在 `hotComments`。表情映射同时处理评论和引用回复。

### 旧版 `GET /`

接受 `song_name`、`singer_name`、`album_name` 和可选 `token`；返回 `{code,msg,body}`。保留旧版歌曲选择方式和字段格式，新增接入建议使用 `/comments`。

## 鉴权

启用用户名/密码后，令牌为以下字符串拼接的 SHA-256 十六进制值：

```text
API_USERNAME + API_PASSWORD + 上游标识
```

直连模式的上游标识固定为 `netease:direct`。使用外部上游时，是实际配置的 `WYY_API_BASE_URL` 原值，与原有接口兼容。

可在本地计算（填写自己的配置）：

```bash
API_USERNAME=friend API_PASSWORD='your-password' node --input-type=module -e \
  "import {createHash} from 'node:crypto'; console.log(createHash('sha256').update(process.env.API_USERNAME+process.env.API_PASSWORD+'netease:direct').digest('hex'))"
```

`/comments` 使用 `Authorization: Bearer <令牌>` 请求头，也兼容 `token` 查询参数；旧版根路径使用 `token` 查询参数。

## 匹配方式

歌名、艺人、专辑共用名称规范化和别名字段读取，支持大小写、全半角、标点、繁简字，以及假名或韩文转写。上游主名称、译名和别名共同参与艺人识别，同名候选会结合歌曲、艺人 ID 和时长消歧。

歌名、艺人、时长、专辑的基础权重为 35、30、30、5。时长会考虑客户端按秒取整的误差。版本属性使用集中词表，现场、混音、重录、内容分级、地点及年份等信息继续参与区分。

候选会先归入可信录音组，再在同组内查询评论数量。不同专辑 ID 的发行可以放在不同曲序；同一发行内的曲序冲突仍参与检查。缺少可信结果时，会补查艺人或专辑目录；空评论或可重试错误只会回退到同一录音的其他条目。

## 本地歌曲别名

在 `SONG_ALIASES_JSON` 中填写以网易云歌曲 ID 为键的 JSON。配置会校验 ID 和名称列表：

```json
{
  "34478601": {
    "titles": ["自定义歌名"],
    "artists": ["西野加奈", "Kana Nishino"],
    "albums": ["自定义专辑名"]
  }
}
```

大小写、全半角、标点、繁简字等共用名称处理。假名和韩文转写作为辅助证据；汉字读音或任意译名仍需要上游或本地别名数据。艺人同名消歧不凭评论量决定身份；评论数量只在可信录音组内用于选择来源。

## Docker 部署

镜像提供 `linux/amd64` 和 `linux/arm64`，适用于 Linux 服务器、NAS 以及运行 Docker Desktop 的电脑。

### 使用已发布镜像

将仓库的 [compose.yaml](compose.yaml) 放在部署目录，执行：

```bash
docker compose up -d
```

Compose 保留原来的两个服务：`review-api` 和 `api-enhanced`。仅评论接口暴露 `8383` 端口，上游通过内部网络连接；已有的 `WYY_API_BASE_URL` 和鉴权令牌计算方式不变。

可在同目录的 `.env` 设置端口、鉴权及表情开关：

```dotenv
REVIEW_API_PORT=8383
REVIEW_API_USERNAME=
REVIEW_API_PASSWORD=
REVIEW_API_MAP_EMOJI=true
```

Compose 使用 `latest` 和 `pull_policy: always`。更新已发布镜像时执行：

```bash
docker compose pull
docker compose up -d
```

### 运行本地源码

本地修改发布到镜像前，可以自行构建。默认直连网易云：

```bash
docker build -t music-review-api:local .
docker run --rm -p 8383:8383 music-review-api:local
```

也可把本地镜像用于原来的 Compose 网络，继续连接 api-enhanced。`Dockerfile` 通过 `npm ci` 和 `npm run build` 构建，只在运行镜像安装生产依赖。源码、编译和运行均不需要其他语言工具链。

## 本地开发和 Node.js

需要 Node.js 22 或更新版本：

```bash
npm ci
npm run validate
npm run dev
```

`npm run dev` 启动本地 Workers 运行时；本地配置写在 `.dev.vars`，格式如 `REVIEW_API_MAP_EMOJI=false`。该文件已被 Git 忽略。

运行 Node.js HTTP 服务：

```bash
npm run build
PORT=8383 npm start
```

环境变量与 Workers 一致。Node.js 还支持工作目录的 `config.conf`（`[api]` 节）及 `SONG_ALIASES_FILE=/path/song-aliases.json`；环境变量优先。`config.conf` 不存在时不会自动创建。

npm 模块可以通过本地包安装使用，当前源码迁移不包含 npm 注册表发布：

```bash
npm pack
# 在另一个项目中 npm install /path/music-review-api-<版本号>.tgz
```

```ts
import { createReviewApi } from 'music-review-api';

const api = createReviewApi({ mapEmoji: true });
const response = await api.fetch(new Request(
  'https://example.test/comments?title=Sunset&artist=The%20Midnight&duration=326'
));
```

在自己的 Worker 项目里，也可用 `export { default } from 'music-review-api/worker'` 引入已经安装的本地包，Wrangler 入口指向你自己的文件。

模块提供 `createReviewApi`、`SongLookup`、`SongAliases`、`NeteaseTransport`、`ApiEnhancedTransport` 和表情映射函数，Node.js 与 Workers 共用匹配核心。

## 测试与兼容性

- `test/fixtures/v1.3.5.json` 保留原有版本的接口参考数据，逐项比较 HTTP 响应和最终评论歌曲 ID。所有检查均通过 npm 运行。
- 保留原有 85 项回归，并加入不同发行/同发行曲序冲突测试；覆盖鉴权、录音版本、艺人别名、异常回退和跨实例游标。
- 额外检查日文罗马字、全部 11172 个韩文音节及音变例子、繁简词组转换。
- 本地 workerd 测试覆盖真实 Worker 入口、eapi/weapi 加密、独立取数、外部 api-enhanced、鉴权及表情开关。
- `npm run validate` 检查类型、格式、测试、Node.js 构建、Worker 打包与运行时，以及 npm 打包清单。

新增匹配场景时，在 TypeScript 测试中添加上游模拟数据和预期歌曲 ID。参考数据用于保持兼容性；修改匹配规则时应保留原有保护用例，并添加对应的正反例。

Workers 免费版有 CPU、子请求和每日请求额度限制；等待上游网络响应不占 CPU 时间。可运行不代表所有冷缓存复杂查询都保证落在免费额度内，部署后应在 Metrics 查看 CPU time 和资源超限错误。本项目不依赖付费存储或 Durable Objects；内存缓存只提供加速，实例回收后会重新查询。[官方额度说明](https://developers.cloudflare.com/workers/platform/limits/)
