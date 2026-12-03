# Вариант образа с Chromium: нужен для Авито и Авто.ру в режиме mode=direct.
# Тяжёлый (~1.5 ГБ): ставьте его, только если эти две площадки действительно нужны.
#   docker build -f browser.Dockerfile -t avtopotok:browser .
FROM node:20-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts index.html ./
COPY client ./client
COPY shared ./shared
COPY server ./server
RUN npm run build

FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/data/avtopotok.db
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl unzip python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
 && (npm rebuild better-sqlite3 || true) \
 && npm cache clean --force
# Chromium и его системные библиотеки (libnss3, libatk, шрифты и т.д.) — ставит сам Playwright.
RUN npx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
COPY tsconfig.json ./
COPY vendor ./vendor
RUN chmod +x /app/vendor/xray/xray || true
RUN mkdir -p /app/data
ENV XRAY_PATH=/app/vendor/xray/xray
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/stats" >/dev/null || exit 1
CMD ["npm", "start"]
