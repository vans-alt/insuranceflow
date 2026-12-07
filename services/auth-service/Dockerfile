# Dockerfile for auth-service
# Build from the REPO ROOT (it needs libs/common, which is outside this folder):
#   docker build -f services/auth-service/Dockerfile -t <dockerhub-user>/insureflow-auth-service:1.0 .
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# 1. Shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. Service dependencies (cached layer: only re-runs when package.json changes)
COPY services/auth-service/package.json services/auth-service/
RUN cd services/auth-service && npm install --omit=dev --no-audit --no-fund

# 3. Service source code
COPY services/auth-service services/auth-service
WORKDIR /app/services/auth-service

USER node
EXPOSE 4001
CMD ["node", "src/index.js"]
