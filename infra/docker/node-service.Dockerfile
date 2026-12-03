# Shared Dockerfile for every Node.js microservice.
# Build context is the repo root so the shared lib (libs/common) can be copied in.
#   docker build -f infra/docker/node-service.Dockerfile --build-arg SERVICE=auth-service .
FROM node:20-alpine
ARG SERVICE
ENV NODE_ENV=production
WORKDIR /app

# 1. shared library (cached layer)
COPY libs/common/package.json libs/common/
RUN cd libs/common && npm install --omit=dev --no-audit --no-fund
COPY libs/common libs/common

# 2. service dependencies (cached layer)
COPY services/${SERVICE}/package.json services/${SERVICE}/
RUN cd services/${SERVICE} && npm install --omit=dev --no-audit --no-fund

# 3. service source
COPY services/${SERVICE} services/${SERVICE}
WORKDIR /app/services/${SERVICE}

USER node
CMD ["node", "src/index.js"]
