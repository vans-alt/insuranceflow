# Dockerfile for notification-service
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/notification-service/Dockerfile -t <dockerhub-user>/insureflow-notification-service:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/notification-service/package.json services/notification-service/
RUN cd services/notification-service && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/notification-service services/notification-service
WORKDIR /app/services/notification-service

USER node
EXPOSE 4007
CMD ["node", "src/index.js"]
