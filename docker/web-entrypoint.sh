#!/bin/sh
# Starts the DeepSeek Harness Web profile inside the container.
#
# The Web listener cannot bind a wildcard address, so the default bind is the
# container's own address from `hostname -i`. Environment variables:
#   DSH_WEB_HOST       concrete local IP to bind (default: first address from hostname -i)
#   DSH_WEB_PORT       listen port (default: 8080, set in the image)
#   DSH_PUBLIC_URL     browser-facing root, e.g. https://dsh.apps.example.com/
#   DSH_TRUSTED_HOSTS  space-separated browser-visible authorities, e.g. dsh.apps.example.com
#   DSH_KEYCLOAK_ENABLED        "true" adds the Keycloak sign-in bundle to the web profile
#   DSH_KEYCLOAK_CLIENT_SECRET  confidential client secret the Keycloak bundle reads
# The launch token is printed in the container log at startup.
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

if [ "${DSH_KEYCLOAK_ENABLED:-false}" = "true" ]; then
  keycloak_package='@local/dsh-host-authentication-keycloak'
  profile_manifest="${DSH_HOME}/profiles/web/package.json"
  if ! grep -qsF "\"$keycloak_package\"" "$profile_manifest"; then
    echo "dsh-web: enabling Keycloak sign-in in the web profile" >&2
    dsh plugin --profile web add "link:/opt/dsh/node_modules/@local/dsh-host-authentication-keycloak" >&2
    if ! grep -qsF "\"$keycloak_package\"" "$profile_manifest"; then
      echo "dsh-web: the Keycloak bundle was not added to the web profile" >&2
      exit 1
    fi
  fi
fi

set -- --host "$bind_host" --port "${DSH_WEB_PORT:-8080}" --no-open

if [ -n "${DSH_PUBLIC_URL:-}" ]; then
  set -- "$@" --public-url "$DSH_PUBLIC_URL"
fi

for trusted_host in ${DSH_TRUSTED_HOSTS:-}; do
  set -- "$@" --trusted-host "$trusted_host"
done

exec dsh web "$@"
