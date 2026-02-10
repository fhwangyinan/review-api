# Review api

自建来自WYY的精彩点评服务

![Docker Pulls](https://img.shields.io/docker/image-size/amcfy/review_api/latest)

## 数据来源

参考部署 [api-enhanced](https://github.com/neteasecloudmusicapienhanced/api-enhanced)

## 🐳 Docker Compose 示例

用户名和密码可为空

```yaml
services:
  review_api:
    image: amcfy/review_api:1.0.0
    ports:
      - "8383:8383"
    restart: always
    environment:
      PORT: 8383
      WYY_API_BASE_URL: http://127.0.0.1:3000
      API_USERNAME: 
      API_PASSWORD: 

```

## Docker 纯命令行参数

```sh
docker run -p 8383:8383 \
  -e PORT=8383 \
  -e WYY_API_BASE_URL=http://127.0.0.1:3000 \
  -e API_USERNAME= \
  -e API_PASSWORD= \
  review_api
```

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
