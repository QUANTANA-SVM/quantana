#!/bin/sh
set -eu
umask 077
export NO_DNA=1

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
state=${QTA_NATIVE_BRIDGE_DIR:-"$root/quantana-state/native-bridge"}
cluster=${QTA_CLUSTER_DIR:-"$root/quantana-state/three-validators"}
bin=${QTA_BIN_DIR:-"$root/target/debug"}
container=${QTA_BRIDGE_SOLANA_CONTAINER:-quantana-bridge-solana}
image=quantana-bridge-solana:v4.2.2
sol_url=http://127.0.0.1:38999
qta_url=http://127.0.0.1:28899
client="$root/quantana/ts/native-bridge.mjs"

mkdir -p "$state"
state=$(CDPATH= cd -- "$state" && pwd)
export QTA_NATIVE_BRIDGE_CONFIG="$state/config.json"

case ${1:-} in
    deploy) ;;
    status) exec node "$client" status ;;
    verify) exec node "$root/quantana/ts/verify-native-bridge.mjs" ;;
    *) echo "Usage: $0 deploy | status | verify" >&2; exit 2 ;;
esac

expected=$(cat "$cluster/genesis.hash")
observed=$(curl -fsS --max-time 5 -H 'content-type: application/json' --data \
    '{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}' "$qta_url" | \
    node -pe 'JSON.parse(require("fs").readFileSync(0)).result')
if [ "$expected" != "$observed" ]; then
    echo 'Quantana genesis mismatch' >&2
    exit 1
fi

npm --prefix "$root/quantana/ts" ci --no-audit --no-fund
npm --prefix "$root/quantana/ts" run build
for name in program solana-operator solana-user mint deployer buffer; do
    if [ ! -f "$state/$name-keypair.json" ]; then
        "$bin/solana-keygen" new --silent --no-bip39-passphrase --outfile "$state/$name-keypair.json" >/dev/null
    fi
done
for role in operator user; do
    if [ ! -f "$state/qta-$role.json" ]; then
        "$bin/quantana" new-wallet "$state/qta-$role.json" >/dev/null
    fi
done
QTA_BRIDGE_PROGRAM=$("$bin/solana-keygen" pubkey "$state/program-keypair.json")
export QTA_BRIDGE_PROGRAM
cargo-build-sbf --arch v3 --manifest-path "$root/quantana/demos/program/bridge/Cargo.toml" --sbf-out-dir "$state" -- --locked

sol_operator=$("$bin/solana-keygen" pubkey "$state/solana-operator-keypair.json")
if [ "$(uname -s)" = Darwin ]; then
    if ! lsof -nP -iTCP:38999 -sTCP:LISTEN >/dev/null 2>&1; then
        validator=$(command -v solana-test-validator)
        cc -dynamiclib -Wall -Wextra -Werror "$root/quantana/demos/bridge-loopback-macos.c" -o "$state/loopback-bind.dylib"
        node - "$state" "$validator" \
            --ledger "$state/solana-ledger" --mint "$sol_operator" --bind-address 127.0.0.1 \
            --rpc-port 38999 --faucet-port 39900 --gossip-port 19300 --dynamic-port-range 19300-19349 \
            --upgradeable-program "$QTA_BRIDGE_PROGRAM" "$state/quantana_native_bridge.so" none --quiet <<'JS'
const { spawn } = require('node:child_process');
const { openSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const [state, command, ...args] = process.argv.slice(2);
const log = openSync(join(state, 'solana-validator-local.log'), 'a', 0o600);
const child = spawn(command, args, {
    detached: true,
    env: { ...process.env, DYLD_INSERT_LIBRARIES: join(state, 'loopback-bind.dylib') },
    stdio: ['ignore', log, log],
});
child.on('spawn', () => {
    writeFileSync(join(state, 'solana-validator.pid'), `${child.pid}\n`, { mode: 0o600 });
    child.unref();
});
JS
    fi
else
    if [ "$(uname -m)" != x86_64 ]; then
        echo 'The Solana Docker image requires an x86-64 host with AVX' >&2
        exit 1
    fi
    if ! docker image inspect "$image" >/dev/null 2>&1; then
        docker build --platform linux/amd64 -t "$image" - < "$root/quantana/demos/bridge-solana.Dockerfile"
    fi
    mkdir -p "$state/solana-ledger"
    if docker container inspect "$container" >/dev/null 2>&1; then
        container_ledger=$(docker container inspect --format '{{range .Mounts}}{{if eq .Destination "/ledger"}}{{.Source}}{{end}}{{end}}' "$container")
        if [ "$container_ledger" != "$state/solana-ledger" ]; then
            echo "Container $container uses another ledger" >&2
            exit 1
        fi
        docker start "$container" >/dev/null
    else
        docker run --detach --platform linux/amd64 --name "$container" --security-opt seccomp=unconfined \
            --env NO_DNA=1 --publish 127.0.0.1:38999:8899 --publish 127.0.0.1:39000:8900 \
            --mount "type=bind,source=$state/solana-ledger,target=/ledger" \
            --mount "type=bind,source=$state/quantana_native_bridge.so,target=/bridge.so,readonly" \
            "$image" --ledger /ledger --mint "$sol_operator" --bind-address 127.0.0.1 \
            --upgradeable-program "$QTA_BRIDGE_PROGRAM" /bridge.so none --quiet >/dev/null
    fi
fi
for attempt in $(seq 1 60); do
    health=$(curl -sS --max-time 2 -H 'content-type: application/json' --data \
        '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' "$sol_url" 2>/dev/null || true)
    case $health in *'"result":"ok"'*) break ;; esac
    if [ "$attempt" -eq 60 ]; then
        if [ "$(uname -s)" = Darwin ]; then tail -40 "$state/solana-validator-local.log" >&2; else docker logs --tail 40 "$container" >&2; fi
        exit 1
    fi
    sleep 1
done
if [ "$(uname -s)" = Darwin ]; then
    listeners=$(lsof -nP -iTCP:38999 -sTCP:LISTEN -Fn)
    if ! printf '%s\n' "$listeners" | grep -qx 'n127.0.0.1:38999'; then
        echo 'Expected a loopback-only Solana test RPC' >&2
        exit 1
    fi
fi

fund_to() {
    balance=$("$bin/quantana" --rpc "$qta_url" balance "$1")
    if [ "$balance" -lt "$2" ]; then
        "$bin/quantana" --rpc "$qta_url" transfer "$cluster/payer.json" "$1" "$(( $2 - balance ))"
    fi
}

solana_local() {
    solana --url "$qta_url" --keypair "$state/deployer-keypair.json" "$@"
}

operator=$("$bin/quantana" address "$state/qta-operator.json")
user=$("$bin/quantana" address "$state/qta-user.json")
deployer=$("$bin/solana-keygen" pubkey "$state/deployer-keypair.json")
if ! node "$client" status >/dev/null 2>&1; then
    fund_to "$operator" 4500000000
    fund_to "$user" 100000000
fi
if ! solana_local program show "$QTA_BRIDGE_PROGRAM" --output json >/dev/null 2>&1; then
    fund_to "$deployer" 4000000000
    solana_local program deploy --use-rpc --buffer "$state/buffer-keypair.json" \
        --program-id "$state/program-keypair.json" "$state/quantana_native_bridge.so"
fi
authority=$(solana_local program show "$QTA_BRIDGE_PROGRAM" --output json | node -pe 'JSON.parse(require("fs").readFileSync(0)).authority')
if [ "$authority" = "$deployer" ]; then
    solana_local program set-upgrade-authority "$QTA_BRIDGE_PROGRAM" --new-upgrade-authority "$operator" \
        --skip-new-upgrade-authority-signer-check
elif [ "$authority" != "$operator" ]; then
    echo 'Unexpected Quantana bridge upgrade authority' >&2
    exit 1
fi

exec node "$client" init "$sol_url" "$qta_url"
