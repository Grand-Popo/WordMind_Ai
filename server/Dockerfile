# ---------- 构建阶段 ----------
# alpine（musl）+ @napi-rs/canvas 的 musl 二进制是官方支持的，可以用；
# 而且 node:22-alpine 本地已有缓存，不需要重新下载。
FROM node:22-alpine AS build
WORKDIR /app

# 先只拷依赖清单：源码改了不会让这一层缓存失效
COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---------- 运行阶段 ----------
FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production

COPY package*.json ./
# --omit=dev：运行镜像里不需要 tsx / tsc / vitest / tsc-alias
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist

EXPOSE 3000
CMD ["node", "dist/index.js"]