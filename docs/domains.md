# 自定义域名与访问优化

[文档导航](README.md) · [Vercel 部署](vercel.md) · [Cloudflare 部署](workers.md) · [上游 API](upstream.md)

自有域名可作为独立、便于维护的接口入口；当默认平台域名在某些网络中解析或访问不顺畅时，值得单独验证自己的域名。是否更快取决于 DNS、运营商链路、平台入口、函数执行位置以及上游响应，不能只凭域名绑定成功判断。

```text
客户端 → DNS / HTTPS / 平台入口 → 评论函数 → 上游 API
```

## 先区分两种域名接入

| 运行平台           | 绑定方式                      | DNS / 流量路径                                                                         | 详细步骤                                    |
| ------------------ | ----------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------- |
| Vercel             | 在评论项目的 Domains 添加域名 | 在自己的 DNS 服务商按面板配置；使用 Cloudflare DNS 时先用 DNS only（灰云）建立直达基线 | [Vercel 域名](vercel.md#5-绑定自己的域名)   |
| Cloudflare Workers | 在 Worker 添加 Custom Domain  | 需要可用的 Cloudflare 区域，由平台管理对应 DNS、证书和 Worker 路由                     | [Workers 域名](workers.md#5-绑定自己的域名) |

Vercel 子域名通常使用项目专属 CNAME，根域名通常使用 A 记录；以面板当前值为准。[Vercel 域名文档](https://vercel.com/docs/domains/working-with-domains/add-a-domain)

Cloudflare 的灰云只提供 DNS，橙云会代理 HTTP/HTTPS，属于不同流量路径。Vercel 外层叠加代理并非默认推荐配置，也不能等同于国内加速。[Cloudflare 代理状态](https://developers.cloudflare.com/dns/proxy-status/) · [Vercel 反向代理说明](https://vercel.com/kb/guide/can-i-use-a-proxy-on-top-of-my-vercel-deployment)

## 评论域名与上游域名

可以分别使用两个子域名：

| 用途               | 示例                                  | 配置位置             |
| ------------------ | ------------------------------------- | -------------------- |
| 客户端访问评论服务 | `https://review.example.com/comments` | 播放器的评论接口地址 |
| 评论函数请求上游   | `https://api.example.com`             | `WYY_API_BASE_URL`   |

只给评论服务换域名，上游及其他鉴权配置不变时，令牌和游标不依赖对外域名，不需要重算令牌。若上游地址也改变，需更新 `WYY_API_BASE_URL`、重新部署、重算启用鉴权时的访问令牌，并重新获取第一页。

给上游绑定自己的域名不会消除其冷启动或查询时间。应从评论函数所在环境确认上游可访问，浏览器在本地能打开上游首页不等于函数能正常请求它的接口。

## 建议的优化顺序

1. **先确认原部署正常**：通过平台日志、接口状态码与真实查询排除配置错误，再对比域名。
2. **绑定独立子域名**：完成 DNS 和 HTTPS，保留默认平台域名用于对照测试。
3. **比较入口耗时**：同一客户端、同一网络，用不查询上游的入口检查比较解析、连接与首字节时间。
4. **比较完整查询**：使用相同歌曲参数测量，多次记录并区分冷启动和热缓存。
5. **再调整后端位置**：评估评论函数与上游之间的链路，分别调整相关项目后重新测量。

Vercel 可在账号支持范围内选择函数地域；Workers 可评估 Placement。它们都与域名的 DNS 配置分开管理，具体操作见各自部署教程。仓库保留通用默认值，不对所有用户统一指定香港或其他地区。

## 如何测量

下面命令适用于 Linux / macOS 等 curl 环境，Windows 可使用 `curl.exe` 并按自己的终端调整换行。将示例域名换成实际域名，在国内实际使用的网络上分别执行；这些是测量模板，不是本项目对国内线路的实测结果。

### 入口检查

```bash
curl -sS --connect-timeout 5 --max-time 15 \
  -o /dev/null \
  -w 'code=%{http_code} dns=%{time_namelookup} connect=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' \
  'https://review.example.com/comments'
```

再把地址替换为同一部署的默认域名比较。正确配置后，无参数、未开启鉴权时的预期状态是 `400`，开启鉴权且无令牌时是 `403`；不能把这些状态当作网络失败。本项不查询上游，但仍包含函数冷启动、初始化和返回响应的时间，不是纯网络延迟。

curl 的上述时间均为从请求开始累计的秒数。`connect - dns` 可粗略观察连接阶段，`tls - connect` 可粗略观察 TLS 阶段；TTFB 包含网络与服务处理，不能直接当作 CPU 时间。

### 完整评论查询

```bash
curl -sS --connect-timeout 5 --max-time 15 \
  -G 'https://review.example.com/comments' \
  --data-urlencode 'title=歌曲名称' \
  --data-urlencode 'artist=艺人名称' \
  --data-urlencode 'duration=241' \
  -o /dev/null \
  -w 'code=%{http_code} ttfb=%{time_starttransfer} total=%{time_total}\n'
```

开启鉴权时按 [接口文档](api.md#鉴权) 添加相同的令牌。确保两组测试的参数和鉴权一致。需要诊断空评论时，去掉 `-o /dev/null` 查看 JSON，`200` 本身不保证有匹配结果。

建议记录默认域名与自定义域名各多次的状态、耗时及超时次数；覆盖实际使用的运营商和不同时段。首个查询可能触发冷启动和匹配补查，后续查询可能命中实例内缓存，不应把不同条件直接作为加速比例。

## 根据结果排错

| 表现                         | 优先检查                                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| 域名解析失败                 | 权威 DNS 是否生效、主机记录名和记录值、是否有冲突记录；可用 `nslookup review.example.com` 检查 |
| HTTPS 失败                   | 域名是否已绑定正确项目、证书是否就绪、记录是否为平台当前要求的值                               |
| 自定义域名返回平台 404       | 项目或 Worker 的绑定关系，而不只是 DNS 是否指向平台                                            |
| 默认域名正常、自定义域名失败 | DNS、证书、额外代理或域名保护设置                                                              |
| 入口返回快，完整查询很慢     | 函数到上游的链路、上游自身查询、冷启动，以及是否触发匹配补查                                   |
| 返回登录页、验证码或 HTML    | Vercel Deployment Protection、Cloudflare Access 或代理挑战是否适合原生 API 客户端              |
| 出现 `502` / `504`           | 查看评论函数和上游日志；仅更换评论域名不能修复上游错误                                         |

反向代理应保留完整查询参数、`Authorization` 请求头和 JSON 响应。评论包含分页与鉴权，不应为了展示低延迟而强制忽略缓存控制、对接口启用整页缓存。Vercel 入口已返回 `Cache-Control: no-store`，自建代理也应尊重响应策略。

普通域名绑定不会自动启用 Cloudflare China Network；该网络属于单独的 Enterprise 订阅，不能据此承诺大陆节点或国内访问速度。[Cloudflare 官方说明](https://developers.cloudflare.com/china-network/)
