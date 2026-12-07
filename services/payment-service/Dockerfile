# Dockerfile for payment-service
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/payment-service/Dockerfile -t <dockerhub-user>/insureflow-payment-service:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/payment-service/package.json services/payment-service/
RUN cd services/payment-service && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/payment-service services/payment-service
WORKDIR /app/services/payment-service

USER node
EXPOSE 4006
CMD ["node", "src/index.js"]
