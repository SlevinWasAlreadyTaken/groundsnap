# GroundSnap server image. Build from the repository root:
#   docker build -f deploy/Dockerfile -t groundsnap:dev .
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
COPY plugins ./plugins
RUN npm ci && npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production NODE_NO_WARNINGS=1 DATABASE_PATH=/data/hub.sqlite SOURCES_CONFIG=/config/sources.json
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
# Built-in plugins (built) and external plugins such as ./plugins/icloud-photos/index.ts (run as TypeScript).
COPY --from=build /app/plugins ./plugins
# Owned by the runtime user, so a new named volume mounted here is writable.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080 8090
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "packages/server/dist/main.js"]
