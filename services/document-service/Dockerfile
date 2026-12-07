# Dockerfile for document-service
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/document-service/Dockerfile -t <dockerhub-user>/insureflow-document-service:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/document-service/package.json services/document-service/
RUN cd services/document-service && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/document-service services/document-service
WORKDIR /app/services/document-service

USER node
EXPOSE 4009
CMD ["node", "src/index.js"]
