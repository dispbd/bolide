# The production image: `docker build -t board .` or `docker compose up --build`. It serves the app and the page on
# PORT (3000), applies new migrations at start, keeps uploads in /data/uploads (mount a volume there), and needs
# DATABASE_URL.
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production MIGRATE=true PORT=3000 UPLOAD_DIR=/data/uploads
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi && npm cache clean --force
COPY --from=build /app/dist dist
COPY migrations migrations
RUN mkdir -p /data/uploads && chown node /data/uploads
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s CMD node -e "fetch('http://localhost:' + process.env.PORT + '/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "dist/server/index.js"]
