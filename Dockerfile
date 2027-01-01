FROM node:26-alpine AS toolchain
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')"

FROM toolchain AS dependencies
RUN pnpm install --frozen-lockfile

FROM dependencies AS web
COPY danmu_api/ ./danmu_api/
COPY build-dan-any-web.js ./
RUN pnpm run build-dan-any-web --optional

FROM dependencies AS production-deps
RUN pnpm --config.offline=true remove node-fetch \
    && pnpm --config.offline=true prune --prod \
    && node -e "require('undici')"

FROM node:26-alpine
WORKDIR /app
COPY --from=production-deps /app/package.json ./
COPY --from=production-deps /app/node_modules ./node_modules/
COPY --from=web /app/danmu_api ./danmu_api/
COPY config/.env.example ./config_example/.env.example
EXPOSE 9321
CMD ["node", "danmu_api/server.js"]
