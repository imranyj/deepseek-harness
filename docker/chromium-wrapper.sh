#!/bin/sh
# Launches the image's Chromium for browser-automation plugins.
#
# Chromium's own sandbox needs user namespaces, which container runtimes withhold, and
# the default /dev/shm of a container is too small for its shared memory.
exec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage "$@"
