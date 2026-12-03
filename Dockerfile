FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY scripts ./scripts
COPY db ./db
COPY public ./public
COPY templates ./templates

USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
