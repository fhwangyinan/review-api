# 绿联 UGOS Pro 部署

[文档导航](../README.md) · [NAS 通用设置](README.md) · [Docker 教程](../docker.md)

使用 **Docker → 项目** 管理 Compose。先在应用中心安装并启动 Docker。本文按绿联官方的 [Docker 项目 Compose 指南](https://support.ugnas.com/knowledgecenter/detail/article/zh-CN/411) 编写；该指南列出的适用版本为 UGOS Pro `1.19.1.0126` 及更高版本，实际按钮以当前系统为准。

## 1. 创建项目

进入 **Docker → 项目 → 创建**：

| 项目         | 填写内容                                                      |
| ------------ | ------------------------------------------------------------- |
| 项目名称     | `review-api`                                                  |
| 保存路径     | 使用系统生成的项目目录，或按界面选择自己的目录                |
| Compose 配置 | 粘贴 [NAS 编排模板](../../examples/compose.nas.yaml) 全部内容 |

系统会为项目保存配置，目录以界面实际显示为准。模板没有必需的数据挂载，不需要填写媒体库或数据库路径。需要改端口、鉴权和表情开关时，先按 [通用设置](README.md#修改端口与开关) 修改 YAML。

点击 **立即部署**，等待镜像下载并创建容器。该入口和流程见 [绿联官方项目指南](https://support.ugnas.com/knowledgecenter/detail/article/zh-CN/411)。

## 2. 检查状态和访问

在项目或容器页面确认 `review-api`、`api-enhanced`、`qq-api` 和 `kugou-api` 四个服务运行。查看评论容器日志，确认出现 `Server listening on port 8383`。

从局域网电脑访问：

```text
http://绿联局域网IP:8383/comments
```

默认无鉴权时返回 `400` / `title is required` 是正常入口检查结果。没有网页管理后台；查询真实歌曲与返回格式见 [接口文档](../api.md#请求第一页)。

## 3. 编辑配置与更新

在 **项目** 页面定位原项目，修改 Compose 配置并重新部署。项目管理的容器应从项目配置调整，而不是仅在容器详情里修改；这也便于后续重建保留同一份设置，见 [官方容器说明](https://support.ugnas.com/detail/article/en-US/289)。

更新时先拉取新镜像，再按原配置重新创建容器。若当前界面没有提供完整的更新操作，可在已启用 SSH 的环境中进入项目配置所在目录执行：

```bash
docker compose -f docker-compose.yml pull
docker compose -f docker-compose.yml up -d
```

文件名和项目目录以实际显示为准。单纯点击“重启”不会替换镜像，修改了环境变量也需要重新部署。

## 常见问题

- **镜像下载慢或 `ghcr.io` 超时**：按 [国内镜像下载](../image-mirrors.md#群晖飞牛绿联在项目-yaml-中修改) 在原项目 YAML 中替换镜像地址，再拉取并重新部署；保留其余配置。

- **没有项目功能**：核对 UGOS Pro 和 Docker 应用版本；较早的容器界面可能不同，可使用已安装的 Compose 命令行环境。
- **访问不到端口**：确认 NAS IP、项目状态及端口映射；占用时把 `"8383:8383"` 改为 `"18383:8383"` 后重新部署。
- **配置重建后丢失**：编辑原项目的 Compose 文件，保留项目目录，不要只修改临时容器参数。
- **只有一个容器运行**：查看失败服务的日志，确认两个镜像都下载成功；连接排错见 [通用指南](../troubleshooting.md)。

## 多来源配置

使用新版 NAS 模板会创建评论服务和三个独立上游。来源顺序在评论服务的 `REVIEW_API_SOURCE_ORDER` 中调整；旧项目需把新增服务与变量合并到原项目后重新部署，详见 [NAS 多来源与升级](README.md#来源优先级与旧版升级)。
