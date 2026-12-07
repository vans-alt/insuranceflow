# Dockerfile for fraud-service
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/fraud-service/Dockerfile -t <dockerhub-user>/insureflow-fraud-service:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/fraud-service/package.json services/fraud-service/
RUN cd services/fraud-service && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/fraud-service services/fraud-service
WORKDIR /app/services/fraud-service

USER node
EXPOSE 4008
CMD ["node", "src/index.js"]
