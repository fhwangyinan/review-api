# 文档导航

[返回项目首页](../README.md)

首次使用建议从 Docker 或对应 NAS 教程开始。所有部署方式都通过独立的上游 API 获取数据，使用相同的评论接口与匹配核心。

## 部署

| 运行环境           | 教程                          | 适用方式                                   |
| ------------------ | ----------------------------- | ------------------------------------------ |
| 通用 Docker        | [Docker 部署](docker.md)      | 命令行、Docker Desktop、Linux 服务器       |
| NAS 通用准备       | [NAS 部署说明](nas/README.md) | 配置模板、端口、鉴权、目录和更新           |
| 群晖 DSM           | [群晖教程](nas/synology.md)   | Container Manager 项目                     |
| 飞牛 fnOS          | [飞牛教程](nas/fnos.md)       | Docker 应用的 Compose 项目                 |
| 绿联 UGOS Pro      | [绿联教程](nas/ugreen.md)     | Docker 应用的项目编排                      |
| Cloudflare Workers | [Cloudflare 教程](workers.md) | Fork 后自动部署，连接外部上游              |
| Vercel             | [Vercel 教程](vercel.md)      | Git 导入、Node.js Function 与外部上游      |
| Node.js            | [Node.js 与模块](node.md)     | 源码运行、npm 附件安装、嵌入程序和本地开发 |
| 独立上游 API       | [上游指南](upstream.md)       | 项目文档、部署方式、地址与连通性           |
| 国内镜像下载 | [镜像下载指南](image-mirrors.md) | GHCR 国内通道、四服务镜像替换与 NAS 更新 |
| 镜像发布维护 | [双仓库发布](container-publishing.md) | Docker Hub 凭据、自动发布与镜像验证 |

## 接入与设置

- [多来源](sources.md)：优先级与评论数量阈值、逐级查询、来源固定与两个独立上游的 Vercel 部署。
- [HTTP 接口](api.md)：请求参数、响应、热评/最新、游标分页、访问令牌和旧接口。
- [配置参考](configuration.md)：变量与优先级、别名、表情映射、匹配能力和缓存。
- [域名与访问优化](domains.md)：Vercel / Workers 自定义域名、DNS、函数地域和国内网络测速。
- [日志与保留](logging.md)：请求 ID、诊断级别、滚动文件、保留天数和托管平台差异。
- [排错指南](troubleshooting.md)：空评论、连接失败、令牌、游标、镜像和构建问题。

## 可复制的配置

| 文件                                                    | 使用方式                                  |
| ------------------------------------------------------- | ----------------------------------------- |
| [compose.yaml](../compose.yaml)                         | 默认四服务部署，支持同目录 `.env`         |
| [compose.nas.yaml](../examples/compose.nas.yaml)        | NAS 图形编辑器用的显式配置，不依赖 `.env` |
| [镜像覆盖文件](../examples/compose.mirror.yaml) | 与原 Compose 文件一起加载，仅替换镜像地址 |
| [Compose 环境变量](../examples/compose.env.example)     | 复制为部署目录的 `.env`                   |
| [Node.js 环境变量](../examples/node.env.example)        | 配合 `node --env-file` 使用               |
| [Workers 本地变量](../examples/worker.dev.vars.example) | 复制为源码根目录的 `.dev.vars`            |
| [可选配置文件](../examples/config.conf.example)         | Node.js / Docker 的 `config.conf`         |
| [歌曲别名](../examples/song-aliases.example.json)       | 自定义曲目、艺人和专辑名称                |

NAS 的目录和按钮随系统版本可能变化，平台教程提供操作入口与官方参考；请求参数、服务名和配置含义以本项目文档为准。
