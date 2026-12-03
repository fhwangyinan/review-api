# Docker 部署

[返回 README](../README.md) · [接口](api.md) · [配置](configuration.md) · [排错](troubleshooting.md)

需要 Docker Engine 和 Docker Compose 插件（命令为 `docker compose`）。Linux 服务器、NAS、Docker Desktop 均可使用，镜像支持 `linux/amd64`、`linux/arm64`。

## 方案一：单容器直连

只需要评论接口时，使用 [compose.direct.yaml](../compose.direct.yaml)，服务直接连接网易云：

```bash
docker compose -f compose.direct.yaml up -d
docker compose -f compose.direct.yaml logs --tail=100 review-api
```

无需另起 api-enhanced。使用 `http://宿主机地址:8383/comments` 访问。部署目录不必包含源码，保留 Compose 文件和可选的 `.env` 即可。

也可以不用 Compose：

```bash
docker run -d --name review-api --restart unless-stopped \
  -p 8383:8383 \
  -e REVIEW_API_MAP_EMOJI=true \
  ghcr.io/fhwangyinan/review-api:latest
```

## 方案二：同时部署 api-enhanced

使用 [compose.yaml](../compose.yaml)：

```bash
docker compose up -d
docker compose logs --tail=100 review-api api-enhanced
```

包含 `review-api` 和 `api-enhanced`。评论服务通过内部网络请求 `http://api-enhanced:3000`；宿主机只暴露 `8383`，无需对外开放上游端口。`depends_on` 只控制启动顺序，不保证上游已经就绪；刚启动的短暂失败可稍后重试。

api-enhanced 的使用方式和部署配置见 [上游项目文档](https://github.com/neteasecloudmusicapienhanced/api-enhanced)。本项目的 `NETEASE_COOKIE` 仅影响直连模式；外部模式需要在 api-enhanced 一侧配置登录/Cookie。

已有 api-enhanced 时，只部署评论容器并设置 `WYY_API_BASE_URL`。例如同一 Docker 网络中：

```bash
docker run -d --name review-api --restart unless-stopped \
  --network music-network -p 8383:8383 \
  -e WYY_API_BASE_URL=http://existing-api:3000 \
  ghcr.io/fhwangyinan/review-api:latest
```

`music-network` 和 `existing-api` 需替换为已存在的网络、服务名。容器里的 `localhost` 指向自身，不能用它连接另一个容器。上游地址填根地址，不要在末尾加 `/search` 或 `/comments`。

## 端口、鉴权和表情

将 [环境变量示例](../examples/compose.env.example) 复制为 Compose 文件旁的 `.env`：

```dotenv
REVIEW_API_PORT=8383
REVIEW_API_USERNAME=friend
REVIEW_API_PASSWORD=replace-with-your-password
REVIEW_API_MAP_EMOJI=true
NETEASE_COOKIE=
```

`REVIEW_API_PORT` 是宿主机端口，容器内继续使用 `8383`。在 `.env` 修改 `API_USERNAME` 不会替代上面的 `REVIEW_API_USERNAME`：Compose 只转发 YAML 已声明的变量。修改后执行原来的 `up -d` 命令重建容器。

设定任一鉴权字段后都需要令牌；不是 HTTP Basic。计算方式见 [鉴权](api.md#鉴权)。同一部署的端口变化不改变令牌，切换上游地址会改变令牌。

`.env` 中新增变量不会自动传给容器。例如需要稳定的分页密钥，应在已有 `environment` 中追加：

```yaml
CURSOR_SECRET: "${CURSOR_SECRET:?Set a nonempty CURSOR_SECRET}"
```

然后在 `.env` 设置非空的随机密钥。密钥生成示例：`openssl rand -hex 32`。更多变量见 [配置参考](configuration.md)。

## 自定义别名和配置文件

把 [别名示例](../examples/song-aliases.example.json) 复制为 `song-aliases.json`，将示例 ID 换成实际网易云歌曲 ID。在现有服务上合并：

```yaml
environment:
  SONG_ALIASES_FILE: /app/song-aliases.json
volumes:
  - ./song-aliases.json:/app/song-aliases.json:ro
```

这里的 `environment` 只是新增字段示意，保留原有其他环境变量。容器以 UID/GID `1000:1000` 运行，挂载文件需允许该用户读取。文件只读即可，不需要挂载可写数据目录。容器内可选配置路径是 `/app/config.conf`，格式见 [配置文件示例](../examples/config.conf.example)。修改别名或配置文件后重启容器。

## 更新、固定版本和回退

直连部署：

```bash
docker compose -f compose.direct.yaml pull
docker compose -f compose.direct.yaml up -d
```

双服务部署使用 `docker compose pull` 和 `docker compose up -d`。两服务的 `latest` 都会检查更新；`pull_policy: always` 在启动命令执行时生效，**不会定时替换运行中的容器**。

需要固定版本或回退时，把 YAML 中的镜像标签改为已经发布的版本，例如 `ghcr.io/fhwangyinan/review-api:1.4.0`，再拉取和重建。标签没有 `v`；GitHub Release 的标签有 `v`。不要用尚未发布的版本号。

停止服务用同一 Compose 文件执行 `down`。服务不依赖数据库或持久化卷，更新不会迁移用户数据；内存匹配缓存会重新建立。分页签名配置变化后，客户端应重新请求第一页。

## 镜像体积与本地构建

体积有三种口径：仓库的压缩层大小、Docker 解压后的镜像大小、所有服务与缓存占用的磁盘空间。它们不能直接比较。双服务总占用还包括 api-enhanced，精简评论服务不会改变另一个镜像的体积。

本仓库 Dockerfile 在构建阶段使用 Node.js 和 esbuild，将应用及运行依赖打包成单文件；运行阶段使用 Alpine，仅复制官方 Node 可执行文件，安装必要 C++/atomic 库和 CA 证书。运行镜像不包含 npm、Yarn、TypeScript 编译器、开发依赖、源码映射或测试文件。繁简转换数据、日文转写和 HTTPS 能力继续保留。

同口径实测的压缩层总大小如下；优化结果来自 [源码构建验证](https://github.com/fhwangyinan/review-api/actions/runs/47142570085)，尚未作为新版本发布：

| 架构  | v1.4.0 已发布镜像 | 优化后源码构建 |   减少 |
| ----- | ----------------: | -------------: | -----: |
| amd64 |          81.11 MB |       53.68 MB | 约 34% |
| arm64 |          81.15 MB |       53.73 MB | 约 34% |

这里使用十进制 MB。旧镜像约 79.9 MB 来自基础镜像层，TypeScript 会在构建时转为 JavaScript，编译器不需要留在运行镜像中；剩余体积主要来自 Node 运行时，而不是歌曲匹配代码。实际大小会随 Node/Alpine 基础镜像更新而变化。

CI 的 **Validate TypeScript and Workers** 运行摘要会列出两种架构的压缩层总大小。构建改动进入主分支后，还需要正式发布才能改变 `latest`；现有版本标签不会自动获得新 Dockerfile。

测试当前源码的镜像：

```bash
docker build --pull -t music-review-api:local .
docker run --rm -p 8383:8383 music-review-api:local
```

检查体积：

```bash
docker image inspect music-review-api:local --format '{{.Size}}'
docker history music-review-api:local
docker system df
```

第一条输出解压后的字节数，CI 报告的是压缩层总大小。旧镜像和构建缓存仍会占磁盘，需要按自己保留/回退镜像的策略清理。

## 反向代理与连通性

通过域名分享时，把反向代理上游设为 `http://review-api:8383`（同一容器网络），或宿主机对应端口。保留完整查询参数和 `Authorization` 请求头，代理超时应覆盖服务的六秒查询时限并留出传输时间。

```bash
curl -i http://localhost:8383/comments
```

未启用鉴权时应返回 HTTP `400` 和 `title is required`；启用鉴权时无令牌返回 `403`。这能验证启动和网络，不会请求网易云。其他问题见 [排错指南](troubleshooting.md)。
