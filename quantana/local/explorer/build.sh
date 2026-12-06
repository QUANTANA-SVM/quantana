#!/usr/bin/env bash
set -euo pipefail

checkout=${1:?usage: build.sh CHECKOUT PUBLIC_ORIGIN}
public_origin=${2:?usage: build.sh CHECKOUT PUBLIC_ORIGIN}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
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
import { readFileSync, writeFileSync } from 'node:fs';
const config = 'next.config.mjs';
const cluster = 'app/entities/cluster/lib/cluster.ts';
const programs = 'app/utils/programs.ts';
const layout = 'app/layout.tsx';
const styles = 'app/styles/styles.css';
const theme = 'tailwind.config.ts';
const upstream = file => execFileSync('git', ['show', `HEAD:${file}`], { encoding: 'utf8' });
writeFileSync(styles, upstream(styles)
    .replace('--background: oklch(21.6% 0.0081 169.6)', '--background: #050405')
    .replace('--foreground: oklch(1 0 0)', '--foreground: #fff5ee')
    .replace('--accent: #13d89b', '--accent: #e7bdd9')
    .replaceAll('#141816', '#171218')
    .replaceAll('#698582', '#b9aab6')
    .replaceAll('#2b8a6e', '#e7bdd9'));
const palette = {
    '#141816': '#171218',
    '#1e2423': '#180f18',
    '#282d2b': '#302531',
    '#343a37': '#3a2b3a',
    '#132a46': '#251a27',
    '#1dd79b': '#e7bdd9',
    '#33a382': '#dab0cd',
    '#2b8a6e': '#fff5ee',
    '#698582': '#b9aab6',
    '#86b8b6': '#c8b3c2',
    '#e5ebe9': '#fff5ee',
};
writeFileSync(theme, upstream(theme)
    .replace(/#[\da-fA-F]{6}\b/g, color => palette[color] ?? color)
    .replace(/('(?:heavy-metal|outer-space|accent)': \{)([\s\S]*?)(\n                \},)/g, (_, open, scale, close) => {
        const chroma = open.includes('accent') ? 0.065 : 0.016;
        return open + scale.replace(/oklch\(([\d.]+%) [\d.]+ [\d.]+\)/g, `oklch($1 ${chroma} 327)`) + close;
    }));
writeFileSync(config, upstream(config)
    .replace('const nextConfig = {', "const nextConfig = {\n    basePath: '/explorer',\n    experimental: { cpus: 2 },")
    .replace("process.env.NODE_ENV === 'production' ? '.next' : '.next-dev'", "process.env.QTA_EXPLORER_DIST_DIR || (process.env.NODE_ENV === 'production' ? '.next' : '.next-dev')"));
writeFileSync(cluster, upstream(cluster)
    .replace('export const CLUSTERS = [Cluster.Mainnet, Cluster.Testnet, Cluster.Devnet, Cluster.Custom];', 'export const CLUSTERS: Cluster[] = [Cluster.Testnet];')
    .replace("return 'Testnet';", "return 'Quantana Mainnet';")
    .replace('export const DEFAULT_CLUSTER = Cluster.Mainnet;', 'export const DEFAULT_CLUSTER = Cluster.Testnet;')
    .replace('return process.env.NEXT_PUBLIC_TESTNET_RPC_URL || modifyUrl(TESTNET_URL);',
        "return typeof window === 'undefined'\n                ? process.env.NEXT_PUBLIC_TESTNET_RPC_URL || modifyUrl(TESTNET_URL)\n                : new URL('/explorer-rpc', window.location.origin).href;"));
writeFileSync(programs, upstream(programs).replace(
    'export const PROGRAM_INFO_BY_ID: { [address: string]: ProgramInfo } = {',
    `export const PROGRAM_INFO_BY_ID: { [address: string]: ProgramInfo } = {
    '37TdofTMe74PjN2oqd1oUTh1uYc48pcRN4H9S8fnSLum': {
        deployments: [Cluster.Testnet],
        name: 'Falcon-512 Authorization',
    },`,
));
writeFileSync(layout, upstream(layout)
    .replace('Inspect transactions, accounts, blocks, and more on the Solana blockchain', 'Explore blocks, accounts, and Falcon transactions on Quantana Mainnet')
    .replace('Explorer | Solana', 'Quantana Explorer')
    .replace("manifest: '/manifest.json'", "manifest: '/explorer/manifest.json'")
    .replace(/^.*<link rel="(?:apple-touch-icon|icon)".*(?:\.ico|\.png).*\n/gm, '')
    .replace('href="/favicon.svg" type="image/svg+xml"', 'href="/explorer/quantana-mark.png" type="image/png"')
    .replace("import { CookieConsent } from '@/app/features/cookie';\n", '')
    .replace('                <CookieConsent />\n', ''));
writeFileSync('app/@analytics/default.tsx', 'export default function Analytics() { return null; }\n');

const viewFiles = execFileSync('git', ['ls-files', '-z', 'app'], { encoding: 'utf8' }).split('\0');
for (const file of viewFiles) {
    if (!file.endsWith('.tsx') || /\/__|\.stories\.|\.test\./.test(file)) continue;
    const source = readFileSync(file, 'utf8');
    const updated = source.replace(/\b(w?)QTA\b/g, '$1QUANTANA')
        .replaceAll('(SOL)', '(QUANTANA)')
        .replaceAll('SOL balance', 'QUANTANA balance')
        .replaceAll('◎{', 'QUANTANA {')
        .replaceAll('> SOL<', '> QUANTANA<');
    if (updated !== source) writeFileSync(file, updated);
}
JS
export NEXT_PUBLIC_TESTNET_RPC_URL="$public_origin/explorer-rpc"
export TESTNET_RPC_URL=http://127.0.0.1:4173/explorer-rpc
export SEO_DISALLOW_BOTS=true NEXT_TELEMETRY_DISABLED=1
if command -v pnpm >/dev/null; then
    pnpm install --frozen-lockfile
    node "$script_dir/branding.mjs"
    pnpm build
else
    npx --yes --package=pnpm@10.17.1 -- sh -c 'pnpm install --frozen-lockfile && node "$1" && pnpm build' sh "$script_dir/branding.mjs"
fi
