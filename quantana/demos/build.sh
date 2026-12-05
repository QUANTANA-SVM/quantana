#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
state=${QTA_STATE_DIR:-"$root/quantana-state"}
mkdir -p "$state"
state=$(CDPATH= cd -- "$state" && pwd)
assets="$state/assets"
source="$state/raydium-cp-swap"
commit=3d69122790e97cd6aff24e8ba95940793773f58c

mkdir -p "$assets"
npm --prefix "$root/quantana/ts" ci --no-audit --no-fund >&2
npm --prefix "$root/quantana/ts" run build >&2

NO_DNA=1 cargo-build-sbf --manifest-path "$root/quantana/demos/program/Cargo.toml" \
    --sbf-out-dir "$assets" -- --locked

if [ "${1:-}" = "--anchor-only" ]; then
    exit 0
fi

if [ ! -d "$source/.git" ]; then
    git init "$source"
    git -C "$source" remote add origin https://github.com/raydium-io/raydium-cp-swap.git
fi
if ! git -C "$source" cat-file -e "$commit^{commit}" 2>/dev/null; then
    git -C "$source" fetch --depth 1 origin "$commit"
fi
git -C "$source" checkout --detach "$commit"
CPSWAP_LOCALNET_ADMIN=$(node "$root/quantana/ts/prepare-demo.mjs" "$assets")
export CPSWAP_LOCALNET_ADMIN
NO_DNA=1 cargo-build-sbf --manifest-path "$source/programs/cp-swap/Cargo.toml" \
    --sbf-out-dir "$assets" -- --locked --features localnet
