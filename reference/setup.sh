#!/bin/sh
# Python environment for the original project, from its own lock file.
cd "$(dirname "$0")/flyover-scrub" && exec uv sync --frozen --no-dev --no-install-project
