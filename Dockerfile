# SafeLine in a container. It needs the settings of live mode, see .env.example.
# Only port 8080 is for the outside. The duty console stays on 127.0.0.1 inside the container.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY locales ./locales
COPY public ./public
COPY deploy ./deploy
COPY LICENSE ./
# The decision log, reports and today's limits. Mount something here that survives a restart.
RUN mkdir /data && chown node:node /data
ENV MODE=live HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
USER node
EXPOSE 8080
CMD ["node", "src/main.ts"]
