#!/bin/sh
set -eu

export BRR_PRODUCTION_BUILD=1
: "${VITE_BUNDLE_BASE_URL:=$(node -p "require('../../infra/cloudflare/part-bundles.json').public_base_url")}"
export VITE_BUNDLE_BASE_URL
VITE_BUNDLE_MANIFEST_FILE=$(node ../../tools/asset-pipeline/src/input-key-cli.ts manifest-file)
export VITE_BUNDLE_MANIFEST_FILE
: "${VITE_LDRAW_LIBRARY_BASE_URL:=$(node -p "require('../../infra/cloudflare/ldraw-library.json').public_base_url ?? ''")}"
if [ -n "$VITE_LDRAW_LIBRARY_BASE_URL" ]; then
  export VITE_LDRAW_LIBRARY_BASE_URL
else
  unset VITE_LDRAW_LIBRARY_BASE_URL
fi
: "${VITE_CATALOG_API_BASE_URL:=$(node -p "require('../../infra/cloudflare/catalog-api.json').base_url ?? ''")}"
export VITE_CATALOG_API_BASE_URL
if [ -z "${VITE_MOVED_TO:-}" ]; then
  : "${VITE_MOVED_FROM:=https://brick-railroad.vercel.app/}"
  export VITE_MOVED_FROM
fi
rustup install
(cd ../.. && pnpm turbo run build --filter="@brr/web^...")
(cd ../.. && pnpm turbo run build --filter=@brr/web --only)
cp _headers dist/_headers
