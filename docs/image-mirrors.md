# 国内镜像下载

[文档导航](README.md) · [Docker 部署](docker.md) · [NAS 通用设置](nas/README.md) · [排错](troubleshooting.md)

Docker 或 NAS 拉取镜像时，如果访问 `ghcr.io` 超时，可以按需切换到支持 GHCR 的国内镜像服务。默认 Compose 和 NAS 模板的四个服务均使用 Docker Hub；镜像加速只影响安装和更新时的下载，不会改变容器内的评论来源、上游 API 地址或服务端口。

## 使用 Docker Hub 下载

本项目的主服务、QQ 和酷狗镜像默认从 [Docker Hub](https://hub.docker.com/r/fhwangyinan/review-api) 下载；api-enhanced 使用 [上游 README 推荐](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#docker-部署说明) 的 [moefurina/ncm-api](https://hub.docker.com/r/moefurina/ncm-api)。旧配置仍使用 GHCR 时，可以按下表替换四个服务的 `image:`，其他设置保持原样：

| 服务 | Docker Hub 镜像 | 固定版本示例 |
| --- | --- | --- |
| `review-api` | `fhwangyinan/review-api:latest` | `fhwangyinan/review-api:1.5.4` |
| `api-enhanced` | `moefurina/ncm-api:latest` | 使用上游自己的已发布版本标签 |
| `qq-api` | `fhwangyinan/review-api:qq-latest` | `fhwangyinan/review-api:qq-1.5.4` |
| `kugou-api` | `fhwangyinan/review-api:kugou-latest` | `fhwangyinan/review-api:kugou-1.5.4` |

这些地址省略了 `docker.io/` 前缀，适用于已有 Docker Hub 加速配置的环境；两个架构仍为 `linux/amd64`、`linux/arm64`。公开镜像无需配置发布用的账号或令牌。修改后按原项目配置拉取镜像并重新部署，例如默认文件名时执行：

```bash
docker compose config --images
docker compose pull
docker compose up -d
```

`api-enhanced` 是独立上游，使用它自己的镜像和版本号；需要换下载通道时，可使用下表中的 GHCR 或南京大学地址。使用覆盖文件时仍需带上对应的 `-f` 参数。Docker Hub 的实际访问速度取决于网络和加速服务，不保证直连可用；拉取限制见 [Docker 官方说明](https://docs.docker.com/docker-hub/usage/)。

## 选择支持 GHCR 的镜像服务

除 Docker Hub 外，本项目的三个镜像也保留 **GitHub Container Registry（`ghcr.io`）** 下载地址，api-enhanced 则使用其上游的 GHCR 镜像。下面以南京大学开源镜像站为例：其 [GHCR 使用说明](https://doc.nju.edu.cn/books/e1654/page/ghcr) 支持将域名替换为 `ghcr.nju.edu.cn`，仓库路径和标签保持不变。

| 服务 | 官方镜像 | 南京大学镜像地址 |
| --- | --- | --- |
| `review-api` | `ghcr.io/fhwangyinan/review-api:latest` | `ghcr.nju.edu.cn/fhwangyinan/review-api:latest` |
| `api-enhanced` | `ghcr.io/neteasecloudmusicapienhanced/ncm-api:latest` | `ghcr.nju.edu.cn/neteasecloudmusicapienhanced/ncm-api:latest` |
| `qq-api` | `ghcr.io/fhwangyinan/review-api:qq-latest` | `ghcr.nju.edu.cn/fhwangyinan/review-api:qq-latest` |
| `kugou-api` | `ghcr.io/fhwangyinan/review-api:kugou-latest` | `ghcr.nju.edu.cn/fhwangyinan/review-api:kugou-latest` |

这是第三方提供的可选下载通道，使用范围、可用性和同步速度以服务方说明及目标设备的实际拉取结果为准。其他镜像服务也可使用，但应先确认其支持 GHCR，并按其文档填写路径；有些服务需要增加前缀，不能一律只替换域名。

**NAS 的“镜像加速地址”和 Docker 的 `registry-mirrors` 通常用于 Docker Hub，不能因此认定会加速本项目的 GHCR 镜像。** 本文直接修改镜像引用，不需要改 Docker daemon 配置或重启整个 Docker 服务。Docker Hub 镜像缓存的适用范围见 [Docker 官方说明](https://docs.docker.com/docker-hub/image-library/mirror/)。

## Docker Compose：使用独立覆盖文件

在原部署目录保留现有 `compose.yaml`、`.env` 和其他配置，新增 `compose.mirror.yaml`。可复制 [镜像覆盖示例](../examples/compose.mirror.yaml)，内容为：

```yaml
services:
  review-api:
    image: ghcr.nju.edu.cn/fhwangyinan/review-api:latest
  api-enhanced:
    image: ghcr.nju.edu.cn/neteasecloudmusicapienhanced/ncm-api:latest
  qq-api:
    image: ghcr.nju.edu.cn/fhwangyinan/review-api:qq-latest
  kugou-api:
    image: ghcr.nju.edu.cn/fhwangyinan/review-api:kugou-latest
```

这份文件只覆盖镜像地址，不能单独用于部署；原文件里的端口、环境变量、日志卷和内部网络设置继续生效。在原目录执行：

```bash
docker compose -f compose.yaml -f compose.mirror.yaml config --quiet
docker compose -f compose.yaml -f compose.mirror.yaml config --images
docker compose -f compose.yaml -f compose.mirror.yaml pull
docker compose -f compose.yaml -f compose.mirror.yaml up -d
docker compose -f compose.yaml -f compose.mirror.yaml ps
```

`config --images` 应列出上述四个加速地址；`pull` 成功后再执行 `up -d`，避免拉取失败时误以为已经更新。`ps` 检查运行状态，按 [Docker 验证步骤](docker.md#启动并验证) 检查接口与日志。

**后续更新也要带上两个 `-f` 参数。** 只使用默认 `docker compose pull` 会重新读取原文件中的默认地址（四个服务均为 Docker Hub）。若原文件名是 `docker-compose.yml`，将第一个 `-f` 后面的文件名对应替换；保留原项目名，已使用 `-p` 时继续使用相同值。复用外部上游、已删除部分服务的部署，只保留覆盖文件中实际存在的服务。

## 群晖、飞牛、绿联：在项目 YAML 中修改

NAS 图形界面通常直接编辑一份完整 Compose 配置，不要求使用上面的覆盖文件：

1. 打开已有项目的 YAML 编辑器，先保存一份原配置备份。
2. 按上表修改四个服务各自的 **`image:`** 值；如果只部署了部分服务，只改实际使用的条目。
3. 保留其余配置，尤其是端口、鉴权、日志卷及 `WYY_API_BASE_URL: http://api-enhanced:3000` 等内部上游地址。
4. 保存后执行项目的拉取镜像和重新部署操作。单纯重启容器不会替换镜像，也不会应用修改后的镜像引用。
5. 确认四个服务运行，访问 `http://NAS的IP:8383/comments`。默认无鉴权、缺少参数时返回 `400` / `title is required`，说明入口已启动；再实际查询歌曲验证上游。

对应的项目编辑入口见 [群晖](nas/synology.md)、[飞牛](nas/fnos.md)、[绿联](nas/ugreen.md)。不要把上面的覆盖文件当成完整 NAS 模板粘贴，否则会缺少端口、环境变量和挂载；初次部署先使用 [完整 NAS 模板](../examples/compose.nas.yaml)，再替换其中的镜像地址。

## 更新延迟、固定版本与恢复默认地址

- 镜像服务可能缓存可变标签，`latest` 不保证发布后立刻同步；`pull_policy: always` 也不能绕过镜像服务的缓存。
- 需要确定版本时，使用 [Release](https://github.com/fhwangyinan/review-api/releases) 对应的镜像标签，保留 `qq-`、`kugou-` 前缀；镜像标签没有 `v`。api-enhanced 使用其自己的版本标签，不与本项目共用版本号。
- 如需严格核对内容，可将镜像清单的 SHA256 摘要与官方 GHCR 对照，而不是只比较镜像名称或下载时间。
- 命令行恢复默认地址时，在原目录执行 `docker compose -f compose.yaml pull` 和 `docker compose -f compose.yaml up -d`，不再加载覆盖文件；NAS 则将 `image:` 改回原模板的默认地址并重新部署。保留原项目、卷与配置即可，不需要删除数据。

## 下载失败时怎么判断

| 表现 | 处理 |
| --- | --- |
| `ghcr.io` 连接或 TLS 握手超时 | 确认报错来自镜像拉取阶段，尝试本文的 GHCR 镜像地址；只改应用查询超时不会解决镜像下载问题 |
| 已配置 NAS 镜像加速，但仍请求 `ghcr.io` | 检查项目实际 `image:`，确认使用支持 GHCR 的地址，而不是仅设置 Docker Hub 加速 |
| 加速地址也超时 | 在 NAS/服务器上检查 DNS 和网络；浏览器能访问首页不等于 Docker 能拉取镜像；可换另一个明确支持 GHCR 的通道，或恢复默认地址 |
| `denied`、`manifest unknown` 或 `429` | 核对完整仓库路径和标签，并查看服务方的访问限制、镜像收录及限流说明；避免反复高频重试 |
| `no matching manifest` | 检查 NAS 是 `amd64` 还是 `arm64`，以及对应标签是否已同步；不要强制指定设备不支持的架构 |
| 拉取成功，仍是旧版本 | 检查实际配置的镜像标签、镜像服务缓存，以及是否已经重新创建容器；仅 `restart` 不会更新 |

如果 Docker 所在设备无法通过任何通道下载，可在另一台可联网的设备上拉取对应架构的镜像，使用 `docker image save` 导出、复制后用 `docker image load` 导入。需要同时处理四个镜像；导入后的标签应与项目里的 `image:` 一致，并在离线部署时将 `pull_policy` 改为 `never`，避免模板默认的 `always` 再次尝试联网。Docker CLI 支持时也可在启动命令中使用 `--pull never`。
