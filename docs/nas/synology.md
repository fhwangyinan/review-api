# 群晖 DSM 部署

[文档导航](../README.md) · [NAS 通用设置](README.md) · [Docker 教程](../docker.md)

适用于提供 **Container Manager → 项目** 功能的 DSM 与机型。先在套件中心安装并启动 Container Manager；旧版 Docker 套件没有该入口时，可使用支持 Compose 的命令行环境，按 [通用教程](../docker.md) 部署。

## 1. 准备项目目录

在 File Station 中创建 `docker/review-api` 文件夹。实际绝对路径可能是 `/volume1/docker/review-api`，也可能位于其他存储卷，以自己的共享文件夹为准。

准备 [NAS 编排模板](../../examples/compose.nas.yaml)，需要上传文件时可保存为 `docker-compose.yml`。默认配置即可启动；改端口、表情和鉴权的方法见 [通用设置](README.md#修改端口与开关)。

## 2. 创建项目

打开 **Container Manager → 项目 → 新增 / 创建**。向导按以下内容填写：

| 项目     | 填写内容                                                  |
| -------- | --------------------------------------------------------- |
| 项目名称 | `review-api`                                              |
| 路径     | 上一步创建的 `docker/review-api` 目录                     |
| 来源     | 上传 `docker-compose.yml`，或使用编辑器创建并粘贴完整模板 |

确认配置后完成向导，并选择启动项目。若询问是否创建 Web Station 门户，可跳过，本服务可直接通过映射端口访问。项目的创建方式见 [群晖官方项目说明](https://kb.synology.com/en-global/DSM/help/ContainerManager/docker_project)。

## 3. 查看运行结果

在项目详情或容器列表中检查 `review-api`、`api-enhanced`、`qq-api` 和 `kugou-api` 四个容器。名称可能带项目名前缀，服务名以 YAML 为准。

打开评论容器的日志，确认出现 `Server listening on port 8383`。从电脑访问：

```text
http://群晖局域网IP:8383/comments
```

默认无鉴权时应返回 `400` / `title is required`。这是接口，不是管理后台；实际歌曲查询见 [接口文档](../api.md#请求第一页)。

## 4. 修改配置与更新

从项目详情的 **YAML 配置** 修改端口或变量，再部署项目。拉取新镜像后也要按原配置重新创建容器，单纯“重启”会继续运行原镜像。YAML 编辑及项目操作入口见 [官方说明](https://kb.synology.com/en-global/DSM/help/ContainerManager/docker_project)。

通过 SSH 更新时，进入自己项目的真实目录。例如目录确实位于 `/volume1` 且文件名为 `docker-compose.yml`：

```bash
cd /volume1/docker/review-api
docker compose -f docker-compose.yml pull
docker compose -f docker-compose.yml up -d
```

目录、文件名和 Compose 命令以自己的环境为准；旧版命令可能为 `docker-compose`。保留原项目目录和名称。

## 常见问题

- **镜像下载慢或 `ghcr.io` 超时**：按 [国内镜像下载](../image-mirrors.md#群晖飞牛绿联在项目-yaml-中修改) 在原项目 YAML 中替换镜像地址，再拉取并重新部署；保留其余配置。

- **没有项目入口**：确认安装的是支持该功能的 Container Manager，机型与套件版本可在 [群晖下载中心](https://www.synology.com/support/download) 核对。
- **端口冲突**：把模板的 `"8383:8383"` 改为例如 `"18383:8383"`，然后访问新端口。
- **容器正常但电脑连不上**：检查访问的 NAS IP、映射端口和 DSM 防火墙规则；先在局域网验证。
- **自定义别名文件读取失败**：容器运行用户为 UID 1000，挂载文件需允许读取；默认部署不需要挂载目录或修改权限。

更多问题见 [通用排错](../troubleshooting.md)。

## 多来源配置

使用新版 NAS 模板会创建评论服务和三个独立上游。来源顺序在评论服务的 `REVIEW_API_SOURCE_ORDER` 中调整；旧项目需把新增服务与变量合并到原项目后重新部署，详见 [NAS 多来源与升级](README.md#来源优先级与旧版升级)。
