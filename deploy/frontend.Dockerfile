# The Cauce dashboard, built and served by Caddy, for Railway.
# Build context: the repository root. The dashboard reads the backend's addresses at build time
# (frontend/vite.config.ts): set STORES_URL, RELAYER_URL, GATEWAY_URL and NETWORK_URL as service variables.
FROM node:24-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ARG AIKEN_VERSION=v1.1.24
RUN curl -fsSL "https://github.com/aiken-lang/aiken/releases/download/${AIKEN_VERSION}/aiken-x86_64-unknown-linux-musl.tar.gz" \
    | tar -xz -C /usr/local/bin --strip-components=1 "aiken-x86_64-unknown-linux-musl/aiken"

WORKDIR /app
COPY on-chain ./on-chain
RUN cd on-chain && aiken build && mkdir -p ../blueprint && cp plutus.json ../blueprint/plutus.json

COPY off-chain/package.json off-chain/package-lock.json ./off-chain/
RUN cd off-chain && npm ci --no-fund --no-audit --loglevel=error
COPY off-chain ./off-chain
RUN cd off-chain && npm run build

COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci --no-fund --no-audit --loglevel=error
COPY frontend ./frontend

ARG CARDANO_NETWORK=preprod
ARG STORES_URL=
ARG RELAYER_URL=
ARG GATEWAY_URL=
ARG NETWORK_URL=
ENV CARDANO_NETWORK=$CARDANO_NETWORK STORES_URL=$STORES_URL RELAYER_URL=$RELAYER_URL GATEWAY_URL=$GATEWAY_URL NETWORK_URL=$NETWORK_URL
RUN cd frontend && npm run build

FROM caddy:2-alpine
COPY --from=build /app/frontend/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
