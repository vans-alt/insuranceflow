# Dockerfile for customer-service
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/customer-service/Dockerfile -t <dockerhub-user>/insureflow-customer-service:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/customer-service/package.json services/customer-service/
RUN cd services/customer-service && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/customer-service services/customer-service
WORKDIR /app/services/customer-service

USER node
EXPOSE 4002
CMD ["node", "src/index.js"]
