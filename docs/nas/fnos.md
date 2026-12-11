# 飞牛 fnOS 部署

[文档导航](../README.md) · [NAS 通用设置](README.md) · [Docker 教程](../docker.md)

使用 fnOS 的 **Docker → Compose** 创建项目。先在应用中心安装并启动 Docker，确保当前系统的 Docker 应用提供 Compose 项目管理。

## 1. 准备目录与模板

在文件管理中创建项目目录，例如共享文件夹里的 `docker/review-api`。存储空间名称和真实路径按自己的设备选择。

打开 [NAS 编排模板](../../examples/compose.nas.yaml)，复制全部内容。该模板不依赖 `.env`，需要改配置时直接编辑其中的值，见 [端口与开关](README.md#修改端口与开关)。

## 2. 新建 Compose 项目

进入 **Docker → Compose → 新建项目**，填写：

| 项目 | 填写内容                                                       |
| ---- | -------------------------------------------------------------- |
| 名称 | `review-api`                                                   |
| 路径 | 上一步创建的项目目录                                           |
| 来源 | 创建 `docker-compose.yml` 并粘贴模板，或选择相应的文件导入方式 |

勾选创建后启动项目（界面提供时），确认部署。Compose 的项目入口与文件创建方式可参考 [易有云官方 fnOS Compose 操作教程](https://doc.istoreos.com/zh/guide/ddnsto/quickstart/install-guide/fn.html)；本项目使用的是上述模板中的服务和默认网络。

## 3. 检查容器并访问

在 Compose 项目或容器列表中确认 `review-api`、`api-enhanced`、`qq-api`、`kugou-api` 四个服务保持运行。评论容器日志应包含 `Server listening on port 8383`。

从同一局域网的电脑打开：

```text
http://飞牛局域网IP:8383/comments
```

未开启鉴权且缺少参数时，返回 `400` / `title is required` 表示接口入口已启动。再按 [请求示例](../api.md#请求第一页) 测试歌曲查询。系统的远程文件分享链接不是这个 HTTP 接口地址。

## 4. 修改与更新

在原 Compose 项目里编辑 YAML，并使用当前界面的重新部署功能应用配置。更新镜像需要“拉取 + 重新创建容器”；仅停止后再启动或重启，不能保证镜像已更新。

若界面没有提供相应操作，可在已启用 SSH 的环境中进入项目真实路径，使用：

```bash
docker compose -f docker-compose.yml pull
docker compose -f docker-compose.yml up -d
```

需要管理员权限时按系统授权方式执行；文件名为 `compose.yaml` 时对应替换。不要在另一个目录中重新创建同名服务，避免端口冲突。

## 常见问题

- **镜像下载慢或 `ghcr.io` 超时**：按 [国内镜像下载](../image-mirrors.md#群晖飞牛绿联在项目-yaml-中修改) 在原项目 YAML 中替换镜像地址，再拉取并重新部署；保留其余配置。

- **找不到 Compose 页面**：先核对 Docker 应用是否已启动及当前版本是否提供项目编排；系统入口见 [飞牛帮助中心](https://help.fnnas.com/)。
- **镜像下载失败**：检查 Docker 日志与 NAS 到 `ghcr.io` 的连通性。两个镜像都能下载后才能正常运行。
- **修改 `.env` 没生效**：本教程使用显式 YAML，直接修改项目里的端口或环境变量，再重新部署。
- **容器启动了但无评论**：查看四个服务日志；入口可访问并不意味着上游查询已经成功，见 [排错指南](../troubleshooting.md)。

## 多来源配置

使用新版 NAS 模板会创建评论服务和三个独立上游。来源顺序在评论服务的 `REVIEW_API_SOURCE_ORDER` 中调整；旧项目需把新增服务与变量合并到原项目后重新部署，详见 [NAS 多来源与升级](README.md#来源优先级与旧版升级)。
