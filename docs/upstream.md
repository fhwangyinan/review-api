# 上游 API 指南

[文档导航](README.md) · [Docker](docker.md) · [Cloudflare](workers.md) · [Vercel](vercel.md)

评论服务负责匹配与输出，通过上游 API 获取搜索结果、曲目详情和评论。当前配套上游为 **api-enhanced**，默认 Compose 已包含该服务；其他环境需要自行准备兼容的上游。

## 上游官方文档

| 需要了解           | 链接                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| 项目与完整说明     | [api-enhanced 仓库](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced)                      |
| 接口与配置         | [上游在线文档](https://neteasecloudmusicapienhanced.js.org/)                                           |
| Docker 运行方式    | [上游 Docker 部署说明](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#docker-部署说明)   |
| 托管平台部署       | [上游 Vercel 部署说明](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#vercel-一键部署)   |
| 在线文档无法访问时 | [文档源码](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/main/public/docs/home.md) |

上游的环境要求、登录、会话、代理和平台配置以其维护者的文档为准。本项目不内置上游协议实现，不接管上游的登录状态。

Docker Compose 默认使用上游推荐的 Docker Hub 镜像 `moefurina/ncm-api:latest`，另有 GHCR 地址 `ghcr.io/neteasecloudmusicapienhanced/ncm-api:latest` 可选。镜像路径以 [上游 Docker 部署说明](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced#docker-部署说明) 为准。

## 选择部署方式

| 评论服务运行位置          | 上游放在哪里                    | `WYY_API_BASE_URL` 示例                |
| ------------------------- | ------------------------------- | -------------------------------------- |
| 默认 Docker / NAS Compose | 同一项目内部网络                | `http://api-enhanced:3000`，模板已配置 |
| Node.js 本机运行          | 本机已启动的上游                | `http://127.0.0.1:3000`                |
| 连接现有服务              | 从评论服务可访问的主机/域名     | `https://api.example.com`              |
| Vercel Function           | Vercel 网络可访问的独立部署     | `https://api.example.com`              |
| Cloudflare Workers        | Cloudflare 网络可访问的独立部署 | `https://api.example.com`              |

填上游的根地址，保留自己部署所需的路径前缀，不要附加 `/search`、`/comments` 等接口路径。这个地址不是播放器连接的评论服务地址。

默认 Compose 没有将上游的 `3000` 端口暴露到宿主机。因此，Worker 不能直接复用 `http://api-enhanced:3000`；需要为上游提供 Worker 可访问的入口，或按上游文档另行部署。局域网 IP、NAS 文件分享链接以及需要浏览器登录的网页也不能直接作为上游地址。

## 验证上游

从能够访问上游的环境执行，将地址换成实际部署地址：

```bash
curl -G 'https://api.example.com/search' \
  --data-urlencode 'keywords=歌曲名称 艺人名称' \
  --data-urlencode 'type=1' \
  --data-urlencode 'limit=1'
```

应返回接口 JSON，而不是登录页或 HTML 错误页。搜索无结果时也可能返回合法 JSON，不能只以歌曲数组是否非空判断连通性。

评论服务还需要详情、艺人/专辑目录和评论等接口，仅有一个自定义评论数组的 HTTP 服务不能替代完整上游。上游可以使用路径前缀，反向代理需保留路径、查询参数和正常的 JSON 响应。

## 切换上游

修改 `WYY_API_BASE_URL` 后重建容器或重新部署对应的托管服务。启用鉴权时，令牌计算使用上游地址，切换地址后应同步重算；旧游标也应丢弃并重新获取第一页。详见 [鉴权](api.md#鉴权) 与 [配置参考](configuration.md)。

上游也可以绑定自己的域名；播放器访问的评论域名与 `WYY_API_BASE_URL` 分别配置。域名切换及链路优化见 [域名与访问优化](domains.md#评论域名与上游域名)。

## 与上游缓存配合

当前上游默认对 HTTP 200 请求启用两分钟缓存，部署时的实际版本和自定义配置以 [上游代码](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/main/server.js) 为准。本服务的短期内存缓存减少对上游的调用；上游缓存继续减少对数据源的调用，两层可以同时使用。

不需要关闭上游缓存，也不需要给正常查询追加随机时间戳。每次使用不同 URL 会降低上游缓存命中率，增加实际取数次数。本服务不主动添加绕过缓存的参数。

两层缓存会增加内容刷新延迟。本服务默认缓存热评 60 秒、最新评论 15 秒，并尊重上游更短的 HTTP 缓存期限；详情见 [缓存与请求预算](configuration.md#缓存与请求预算)。它只减少重复读取，不限制整个服务的请求速率；大量不同歌曲或多个托管实例仍可能产生较多上游请求。

## 可选多来源部署

默认保持单来源。QQ 与酷狗各部署为独立服务，再在评论服务中配置地址及查询顺序；完整步骤、支持的接口与限制见 [多来源与独立上游部署](sources.md)。Vercel 的 Root Directory 分别选择 `upstreams/qq` 与 `upstreams/kugou`，评论服务继续使用仓库根目录。
