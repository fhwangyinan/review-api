# NAS 部署准备与通用设置

[项目首页](../../README.md) · [文档导航](../README.md) · [群晖](synology.md) · [飞牛](fnos.md) · [绿联](ugreen.md)

使用 NAS 自带的 Docker / 容器应用创建一个 Compose 项目，同时运行评论服务和配套上游。以下说明适用于支持项目编排的系统，具体操作见对应平台教程。

## 部署前准备

1. 安装并启动 NAS 的 Docker 或 Container Manager 应用。
2. 确认设备架构可运行 `linux/amd64` 或 `linux/arm64` 镜像，且能下载四个服务的镜像：四个服务均默认使用 Docker Hub（api-enhanced 为 `moefurina/ncm-api:latest`）；网络受限时见 [镜像下载指南](../image-mirrors.md)。
3. 在文件管理中创建 `docker/review-api` 等项目目录，保存编排文件及自己的配置。这里是目录示例，存储池与共享文件夹名称按实际环境选择。
4. 确认 NAS 的 `8383` 端口可用；被占用时按下文改端口。

服务不需要数据库或媒体库挂载，默认只保存项目配置即可；内存缓存会在重建后重新建立。

## 选择配置模板

图形界面推荐使用 [compose.nas.yaml](../../examples/compose.nas.yaml)，将其上传或完整粘贴到项目编辑器中。模板使用明确的配置值，不要求额外导入 `.env`。

若平台要求文件名为 `docker-compose.yml`，保存时改成该名称即可，文件内容不变。通过 SSH 部署可直接使用主目录的 [compose.yaml](../../compose.yaml) 和 [通用 Docker 教程](../docker.md)。两份模板选择一份即可。

新版模板内应有四个服务：

| 服务           | 作用               | 网络                          |
| -------------- | ------------------ | ----------------------------- |
| `review-api`   | 评论匹配与对外接口 | 映射 `NAS:8383 → 容器:8383`   |
| `api-enhanced` | 默认来源上游 API | 仅供项目内部访问，端口 `3000` |
| `qq-api` | QQ 只读上游 | 仅供项目内部访问，端口 `3000` |
| `kugou-api` | 酷狗只读上游 | 仅供项目内部访问，端口 `3000` |

保留 `WYY_API_BASE_URL: http://api-enhanced:3000`，由 Compose 建立内部网络。无需切换为 host 网络，也不需要额外映射上游端口。

## 国内镜像下载

若项目一直停在下载镜像、提示访问 `ghcr.io` 超时，按 [镜像下载指南](../image-mirrors.md#群晖飞牛绿联在项目-yaml-中修改) 在项目 YAML 中替换实际使用服务的 `image:`。保留内部上游地址、端口、密码和日志卷，再拉取镜像并重新部署。NAS 自带的 Docker Hub 加速设置不一定覆盖 GHCR。

## 修改端口与开关

在图形编辑器内直接修改显式模板：

| 需要调整     | 修改位置                                      | 示例                       |
| ------------ | --------------------------------------------- | -------------------------- |
| NAS 对外端口 | `review-api.ports` 左侧                       | `"18383:8383"`             |
| 关闭表情映射 | `review-api.environment.REVIEW_API_MAP_EMOJI` | `"false"`                  |
| 设置访问令牌 | `API_USERNAME`、`API_PASSWORD`                | 填自己的值，保持字符串引号 |
| 固定镜像版本 | `review-api.image` 标签                       | 将 `latest` 换成已发布版本 |

改端口后同步修改客户端地址；不要改容器内 `8383` 或上游内部 `3000`。修改环境变量后要由项目配置重新部署，单纯重启容器不会注入新配置。

## 来源优先级与旧版升级

在 `review-api.environment` 里修改 `REVIEW_API_SOURCE_ORDER: "netease,qq,kugou"`。顺序从左到右，默认总评论数不足 100 时继续查下一个，只显示一个来源；所有来源均不足时取数量最多的，同数保持优先级。`REVIEW_API_MIN_COMMENTS: "100"` 可调整阈值，`"0"` 恢复有评论就停止；例如 `"qq,netease,kugou"` 优先查 QQ。`REVIEW_API_PREFETCH: "true"` 允许在普通搜索未命中时预取下一来源，想减少额外请求可改为 `"false"`，返回优先级不变。两个新增地址保持 `http://qq-api:3000` 与 `http://kugou-api:3000`，无需对 NAS 映射这两个端口。

旧项目只有两个服务时，把新版模板的 `qq-api`、`kugou-api` 服务、对应 `depends_on` 和三个新增环境变量合并到原项目，保留自己的端口、密码和文件挂载，再拉取镜像并重新部署。仅更新旧容器镜像不会自动启用新来源。单来源可设为 `"netease"`，并删除不用的服务及依赖。

多来源最坏耗时可能接近三十秒，反向代理应留出相应余量；酷狗暂不提供最新排序。详细配置见 [多来源说明](../sources.md)。

## 鉴权

用户名、密码都为空时不启用鉴权；任一非空时需生成访问令牌，使用方法见 [接口文档](../api.md#鉴权)。它不是浏览器登录页或 HTTP Basic。

NAS 没有安装 Node.js 时，可在 `review-api` 容器的终端中执行以下命令，使用容器内已经生效的环境变量计算：

```bash
node --input-type=module -e 'import {createHash} from "node:crypto"; console.log(createHash("sha256").update((process.env.API_USERNAME??"")+(process.env.API_PASSWORD??"")+process.env.WYY_API_BASE_URL.trim()).digest("hex"))'
```

此命令适用于上述 Compose 模板。令牌需要提供给客户端；开启鉴权后，直接打开不带令牌的 `/comments` 会返回 `403`。

## 验证部署

从局域网电脑访问 `http://NAS的IP:8383/comments`。未开启鉴权且缺少参数时，预期是 `400` 和 `title is required`，不是网页管理界面。然后按 [接口示例](../api.md#请求第一页) 查询真实歌曲，确认上游与匹配也能正常工作。

日志中 `Server listening on port 8383` 表示评论服务开始监听，四个容器都应保持运行。`depends_on` 不等待上游完成启动，刚部署的短暂失败可稍后重试。

## 更新与保留配置

在原项目内拉取新镜像，并按原 YAML 重新创建容器；不是只点击“重启”。平台按钮不同，以其项目管理说明为准。需要确定执行结果时，可在已启用 SSH 的环境进入项目真实目录执行：

```bash
docker compose -f docker-compose.yml pull
docker compose -f docker-compose.yml up -d
```

文件实际叫 `compose.yaml` 时对应替换。若系统仅提供 `docker-compose` 命令，可使用该命令的等效操作；先确认其支持当前 YAML。使用原目录和原项目名，避免意外创建第二套项目。可先用 `docker compose ls` 查看实际项目名和配置文件位置；若项目名不同于当前目录名，命令需加 `-p 实际项目名`。

可选别名文件的挂载和读取权限见 [Docker 配置文件说明](../docker.md#自定义别名和配置文件)，其他问题见 [排错指南](../troubleshooting.md)。

## 日志保留

新版 NAS 模板中，主服务日志卷为 `review-logs:/app/logs`，在 `review-api.environment` 修改 `REVIEW_API_LOG_RETENTION_DAYS: "7"` 可调整保留天数。文件数或大小限制先到时会提前清理，运行时请确保日志卷保留。通过 `docker compose cp` 可导出目录；宿主机目录绑定、权限、诊断级别与关闭落盘见 [日志文档](../logging.md)。
