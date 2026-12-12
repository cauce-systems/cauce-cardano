# The Cauce stack (relayer, stores, gateway, MCP server) on preprod, for Railway.
# Build context: the repository root. Service variables: see deploy/README.md.
FROM node:24-slim

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# The blueprint is a build artifact (AGENTS.md, golden rule 1): build it here, with the compiler
# on-chain/aiken.toml names.
ARG AIKEN_VERSION=v1.1.24
RUN curl -fsSL "https://github.com/aiken-lang/aiken/releases/download/${AIKEN_VERSION}/aiken-x86_64-unknown-linux-musl.tar.gz" \
    | tar -xz -C /usr/local/bin --strip-components=1 "aiken-x86_64-unknown-linux-musl/aiken" \
    && aiken --version

WORKDIR /app
COPY .env ./.env
COPY on-chain ./on-chain
RUN cd on-chain && aiken build && mkdir -p ../blueprint && cp plutus.json ../blueprint/plutus.json

COPY off-chain/package.json off-chain/package-lock.json ./off-chain/
RUN cd off-chain && npm ci --no-fund --no-audit --loglevel=error
COPY off-chain ./off-chain
RUN cd off-chain && npm run bundle-blueprint

WORKDIR /app/off-chain
COPY deploy/backend-entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
