import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const upstream = file => execFileSync('git', ['show', `HEAD:${file}`], { encoding: 'utf8' });
function rewrite(file, edit) {
    const source = upstream(file);
    const revised = edit(source);
    if (revised === source) throw new Error(`Quantana Explorer patch no longer matches ${file}`);
    writeFileSync(file, revised);
}

const mark = readFileSync(new URL('./quantana-mark.svg', import.meta.url), 'utf8');
const logo = readFileSync(new URL('./quantana-logo.tsx', import.meta.url), 'utf8');
writeFileSync('public/favicon.svg', mark);
writeFileSync('app/img/logos-solana/low-contrast-solana-logo.svg', mark);
writeFileSync('app/shared/components/SolanaLogo.tsx', logo);
writeFileSync('public/manifest.json', JSON.stringify({
    short_name: 'Quantana Explorer',
    name: 'Quantana Explorer',
    icons: [{ src: '/explorer/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
    start_url: '/explorer',
    display: 'standalone',
    theme_color: '#171218',
    background_color: '#050405',
}, null, 2) + '\n');

rewrite('app/components/navbar/shared.tsx', source => source
    .replace("import Logo from '@img/logos-solana/dark-explorer-logo.svg';", "import { Logo } from '@/app/shared/components/SolanaLogo';")
    .replace("import Image from 'next/image';\n", '')
    .replace(/            <Image\n[\s\S]*?\n            \/>/, '            <Logo variant="green" style={{ fontSize: 16, height: 32 }} />')
    .replace("import { useSelectedLayoutSegment, useSelectedLayoutSegments }", "import { useSelectedLayoutSegments }")
    .replace("    const featureGatesPath = useClusterPath({ pathname: '/feature-gates' });\n", '')
    .replace('    const segment = useSelectedLayoutSegment();\n', '')
    .replace(/        \{ active: segment === '(?:feature-gates|mcp)'.*\n/g, ''));

rewrite('app/components/Footer.tsx', source => source
    .replace("'use client';\n\nimport { useClusterPath } from '@utils/url';\nimport Link from 'next/link';\n\n", '')
    .replace("    const tosPath = useClusterPath({ pathname: '/tos' });\n\n", '')
    .replace('Solana explorer', 'Quantana Explorer')
    .replace(/                        <Link[\s\S]*?<\/Link>/,
        '                        <a className="transition-colors hover:text-accent-500" href="https://quantana.technology/">Quantana Network</a>'));

rewrite('app/page.tsx', source => source
    .replace(/^import .*\b(?:AlpenglowCard|DeveloperResources|UpcomingFeatures)\b.*\n/gm, '')
    .replace(/^\s*<(?:AlpenglowCard|DeveloperResources|UpcomingFeatures) \/>/gm, '')
    .replace(/\n{3,}/g, '\n\n'));

rewrite('app/components/LiveTransactionStatsCard.tsx', source => source
    .replace('ClusterStatsStatus, PERF_UPDATE_SEC, usePerformanceInfo', 'ClusterStatsStatus, usePerformanceInfo')
    .replace(/^import (?:CountUp|\{ (?:ExternalLink|useReducedMotion) \}).*\n/gm, '')
    .replace("    const transactionCount = <AnimatedTransactionCount info={performanceInfo} />;", "    const transactionCount = performanceInfo.transactionCount.toLocaleString('en-US');")
    .replace(/function AnimatedTransactionCount\([\s\S]*?(?=\/\*\* Missing bars)/, '')
    .replace('label="Transaction count"', 'label="Finalized transactions"')
    .replace('label="Transactions per second (TPS)"', 'label="TPS including votes"')
    .replace(/\n\n                <p className="m-0 text-sm text-outer-space-300">[\s\S]*?<\/p>/, '')
    .replaceAll('#00D192', '#e7bdd9'));

rewrite('app/providers/stats/solanaClusterStats.tsx', source => source.replace(
    "rpc.getTransactionCount({ commitment: 'confirmed' })", "rpc.getTransactionCount({ commitment: 'finalized' })",
));

rewrite('app/components/StakingSection.tsx', source => source.replace(
    'return abbreviatedNumber(lamportsToSol(value));', 'return `${abbreviatedNumber(lamportsToSol(value))} QUANTANA`;',
));

rewrite('app/utils/env.ts', source => source.replace(
    "export const EXPLORER_BASE_URL = 'https://explorer.solana.com';",
    "export const EXPLORER_BASE_URL = 'https://quantana.technology/explorer';",
));

// Account navigation must not wait for the public Solana token registry.
rewrite('app/utils/get-readable-title-from-address.ts', source => source
    .replace(/^[\s\S]*?(?=export type AddressPageMetadataProps)/, '')
    .replace(/    const \{ cluster: clusterParam \}[\s\S]*$/, '    return address;\n}\n'));
rewrite('app/address/[address]/page.tsx', source => source
    .replace('| Solana`', '| Quantana`')
    .replace('on Solana`', 'on Quantana`'));


// The upstream Solana schedules, MCP setup guide, and service terms do not describe Quantana.
for (const file of ['app/feature-gates/page.tsx', 'app/mcp/start/page.tsx', 'app/tos/page.tsx']) {
    writeFileSync(file, "import { notFound } from 'next/navigation';\n\nexport default function UnavailablePage() {\n    notFound();\n}\n");
}

const files = [
    'app/components/common/ExternalLinkWarning.tsx',
    'app/features/account-share/ui/BaseAccountImage.tsx',
    'app/features/idl/interactive-idl/ui/MainnetWarningDialog.tsx',
    'app/features/idl/ui/IdlCard.tsx',
    'app/features/idl/ui/IdlSection.tsx',
    'app/features/receipt/lib/pdf-shared.ts',
    'app/features/transaction-share/ui/BaseTxImage.tsx',
];
for (const file of files) {
    rewrite(file, source => source.replaceAll('Solana Explorer', 'Quantana Explorer').replaceAll('} SOL</span>', '} QUANTANA</span>'));
}

// The receipt PDF renders the SVG at a fixed width and height.
const pdfLogo = `<svg xmlns="http://www.w3.org/2000/svg" width="229" height="28" viewBox="0 0 229 28">
  <g fill="none" stroke="#51404e" stroke-width="2" stroke-linecap="round">
    <circle cx="14" cy="14" r="10"/><path d="M14 4v4m10 6h-4m-6 10v-4M4 14h4"/>
  </g>
  <text x="35" y="21" fill="#281a24" font-family="sans-serif" font-size="21" font-weight="600">Quantana Explorer</text>
</svg>`;
writeFileSync('app/features/receipt/lib/logo-svg.ts', `export const LOGO_SVG = ${JSON.stringify(pdfLogo)};\n`);

rewrite('app/components/account/TokenAccountSection.tsx', source => source
    .replace("setSymbol('SOL');", "setSymbol('QUANTANA');")
    .replaceAll('(SOL)', '(QUANTANA)')
    .replaceAll('◎{', 'QUANTANA {'));
rewrite('app/features/transaction/ui/AccountExpandedSections.tsx', source => source
    .replace('Native Wrapped SOL', 'Native Wrapped QUANTANA'));

for (const file of [
    'app/components/inspector/AddressWithContext.tsx',
    'app/features/account-share/model/get-account-share-data.ts',
    'app/features/idl/interactive-idl/model/account-autocomplete/const.ts',
    'app/features/instruction-simulation/ui/SolBalanceChangesCard.tsx',
    'app/features/receipt/lib/generate-multi-transfer-pdf.ts',
    'app/features/receipt/lib/generate-receipt-csv.ts',
    'app/features/receipt/lib/generate-single-transfer-pdf.ts',
    'app/features/receipt/model/receipt-data.ts',
    'app/features/receipt/receipt-page.tsx',
    'app/features/transaction-share/model/get-tx-share-data.ts',
]) {
    rewrite(file, source => source.replace(/\bSOL\b/g, 'QUANTANA'));
}

rewrite('app/features/receipt/ui/BaseReceiptImage.tsx', source => source
    .replaceAll('Solana Explorer', 'Quantana Explorer')
    .replace('unit="SOL"', 'unit="QUANTANA"'));
rewrite('app/features/receipt/ui/BaseReceipt.tsx', source => source
    .replace('    data: {\n', '    data: {\n        kind,\n')
    .replace('<TransfersTable transfers=', "<TransfersTable native={kind === 'sol'} transfers=")
    .replace(/(function (?:TransfersTable|TransferRowItem)\(\{\n)/g, '$1    native,\n')
    .replace(/(    (?:transfers: TransferRow\[\];|row: TransferRow;)\n)/g, '$1    native: boolean;\n')
    .replace('<TransferRowItem key=', '<TransferRowItem native={native} key=')
    .replace("amount.unit === 'SOL'", 'native')
    .replaceAll(/\bSOL\b/g, 'QUANTANA')
    .replaceAll('Solana Receipt', 'Quantana Receipt'));
