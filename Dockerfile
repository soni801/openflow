# Stage 1: Build React + Vite frontend
FROM node:26-alpine AS frontend-builder
COPY --from=ghcr.io/pnpm/pnpm:12.29.0-alpine /opt/pnpm /opt/pnpm
RUN for bin in pnpm pn pnpx pnx; do ln -s "/opt/pnpm/$bin" "/usr/local/bin/$bin"; done
WORKDIR /app/frontend
COPY frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm fetch
COPY frontend/package.json ./
RUN pnpm install --offline --frozen-lockfile
COPY frontend/index.html frontend/vite.config.ts frontend/tsconfig*.json ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN pnpm build

# Stage 2: Build Rust backend (cargo-chef)
FROM rust:1-trixie AS chef
RUN cargo install cargo-chef --version 0.1.78 --locked
WORKDIR /app/backend

FROM chef AS planner
COPY backend/Cargo.toml backend/Cargo.lock* ./
COPY backend/src ./src
COPY backend/migrations ./migrations
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
COPY --from=planner /app/backend/recipe.json recipe.json
RUN cargo chef cook --release --recipe-path recipe.json
COPY backend/Cargo.toml backend/Cargo.lock ./
COPY backend/src ./src
COPY backend/migrations ./migrations
COPY CHANGELOG.md /app/CHANGELOG.md
RUN cargo build --release --bin openflow

# Stage 3: Minimal runtime image
FROM debian:trixie-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --create-home --uid 10001 openflow

WORKDIR /app
COPY --from=builder /app/backend/target/release/openflow /app/openflow
COPY --from=frontend-builder /app/frontend/dist /app/static
RUN chown -R openflow:openflow /app

USER openflow
ENV HOST=0.0.0.0
ENV PORT=8080
ENV STATIC_DIR=/app/static

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
    CMD curl -fsS http://127.0.0.1:8080/api/v1/health || exit 1

ENTRYPOINT ["/app/openflow"]
