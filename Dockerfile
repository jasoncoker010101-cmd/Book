FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node shared ./shared
COPY --chown=node:node novels ./novels
COPY --chown=node:node assets ./assets
COPY --chown=node:node index.html book.html reader.html favicon.svg ./

USER node
EXPOSE 8787
CMD ["node", "server/index.js"]
