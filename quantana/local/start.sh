#!/bin/sh
set -eu

rpc_port=${QTA_RPC_PORT:-8899}
faucet_port=${QTA_FAUCET_PORT:-9900}
gossip_port=${QTA_GOSSIP_PORT:-8000}
dynamic_ports=${QTA_DYNAMIC_PORTS:-8000-8050}
ledger=${QTA_LEDGER_DIR:-quantana-state/ledger}
validator=${QTA_VALIDATOR:-target/debug/solana-test-validator}

if [ -n "${QTA_DEMO_ASSETS:-}" ]; then
    demo_program=EVvJsyQrYhaE7v8pK8xzGfyAkGB93u76pDXaQ6x5yoCc
    set -- --bpf-program "$demo_program" "$QTA_DEMO_ASSETS/quantana_demo.so" "$@"
    if [ -f "$QTA_DEMO_ASSETS/raydium_cp_swap.so" ]; then
        set -- --bpf-program CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C "$QTA_DEMO_ASSETS/raydium_cp_swap.so" \
            --account DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8 "$QTA_DEMO_ASSETS/amm-fee-account.json" "$@"
    fi
fi

exec "$validator" --ledger "$ledger" --rpc-port "$rpc_port" --faucet-port "$faucet_port" \
    --bind-address "${QTA_BIND_ADDRESS:-127.0.0.1}" --gossip-port "$gossip_port" \
    --dynamic-port-range "$dynamic_ports" --faucet-per-request-sol-cap 10 \
    --faucet-per-time-sol-cap 100 --quiet "$@"
