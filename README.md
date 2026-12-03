# 歌曲评论接口

## 部署

将 [compose.yaml](compose.yaml) 导入 NAS 的 Docker 管理器，或在文件所在目录运行：

```sh
docker compose up -d
```

Compose 会在每次执行 `docker compose up -d` 时拉取两个服务的最新镜像，并用新镜像更新容器。评论接口地址为 `http://NAS_IP:8383/comments`，将 `NAS_IP` 换成实际的 NAS 地址。需要改端口时，在同目录的 `.env` 中设置 `REVIEW_API_PORT`。

## 查询评论

把上面的地址填入客户端的评论服务设置即可。也可以直接发送 `GET` 请求：

```sh
curl -G 'http://NAS_IP:8383/comments' \
  --data-urlencode 'title=歌曲名' \
  --data-urlencode 'artist=歌手名' \
  --data-urlencode 'sort=hot'
```

- `title` 必填。可加 `artist`、`album` 和 `duration`（歌曲时长，单位为秒，可填小数）区分同名录音。
- 歌名和艺人名支持繁简字、日文假名、韩文及上游收录的译名和别名。查询现场版、混音版等录音时，请保留歌名里的版本标记。匹配不明确时会返回空评论列表。
- `sort` 可填 `hot`（热度）或 `latest`（时间），默认 `hot`。
- `page` 从 `1` 开始，`limit` 默认 `20`，范围为 `1` 到 `100`。
- 返回的 `hasMore` 为 `true` 时可请求下一页。保持查询参数和排序一致，将 `page` 加一，原样传回上页的 `nextCursor` 作为 `cursor`。游标会把后续页面绑定到同一录音。

## 可选歌曲别名

如果上游未收录常用译名，可以在 `compose.yaml` 同目录创建 `song-aliases.json`，以确定的上游歌曲 ID 为键填写别名。`titles`、`artists` 和 `albums` 按需填写。

```json
{
  "123456": {
    "titles": ["歌曲译名", "罗马字歌名"],
    "artists": ["艺人别名"],
    "albums": ["专辑译名"]
  }
}
```

在同目录添加 `compose.override.yaml`，或者在 NAS 管理器中把下面的配置合并到 `review-api` 服务。

```yaml
services:
  review-api:
    environment:
      SONG_ALIASES_FILE: /app/song-aliases.json
    volumes:
      - ./song-aliases.json:/app/song-aliases.json:ro
```

首次挂载时运行 `docker compose up -d`。修改别名文件后运行 `docker compose restart review-api` 重新读取。

## 可选鉴权

在 `.env` 中设置 `REVIEW_API_USERNAME` 和 `REVIEW_API_PASSWORD` 后，请在请求头中填写 `Authorization: Bearer <令牌>`。令牌为用户名、密码和 Compose 中的 `WYY_API_BASE_URL`（默认 `http://api-enhanced:3000`）依次拼接后计算的 SHA-256 十六进制值。
