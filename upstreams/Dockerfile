# These locked dependencies are JavaScript-only. Install on the build platform
# and verify the resulting runtime on both target architectures in CI.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS dependencies
ARG UPSTREAM
WORKDIR /app
COPY upstreams/${UPSTREAM}/package.json upstreams/${UPSTREAM}/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --legacy-peer-deps

FROM node:22-alpine3.24 AS node-runtime
FROM alpine:3.24 AS runtime
ARG UPSTREAM
RUN apk add --no-cache libstdc++ libatomic ca-certificates \
    && addgroup -g 1000 node \
    && adduser -u 1000 -G node -D node
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=dependencies /usr/local/LICENSE /usr/share/licenses/node/LICENSE
COPY --from=dependencies /app/package.json ./
COPY --from=dependencies /app/node_modules/ ./node_modules/
COPY upstreams/${UPSTREAM}/api/ ./api/
COPY upstreams/node-server.mjs ./server.mjs
COPY LICENSE THIRD_PARTY_NOTICES.md ./
USER node
EXPOSE 3000
CMD ["/usr/local/bin/node", "/app/server.mjs"]
