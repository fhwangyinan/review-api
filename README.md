# 歌曲评论接口

通过 HTTP 查询网易云音乐的歌曲评论，适用于支持自定义评论接口的播放器、网页和脚本。服务根据歌名、艺人、专辑和时长匹配录音，支持热评、按时间排序和分页。

## 快速部署

可以部署在 Linux 服务器、虚拟机、支持容器的 NAS，或运行 Docker Desktop 的 macOS 和 Windows 电脑上。服务提供 `linux/amd64` 和 `linux/arm64` 镜像。先确认 `docker compose version` 能正常执行。[Docker Compose 安装说明](https://docs.docker.com/compose/install/)

将 [compose.yaml](compose.yaml) 保存到部署目录，在该目录运行以下命令。使用图形化容器管理器时，可以把同一个 Compose 文件导入为项目并启动。

```sh
docker compose up -d
docker compose ps
```

默认启动两个服务。`review-api` 提供评论接口，通过 Compose 内部网络访问 `api-enhanced`。宿主机只映射 `review-api` 的 `8383` 端口。

| 从哪里访问 | 接口地址 |
| --- | --- |
| 部署服务的电脑 | `http://127.0.0.1:8383/comments` |
| 同一局域网的其他设备 | `http://部署主机的局域网IP:8383/comments` |
| 同一个 Compose 网络里的其他容器 | `http://review-api:8383/comments` |

服务端口可以用下方的 `.env` 改。测试是否能连通时，可以先请求 `http://127.0.0.1:8383/comments`。默认配置下收到 HTTP `400` 和 `title is required`，说明评论服务已启动。

### 更新和查看日志

```sh
docker compose up -d
docker compose logs --tail=100 review-api api-enhanced
```

示例 Compose 使用 `latest` 和 `pull_policy: always`，每次执行 `up` 会检查镜像，有更新时重建对应容器。更新 Compose 文件中的环境变量后，也用 `up -d` 应用新配置。

## 配置

在 `compose.yaml` 同目录创建 `.env`，只填要调整的项目即可。支持环境变量的图形化管理器也可以直接设置这些变量。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `REVIEW_API_PORT` | `8383` | 宿主机访问端口。例如设置为 `9080` 后，客户端地址也改用 `9080`。 |
| `REVIEW_API_MAP_EMOJI` | `true` | 把评论、热评和引用回复里的常用标签转成 emoji。设为 `false` 保留原始标签。 |
| `REVIEW_API_USERNAME` | 空 | 可选的鉴权用户名。 |
| `REVIEW_API_PASSWORD` | 空 | 可选的鉴权密码。 |

例如，在宿主机使用 `9080` 端口并保留原始表情标签。

```dotenv
REVIEW_API_PORT=9080
REVIEW_API_MAP_EMOJI=false
```

表情映射默认开启，支持常用标签、网页版经典表情和多多、西西等扩展标签。例如 `[红心][笑哭了][多多捂脸]` 会显示成 ❤️😂🤦。未收录的标签和语音评论提示会保留原文。

### 使用已有的上游服务

如果已有运行中的 `api-enhanced`，可以在 `compose.yaml` 的 `review-api.environment` 中把 `WYY_API_BASE_URL` 改成评论容器能访问的上游地址，例如 `http://192.168.1.20:3000`。然后仅启动评论服务。

```sh
docker compose up -d --no-deps review-api
```

连接另一台机器上的服务时，填写那台机器的地址和端口。容器里的 `127.0.0.1` 指向容器自身。

### 可选鉴权

需要鉴权时，在 `.env` 中同时设置 `REVIEW_API_USERNAME` 和 `REVIEW_API_PASSWORD`，再运行 `docker compose up -d review-api`。请求头使用 `Authorization: Bearer <令牌>`。令牌是用户名、密码和容器中实际使用的 `WYY_API_BASE_URL` **按顺序拼接后**计算的 SHA-256 十六进制值。默认上游地址为 `http://api-enhanced:3000`。

下面的 Shell 示例使用演示凭据，替换成 `.env` 里的实际值后执行。

```sh
review_username='my-user'
review_password='my-password'
review_upstream='http://api-enhanced:3000'
review_token=$(printf '%s' "${review_username}${review_password}${review_upstream}" | openssl dgst -sha256 | awk '{print $NF}')
curl -G 'http://127.0.0.1:8383/comments' \
  -H "Authorization: Bearer $review_token" \
  --data-urlencode 'title=Viva la Vida' \
  --data-urlencode 'artist=Coldplay'
```

## 查询评论

支持自定义评论接口的客户端可填写 `http://部署主机地址:8383/comments`。直接调用时，对 `/comments` 发送 `GET` 请求。

下面是 Bash/Zsh 示例。使用 Windows PowerShell 时，可以调用 `curl.exe`，将参数写在同一行。

```sh
curl -G 'http://127.0.0.1:8383/comments' \
  --data-urlencode 'title=Viva la Vida' \
  --data-urlencode 'artist=Coldplay' \
  --data-urlencode 'album=Viva La Vida or Death and All His Friends' \
  --data-urlencode 'duration=242' \
  --data-urlencode 'sort=hot'
```

| 参数 | 用途 |
| --- | --- |
| `title` | 必填。歌曲标题。查询现场版、混音版或电台剪辑版时，保留标题中的版本标记。 |
| `artist` | 可选。表演艺人。建议传入主艺人，以区分同名歌和翻唱。 |
| `album` | 可选。专辑名称，帮助区分不同发行或录音。 |
| `duration` | 可选。歌曲时长，单位为秒，支持小数。能帮助区分长短版。 |
| `sort` | 可选。`hot` 按热度，`latest` 按时间。默认 `hot`。 |
| `page` | 可选。从 `1` 开始，默认 `1`。 |
| `limit` | 可选。每页条数，范围为 `1` 到 `100`，默认 `20`。 |
| `cursor` | 翻页时填上页返回的 `nextCursor`。按时间排序从第二页开始必须传。 |

匹配使用歌名、完整艺人署名、专辑和时长，支持繁简字、日文假名、韩文及上游收录的译名和别名。遇到括号或破折号后的附注会优先比较完整名称，并用其他元数据核实简化名称的匹配。已知的现场、重录和内容分级冲突会参与版本判断。

歌名、艺人和专辑共用名称规范化和别名字段读取，兼容大小写、全半角、标点、繁简字，以及假名或韩文的罗马字转写。混合文字也会生成对应的比较形式。上游的 `alias`、`alia`、`aliases`、`tns`、`transNames`、`transName`、`trans` 字段均可提供名称证据。罗马字转写的证据弱于原文或上游明确提供的别名；日文汉字的读音和任意译名无法仅凭字符自动推断，仍需要上游数据或本地别名补充。

查询艺人目录时，主名称、译名和别名共同参与候选筛选。例如「西野加奈」「西野カナ」「Kana Nishino」可通过上游别名关联到同一艺人 ID。同名候选优先核对歌曲标题、版本、艺人 ID，以及传入时长时两秒以内的时长证据；多个艺人都符合时不凭评论量决定身份。缺少歌曲证据时保留曲库规模明显领先的目录回退，否则最多并行核查三个候选的热门歌曲。艺人查询结果缓存五分钟、最多 128 项，缓存保留全部候选，每首歌独立消歧。

歌名、艺人、时长、专辑的基础权重分别为 35、30、30、5。版本标记只出现在专辑字段时，歌名、完整艺人署名和时长高度一致的录音室版本可以作为回退。歌名中明确指定的版本继续优先。

时长匹配会考虑客户端按秒取整的误差，并随时长差连续降分。候选统一评分后按录音组比较，分数接近时才补查发行信息。短标题的少量错字可由明确的艺人和时长证据辅助匹配。版本同义词使用集中词表，例如 Acoustic、Unplugged 和不插电会归入同一属性。多个属性可以同时存在，标题和专辑中的属性会共同参与匹配。现场年份和重制年份分别记录，标签顺序不影响匹配。具体混音名、地点和年份继续参与区分。

搜索结果有多个发行条目时，服务会先判断它们是否属于同一录音。缺少可信候选时会尝试艺人或专辑目录。专辑目录未找到对应发行时，会检查艺人热门歌曲；仍缺少同名候选时，再查询该艺人按热度排序的前 100 首歌曲。同一录音有多个可信条目时，按每批三个查询评论数。当前批次都没有查到评论时，在查询时限内继续下一批，最多检查十二个条目，选择已检查条目中评论最多的来源。首选来源的第一页明确为零评论，或遇到可重试的服务错误时，会补查同一录音的其他条目。翻页继续使用首页确定的来源。查找、评论获取和回退共享六秒总时限，超时返回 HTTP `504`。

### 返回与分页

- `comments` 是当前页的评论数组。没有匹配到可信录音或没有评论时，返回空数组。
- `hotComments` 是额外的精选热评，可能出现在按热度查询的第一页。
- `total` 是上游提供的评论总数，可能省略。
- `hasMore` 为 `true` 时，将 `page` 加一，并把 `nextCursor` 原样传给 `cursor`。后续页面保持歌名、艺人、专辑、时长、排序和每页条数一致。换歌或改排序后，从第一页重新查询。

## 本地歌曲别名

上游未收录的译名、罗马字或专辑别名，可以按确定的上游歌曲 ID 写入 `song-aliases.json`。`titles`、`artists` 和 `albums` 均可按需填写。

```json
{
  "123456": {
    "titles": ["歌曲译名", "罗马字歌名"],
    "artists": ["艺人别名"],
    "albums": ["专辑译名"]
  }
}
```

把 JSON 放在部署目录，再添加同目录的 `compose.override.yaml`。使用图形化编辑器时，也可以把下面的配置合并到 `review-api` 服务中。

```yaml
services:
  review-api:
    environment:
      SONG_ALIASES_FILE: /app/song-aliases.json
    volumes:
      - ./song-aliases.json:/app/song-aliases.json:ro
```

首次挂载时运行 `docker compose up -d review-api`。之后只修改 JSON 内容时，运行 `docker compose restart review-api` 重新读取。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| 无法连接 | 用 `docker compose ps` 查看服务状态，检查实际映射端口和访问地址。其他设备应使用部署主机的 IP 或域名。 |
| HTTP `400` | 检查是否传了 `title`，以及 `sort`、`page`、`cursor` 是否有效。翻页游标失效时从第一页重新查询。 |
| HTTP `403` | 检查请求头是否带有 Bearer 令牌，并确认计算令牌时使用的是实际的 `WYY_API_BASE_URL`。 |
| HTTP `502` 或 `504` | 查看两个服务的日志，确认评论容器能访问上游，上游也能发起搜索和评论请求。 |
| HTTP `200` 但评论为空 | `no_candidate` 表示未找到相符候选，`below_threshold` 表示匹配证据不足，`duration_mismatch` 表示同名同艺人的候选均与输入时长明显不符，`version_conflict` 表示找到了同名歌曲但版本证据无法匹配，`ambiguous_recording` 表示多个录音仍无法区分。该日志会列出主要候选的编号、匹配分项和时长差。`matched_no_comments` 表示已匹配歌曲但没有可返回的评论。补充艺人、专辑或时长有助于区分录音。 |
