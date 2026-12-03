# Review API

可在 NAS 上自建的歌曲评论服务，支持 Primuse 查询热评和最新评论并继续翻页。

基于 [amcfy-music/review_api](https://github.com/amcfy-music/review_api)，沿用原项目的 MIT 许可证。

## 数据来源

参考部署 [api-enhanced](https://github.com/neteasecloudmusicapienhanced/api-enhanced)

## 在 Primuse 中使用

启动本仓库的服务后，在 Primuse 的「评论 API 服务」中填入 `http://服务器地址:8383/comments`。
播放一首歌，再点「用当前歌曲测试」。Primuse 会自动附带 `title`、`artist`、`album`、`sort`、`page` 和 `limit`，最新排序翻页时还会带上 `cursor`。

如果配置了服务用户名或密码，在 Primuse 的「Authorization 请求头」填写 `Bearer <令牌>`，也可以在地址中加 `?token=<令牌>`。令牌是将用户名、密码和配置中的 `WYY_API_BASE_URL` 依次拼接，再算出的 SHA-256 十六进制值。

`GET /comments` 先用 `api-enhanced` 的 `/search` 查歌曲 ID，再转发到 `/comment/new`。支持热评和最新两种排序，每页默认 20 条，最多请求 100 条，实际条数以 `api-enhanced` 返回为准。响应包含 `comments`、`hasMore`，以及上游提供时的 `total`。最新排序通过 `nextCursor` 继续翻页。原来的 `GET /` 接口仍供 Amcfy 客户端使用。

可以在本仓库目录用 Dart 启动服务：

```sh
dart pub get
WYY_API_BASE_URL=http://127.0.0.1:3000 API_USERNAME='' API_PASSWORD='' dart run bin/review_api.dart
```

## 在 NAS 上用 Docker Compose 部署

将 [`compose.yaml`](compose.yaml) 放到 NAS 的项目目录，或导入 Docker 管理器。它会启动 `review_api` 和 `api-enhanced`，容器之间用 `http://api-enhanced:3000` 通信。NAS 默认对外映射 `8383`，需要改端口时设置 `REVIEW_API_PORT`。

如果 GitHub 镜像包是私有的，先用包所有者的 GitHub 用户名和带 `read:packages` 权限的 classic PAT 登录 `ghcr.io`。用 NAS 的图形界面部署时，可在镜像仓库设置里添加相同的凭据。

```sh
docker login ghcr.io -u fhwangyinan
docker compose up -d
```

需要评论 API 鉴权时，在同目录的 `.env` 中设置 `REVIEW_API_USERNAME` 和 `REVIEW_API_PASSWORD`。计算 Primuse 使用的令牌时，`WYY_API_BASE_URL` 为 Compose 中的 `http://api-enhanced:3000`。

## 二进制运行设置文件

config.conf，该文件如果不存在会自动生成

```ini
[api]
wyy_api_base_url=http://127.0.0.1:3000
default_port=8383
username=
password=
```

## 注意

1. 部署了`api-enhanced`才可以正常使用
2. 请自行修改`WYY API`地址
3. 请自行修改端口
