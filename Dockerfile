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
#
# The image needs no network at run time. The web profile's packages are installed at
# build time under /opt/dsh/profile-seed: `web` holds the plugins pinned in
# docker/web-plugins.txt and `web-keycloak` adds the Keycloak sign-in bundle. The
# entrypoint copies the selected set into the state volume when the volume holds a
# different one, so the image owns that set: a plugin installed from the running app
# is replaced at the next start with a different image. cordis.patch.yml, sessions,
# and all other state in the volume are kept. Chromium is included for
# browser-automation plugins. docker/compose.web.yml runs the image on one Docker host.
#
# Known limitations: bubblewrap and Chromium's own sandbox need to create namespaces,
# which Docker's default confinement and OpenShift's restricted SCC refuse. The
# sandboxed shell therefore does not start (on Docker it needs a root container with
# SYS_ADMIN and unconfined seccomp and AppArmor), and Chromium runs with --no-sandbox.
# The agent sees only the container's file system, its mounts, and the image's tools.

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

# Web profile seeds, installed once here so the runtime never asks a registry for
# packages: `web` carries the plugins of docker/web-plugins.txt and `web-keycloak` adds
# the Keycloak sign-in bundle. .image-seed identifies a seed's package set; the
# entrypoint compares it with the copy in the state volume.
ARG PNPM_VERSION
COPY docker/web-plugins.txt /tmp/web-plugins.txt
ENV PATH=/opt/dsh/node_modules/.bin:$PATH
RUN npm install -g pnpm@${PNPM_VERSION} \
 && specs="$(grep -vE '^[[:space:]]*(#|$)' /tmp/web-plugins.txt || true)" \
 && if [ -n "$specs" ]; then set -- add $specs; else set -- install; fi \
 && DSH_HOME=/opt/dsh-seed/plain dsh plugin --profile web "$@" \
 && cp -a /opt/dsh-seed/plain /opt/dsh-seed/keycloak \
 && DSH_HOME=/opt/dsh-seed/keycloak dsh plugin --profile web add \
      link:/opt/dsh/node_modules/@local/dsh-host-authentication-keycloak \
    # pnpm writes the link relative to the build location; the seed is copied elsewhere.
 && ln -sfn /opt/dsh/node_modules/@local/dsh-host-authentication-keycloak \
      /opt/dsh-seed/keycloak/profiles/web/node_modules/@local/dsh-host-authentication-keycloak \
 && for seed in plain keycloak; do \
      cd /opt/dsh-seed/$seed/profiles/web \
      && rm -rf .plugin-manager \
      && sha256sum package.json > .image-seed \
      || exit 1; \
    done

# ---- runtime -------------------------------------------------------------------------
FROM ${NODE_RUNTIME_IMAGE} AS runtime
ARG PNPM_VERSION

LABEL org.opencontainers.image.title="DeepSeek Harness Web" \
      org.opencontainers.image.description="DeepSeek Harness browser UI (dsh --profile web)" \
      org.opencontainers.image.licenses="MIT"

# bubblewrap backs the sandboxed shell tool on Linux; git is used by workspace tooling;
# `dsh plugin` forwards to pnpm.
# chromium serves browser-automation plugins; the fonts cover Latin and Arabic pages.
RUN apt-get update \
 && apt-get install -y --no-install-recommends bubblewrap git ca-certificates tini \
      chromium fonts-liberation fonts-noto-core \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@${PNPM_VERSION} \
 && npm cache clean --force

# --chmod makes the tree readable by the arbitrary UID and writable by nobody but root.
COPY --from=install --chmod=u=rwX,go=rX /opt/dsh/node_modules /opt/dsh/node_modules
COPY --from=install --chmod=u=rwX,go=rX /opt/dsh-seed/plain/profiles/web /opt/dsh/profile-seed/web
COPY --from=install --chmod=u=rwX,go=rX /opt/dsh-seed/keycloak/profiles/web /opt/dsh/profile-seed/web-keycloak
COPY --chmod=0755 docker/web-entrypoint.sh /usr/local/bin/dsh-web-entrypoint
COPY --chmod=0755 docker/chromium-wrapper.sh /usr/local/bin/dsh-chromium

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
    DSH_WEB_PORT=8080 \
    EGO_LINUX_CHROME=/usr/local/bin/dsh-chromium \
    EGO_LINUX_HEADLESS=1

WORKDIR /var/lib/dsh
EXPOSE 8080

USER 1001:0
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/dsh-web-entrypoint"]
