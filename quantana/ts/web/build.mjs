import { build } from 'esbuild';
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = path => fileURLToPath(new URL(path, import.meta.url));
await mkdir(here('../dist/web/'), { recursive: true });
await build({
    entryPoints: { app: here('./app.jsx') }, bundle: true, platform: 'browser', format: 'esm', target: ['es2022'],
    minify: true, outdir: here('../dist/web/'), assetNames: 'assets/[name]-[hash]',
    inject: [here('./buffer.mjs')], define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    loader: { '.woff2': 'file', '.woff': 'file', '.webp': 'file' },
});
await copyFile(here('./index.html'), here('../dist/web/index.html'));
await copyFile(here('./BOARD-LICENSE'), here('../dist/web/BOARD-LICENSE.txt'));
await copyFile(here('./SOLLET-LICENSE'), here('../dist/web/SOLLET-LICENSE.txt'));
await mkdir(here('../dist/web/assets/'), { recursive: true });
for (const name of await readdir(here('./coin-art/'))) {
    if (name.endsWith('.webp')) await copyFile(here(`./coin-art/${name}`), here(`../dist/web/assets/${name}`));
}
