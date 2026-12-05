# 歌曲评论接口

为播放器和本地曲库提供歌曲评论匹配接口。根据歌名、艺人、专辑和时长识别曲目，支持跨语言别名、热评与最新评论、分页、访问令牌，以及文字表情转 emoji。

推荐使用 **Docker Compose** 部署，可在 Linux 服务器、NAS 和 Docker Desktop 上运行，镜像支持 `linux/amd64` 与 `linux/arm64`。NAS 的图形界面操作见下方分平台教程。

## Docker 快速部署

需要已安装并启动 Docker 和 Compose。新建部署目录，在其中创建 `compose.yaml`，粘贴以下配置，也可以直接下载仓库的 [compose.yaml](compose.yaml)：

```yaml
services:
  review-api:
    image: ghcr.io/fhwangyinan/review-api:latest
    pull_policy: always
    restart: unless-stopped
    depends_on:
      - api-enhanced
      - qq-api
      - kugou-api
    ports:
      - "${REVIEW_API_PORT:-8383}:8383"
    environment:
      WYY_API_BASE_URL: http://api-enhanced:3000
      REVIEW_API_SOURCE_ORDER: "${REVIEW_API_SOURCE_ORDER:-netease,qq,kugou}"
      REVIEW_API_PREFETCH: "${REVIEW_API_PREFETCH:-true}"
      REVIEW_API_MIN_COMMENTS: "${REVIEW_API_MIN_COMMENTS:-100}"
      QQ_API_BASE_URL: http://qq-api:3000
      KUGOU_API_BASE_URL: http://kugou-api:3000
      API_USERNAME: "${REVIEW_API_USERNAME:-}"
      API_PASSWORD: "${REVIEW_API_PASSWORD:-}"
      REVIEW_API_MAP_EMOJI: "${REVIEW_API_MAP_EMOJI:-true}"

  api-enhanced:
    image: ghcr.io/neteasecloudmusicapienhanced/ncm-api:latest
    pull_policy: always
    restart: unless-stopped

  qq-api:
    image: ghcr.io/fhwangyinan/review-api:qq-latest
    pull_policy: always
    restart: unless-stopped

  kugou-api:
    image: ghcr.io/fhwangyinan/review-api:kugou-latest
    pull_policy: always
    restart: unless-stopped
```

在文件所在目录执行：

```bash
docker compose up -d
docker compose ps
```

Compose 同时启动评论服务和三个独立上游 API，通过内部网络连接，仅对外开放评论接口的 `8383` 端口。服务无需数据库，也不需要挂载音乐目录。

```text
播放器 → 评论服务 → 按优先级逐一查询独立上游
```

默认 Compose 使用 `netease,qq,kugou` 的优先级，可通过环境变量调整顺序，前一来源无评论或总评论数不足阈值时再查下一来源，每次只显示一个来源，见 [多来源配置与独立上游部署](docs/sources.md)。

三个上游独立运行；请求协议、登录和会话由上游维护。本项目负责匹配、选源和评论输出。已有上游时可复用，见 [Docker 完整教程](docs/docker.md#使用已有上游)。

## 验证和接入

从同一局域网的电脑访问 `http://服务器或NAS地址:8383/comments`。未开启鉴权时，缺少查询参数会返回 HTTP `400` 和 `title is required`，表示评论服务入口已启动。

在服务器本机可使用以下命令测试实际查询，将示例名称换成曲库中的歌曲：

```bash
curl -G 'http://localhost:8383/comments' \
  --data-urlencode 'title=歌曲名称' \
  --data-urlencode 'artist=艺人名称' \
  --data-urlencode 'duration=241'
```

`duration` 单位是秒，4 分 01 秒传 `241`。客户端使用完整的 `/comments` 地址，响应包含 `comments`、`hasMore` 和可选的 `nextCursor` 等字段。旧接口参数及完整接入方式见 [HTTP 接口文档](docs/api.md)。本服务提供 JSON 接口，没有网页管理后台。

## 常用设置

在 `compose.yaml` 旁新建 `.env`，按需填写；不创建时使用默认值：

```dotenv
REVIEW_API_PORT=8383
REVIEW_API_USERNAME=
REVIEW_API_PASSWORD=
REVIEW_API_MAP_EMOJI=true
REVIEW_API_SOURCE_ORDER=netease,qq,kugou
REVIEW_API_PREFETCH=true
REVIEW_API_MIN_COMMENTS=100
```

- 修改 `REVIEW_API_PORT` 调整宿主机端口，容器内保持 `8383`。
- 用户名和密码都留空时不启用鉴权；填写后按 [鉴权说明](docs/api.md#鉴权) 生成令牌。
- 默认评论数量阈值为 `100`：不足时继续查后续来源，全部不足则显示数量最多的来源；同数保持优先级。设置 `REVIEW_API_MIN_COMMENTS=0` 可恢复有评论就停止。
- 普通搜索没有可信候选时，默认提前预取下一来源的轻量查询；需要严格串行可设 `REVIEW_API_PREFETCH=false`。
- 来源顺序从左到右，达到阈值就停止；例如 `qq,netease,kugou` 优先查询 QQ。
- 表情映射默认开启，设为 `false` 保留原文字标签。

修改后执行 `docker compose up -d` 让环境变量生效。NAS 图形界面也可直接编辑 YAML，见 [NAS 配置说明](docs/nas/README.md)。完整变量和别名格式见 [配置参考](docs/configuration.md)。

## 更新

已有上游正常运行时，只更新评论服务：

```bash
docker compose pull review-api
docker compose up -d --no-deps review-api
```

镜像提供 `latest` 和版本号标签。`pull_policy: always` 在启动时检查更新，不会自动替换正在运行的容器。更新整个项目、固定版本和回退方法见 [Docker 教程](docs/docker.md#更新与回退)。

## 部署与使用文档

| 场景                                   | 文档                                           |
| -------------------------------------- | ---------------------------------------------- |
| Docker / Linux 服务器 / Docker Desktop | [Docker 完整教程](docs/docker.md)              |
| 群晖 DSM                               | [Container Manager 部署](docs/nas/synology.md) |
| 飞牛 fnOS                              | [Docker Compose 部署](docs/nas/fnos.md)        |
| 绿联 UGOS Pro                          | [Docker 项目部署](docs/nas/ugreen.md)          |
| Cloudflare Workers                     | [Fork 与上游配置教程](docs/workers.md)         |
| Vercel                                 | [Node.js Function 部署教程](docs/vercel.md)    |
| 多来源优先级 / QQ / 酷狗               | [逐级查询与部署](docs/sources.md)             |
| 自定义域名 / 国内访问                  | [域名绑定与访问优化](docs/domains.md)          |
| Node.js / npm 模块 / 本地开发          | [Node.js 教程](docs/node.md)                   |
| 上游的部署与文档                       | [上游 API 指南](docs/upstream.md)              |
| 接口 / 配置 / 排错                     | [文档导航](docs/README.md)                     |

代码使用 [MIT License](LICENSE)，第三方组件说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
