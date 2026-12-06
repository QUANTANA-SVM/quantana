#!/usr/bin/env bash
set -euo pipefail

checkout=${1:?usage: build.sh CHECKOUT PUBLIC_ORIGIN}
public_origin=${2:?usage: build.sh CHECKOUT PUBLIC_ORIGIN}
revision=acbcdce9694c3664d232cb4fd795639aabe6414b

if [[ ! -d "$checkout/.git" ]]; then
    git init "$checkout"
    git -C "$checkout" remote add origin https://github.com/solana-foundation/explorer.git
fi
cd "$checkout"
if [[ $(git rev-parse --verify HEAD 2>/dev/null || true) != "$revision" ]]; then
    git fetch --depth 1 origin "$revision"
    git checkout --detach FETCH_HEAD
fi

node --input-type=module <<'JS'
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const config = 'next.config.mjs';
const cluster = 'app/entities/cluster/lib/cluster.ts';
const upstream = file => execFileSync('git', ['show', `HEAD:${file}`], { encoding: 'utf8' });
writeFileSync(config, upstream(config).replace('const nextConfig = {', "const nextConfig = {\n    basePath: '/explorer',\n    experimental: { cpus: 2 },"));
writeFileSync(cluster, upstream(cluster)
    .replace('export const CLUSTERS = [Cluster.Mainnet, Cluster.Testnet, Cluster.Devnet, Cluster.Custom];', 'export const CLUSTERS: Cluster[] = [Cluster.Testnet];')
    .replace("return 'Testnet';", "return 'Quantana Testnet';")
    .replace('export const DEFAULT_CLUSTER = Cluster.Mainnet;', 'export const DEFAULT_CLUSTER = Cluster.Testnet;'));
JS

export NEXT_PUBLIC_TESTNET_RPC_URL="$public_origin/explorer-rpc"
export TESTNET_RPC_URL=http://127.0.0.1:4173/explorer-rpc
export SEO_DISALLOW_BOTS=true NEXT_TELEMETRY_DISABLED=1
if command -v corepack >/dev/null; then
    corepack pnpm install --frozen-lockfile
    corepack pnpm build
else
    npx --yes pnpm@10.17.1 install --frozen-lockfile
    npx --yes pnpm@10.17.1 build
fi
