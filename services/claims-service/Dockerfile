# Dockerfile for claims-service
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/claims-service/Dockerfile -t <dockerhub-user>/insureflow-claims-service:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/claims-service/package.json services/claims-service/
RUN cd services/claims-service && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/claims-service services/claims-service
WORKDIR /app/services/claims-service

USER node
EXPOSE 4005
CMD ["node", "src/index.js"]
