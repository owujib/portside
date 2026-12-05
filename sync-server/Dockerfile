# Portside sync server. No npm dependencies: only Node.js and its built-in SQLite.
FROM node:24-alpine
WORKDIR /app
COPY package.json db.js server.js main.js admin.js ./
ENV SYNC_DATA=/data SYNC_HOST=0.0.0.0 SYNC_PORT=4800 NODE_ENV=production
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4800
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:4800/v1/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "main.js"]
