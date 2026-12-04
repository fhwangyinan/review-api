# 配置参考

[文档导航](README.md) · [Docker](docker.md) · [Workers](workers.md) · [Node.js](node.md)

## 运行时变量

| 变量                   | 默认                                                               | 作用与适用环境                                                           |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `WYY_API_BASE_URL`     | Node.js / Docker 为 `http://127.0.0.1:3000`；Workers / Vercel 必填 | Node.js / Docker / Workers / Vercel；外部 api-enhanced 的 HTTP(S) 根地址 |
| `API_USERNAME`         | 空                                                                 | 访问令牌计算字段；与密码都为空时不鉴权                                   |
| `API_PASSWORD`         | 空                                                                 | 任一鉴权字段非空即启用鉴权，不是 Basic Auth                              |
| `REVIEW_API_MAP_EMOJI` | 开启                                                               | `false`、`0`、`off`、`no` 关闭；忽略大小写与两端空白                     |
| `CURSOR_SECRET`        | 根据鉴权与上游配置派生                                             | 可选的非空分页 HMAC 密钥；多个实例保持相同                               |
| `SONG_ALIASES_JSON`    | 未配置                                                             | 以歌曲 ID 为键的别名 JSON 文本                                           |
| `SONG_ALIASES_FILE`    | 未配置                                                             | 仅 Node.js / Docker；别名 JSON 文件路径，优先于 JSON 变量                |
| `PORT`                 | `8383`                                                             | 仅 Node.js / Docker；HTTP 监听端口，绑定 `0.0.0.0`                       |

`WYY_API_BASE_URL` 会去掉两端空白。Node.js 与模块调用未配置时使用本地 api-enhanced 默认地址；Workers / Vercel 未配置时返回 HTTP 500 和明确的缺少上游配置提示。不要填本服务自己的地址或具体的 `/search` 路径。api-enhanced 需要支持歌曲/艺人/专辑搜索、详情、目录和评论等接口；普通的 JSON 评论数组或 HTML 页面不能代替 api-enhanced。

`CURSOR_SECRET` 不需要设置也能分页；如需自行配置，使用非空随机值，不要用空字符串占位。修改密钥会使旧游标失效；没有自定义密钥时，修改鉴权或上游标识同样会改变签名。

### 各环境在哪里配置

| 环境           | 方法                                             | 示例                                        |
| -------------- | ------------------------------------------------ | ------------------------------------------- |
| Vercel         | 项目环境变量，变更后重新部署                     | [Vercel 教程](vercel.md#3-添加环境变量)     |
| Workers 生产   | 控制台 Variables and Secrets；或 Wrangler Secret | [Workers 教程](workers.md#3-填写运行时变量) |
| Workers 本地   | 仓库根目录 `.dev.vars`                           | [示例](../examples/worker.dev.vars.example) |
| Docker Compose | YAML 的 `environment`，可从同目录 `.env` 插值    | [示例](../examples/compose.env.example)     |
| Node.js        | 进程环境；或 `node --env-file=.env dist/node.js` | [示例](../examples/node.env.example)        |

Compose 示例使用 `REVIEW_API_PORT`、`REVIEW_API_USERNAME`、`REVIEW_API_PASSWORD` 作为 YAML 的输入名，再映射到容器端口和 `API_USERNAME` / `API_PASSWORD`。直接运行 Node.js 或 Workers 时不要使用这些 Compose 专用输入名。

### Node.js 配置文件

Node.js 会读取**当前工作目录**的 `config.conf`。文件可不存在，不会自动生成。[完整示例](../examples/config.conf.example)：

```ini
[api]
default_port=8383
username=
password=
wyy_api_base_url=http://127.0.0.1:3000
```

只支持上述四个键。进程环境变量优先，显式空值也优先。例如 `API_USERNAME=""` 会覆盖文件里的用户名。Docker 示例已经注入空鉴权变量，想使用文件里的鉴权时需要移除对应的环境变量，或直接用环境变量配置。

其他配置使用环境变量；文件不是通用 INI 配置库，值不使用引号包裹，不在值后添加行内注释。`SONG_ALIASES_FILE` 指定时会覆盖 `SONG_ALIASES_JSON`，文件读取失败或 JSON 无效会导致启动失败。

## 自定义别名

从 [song-aliases.example.json](../examples/song-aliases.example.json) 复制并修改：

```json
{
  "123456789": {
    "titles": ["自定义歌名", "Custom Song Title"],
    "artists": ["艺人译名", "Artist Alias"],
    "albums": ["专辑别名"]
  }
}
```

示例 ID 只是格式占位，必须替换成实际的上游歌曲 ID。ID 应为正整数；三个字段均可省略，提供时必须是字符串数组，空名称会被忽略。每个条目的别名绑定这首歌曲，不是对所有艺人的全局同义词替换。

Workers / Vercel 将整个 JSON 文本填入 `SONG_ALIASES_JSON`。Node.js 可选择 JSON 变量或 `SONG_ALIASES_FILE`；Docker 挂载文件方式见 [Docker 文档](docker.md#自定义别名和配置文件)。Node.js 修改后重启，Workers 修改变量后保存/部署。

别名用于补充本地与上游的名称差异，不会凭空产生上游不存在的歌曲或评论。加入 ID 前，先在上游核对歌曲、艺人和版本，避免把翻唱或现场条目当作原版别名。

## 表情映射

默认将已知的 `[大笑]` 等文字表情标签替换为 Unicode emoji；未知标签保留原文。映射用于现代接口的评论和引用回复，旧接口的评论正文也会处理。只是显示转换，不增加表情图片，也不保证不同系统显示完全一致。

常见同义标签、多多 / 西西 / 云系列及网络用语均使用同一张映射表；不同标签可以对应相同 emoji，已支持的标签保持原有结果。

关闭方式：运行时设置 `REVIEW_API_MAP_EMOJI=false`。完整映射表在 [src/emoji.ts](../src/emoji.ts)，模块调用方也可使用 `mapCommentEmoji` 和 `mapCommentListEmoji`。

## 匹配方式与能力范围

1. 统一规范名称，读取上游主名称、译名、别名和本地别名，组合歌名/艺人进行有限搜索。
2. 补充候选详情，综合歌名、艺人、时长和专辑打分。基础权重依次为 `35 / 30 / 30 / 5`；按秒取整的小误差会被容忍。分数不是“正确概率”，还需检查身份与版本证据。
3. 按歌曲身份、艺人 ID、录音与版本证据分组。同名歌曲、现场、混音、重录等不会单凭文字相似或评论量混在一起；专辑不同也不直接判为不同录音。
4. 在可信录音组内探测评论来源，优先选择已探测到的有评论、评论较多的条目。探测数量和耗时有限，不是全曲库扫描，也不保证找到全网评论最多的发行。
5. 缺少可信结果时可补查艺人/专辑目录；第一页为空或遇到可重试错误时，仅回退到同一可信录音的其他来源。无法可信判定时返回空评论。

歌名一侧附带说明、另一侧省略说明时，分组会复用评分阶段已认可的歌名证据；通过艺人 ID、时长及版本等检查后，才允许归入同一评论组。不会直接删除所有括号内容，也不因评论数量多就跳过冲突检查。

大小写、全半角和繁简字不需要逐条配置。假名和韩文可以转写成罗马字辅助匹配，但不是任意语言翻译器：含汉字的日文读音、任意英文译名、昵称等仍需要上游别名或自定义别名。时长非常重要，但相近时长也不能证明两个不同艺人的同名歌是同一录音。

## 缓存与请求预算

成功的歌曲匹配在进程/Worker 实例内缓存约 15 分钟，最多 128 项；评论数量探测缓存约 5 分钟，最多 256 项。相同进行中的请求会合并，减少重复查询。它不是数据库，不持久化用户曲库或评论历史。

现代 `/comments` 的搜索与评论回退共享六秒预算。内存缓存回收、部署更新、不同实例等可能导致重新请求上游。签名游标会固定选中的歌曲 ID，不要求翻页落在同一个实例；各实例的上游与签名配置须一致。
