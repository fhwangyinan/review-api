# Docker 部署

[文档导航](README.md) · [NAS 教程](nas/README.md) · [配置](configuration.md) · [排错](troubleshooting.md)

推荐使用 Docker Compose 统一管理评论服务与配套上游。支持 Linux 服务器、Docker Desktop，以及提供 Docker 的 NAS；镜像提供 `linux/amd64`、`linux/arm64`。默认四个服务均从 Docker Hub 下载，其中 api-enhanced 使用 [上游推荐](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#docker-部署说明) 的 `moefurina/ncm-api:latest`。

NAS 图形界面操作分别见 [群晖](nas/synology.md)、[飞牛](nas/fnos.md)、[绿联](nas/ugreen.md)。本页使用命令行，需先安装并启动 Docker Engine 与 Compose；可通过 `docker version` 和 `docker compose version` 检查。安装方法见 [Docker 官方文档](https://docs.docker.com/engine/install/)。

## 创建部署目录

新建一个固定目录保存配置，例如：

```bash
mkdir -p review-api
cd review-api
```

将仓库的 [compose.yaml](../compose.yaml) 保存到当前目录。不需要下载源码，也不需要安装 Node.js。要使用文件下载命令，可执行：

```bash
curl -fL https://raw.githubusercontent.com/fhwangyinan/review-api/main/compose.yaml -o compose.yaml
```

希望先检查内容时，可以在浏览器打开文件再保存。后续命令均在这个部署目录执行。

## 国内镜像下载

`ghcr.io` 下载超时或速度较慢时，可按 [国内镜像下载指南](image-mirrors.md) 使用支持 GHCR 的国内通道。命令行可追加镜像覆盖文件；NAS 项目直接替换四个服务的 `image:` 地址，其他配置保持不变。仅设置 Docker Hub 加速地址不一定对 GHCR 生效。

## 启动并验证

```bash
docker compose config --quiet
docker compose up -d
docker compose ps
docker compose logs --tail=100 review-api api-enhanced qq-api kugou-api
```

`config --quiet` 检查编排和变量替换，`up -d` 拉取镜像并后台运行。项目包含：

| 服务           | 作用                     | 访问范围                               |
| -------------- | ------------------------ | -------------------------------------- |
| `review-api`   | 评论匹配、分页和格式输出 | 宿主机 `8383` 端口                     |
| `api-enhanced` | 默认来源上游 API | 仅项目内部，`http://api-enhanced:3000` |
| `qq-api` | QQ 只读上游 | 仅项目内部，`http://qq-api:3000` |
| `kugou-api` | 酷狗只读上游 | 仅项目内部，`http://kugou-api:3000` |

Compose 自动建立内部网络；默认不需要额外开放上游端口，也不需要媒体目录、数据库或可写数据卷。`depends_on` 只控制启动顺序，上游刚启动时的短暂失败可稍后重试。

验证入口：

```bash
curl -i http://localhost:8383/comments
```

未开启鉴权时应返回 HTTP `400` 和 `title is required`。开启鉴权且无令牌时返回 `403`。这只确认评论服务已启动，不会查询上游。实际查询见 [请求示例](api.md#请求第一页)；其他电脑使用宿主机 IP，不能用自己的 `localhost`。

## 端口、鉴权和表情

将 [环境变量示例](../examples/compose.env.example) 复制为当前目录的 `.env`，按需填写：

```dotenv
REVIEW_API_PORT=8383
REVIEW_API_USERNAME=
REVIEW_API_PASSWORD=
REVIEW_API_MAP_EMOJI=true
REVIEW_API_SOURCE_ORDER=netease,qq,kugou
REVIEW_API_PREFETCH=true
REVIEW_API_MIN_COMMENTS=100

REVIEW_API_REQUEST_TIMEOUT_MS=5000
REVIEW_API_SOURCE_TIMEOUT_MS=12000
REVIEW_API_TOTAL_TIMEOUT_MS=30000
```

| 设置                         | 效果                                      |
| ---------------------------- | ----------------------------------------- |
| `REVIEW_API_PORT=18383`      | 宿主机端口改为 `18383`，容器内仍是 `8383` |
| 用户名、密码都为空           | 不启用访问令牌                            |
| 任一鉴权字段非空             | 客户端必须携带计算后的令牌                |
| `REVIEW_API_MAP_EMOJI=false` | 关闭默认开启的文字表情映射                |

`.env` 中的 `REVIEW_API_USERNAME` 会通过 YAML 转为容器里的 `API_USERNAME`，其他字段同理；不要混淆 Compose 输入名与进程环境名。修改后执行 `docker compose up -d`，仅 `restart` 不会更新已有容器的环境变量。

默认模板的令牌计算使用 `http://api-enhanced:3000` 作为上游标识，不使用对外域名。令牌计算和请求方式见 [鉴权说明](api.md#鉴权)。NAS 不方便安装 Node.js 时，见 [在容器内计算令牌](nas/README.md#鉴权)。

## 来源顺序与旧版升级

从 v1.5.0 起，默认 Compose 启动四个独立服务，按 `netease,qq,kugou` 逐级查询。从 v1.5.3 起默认开启评论数量阈值，总评论数达到 100 就停止；不足时继续查，全部不足时返回数量最多的来源，同数保持优先级，分页固定来源。设置 `REVIEW_API_MIN_COMMENTS=0` 可关闭数量阈值。设置 `.env` 中的 `REVIEW_API_SOURCE_ORDER=qq,netease,kugou` 可调整优先级。普通搜索未命中时默认预取下一来源的轻量查询，设置 `REVIEW_API_PREFETCH=false` 可恢复严格串行。匹配能力、排序限制、额外请求范围和缓存见 [多来源说明](sources.md)。

升级旧的双服务项目时，保存现有端口、鉴权和别名配置，将新版 `compose.yaml` 的两个新增上游服务、`depends_on` 条目与对应环境变量合并进原文件，再拉取并重建：

```bash
docker compose config --quiet
docker compose pull
docker compose up -d
```

仅拉取镜像不会自动为旧 YAML 增加来源。想保留单来源时，将顺序设为 `netease`；要节省资源，再从 YAML 删除不需要的上游服务和对应 `depends_on`。

升级已有多来源部署时，即使没有填写 `REVIEW_API_MIN_COMMENTS`，v1.5.3 也默认使用 `100`。如果希望保留有评论就停止的选择方式，请在评论服务的 `environment` 中显式添加 `REVIEW_API_MIN_COMMENTS: "0"`，再拉取并重建。只有拉取镜像或重启容器不会把新环境变量写进已有容器；应执行 `docker compose up -d`。默认模板已经包含这个变量，使用 `.env` 时修改同名值即可。

## 使用已有上游

已有可访问的配套上游时，可以只运行评论容器：

```bash
docker run -d --name review-api --restart unless-stopped \
  -p 8383:8383 \
  -e WYY_API_BASE_URL=https://api.example.com \
  fhwangyinan/review-api:latest
```

要复用三个已有上游，在上述 `docker run` 命令的镜像名之前加入：

```text
-e REVIEW_API_SOURCE_ORDER=netease,qq,kugou
-e QQ_API_BASE_URL=https://qq-api.example.com
-e KUGOU_API_BASE_URL=https://kugou-api.example.com
```

将示例域名替换为上游的实际根地址。同一 Docker 网络中也可使用现有上游的服务名与容器端口；先确保评论容器已加入该网络。容器里的 `localhost` 指向自身，不能用它连接另一个容器。

若使用 Compose，应移除本项目内不再需要的上游服务与 `depends_on`，将 `WYY_API_BASE_URL` 改成现有上游地址。接口兼容范围和上游部署链接见 [上游 API 指南](upstream.md)。登录、会话和代理由上游管理。

## 自定义别名和配置文件

复制 [别名示例](../examples/song-aliases.example.json) 为 `song-aliases.json`，将占位 ID 替换为实际的上游歌曲 ID。在原 `review-api` 服务的现有字段中合并：

```yaml
environment:
  SONG_ALIASES_FILE: /app/song-aliases.json
volumes:
  - ./song-aliases.json:/app/song-aliases.json:ro
```

这里只展示新增字段，保留原有环境变量及日志卷等 `volumes` 条目。先创建文件，再挂载；相对路径以 Compose 项目目录为准。容器以 UID/GID `1000:1000` 运行，文件需允许该用户读取，使用只读挂载即可。

可选配置路径为 `/app/config.conf`，格式见 [配置文件示例](../examples/config.conf.example)。环境变量优先于文件，包括显式空值；默认模板已设置空鉴权变量，若想让文件里的对应值生效，需要先移除对应环境变量。别名、配置文件改动后重启容器。

需要显式设置稳定的分页密钥时，在现有 `environment` 中追加：

```yaml
CURSOR_SECRET: "${CURSOR_SECRET:?Set a nonempty CURSOR_SECRET}"
```

并在 `.env` 设置非空随机值。多个实例使用相同密钥，修改后客户端重新请求第一页。完整配置与优先级见 [配置参考](configuration.md)。

## 更新与回退

只更新评论服务（上游已运行）：

```bash
docker compose pull review-api
docker compose up -d --no-deps review-api
```

更新整个四服务项目：

```bash
docker compose pull
docker compose up -d
```

`latest` 随正式版本发布更新；`pull_policy: always` 在启动命令执行时检查，不会定时替换运行中的容器。

固定版本或回退时，将评论镜像标签换成已有版本，例如 `fhwangyinan/review-api:1.5.4`，再拉取与重建。QQ、酷狗镜像分别固定为 `fhwangyinan/review-api:qq-1.5.4` 和 `fhwangyinan/review-api:kugou-1.5.4`，建议与主服务使用相同版本号；api-enhanced 使用其自身标签。镜像标签没有 `v`，GitHub Release 标签带 `v`。Docker Hub 从 `1.5.4` 起提供本项目镜像；更早版本使用 GHCR 地址 `ghcr.io/fhwangyinan/review-api` 及对应标签。配置文件保留在宿主机，内存缓存会重新建立。

停止但保留容器用 `docker compose stop`；恢复用 `docker compose start`。移除项目容器与网络用 `docker compose down`，配置文件仍需自行保留。后续应继续在同一目录与项目名下部署。

## 镜像体积与本地构建

压缩下载大小、解压后的镜像大小、所有服务与构建缓存的磁盘占用是不同口径。主评论镜像采用单文件应用包和精简的 Alpine / Node.js 运行环境。QQ、酷狗的 SDK 分别放在两个独立上游镜像中，主镜像不包含这些依赖。四个服务的合计占用需分别计算，实际大小随架构和基础镜像更新变化。

运行镜像保留必要系统库、证书和名称转换数据，不包含 npm、Yarn、编译器、测试或源码映射。CI 的 **Validate TypeScript, Workers and Vercel** 摘要会记录两种架构的压缩层总大小。

需要运行自己修改的源码时，在源码仓库根目录构建：

```bash
docker build --pull -t music-review-api:local .
docker run --rm -p 8383:8383 \
  -e WYY_API_BASE_URL=https://api.example.com \
  music-review-api:local
```

需要构建新增上游时，同样在仓库根目录执行：

```bash
docker build --pull -f upstreams/Dockerfile --build-arg UPSTREAM=qq -t music-review-qq:local .
docker build --pull -f upstreams/Dockerfile --build-arg UPSTREAM=kugou -t music-review-kugou:local .
```

两个上游镜像在容器内监听 `3000`，只开放匿名搜索和评论读取，保留内存缓存、请求合并及有限并发；不提供账户和写入接口。已有发布镜像时无需本地构建。

上游地址必须从容器内可访问。自行构建不会更新远程 `latest`。检查本机占用：

```bash
docker image inspect music-review-api:local --format '{{.Size}}'
docker history music-review-api:local
docker system df
```

## 域名和反向代理

同一容器网络的反向代理可使用 `http://review-api:8383`，宿主机上的代理使用已映射端口。保留路径、查询参数和 `Authorization` 请求头，完整查询默认最多三十秒，代理和客户端超时需覆盖这一预算及传输时间。三个超时变量可在 `.env` 调整，见 [三层超时](configuration.md#三层超时)。

只有一个提供 JSON 的 HTTP 接口，无需配置静态网页目录。局域网能访问后，再检查域名、代理和外部网络。浏览器跨域接入的请求头要求见 [接口文档](api.md#鉴权)，常见问题见 [排错指南](troubleshooting.md)。

## 日志

新版模板将主服务文件日志保存到 `review-logs` 命名卷，默认保留 7 天、每文件 10 MiB、最多 20 个，并为四个容器的控制台配置容量滚动。通过 `REVIEW_API_LOG_RETENTION_DAYS` 调整主服务文件保留天数。查看、导出、关闭落盘与旧 YAML 升级方法见 [日志与保留](logging.md)。
