# Сборка фронтенда
FROM node:20-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Запуск сервера (Node + SQLite)
FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/data/avtopotok.db
COPY package.json package-lock.json ./
RUN npm ci
COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
# Xray: бесплатные российские выходы (VPN_SUBSCRIPTIONS). Без бинарника менеджер просто не запустится.
COPY vendor ./vendor
RUN chmod +x /app/vendor/xray/xray || true
COPY tsconfig.json ./
# Chromium для прямого режима Авито и Авто.ру (BROWSER_FETCH=false отключает браузер).
RUN npx playwright install --with-deps chromium
RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["npm", "start"]
