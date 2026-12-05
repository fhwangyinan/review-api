# 多来源逐级查询

[文档导航](README.md) · [配置](configuration.md) · [Vercel](vercel.md) · [接口](api.md)

每次请求只返回一个来源。按环境变量指定的顺序逐一匹配曲目并读取评论：前一来源没有可信曲目、评论为空或临时不可用时，再查询下一来源；一旦拿到评论就停止。不会合并平台列表，也不会因为后面的平台评论更多而跳过前面的有效结果。

## 环境变量

在评论服务中配置：

```dotenv
REVIEW_API_SOURCE_ORDER=netease,qq,kugou
WYY_API_BASE_URL=https://api.example.com
QQ_API_BASE_URL=https://qq-api.example.com
KUGOU_API_BASE_URL=https://kugou-api.example.com
```

名称为固定的小写标识，顺序从左到右。例如 `qq,netease,kugou` 优先查 QQ；`qq,kugou` 只查这两个来源。忽略大小写与两端空白，不允许空列表、未知名称或重复来源。启用的每个来源必须配置对应地址。

程序未配置 `REVIEW_API_SOURCE_ORDER` 时，保持旧版单来源行为；新版 Docker/NAS 模板会显式填写三个来源的顺序。仅填写新增上游地址不会自动启用。环境变量变更后，Docker 重建容器、Node.js 重启进程、Vercel/Workers 重新部署。

v1.5.0 起，[默认 Docker Compose](../compose.yaml) 和 [NAS 模板](../examples/compose.nas.yaml) 已包含四个服务及以上环境变量，默认按三个来源逐级查询。现有双服务项目需按 [升级说明](docker.md#来源顺序与旧版升级) 合并新增服务与变量；也可连接已部署的外部上游。不要把上游地址指向评论服务自身；地址必须是根地址，不包含 `/comments` 等路径。

## 查询和翻页

- 名称规范化、版本校验及歌名/艺人/时长/专辑评分复用现有匹配器。不同来源分别匹配，ID 和缓存不互通。
- 现代 `/comments` 返回顶层 `source`。旧根路径接口也按同一优先级查询，并保留原有 `body` 评论字段。
- 第一页选择来源后，`nextCursor` 会签名绑定来源、查询、下一页与上游地址。第二页起所有排序都要携带它；空页和临时错误不会切换来源。
- 修改顺序、地址或游标密钥后，从第一页重新加载。未启用多来源时，原有接口与游标保持兼容。
- 每个来源最多使用十秒查询预算。全部三个来源均超时时，完整请求可能接近三十秒；代理和客户端需要允许这个等待时间。正常命中较早来源时，不等待后面的来源。
- 全部确认为空时返回空数组和 `source: null`；只有故障且没有有效空结果时返回错误，不会伪造评论。

## 能力差异

| 来源 | 搜索与匹配 | 默认评论列表 | 最新排序 | 翻页 |
| --- | --- | --- | --- | --- |
| `netease` | 现有完整搜索与目录补查 | 支持 | 支持 | 签名游标 |
| `qq` | 歌曲搜索、公共艺人信息、名称与时长校验 | 支持 | 支持 | 上游 SeqNo 封装进签名游标 |
| `kugou` | 歌曲搜索、名称与时长校验 | 支持，由上游决定热度/推荐顺序 | 暂不支持，查询 `latest` 时跳过 | 上游页码封装进签名游标 |

QQ 每页最多 50 条，酷狗最多 100 条，实际返回可以少于请求数量。新增来源暂未接入目录补查；默认来源的自定义数字 ID 别名不会套用于另一个平台。未知表情标签原样保留，已有表情映射对所有来源统一生效。

## Docker 镜像

| 服务 | 发布镜像 | 容器端口 |
| --- | --- | --- |
| 评论服务 | `ghcr.io/fhwangyinan/review-api:latest` | 8383 |
| QQ 只读上游 | `ghcr.io/fhwangyinan/review-api:qq-latest` | 3000 |
| 酷狗只读上游 | `ghcr.io/fhwangyinan/review-api:kugou-latest` | 3000 |

三个镜像均提供 `linux/amd64`、`linux/arm64`。镜像放在同一个公开仓库，使用不同标签：主服务 `latest` / `1.5.0`，QQ 上游 `qq-latest` / `qq-1.5.0`，酷狗上游 `kugou-latest` / `kugou-1.5.0`。已有 api-enhanced 可复用。两个新增上游只提供本项目需要的公开只读接口，不是第三方完整上游项目的通用替代品。[Docker 教程](docker.md) 包含直接启动、外部上游、升级和本地构建方法。

## 在 Vercel 部署两个新增上游

保持分层：客户端 → 评论服务 → 三个独立上游。已有 api-enhanced 可继续使用，不需要替换。

本仓库的 `upstreams/qq` 与 `upstreams/kugou` 是两个独立 Node.js 应用，各自有依赖锁文件、Web handler 和 `vercel.json`。它们只开放匿名搜索、评论读取等必要的只读接口，不提供登录、评论发布或账户操作。

1. Fork 本仓库。在 Vercel 新建 QQ 上游项目，选择自己的仓库，**Root Directory 填 `upstreams/qq`**。
2. Framework Preset 使用 Other，Node.js 使用 22.x。安装命令、路由和函数时限由目录中的配置提供，直接部署。
3. 新建另一个项目，Root Directory 填 `upstreams/kugou`，其余步骤相同。
4. 从评论服务所在环境检查两个**生产域名**的 `/`，应返回 JSON 状态与可用接口。部署保护必须允许评论服务访问；个人受保护预览链接不能直接用作公共上游。
5. 在原有评论项目添加 `QQ_API_BASE_URL`、`KUGOU_API_BASE_URL`、`REVIEW_API_SOURCE_ORDER`，保留现有 `WYY_API_BASE_URL`。选中 Production，并按需要添加到 Preview。
6. 重新部署评论服务。查询实际曲目，确认 `source` 与预期一致，再用 `nextCursor` 检查第二页。

后续修改上游目录需要分别重新部署对应项目，主服务部署不会替代两个上游部署。使用 Git 导入可随自己的仓库更新；直接源码上传产生的部署需要手动重新上传或在面板重新连接 Git。自定义域名见 [域名配置](domains.md)。

### 上游组件

QQ 使用 [qq-music-api](https://github.com/yakult-green-tea/qq-music-api) 的固定 npm 版本；酷狗使用 [KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi) 的固定提交。完整功能和平台自部署方法分别见 [QQ 上游文档](https://github.com/yakult-green-tea/qq-music-api/tree/main/docs) 与 [酷狗上游文档](https://github.com/MakcRe/KuGouMusicApi/blob/main/docs/README.md)。

本仓库的 QQ 只读入口修正了评论计数请求结构，并使用真实 SeqNo 续页；使用其他上游部署时应确认接口与这些字段兼容。不能直接用其他同名 API 项目替换地址，因为搜索、ID 和评论响应结构可能不同。

## 多人使用与缓存

主服务继续使用实例内短期缓存和相同请求合并。新增只读上游也有有限内存缓存：有效结果通常 60 秒、最新评论 15 秒、空列表 5 秒；最多 64 项，每项最多 128 KiB。不会把认证信息或平台 Cookie 放入主服务缓存。

两个新增上游每个暖实例最多同时执行 2 个不同请求，发起间隔至少 400 毫秒；忙时返回 `503` 和 `Retry-After`，不持续重试。主服务在第一页可继续下一个来源。相同请求会合并，不额外占用并发。

这些都是实例内措施，不是跨实例限流；Vercel 扩容后不能保证平台出口的全局请求上限，也不能保证永远不会遇到平台风控。先复用缓存与顺序查询，有评论就停止；面向更大流量时应在入口增加整体限流，或把上游部署在可控制出口和并发的服务器。无需 Redis。
