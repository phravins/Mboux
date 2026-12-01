# Mboux Mail: the web app and its server.
# The build stage runs on the building machine's own architecture: its output (JavaScript, and dependencies with
# nothing native in them) is the same for every platform, so only the small final stage is per platform.
FROM --platform=$BUILDPLATFORM node:22.23.5-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22.23.5-bookworm-slim
LABEL org.opencontainers.image.title="Mboux Mail" org.opencontainers.image.source="https://github.com/phravins/Mboux"
ENV NODE_ENV=production DATA_DIR=/data
WORKDIR /app
# Group 2525 ("mboux") is shared with the mail containers: they read the mail directory and DKIM keys Mboux writes.
RUN groupadd -g 2525 mboux \
 && install -d -o node -g mboux -m 0700 /data \
 && install -d -o node -g mboux -m 2750 /var/lib/mboux/directory /var/lib/mboux/dkim
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server/package.json ./server/
COPY --from=build /app/server/dist ./server/dist
USER node:mboux
EXPOSE 8787
CMD ["node", "--disable-warning=ExperimentalWarning", "server/dist/server/src/index.js"]
