# Dockerfile for api-gateway
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/api-gateway/Dockerfile -t <dockerhub-user>/insureflow-api-gateway:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/api-gateway/package.json services/api-gateway/
RUN cd services/api-gateway && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/api-gateway services/api-gateway
WORKDIR /app/services/api-gateway

USER node
EXPOSE 8080
CMD ["node", "src/index.js"]
