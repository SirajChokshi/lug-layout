#!/bin/sh
set -eu
kani_version=0.69.0
found=$(cargo kani --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true)
if [ "$found" != "$kani_version" ]; then
  echo "pnpm prove needs Kani $kani_version (found ${found:-none}): cargo install --locked kani-verifier --version $kani_version && cargo kani setup" >&2
  exit 1
fi
set -- -p brick-math -p brick-connect -p brick-layout
report=$(mktemp)
trap 'rm -f "$report"' EXIT
status=0
cargo kani "$@" --target-dir target/kani -Z stubbing --output-format terse --jobs "$(nproc 2>/dev/null || sysctl -n hw.ncpu)" > "$report" 2>&1 || status=$?
cat "$report"
written=$(grep -rh --include='*.rs' '#\[kani::proof\]' crates | wc -l | tr -d ' ')
proved=$(grep -c 'VERIFICATION:- SUCCESSFUL' "$report" || true)
echo "$proved of $written proofs hold"
[ "$status" = 0 ] && [ "$proved" = "$written" ]
