FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=8383 \
    API_USERNAME="" \
    API_PASSWORD=""
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist/ ./dist/
COPY LICENSE THIRD_PARTY_NOTICES.md ./
USER node
EXPOSE 8383
CMD ["node", "dist/node.js"]
