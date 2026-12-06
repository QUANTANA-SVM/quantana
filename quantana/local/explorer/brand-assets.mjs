import { createRequire } from 'node:module';
import { copyFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(resolve('package.json'));
const sharp = createRequire(require.resolve('next/package.json'))('sharp');
const source = new URL('../../ts/web/quantana-logo.webp', import.meta.url);
const png = await sharp(fileURLToPath(source)).resize(144, 144).png().toBuffer();
const image = `data:image/png;base64,${png.toString('base64')}`;

writeFileSync('public/quantana-mark.png', png);
writeFileSync('app/img/logos-solana/quantana-mark.png', png);
const mark = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><image href="${image}" width="64" height="64"/></svg>`;
writeFileSync('public/favicon.svg', mark);
writeFileSync('app/img/logos-solana/low-contrast-solana-logo.svg', mark);
copyFileSync(new URL('./quantana-logo.tsx', import.meta.url), 'app/shared/components/SolanaLogo.tsx');
writeFileSync('public/manifest.json', JSON.stringify({
    short_name: 'Quantana Explorer',
    name: 'Quantana Explorer',
    icons: [{ src: '/explorer/quantana-mark.png', sizes: '144x144', type: 'image/png' }],
    start_url: '/explorer',
    display: 'standalone',
    theme_color: '#171218',
    background_color: '#050405',
}, null, 2) + '\n');

// The receipt PDF renders the SVG at a fixed width and height.
const pdfLogo = `<svg xmlns="http://www.w3.org/2000/svg" width="229" height="28" viewBox="0 0 229 28">
  <image href="${image}" width="28" height="28"/>
  <text x="35" y="21" fill="#281a24" font-family="sans-serif" font-size="21" font-weight="600">Quantana Explorer</text>
</svg>`;
writeFileSync('app/features/receipt/lib/logo-svg.ts', `export const LOGO_SVG = ${JSON.stringify(pdfLogo)};\n`);
