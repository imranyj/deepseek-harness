# syntax=docker/dockerfile:1
#
# DeepSeek Harness Web profile for OpenShift, built from this checkout.
#
#   docker build --build-arg DSH_CLIENT_COMMIT_HASH=$(git rev-parse HEAD) -t dsh-web:local .
#   docker run --rm -p 8080:8080 -e DEEPSEEK_API_KEY=... dsh-web:local
#
# The checkout is built and packed into npm tarballs, and the runtime image installs
# only the dsh CLI's production dependency tree from those tarballs. The image runs as
# an arbitrary non-root UID in group 0, which is what OpenShift's restricted SCC assigns.
# Runtime state lives under /var/lib/dsh (mount a volume there). Secrets such as
# DEEPSEEK_API_KEY are supplied at run time, never baked into the image.

ARG NODE_BUILD_IMAGE=node:24.22.3-bookworm
ARG NODE_RUNTIME_IMAGE=node:24.22.3-bookworm-slim
ARG PNPM_VERSION=11.28.5

# ---- build: compile the workspace and pack it into tarballs -------------------------
FROM ${NODE_BUILD_IMAGE} AS build
ARG PNPM_VERSION
# .git is excluded from the context, so the build reads the commit from this argument.
ARG DSH_CLIENT_COMMIT_HASH
ENV CI=true \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    DSH_CLIENT_COMMIT_HASH=${DSH_CLIENT_COMMIT_HASH}
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile
# Product name in the sidebar and browser tab; without it the client shows "DSH Local Build".
ARG DSH_CLIENT_TITLE=Singularity
ENV DSH_CLIENT_TITLE=${DSH_CLIENT_TITLE}
RUN pnpm run build:artifacts
RUN pnpm pack --recursive --workspace-concurrency=8 \
      --filter './packages/**' --filter './vendor/*' --filter './apps/cli' --filter './apps/web' \
      --pack-destination /tarballs

# ---- install: production dependency tree of the dsh CLI and the Keycloak bundle -----
FROM ${NODE_BUILD_IMAGE} AS install
COPY --from=build /tarballs /tarballs
COPY docker/packed-consumer.mjs /tmp/packed-consumer.mjs
RUN node /tmp/packed-consumer.mjs /tarballs /opt/dsh \
      @deepseek-ai/dsh @local/dsh-host-authentication-keycloak
WORKDIR /opt/dsh
RUN npm install --omit=dev --no-audit --no-fund --package-lock=false \
 && node node_modules/@deepseek-ai/dsh/lib/bin.js --version

# ---- runtime -------------------------------------------------------------------------
FROM ${NODE_RUNTIME_IMAGE} AS runtime
ARG PNPM_VERSION

LABEL org.opencontainers.image.title="DeepSeek Harness Web" \
      org.opencontainers.image.description="DeepSeek Harness browser UI (dsh --profile web)" \
      org.opencontainers.image.licenses="MIT"

# bubblewrap backs the sandboxed shell tool on Linux; git is used by workspace tooling;
# `dsh plugin` forwards to pnpm, which the entrypoint uses to enable the Keycloak bundle.
RUN apt-get update \
 && apt-get install -y --no-install-recommends bubblewrap git ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@${PNPM_VERSION} \
 && npm cache clean --force

# --chmod makes the tree readable by the arbitrary UID and writable by nobody but root.
COPY --from=install --chmod=u=rwX,go=rX /opt/dsh/node_modules /opt/dsh/node_modules
COPY --chmod=0755 docker/web-entrypoint.sh /usr/local/bin/dsh-web-entrypoint

# Only group 0 may write the state directory. The terminal looks up the current user, so
# UID 1001 gets a passwd entry and group 0 may append one for an arbitrary UID at start.
RUN useradd --uid 1001 --gid 0 --home-dir /var/lib/dsh --shell /bin/bash --no-create-home dsh \
 && chmod g=u /etc/passwd \
 && mkdir -p /var/lib/dsh \
 && chgrp -R 0 /var/lib/dsh \
 && chmod -R g=u /var/lib/dsh

ENV NODE_ENV=production \
    PATH=/opt/dsh/node_modules/.bin:$PATH \
    HOME=/var/lib/dsh \
    DSH_HOME=/var/lib/dsh/.dsh \
    DSH_WEB_PORT=8080

WORKDIR /var/lib/dsh
EXPOSE 8080

USER 1001:0
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/dsh-web-entrypoint"]
