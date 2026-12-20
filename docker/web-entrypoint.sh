#!/bin/sh
# Starts the DeepSeek Harness Web profile inside the container.
#
# The Web listener cannot bind a wildcard address, so the default bind is the
# container's own address from `hostname -i`. Environment variables:
#   DSH_WEB_HOST       concrete local IP to bind (default: first address from hostname -i)
#   DSH_WEB_PORT       listen port (default: 8080, set in the image)
#   DSH_PUBLIC_URL     browser-facing root, e.g. https://dsh.apps.example.com/
#   DSH_TRUSTED_HOSTS  space-separated browser-visible authorities, e.g. dsh.apps.example.com
#   DSH_KEYCLOAK_ENABLED        "true" selects the web profile that includes the Keycloak sign-in bundle
#   DSH_KEYCLOAK_CLIENT_SECRET  confidential client secret the Keycloak bundle reads
# The launch token is printed in the container log at startup.
#
# The image owns the web profile's package set: when the packages built into the image
# differ from the ones in the state volume, the volume's packages are replaced.
# cordis.patch.yml and all other state in the volume are kept.
set -eu

# The terminal looks up the current user; an arbitrary UID has no passwd entry of its own.
if ! whoami >/dev/null 2>&1; then
  if [ -w /etc/passwd ]; then
    echo "dsh:x:$(id -u):0:DeepSeek Harness:${HOME}:/bin/bash" >> /etc/passwd
  else
    echo "dsh-web: UID $(id -u) has no passwd entry and /etc/passwd is not writable; the terminal will fail" >&2
  fi
fi

bind_host="${DSH_WEB_HOST:-$(hostname -i | awk '{print $1}')}"
if [ -z "$bind_host" ]; then
  echo "dsh-web: cannot determine a bind address; set DSH_WEB_HOST" >&2
  exit 1
fi

seed_dir=/opt/dsh/profile-seed/web
if [ "${DSH_KEYCLOAK_ENABLED:-false}" = "true" ]; then
  seed_dir=/opt/dsh/profile-seed/web-keycloak
fi
profile_dir="${DSH_HOME}/profiles/web"
if ! cmp -s "$seed_dir/.image-seed" "$profile_dir/.image-seed"; then
  echo "dsh-web: installing the image's packages into the web profile" >&2
  mkdir -p "$profile_dir"
  rm -rf "$profile_dir/node_modules"
  if [ -d "$seed_dir/node_modules" ]; then
    cp -R -P "$seed_dir/node_modules" "$profile_dir/node_modules"
  fi
  for seed_file in package.json pnpm-lock.yaml pnpm-workspace.yaml; do
    if [ -f "$seed_dir/$seed_file" ]; then
      cp "$seed_dir/$seed_file" "$profile_dir/$seed_file"
    fi
  done
  if [ ! -f "$profile_dir/cordis.patch.yml" ]; then
    cp "$seed_dir/cordis.patch.yml" "$profile_dir/cordis.patch.yml"
  fi
  # Written last: an interrupted copy is repeated at the next start.
  cp "$seed_dir/.image-seed" "$profile_dir/.image-seed"
fi

# Without the bundle the server would start with no sign-in at all.
keycloak_dir="$profile_dir/node_modules/@local/dsh-host-authentication-keycloak"
if [ "${DSH_KEYCLOAK_ENABLED:-false}" = "true" ] && [ ! -f "$keycloak_dir/package.json" ]; then
  echo "dsh-web: DSH_KEYCLOAK_ENABLED is true but the Keycloak bundle is missing from $profile_dir" >&2
  exit 1
fi

set -- --host "$bind_host" --port "${DSH_WEB_PORT:-8080}" --no-open

if [ -n "${DSH_PUBLIC_URL:-}" ]; then
  set -- "$@" --public-url "$DSH_PUBLIC_URL"
fi

for trusted_host in ${DSH_TRUSTED_HOSTS:-}; do
  set -- "$@" --trusted-host "$trusted_host"
done

exec dsh web "$@"
