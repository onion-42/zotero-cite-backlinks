#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
rm -f cite-backlinks.xpi
zip -q cite-backlinks.xpi manifest.json bootstrap.js lib.js detector.js figures.js cite-backlinks.js
echo "Built $(pwd)/cite-backlinks.xpi"
