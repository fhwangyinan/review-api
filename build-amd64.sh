#!/bin/bash
set -e

echo "👉 开始构建 Linux x86_64 可执行文件..."

# 清理旧容器（如果有）
docker rm -f temp_container 2>/dev/null || true

# 构建镜像
docker buildx build --platform linux/amd64 \
  -f docker/Dockerfile-amd64.linux \
  -t dart-linux-builder:amd64 \
  --load .

# 创建并运行容器（保持运行状态）
docker run -d --name temp_container dart-linux-builder:amd64 sleep 300

# 检查容器内文件
echo "检查容器内文件..."
docker exec temp_container sh -c 'ls -la /app/build' || true

# 复制文件（使用正确的路径）
mkdir -p build
if docker cp temp_container:/app/build/review_api-amd64 build/review_api-amd64 2>/dev/null; then
    echo "✅ 构建完成: build/review_api-amd64"
    file build/review_api-amd64
else
    echo "❌ 错误: 无法找到 /app/build/review_api-amd64 文件"
    echo "请检查 Dockerfile 是否正确生成了可执行文件"
    exit 1
fi

# 清理
docker rm -f temp_container