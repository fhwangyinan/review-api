# HTTP 接口

[文档导航](README.md) · [配置](configuration.md) · [排错](troubleshooting.md)

以下以 `http://localhost:8383` 为例。Workers、反向代理、自定义域名使用相同路径与参数。歌曲、艺人、专辑等查询值需要 URL 编码；curl 使用 `--data-urlencode`，JavaScript 使用 `URLSearchParams`，不要直接拼接包含 `&`、`+` 或非 ASCII 字符的文本。

## 现代接口：GET /comments

| 参数       | 必填     | 默认  | 说明                                                 |
| ---------- | -------- | ----- | ---------------------------------------------------- |
| `title`    | 是       | 无    | 歌曲名称，去除两端空白后不能为空                     |
| `artist`   | 否       | 空    | 艺人署名，建议提供，合作艺人可保留原署名             |
| `album`    | 否       | 空    | 专辑名，元数据不可靠时可以省略                       |
| `duration` | 否       | 未知  | 正数秒数，允许小数；无效值按未提供处理               |
| `sort`     | 否       | `hot` | `hot` 按热度；`latest` 按最新                        |
| `page`     | 否       | `1`   | 从 1 开始的整数                                      |
| `limit`    | 否       | `20`  | 每页 1–100；超出边界时收敛到边界，无法解析时使用 20  |
| `cursor`   | 翻页建议 | 无    | 使用上一次响应的 `nextCursor`；`latest` 第二页起必填 |
| `token`    | 视配置   | 无    | 查询参数方式的访问令牌；也可用 Bearer 请求头         |

4 分 01 秒传 `241`，不要传毫秒或 `4:01`。提供可靠的时长和艺人，比增加不确定的专辑信息更有帮助。接口按曲目匹配，搜索返回并不意味着每个候选都有评论。

### 请求第一页

```bash
curl -G 'http://localhost:8383/comments' \
  --data-urlencode 'title=歌曲名称' \
  --data-urlencode 'artist=艺人名称' \
  --data-urlencode 'duration=241' \
  --data-urlencode 'sort=hot' \
  --data-urlencode 'page=1' \
  --data-urlencode 'limit=20'
```

响应结构示例（字段值仅示意）：

```json
{
  "comments": [
    {
      "commentId": 123,
      "content": "很好听 😆",
      "time": 1700000000000,
      "likedCount": 42,
      "user": {
        "nickname": "听众",
        "avatarUrl": "https://example.com/avatar.jpg"
      },
      "beReplied": []
    }
  ],
  "hotComments": [],
  "total": 120,
  "hasMore": true,
  "nextCursor": "上一次响应返回的完整游标"
}
```

| 字段          | 说明                                                         |
| ------------- | ------------------------------------------------------------ |
| `comments`    | 本页评论数组，保留上游评论对象结构；显示层应容忍可选字段缺失 |
| `hotComments` | 只在 `hot` 第一页且上游提供时返回，独立于 `comments`         |
| `total`       | 上游提供时返回的评论总数，不保证每次都有                     |
| `hasMore`     | 是否可以继续翻页；为 `false` 时停止                          |
| `nextCursor`  | 有下一页时提供；作为不透明字符串原样传回，不解析或修改       |

启用 [多来源模式](sources.md) 后增加顶层 `source`：`netease`、`qq`、`kugou`；全部为空时为 `null`。列表与 `total` 只属于选中的来源。多来源第一页默认在总评论数不足 100 时继续查询，选源规则与开关见 [评论数量阈值](sources.md#评论数量阈值)。新增来源的 `commentId` 为字符串，客户端应把 ID 当作不透明值。QQ 每页最多 50 条；酷狗暂不支持 `sort=latest`，此排序会跳过它继续查询支持的来源。

`time` 是上游毫秒时间戳；旧接口的 `createTime` 使用秒。表情开关只修改文本内容，不改变评论 ID 和时间。上游可能返回重复的热评/普通评论，客户端合并显示时可按 `commentId` 去重。

没有可信匹配时返回 HTTP `200`：

```json
{ "comments": [], "total": 0, "hasMore": false }
```

匹配成功但上游评论列表为空时也可能返回空数组。`200` 代表请求成功，不保证该曲目一定存在可用评论。

### 分页与最新评论

多来源模式下，第二页起所有排序都必须带上一页返回的签名游标；空页或故障不会切换来源。

第二页保留完全相同的 `title`、`artist`、`album`、`duration`、`sort`、`limit`，将 `page` 加一，`cursor` 填上一页的 `nextCursor`。切换歌曲、排序或每页条数时，丢弃旧游标并从第一页开始。首次使用的可选参数如果省略，后续也保持省略。

```bash
curl -G 'http://localhost:8383/comments' \
  --data-urlencode 'title=歌曲名称' \
  --data-urlencode 'artist=艺人名称' \
  --data-urlencode 'duration=241' \
  --data-urlencode 'sort=latest' \
  --data-urlencode 'page=2' \
  --data-urlencode 'limit=20' \
  --data-urlencode 'cursor=这里粘贴相同查询第一页的 nextCursor'
```

上面的游标必须来自 `sort=latest` 的第一页。热度分页也建议始终带签名游标，以固定同一个歌曲来源，避免翻页时重新匹配到别的发行。游标签名同时绑定查询和下一页页码，不能拿第二页的游标跳到第五页。

Node.js 22 中完整的翻页示例：

```js
const endpoint = new URL("http://localhost:8383/comments");
const query = {
  title: "歌曲名称",
  artist: "艺人名称",
  duration: "241",
  sort: "latest",
  limit: "20",
};
const headers = {}; // 开启鉴权时设置 headers.Authorization = `Bearer ${token}`;
let cursor;
for (let page = 1; ; page++) {
  endpoint.search = new URLSearchParams({
    ...query,
    page: String(page),
    ...(cursor ? { cursor } : {}),
  }).toString();
  const response = await fetch(endpoint, { headers });
  const body = await response.json();
  if (!response.ok)
    throw new Error(`${response.status}: ${JSON.stringify(body)}`);
  console.log(body.comments);
  if (!body.hasMore || !body.nextCursor) break;
  cursor = body.nextCursor;
}
```

这会取完全部可访问页面，实际 UI 通常按用户点击加载下一页。最新评论因上游数据变化仍可能存在边界重复，客户端可按 ID 去重。

## 鉴权

`API_USERNAME` 与 `API_PASSWORD` 都为空时不鉴权；只要有一个非空即启用。它们是生成访问令牌的输入，不使用 HTTP Basic 或登录接口。

令牌为以下字符串直接拼接后的 SHA-256 十六进制结果，无分隔符：

```text
API_USERNAME + API_PASSWORD + 上游标识
```

- 使用有效的 `WYY_API_BASE_URL`。运行时去掉两端空白，但**保留结尾的斜杠**参与计算。
- Node.js / 模块未配置地址时：`http://127.0.0.1:3000`。
- 默认双服务 Compose：上游标识是 `http://api-enhanced:3000`，不是浏览器访问的地址。

使用 Node.js 计算默认 Compose 部署的令牌：

```bash
API_USERNAME=friend API_PASSWORD='your-password' node --input-type=module -e \
  "import {createHash} from 'node:crypto'; console.log(createHash('sha256').update(process.env.API_USERNAME+process.env.API_PASSWORD+'http://api-enhanced:3000').digest('hex'))"
```

其他部署将代码中的 `http://api-enhanced:3000` 替换为实际上游字符串；也可以在自己的程序中用 `optionsFromEnv` 和 `createReviewApi`，读取 `api.token`。

现代接口可使用请求头：

```bash
curl -G 'http://localhost:8383/comments' \
  -H 'Authorization: Bearer 这里填写计算得到的令牌' \
  --data-urlencode 'title=歌曲名称' \
  --data-urlencode 'artist=艺人名称'
```

或者添加 `token` 查询参数。两者同时提供时以查询参数为准；若客户端发送了空的 `token=`，正确的 Bearer 也不会覆盖它。URL 参数可能出现在访问日志中，能控制客户端时优先使用请求头。当前跨域头允许 GET；浏览器跨域携带 `Authorization` 会发起预检，需由反向代理补充允许该请求头，或使用同源接入。Node.js、curl 和原生播放器不受浏览器预检限制。

旧版根路径仅支持 `token` 查询参数。上游切换、用户名或密码变化后需要重算令牌；域名或对外端口变化本身不影响令牌。

## 旧接口：GET /

为旧客户端保留原有搜索选择方式与平铺字段，不使用现代 `/comments` 的完整匹配、时长评分和分页流程。新增接入建议使用现代接口。

| 参数          | 说明           |
| ------------- | -------------- |
| `song_name`   | 必填，歌名     |
| `singer_name` | 必填，艺人     |
| `album_name`  | 可选，专辑     |
| `token`       | 开启鉴权时必填 |

```bash
curl -G 'http://localhost:8383/' \
  --data-urlencode 'song_name=歌曲名称' \
  --data-urlencode 'singer_name=艺人名称' \
  --data-urlencode 'album_name=专辑名称'
```

成功响应形如：

```json
{
  "code": 200,
  "msg": "success",
  "body": [
    {
      "nick": "听众",
      "avatarurl": "https://example.com/avatar.jpg",
      "content": "很好听",
      "praiseNum": 42,
      "createTime": 1700000000,
      "commentId": "123",
      "type": 2
    }
  ]
}
```

未找到时 `body: []`。旧接口缺参数返回纯文本 `params error`，鉴权失败也可能返回纯文本。不要把 `/comments` 的 `comments` 字段与这里的 `body` 混用。旧接口没有 `duration`、`sort`、`page` 或现代游标支持。

## 状态码与错误

| HTTP  | 含义                                                  | 建议                                  |
| ----- | ----------------------------------------------------- | ------------------------------------- |
| `200` | 请求成功，可能为空评论                                | 根据 `hasMore` 决定是否翻页           |
| `400` | 缺歌名、排序/页码错误、签名游标无效等                 | 检查参数；游标错误时重载第一页        |
| `403` | 缺少或错误的访问令牌                                  | 核对计算用的上游字符串及鉴权配置      |
| `404` | 路径或请求方法不支持                                  | 使用 `GET /comments` 或兼容的 `GET /` |
| `500` | Node 请求处理异常，或 Workers 缺少/无法初始化上游配置 | 检查配置与运行日志                    |
| `502` | 上游失败或返回格式不符合要求                          | 检查上游连通性与响应内容              |
| `504` | 查询的来源或总预算耗尽，或上游超时                         | 检查网络和冷缓存查询耗时，稍后重试    |

多来源模式中，部分来源为空、部分来源失败且最终没有取得评论时，仍返回错误，不能据此断言所有来源都没有评论。不支持当前排序的来源会被跳过；只有不支持的来源时返回 `501`。

现代接口错误通常是 `{"error":"错误信息"}`。`api-enhanced request failed` 表示上游请求失败或数据格式不符合接口要求。未知路径/方法返回纯文本 `Page not found`。不要假定所有非 200 响应都是 JSON。
