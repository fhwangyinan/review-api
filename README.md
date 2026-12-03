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

- `title` 必填。可加 `artist` 和 `album` 提高匹配准确度。
- `sort` 可填 `hot`（热度）或 `latest`（时间），默认 `hot`。
- `page` 从 `1` 开始，`limit` 默认 `20`，范围为 `1` 到 `100`。
- 返回的 `hasMore` 为 `true` 时可请求下一页。按时间排序时，将上页返回的 `nextCursor` 作为 `cursor` 传入。

## 可选鉴权

在 `.env` 中设置 `REVIEW_API_USERNAME` 和 `REVIEW_API_PASSWORD` 后，请在请求头中填写 `Authorization: Bearer <令牌>`。令牌为用户名、密码和 Compose 中的 `WYY_API_BASE_URL`（默认 `http://api-enhanced:3000`）依次拼接后计算的 SHA-256 十六进制值。
