# 歌曲评论接口

根据歌名、艺人、专辑和时长查找网易云歌曲评论。支持 Cloudflare Workers、Docker 和 Node.js，统一通过独立的 api-enhanced 服务获取上游数据，不需要数据库。

```text
播放器 → 评论服务（匹配、评分、格式转换）→ api-enhanced → 网易云
```

本项目负责歌曲匹配、评论选源和对外接口；网易云请求协议、登录与 Cookie 由 api-enhanced 负责。部署前需要准备 api-enhanced，Docker Compose 可同时启动两个服务。

匹配核心使用 TypeScript，支持繁简字、大小写和全半角、上游译名/别名、日文假名与韩文转写、合作艺人、时长比较和录音版本区分。可信的同一录音优先选择评论更多的来源；支持热评、最新评论、分页、访问令牌和文字表情转 emoji。

## 使用导航

| 想做什么                      | 说明                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| Fork 后部署到 Cloudflare      | [Workers 部署教程](docs/workers.md)：Git 自动部署、运行时变量、本地开发、自定义域名 |
| 在服务器、电脑或 NAS 上部署   | [Docker 教程](docs/docker.md)：双服务、已有上游、端口、挂载、更新和镜像体积         |
| 使用 Node.js 或嵌入自己的程序 | [Node.js 与模块用法](docs/node.md)：源码运行、配置文件、npm 包、编程接口            |
| 接入播放器或开发自己的客户端  | [HTTP 接口文档](docs/api.md)：参数、响应、鉴权、分页、旧接口和错误码                |
| 配置表情、别名等              | [配置参考](docs/configuration.md)：全部变量、优先级、别名格式和匹配原理             |
| 请求失败、没有评论、无法翻页  | [排错指南](docs/troubleshooting.md)                                                 |

## 快速开始

### Cloudflare Workers

Fork 仓库，在 Cloudflare **Workers & Pages** 中选择导入 GitHub 仓库，生产分支选择 `main`。使用以下设置：

| 设置                    | 值                                                     |
| ----------------------- | ------------------------------------------------------ |
| Worker 名称             | `music-review-api`，与 `wrangler.jsonc` 的 `name` 一致 |
| 根目录                  | 留空或 `.`                                             |
| 构建命令                | `npm ci && npm run check`                              |
| 部署命令                | `npm run deploy`                                       |
| 构建变量 `NODE_VERSION` | `22`                                                   |

部署后在 Worker 的运行时变量中设置 `WYY_API_BASE_URL=https://你的-api-enhanced-地址`，再使用 Cloudflare 提供的 `https://music-review-api.<子域>.workers.dev/comments`。上游必须能从 Cloudflare 网络访问；不需要发布 npm 包。详细步骤见 [Workers 教程](docs/workers.md)。

### Docker：评论服务与 api-enhanced

将 [compose.yaml](compose.yaml) 保存到本地，执行：

```bash
docker compose up -d
```

同时启动评论服务和 api-enhanced，通过内部网络连接，只有评论接口对外暴露端口。接口地址为 `http://服务器地址:8383/comments`，支持 `linux/amd64` 和 `linux/arm64`。

已有 api-enhanced 时也可只部署评论容器，设置 `WYY_API_BASE_URL` 指向现有上游。环境变量示例见 [examples/compose.env.example](examples/compose.env.example)，操作细节见 [Docker 教程](docs/docker.md)。

### Node.js

先准备可用的 api-enhanced，再安装 Node.js 22 或更新版本，在仓库根目录执行：

```bash
npm ci
npm run build
npm start
```

默认监听 `0.0.0.0:8383`，上游默认为 `http://127.0.0.1:3000`；其他地址通过 `WYY_API_BASE_URL` 配置。有 `.env` 时可用 `node --env-file=.env dist/node.js` 启动；`npm start` 不会自动加载 `.env`。配置文件和模块调用见 [Node.js 教程](docs/node.md)。

## 发送请求

将域名或端口换成自己的地址，填入曲库里的歌曲信息：

```bash
curl -G 'http://localhost:8383/comments' \
  --data-urlencode 'title=歌曲名称' \
  --data-urlencode 'artist=艺人名称' \
  --data-urlencode 'album=专辑名称' \
  --data-urlencode 'duration=241' \
  --data-urlencode 'sort=hot' \
  --data-urlencode 'limit=20'
```

`title` 必填，其他歌曲信息可省略；建议至少提供艺人和时长。`duration` 单位为**秒**，支持小数，4 分 01 秒应传 `241`，不要传 `241000` 或 `4:01`。专辑不确定时可以省略。

新客户端使用 `GET /comments`，响应包含 `comments`、`hasMore` 和可选的 `total`、`hotComments`、`nextCursor`。旧客户端可使用根路径 `/` 的 `song_name`、`singer_name`、`album_name` 参数。两种接口的参数和响应不同，完整示例见 [HTTP 接口文档](docs/api.md)。

已配置上游且未开启鉴权时，打开 `/comments` 但没有传入参数会返回 HTTP `400` 和 `title is required`，可用于确认服务已启动。

## 常用配置

| 变量                           | 用途                                             |
| ------------------------------ | ------------------------------------------------ |
| `REVIEW_API_MAP_EMOJI=false`   | 关闭默认开启的表情映射，保留 `[大笑]` 等文字标签 |
| `API_USERNAME`、`API_PASSWORD` | 启用访问令牌；[计算与使用方法](docs/api.md#鉴权) |
| `WYY_API_BASE_URL`             | api-enhanced 的 HTTP(S) 根地址；Workers 必填     |
| `SONG_ALIASES_JSON`            | 自定义歌曲、艺人和专辑别名                       |
| `CURSOR_SECRET`                | 可选的稳定分页签名密钥，多实例使用相同值         |

这些是**服务运行时变量**。Compose 的 `.env` 使用 `REVIEW_API_USERNAME` 等输入名，Node.js/Workers 使用 `API_USERNAME`；不要混用。完整配置、示例文件和优先级见 [配置参考](docs/configuration.md)。

## 镜像与更新

发布镜像为 `ghcr.io/fhwangyinan/review-api`，提供 `latest` 和版本号标签。Compose 使用 `pull_policy: always`，在启动时检查镜像；运行中的容器不会因此自动更新。拉取并重建：

```bash
docker compose pull
docker compose up -d
```

固定版本、回退、自行构建以及压缩下载体积与磁盘占用的区别见 [Docker 镜像说明](docs/docker.md#镜像体积与本地构建)。源码改动需要重新构建镜像才会生效，已发布版本的镜像不会随主分支自动改变。

## 开发与验证

```bash
npm ci
npm run validate
```

验证覆盖类型和格式检查、匹配与接口回归、Node.js 源码入口和容器打包入口、真实 workerd 运行时、Worker 构建及 npm 打包。CI 还会构建两种架构的容器，记录压缩层体积，并验证启动、中文匹配、api-enhanced 转发、表情、签名分页和 HTTPS。

`npm run dev` 启动本地 Workers；`npm run build` 编译 Node.js/模块；`npm run build:container` 生成容器用的单文件包。更多命令见 [开发说明](docs/node.md#开发命令)。

匹配需要可信的歌名和艺人证据，评论数量只在可信录音组内用于选源。上游缺失、登录限制、地区网络和元数据错误仍可能导致空评论。能力范围与排错方法见 [匹配说明](docs/configuration.md#匹配方式与能力范围) 和 [排错指南](docs/troubleshooting.md)。

代码使用 [MIT License](LICENSE)；第三方数据和组件说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
