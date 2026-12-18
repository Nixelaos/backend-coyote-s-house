FROM node:22-alpine

ARG APP_UID=998
ARG APP_GID=998

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public
COPY scripts ./scripts

RUN mkdir -p /data /reviews && chown -R ${APP_UID}:${APP_GID} /app /data /reviews

USER ${APP_UID}:${APP_GID}

EXPOSE 3001

CMD ["node", "src/server.js"]
