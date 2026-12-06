#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
state=${QTA_CLUSTER_DIR:-"$root/quantana-state/three-validators"}
bin=${QTA_BIN_DIR:-"$root/target/debug"}
export NO_DNA=1
umask 077

init() {
    mkdir -p -- "$(dirname -- "$state")"
    mkdir -- "$state"
    for node in 1 2 3; do
        directory="$state/node-$node"
        mkdir -- "$directory"
        for key in identity vote stake; do
            "$bin/solana-keygen" new --silent --no-bip39-passphrase --outfile "$directory/$key.json" >/dev/null
            "$bin/solana-keygen" pubkey "$directory/$key.json" >"$directory/$key.pubkey"
        done
        "$bin/solana-keygen" bls-pubkey "$directory/identity.json" >"$directory/bls.pubkey"
    done

    "$bin/quantana" new-wallet "$state/payer.json" >"$state/payer.pubkey"
    "$bin/quantana" new-wallet "$state/recipient.json" >"$state/recipient.pubkey"
    cat >"$state/primordial.yaml" <<YAML
$(cat "$state/recipient.pubkey"):
  balance: 1000000000
  owner: "11111111111111111111111111111111"
  data: "~"
  executable: false
YAML
    accounts=("$state/primordial.yaml")
    if [[ -n ${QTA_GENESIS_ACCOUNTS:-} ]]; then
        accounts+=("$QTA_GENESIS_ACCOUNTS")
    fi
    account_args=()
    for file in "${accounts[@]}"; do
        account_args+=(--primordial-accounts-file "$file")
    done
    {
        printf 'validator_accounts:\n'
        for node in 2 3; do
            directory="$state/node-$node"
            case $node in
                2) stake=350000000000 ;;
                3) stake=250000000000 ;;
            esac
            cat <<YAML
  - identity_account: "$(cat "$directory/identity.pubkey")"
    vote_account: "$(cat "$directory/vote.pubkey")"
    stake_account: "$(cat "$directory/stake.pubkey")"
    bls_pubkey: "$(cat "$directory/bls.pubkey")"
    balance_lamports: 50000000000
    stake_lamports: $stake
YAML
        done
    } >"$state/validators.yaml"

    programs="$root/program-binaries/src/programs"
    upgradeable=BPFLoaderUpgradeab1e11111111111111111111111
    legacy=BPFLoader2111111111111111111111111111111111
    bootstrap="$state/node-1"
    genesis_args=(--cluster-type development \
        --slots-per-epoch 8192 --hashes-per-tick sleep --inflation none \
        --faucet-pubkey "$(cat "$state/payer.pubkey")" --faucet-lamports 100000000000 \
        "${account_args[@]}" \
        --validator-accounts-file "$state/validators.yaml" \
        --bootstrap-validator "$bootstrap/identity.json" "$bootstrap/vote.json" "$bootstrap/stake.json" \
        --bootstrap-validator-bls-pubkey "$(cat "$bootstrap/bls.pubkey")" \
        --bootstrap-validator-lamports 50000000000 --bootstrap-validator-stake-lamports 400000000000 \
        --upgradeable-program AddressLookupTab1e1111111111111111111111111 "$upgradeable" "$programs/core_bpf_address_lookup_table-3.0.0.so" none \
        --upgradeable-program Config1111111111111111111111111111111111111 "$upgradeable" "$programs/core_bpf_config-3.0.0.so" none \
        --upgradeable-program Feature111111111111111111111111111111111111 "$upgradeable" "$programs/core_bpf_feature_gate-0.0.1.so" none \
        --upgradeable-program Stake11111111111111111111111111111111111111 "$upgradeable" "$programs/core_bpf_stake-5.1.0.so" none \
        --upgradeable-program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA "$upgradeable" "$programs/spl_p_token-1.0.0.so" none \
        --upgradeable-program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb "$upgradeable" "$programs/spl_token_2022-10.0.0.so" none \
        --bpf-program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL "$legacy" "$programs/spl_associated_token_account-1.1.1.so")
    genesis_args+=("$@")
    if [[ -n ${QTA_GENESIS_TREASURY:-} ]]; then
        local supply=1000000000000000000 baseline remainder
        [[ $QTA_GENESIS_TREASURY =~ ^[1-9A-HJ-NP-Za-km-z]{32,44}$ ]]
        # Explicitly fund the Falcon precompile so a stock ledger reader and
        # the Quantana runtime count the same lamport in the initial supply.
        cat >"$state/falcon-precompile.yaml" <<YAML
37TdofTMe74PjN2oqd1oUTh1uYc48pcRN4H9S8fnSLum:
  balance: 1
  owner: "NativeLoader1111111111111111111111111111111"
  data: "~"
  executable: true
YAML
        genesis_args+=(--primordial-accounts-file "$state/falcon-precompile.yaml")
        "$bin/solana-genesis" --ledger "$state/baseline" "${genesis_args[@]}" >"$state/baseline.txt"
        baseline=$(slot_zero_supply "$state/baseline")
        remainder=$((supply - baseline))
        (( remainder > 0 ))
        cat >"$state/treasury.yaml" <<YAML
$QTA_GENESIS_TREASURY:
  balance: $remainder
  owner: "11111111111111111111111111111111"
  data: "~"
  executable: false
YAML
        genesis_args+=(--primordial-accounts-file "$state/treasury.yaml")
    fi
    "$bin/solana-genesis" --ledger "$bootstrap/ledger" "${genesis_args[@]}" >"$state/genesis.txt"
    if [[ -n ${QTA_GENESIS_TREASURY:-} ]]; then
        [[ $(slot_zero_supply "$bootstrap/ledger") == "$supply" ]]
        printf '%s\n' "$supply" >"$state/slot-zero-supply.atoms"
    fi
    awk '/Genesis hash:/ {print $NF}' "$state/genesis.txt" >"$state/genesis.hash"
    test -s "$state/genesis.hash"
    for node in 2 3; do
        cp -R "$bootstrap/ledger" "$state/node-$node/ledger"
    done
    cat "$state/genesis.hash"
}

slot_zero_supply() {
    "$bin/agave-ledger-tool" -l "$1" accounts --halt-at-slot 0 --no-snapshot \
        --ignore-ulimit-nofile-error --include-sysvars --output json-compact --no-account-data \
        | python3 -c 'import json, sys; print(sum(row["account"]["lamports"] for row in json.load(sys.stdin)["accounts"]))'
}

case ${1:-} in
    init) shift; init "$@"; exit ;;
    run|stop) ;;
    *) echo "Usage: $0 init | run {1|2|3} | stop {1|2|3}" >&2; exit 2 ;;
esac
case ${2:-} in
    1|2|3) node=$2 ;;
    *) echo "Expected validator number 1, 2 or 3" >&2; exit 2 ;;
esac
directory="$state/node-$node"
if [[ $1 == stop ]]; then
    exec "$bin/agave-validator" --ledger "$directory/ledger" exit --force --no-wait-for-exit
fi

gossip=$((18200 + 100 * node))
rpc=$((28897 + 2 * node))
shift 2
if [[ $node == 1 ]]; then
    # Keep one full 12,288-transaction load run eligible for retries while finality lags.
    set -- --rpc-send-transaction-retry-pool-max-size "${QTA_RPC_RETRY_POOL_SIZE:-16384}" "$@"
else
    set -- --entrypoint 127.0.0.1:18300 "$@"
fi
snapshots=(--no-snapshots)
if [[ -n ${QTA_SNAPSHOT_INTERVAL_SLOTS:-} ]]; then
    snapshots=(--no-incremental-snapshots --snapshot-interval-slots "$QTA_SNAPSHOT_INTERVAL_SLOTS")
fi
export RUST_LOG=${RUST_LOG:-warn,solana_ledger::blockstore_processor=info,solana_metrics::metrics=info}
exec "$bin/agave-validator" --ledger "$directory/ledger" \
    --identity "$directory/identity.json" --vote-account "$directory/vote.json" \
    --bind-address 127.0.0.1 --gossip-port "$gossip" \
    --dynamic-port-range "$gossip-$((gossip + 50))" \
    --rpc-bind-address 127.0.0.1 --rpc-port "$rpc" --rpc-threads 2 --rpc-blocking-threads 2 \
    --full-rpc-api --enable-rpc-transaction-history \
    --expected-genesis-hash "$(cat "$state/genesis.hash")" \
    --no-genesis-fetch --no-snapshot-fetch "${snapshots[@]}" --no-port-check \
    --no-poh-speed-test --no-os-network-limits-test --no-wait-for-vote-to-start-leader \
    --allow-private-addr --no-xdp \
    --log "$directory/validator.log" "$@"
