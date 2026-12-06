# The application bundle contains JavaScript only, so compile on the native
# build platform even when producing an image for another architecture.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY src/ ./src/
COPY scripts/build-container.mjs ./scripts/build-container.mjs
RUN npm run build:container

FROM node:22-alpine3.24 AS node-runtime

# Keep Alpine's normal library and certificate management, while copying only
# the Node executable from the official Node image into the runtime layer.
FROM alpine:3.24 AS runtime
RUN apk add --no-cache libstdc++ libatomic ca-certificates \
    && addgroup -g 1000 node \
    && adduser -u 1000 -G node -D node \
    && mkdir -p /app/logs && chown node:node /app/logs
ENV NODE_ENV=production \
    PORT=8383 \
    API_USERNAME="" \
    API_PASSWORD=""
WORKDIR /app
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=build /usr/local/LICENSE /usr/share/licenses/node/LICENSE
COPY --from=build /app/.container-build/ ./
COPY LICENSE THIRD_PARTY_NOTICES.md ./
USER node
EXPOSE 8383
CMD ["/usr/local/bin/node", "/app/server.mjs"]
