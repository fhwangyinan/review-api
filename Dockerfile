FROM alpine:latest
# 设置构建参数以支持多架构
ARG TARGETARCH
ARG TARGETPLATFORM
RUN sed -i 's/dl-cdn.alpinelinux.org/mirrors.ustc.edu.cn/g' /etc/apk/repositories
# 安装依赖包
RUN apk update && \
    apk add --no-cache libc6-compat && \
    rm -rf /var/cache/apk/*
# 创建app目录
RUN mkdir -p /app
COPY build/review_api-${TARGETARCH} /app/review_api
# 设置工作目录
WORKDIR /app
# 设置执行权限
RUN chmod +x review_api
ENV PORT=8383
ENV WYY_API_BASE_URL=http://127.0.0.1:3000
ENV API_USERNAME=
ENV API_PASSWORD=

# 启动命令
CMD ["sh", "-c", "\
if [ ! -f config.conf ]; then \
  echo '[api]' > config.conf; \
  echo \"wyy_api_base_url=${WYY_API_BASE_URL}\" >> config.conf; \
  echo \"default_port=${PORT}\" >> config.conf; \
  echo \"username=${API_USERNAME}\" >> config.conf; \
  echo \"password=${API_PASSWORD}\" >> config.conf; \
  echo '✅ config.conf not found, created default config.conf'; \
fi; \
./review_api \
"]
