#!/bin/sh
set -eu
umask 077
export NO_DNA=1

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
state=${QTA_LAUNCHPAD_DIR:-"$root/quantana-state/launchpad"}
cluster=${QTA_CLUSTER_DIR:-"$root/quantana-state/three-validators"}
bin=${QTA_BIN_DIR:-"$root/target/debug"}
rpc=${QTA_LAUNCHPAD_RPC:-http://127.0.0.1:28899}
commit=3d69122790e97cd6aff24e8ba95940793773f58c

mkdir -p "$state"
state=$(CDPATH= cd -- "$state" && pwd)
export QTA_LAUNCHPAD_CONFIG="$state/config.json"
program="$root/quantana/demos/program/launchpad"
source="$state/raydium-src"
client="$root/quantana/ts/launchpad.mjs"

case ${1:-} in
    deploy) ;;
    verify) exec node "$root/quantana/ts/verify-launchpad.mjs" "$state" "$cluster" ;;
    *) echo "Usage: $0 deploy | verify" >&2; exit 2 ;;
esac

npm --prefix "$root/quantana/ts" ci --no-audit --no-fund
npm --prefix "$root/quantana/ts" run build
for key in launchpad-keypair raydium-keypair deployer-keypair launchpad-buffer raydium-buffer; do
    if [ ! -f "$state/$key.json" ]; then
        "$bin/solana-keygen" new --silent --no-bip39-passphrase --outfile "$state/$key.json" >/dev/null
    fi
done
if [ ! -f "$state/admin.json" ]; then
    node "$client" new-wallet "$state/admin.json"
fi
QTA_LAUNCHPAD_PROGRAM=$("$bin/solana-keygen" pubkey "$state/launchpad-keypair.json")
QTA_RAYDIUM_PROGRAM=$("$bin/solana-keygen" pubkey "$state/raydium-keypair.json")
deployer=$("$bin/solana-keygen" pubkey "$state/deployer-keypair.json")
node "$root/quantana/ts/prepare-launchpad.mjs" "$state" "$cluster" "$rpc" "$QTA_LAUNCHPAD_PROGRAM" "$QTA_RAYDIUM_PROGRAM" "$deployer"
CPSWAP_LOCALNET_ADMIN=$(node -p 'require(process.env.QTA_LAUNCHPAD_CONFIG).admin')
QTA_RAYDIUM_FEE_ACCOUNT=$(node -p 'require(process.env.QTA_LAUNCHPAD_CONFIG).fee')
export QTA_LAUNCHPAD_PROGRAM QTA_RAYDIUM_PROGRAM CPSWAP_LOCALNET_ADMIN QTA_RAYDIUM_FEE_ACCOUNT

# Validate the loopback RPC and genesis before funding the deployment.
node --input-type=module -e 'await (await import(process.argv[2])).connect()' verify-rpc "$client"
if [ ! -d "$source/.git" ]; then
    git init "$source"
    git -C "$source" remote add origin https://github.com/raydium-io/raydium-cp-swap.git
fi
if ! git -C "$source" cat-file -e "$commit^{commit}" 2>/dev/null; then
    git -C "$source" fetch --depth 1 origin "$commit"
fi
git -C "$source" checkout --detach "$commit"
patch="$program/raydium-local.patch"
if git -C "$source" apply --check "$patch" 2>/dev/null; then
    git -C "$source" apply "$patch"
else
    git -C "$source" apply --reverse --check "$patch"
fi
if [ -n "${QTA_VALIDATOR_REWARDS:-}" ]; then
    cargo-build-sbf --arch v3 --manifest-path "$program/Cargo.toml" --sbf-out-dir "$state" -- --locked --features fee-split
else
    cargo-build-sbf --arch v3 --manifest-path "$program/Cargo.toml" --sbf-out-dir "$state" -- --locked
fi
cargo-build-sbf --arch v3 --manifest-path "$source/programs/cp-swap/Cargo.toml" --sbf-out-dir "$state" -- --locked --features localnet

fund_to() {
    balance=$("$bin/quantana" --rpc "$rpc" balance "$1")
    if [ "$balance" -lt "$2" ]; then
        "$bin/quantana" --rpc "$rpc" transfer "$cluster/payer.json" "$1" "$(( $2 - balance ))"
    fi
}

solana_local() {
    solana --url "$rpc" --keypair "$state/deployer-keypair.json" "$@"
}

deploy() {
    name=$1
    address=$2
    binary=$3
    if ! solana_local program show "$address" --output json >/dev/null 2>&1; then
        fund_to "$deployer" 8000000000
        solana_local program deploy --use-rpc --buffer "$state/$name-buffer.json" \
            --program-id "$state/$name-keypair.json" "$state/$binary"
    fi
    authority=$(solana_local program show "$address" --output json | node -pe 'JSON.parse(require("fs").readFileSync(0)).authority')
    if [ "$authority" = "$deployer" ]; then
        solana_local program set-upgrade-authority "$address" --new-upgrade-authority "$CPSWAP_LOCALNET_ADMIN" \
            --skip-new-upgrade-authority-signer-check
    elif [ "$authority" != "$CPSWAP_LOCALNET_ADMIN" ]; then
        echo "Unexpected upgrade authority for $address" >&2
        exit 1
    fi
}

fund_to "$CPSWAP_LOCALNET_ADMIN" 3000000000
deploy raydium "$QTA_RAYDIUM_PROGRAM" raydium_cp_swap.so
deploy launchpad "$QTA_LAUNCHPAD_PROGRAM" quantana_launchpad.so
node "$client" bootstrap "$state/admin.json"
cat "$QTA_LAUNCHPAD_CONFIG"
