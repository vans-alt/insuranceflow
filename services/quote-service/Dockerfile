# Dockerfile for quote-service
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/quote-service/Dockerfile -t <dockerhub-user>/insureflow-quote-service:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/quote-service/package.json services/quote-service/
RUN cd services/quote-service && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/quote-service services/quote-service
WORKDIR /app/services/quote-service

USER node
EXPOSE 4004
CMD ["node", "src/index.js"]
