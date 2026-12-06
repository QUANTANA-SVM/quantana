import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { falcon512padded } from '@noble/post-quantum/falcon.js';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { addressFromFalconKey, Wallet } from '../dist/sdk.js';
import { connectLaunchpad } from '../launchpad-client.mjs';
import { faucetScope, labelScope, proofDigest } from './proofs.mjs';
import { DESCRIPTION_LIMIT, imageDigest, imageExtension, MAX_IMAGE_BYTES, validCoinImage } from './coin-media.mjs';
import { coinLinks } from './coin-links.mjs';
import { recentTrades } from './trade-history.mjs';
import { bridgeService } from './bridge-service.mjs';
import { networkSnapshot } from './network.mjs';
import { explorerCommand } from './explorer-rpc.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const state = resolve(process.env.QTA_WEB_STATE ?? join(root, 'quantana-state/web'));
const config = JSON.parse(await readFile(process.env.QTA_LAUNCHPAD_CONFIG ?? join(root, 'quantana-state/launchpad/config.json'), 'utf8'));
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(config.rpc)) throw new Error('Expected local Quantana RPC');
const app = await connectLaunchpad(config);
const { genesis, launchpad, raydium, admin, fee } = config;
const programs = await app.chain.getMultipleAccountsInfo([launchpad, raydium].map(value => new PublicKey(value)));
if (!programs.every(program => program?.executable)) throw new Error('Launchpad or Raydium program is unavailable');
const port = Number(process.env.QTA_WEB_PORT ?? 4173);
const origin = `http://127.0.0.1:${port}`;
const originsByHost = new Map([[new URL(origin).host, origin]]);
const publicOrigins = [process.env.QTA_WEB_PUBLIC_ORIGIN, ...(process.env.QTA_WEB_PUBLIC_ORIGINS ?? '').split(',')];
for (const value of publicOrigins) {
    const publicOrigin = value?.trim();
    if (!publicOrigin) continue;
    const publicUrl = new URL(publicOrigin);
    if (publicUrl.protocol !== 'https:' || publicUrl.origin !== publicOrigin) {
        throw new Error('Configured public origins must be HTTPS origins without a path.');
    }
    originsByHost.set(publicUrl.host, publicUrl.origin);
}
const www = fileURLToPath(new URL('../dist/web/', import.meta.url));
const drip = 5_000_000_000n;
const media = join(state, 'media');
await mkdir(media, { recursive: true, mode: 0o700 });

async function readObject(path) {
    try {
        return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return {};
    }
}

const labelsPath = join(state, 'labels.json');
const claimsPath = join(state, 'claims.json');
const labels = new Map(Object.entries(await readObject(labelsPath)));
const claims = new Map(Object.entries(await readObject(claimsPath)));
const faucetPath = join(state, 'faucet.json');
let faucet;
try {
    faucet = Wallet.import(JSON.parse(await readFile(faucetPath, 'utf8')));
} catch (error) {
    if (error.code !== 'ENOENT') throw error;
}
let writes = Promise.resolve();
function serialized(work) {
    const next = writes.then(work);
    writes = next.catch(() => {});
    return next;
}

async function save(path, records) {
    const temporary = `${path}.tmp`;
    await writeFile(temporary, JSON.stringify(Object.fromEntries(records), null, 2), { mode: 0o600 });
    await rename(temporary, path);
}

function sendJson(res, status, value) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
}

class RequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

async function body(req, limit = 20_000) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new RequestError(415, 'JSON is required.');
    if (Number(req.headers['content-length']) > limit) throw new RequestError(413, 'Request is too large.');
    let bytes = 0;
    const chunks = [];
    for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > limit) throw new RequestError(413, 'Request is too large.');
        chunks.push(chunk);
    }
    try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch {
        // Return a client error for an invalid payload.
    }
    throw new RequestError(400, 'Invalid request body.');
}

function decode(input, length) {
    if (typeof input !== 'string' || input.length !== Math.ceil(length / 3) * 4) throw new RequestError(400, 'Invalid signature format.');
    const bytes = Buffer.from(input, 'base64');
    if (bytes.length !== length || bytes.toString('base64') !== input) throw new RequestError(400, 'Invalid signature format.');
    return bytes;
}

function verify(input, fields) {
    const publicKey = decode(input.publicKey, 897);
    const proof = decode(input.proof, 666);
    let valid = false;
    try {
        valid = addressFromFalconKey(publicKey) === input.address && falcon512padded.verify(proof, proofDigest(fields), publicKey);
    } catch {
        // Untrusted proof bytes may fail to decode.
    }
    if (!valid) throw new RequestError(403, 'Falcon-512 signature verification failed.');
}

const bridge = bridgeService({ genesis, verify });
let bridgeWrites = Promise.resolve();
function serializeBridge(work) {
    const next = bridgeWrites.then(work);
    bridgeWrites = next.catch(() => {});
    return next;
}

const methods = new Set(['getGenesisHash', 'getHealth', 'getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getBlockHeight',
    'getLatestBlockhash', 'getSignatureStatuses', 'getProgramAccounts', 'sendTransaction', 'simulateTransaction']);
async function localRpc(method, params = []) {
    const response = await fetch(config.rpc, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5_000),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!response.ok) throw new Error(`Quantana RPC returned HTTP ${response.status}`);
    const { result, error } = await response.json();
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
}
const readNetwork = networkSnapshot(localRpc, genesis);
const mime = { png: 'image/png', webp: 'image/webp', txt: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2', woff: 'font/woff' };

function sendHeroVideo(req, res, bytes) {
    const headers = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=31536000, immutable' };
    const range = req.method === 'GET' && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (!range || (!range[1] && !range[2])) {
        res.writeHead(200, { ...headers, 'content-length': bytes.length });
        return res.end(req.method === 'HEAD' ? undefined : bytes);
    }
    const [, first, last] = range;
    const start = first ? Number(first) : Math.max(0, bytes.length - Number(last));
    const end = first && last ? Math.min(Number(last), bytes.length - 1) : bytes.length - 1;
    if (start > end) {
        res.writeHead(416, { ...headers, 'content-range': `bytes */${bytes.length}` });
        return res.end();
    }
    res.writeHead(206, { ...headers, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${bytes.length}` });
    return res.end(bytes.subarray(start, end + 1));
}

createServer(async (req, res) => {
    res.setHeader('content-security-policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data:; style-src 'self'");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    try {
        const requestOrigin = originsByHost.get(req.headers.host);
        if (!requestOrigin || (req.headers.origin && req.headers.origin !== requestOrigin)) {
            throw new RequestError(403, 'Use a configured Quantana address.');
        }
        const { pathname, searchParams } = new URL(req.url, requestOrigin);
        if (req.method === 'GET' && pathname === '/api/network') {
            const snapshot = await readNetwork().catch(error => {
                console.error(error.message.slice(0, 300));
                throw new RequestError(503, 'Live network statistics are temporarily unavailable.');
            });
            return sendJson(res, 200, snapshot);
        }
        if (req.method === 'GET' && pathname === '/api/config') {
            return sendJson(res, 200, { genesis, launchpad, raydium, admin, fee, faucet: Boolean(faucet), drip: drip.toString() });
        }
        if (req.method === 'GET' && pathname === '/api/labels') return sendJson(res, 200, Object.fromEntries(labels));
        if (req.method === 'GET' && pathname === '/api/bridge') return sendJson(res, 200, await bridge.status());
        if (req.method === 'POST' && ['/api/bridge/lock-solana', '/api/bridge/settle'].includes(pathname)) {
            const input = await body(req);
            const action = pathname.endsWith('/settle') ? bridge.settle : bridge.lockSolana;
            return sendJson(res, 200, await serializeBridge(() => action(input)));
        }
        if (req.method === 'GET' && pathname === '/api/trades') {
            let curve;
            try {
                curve = new PublicKey(searchParams.get('coin') ?? '');
            } catch {
                throw new RequestError(400, 'Invalid coin address.');
            }
            const market = await app.status(curve).catch(error => {
                if (error.message === 'Invalid curve account') throw new RequestError(404, 'Coin not found.');
                throw error;
            });
            return sendJson(res, 200, await recentTrades(app, market));
        }
        if (req.method === 'POST' && (pathname === '/rpc' || pathname === '/explorer-rpc')) {
            const command = await body(req);
            const error = pathname === '/explorer-rpc' ? explorerCommand(command)
                : !methods.has(command.method) || (command.method === 'getProgramAccounts' && command.params?.[0] !== launchpad)
                    ? { code: -32601, message: 'RPC method unavailable' } : null;
            if (error) return sendJson(res, 200, { jsonrpc: '2.0', id: command.id ?? null, error });
            const reply = await fetch(config.rpc, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command), signal: AbortSignal.timeout(10_000),
            });
            res.writeHead(reply.status, { 'content-type': 'application/json; charset=utf-8' });
            return res.end(await reply.text());
        }
        if (req.method === 'POST' && pathname === '/api/labels') {
            const input = await body(req, Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 8000);
            const { name, symbol, curve, description, image } = input;
            if (typeof name !== 'string' || name.trim() !== name || name.length < 2 || name.length > 28 || !/^[a-zA-Z0-9 ._-]+$/.test(name) ||
                typeof symbol !== 'string' || !/^[A-Z0-9]{2,8}$/.test(symbol) || typeof curve !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(curve)) {
                throw new RequestError(400, 'Check the name, ticker and coin address.');
            }
            if (typeof description !== 'string' || description.length > DESCRIPTION_LIMIT || description !== description.trim() || /[\x00-\x08\x0b-\x1f\x7f]/.test(description)) {
                throw new RequestError(400, `The description must be ${DESCRIPTION_LIMIT} characters or fewer.`);
            }
            if (image && (typeof image.hash !== 'string' || !/^[a-f0-9]{64}$/.test(image.hash) || !Object.hasOwn(imageExtension, image.type) ||
                typeof image.data !== 'string' || image.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4)) {
                throw new RequestError(400, 'Invalid coin image.');
            }
            let links;
            try {
                links = coinLinks(input.links);
            } catch (error) {
                throw new RequestError(400, error.message);
            }
            verify(input, labelScope(genesis, curve, name, symbol, description, image?.hash ?? '', links));
            let address;
            try {
                address = new PublicKey(curve);
            } catch {
                throw new RequestError(400, 'Invalid coin address.');
            }
            const market = await app.status(address);
            if (market.creator !== input.address) throw new RequestError(403, 'Only the coin creator can publish its details.');
            let filename;
            let bytes;
            if (image) {
                bytes = Buffer.from(image.data, 'base64');
                if (bytes.toString('base64') !== image.data || !validCoinImage(bytes, image.type) || imageDigest(bytes) !== image.hash) {
                    throw new RequestError(400, 'The image does not match the signed coin details.');
                }
                filename = `${image.hash}.${imageExtension[image.type]}`;
            }
            const details = { name, symbol, description, links, ...(filename ? { image: `/media/${filename}` } : {}) };
            await serialized(async () => {
                if (filename) {
                    const path = join(media, filename);
                    await writeFile(`${path}.tmp`, bytes, { mode: 0o600 });
                    await rename(`${path}.tmp`, path);
                }
                const next = new Map(labels).set(curve, details);
                await save(labelsPath, next);
                labels.set(curve, details);
            });
            return sendJson(res, 200, details);
        }
        if (req.method === 'GET' && /^\/media\/[a-f0-9]{64}\.(?:webp|png)$/.test(pathname)) {
            const filename = pathname.slice('/media/'.length);
            let bytes;
            try {
                bytes = await readFile(join(media, filename));
            } catch (error) {
                if (error.code === 'ENOENT') throw new RequestError(404, 'Image not found.');
                throw error;
            }
            res.writeHead(200, { 'content-type': mime[filename.split('.').at(-1)], 'cache-control': 'public, max-age=31536000, immutable' });
            return res.end(bytes);
        }
        if (req.method === 'POST' && pathname === '/api/faucet') {
            if (!faucet) throw new RequestError(503, 'The faucet is not funded yet.');
            const input = await body(req);
            verify(input, faucetScope(genesis, input.address));
            const result = await serialized(async () => {
                const prior = claims.get(input.address);
                if (prior?.signature && !prior.wire) return { signature: prior.signature, atoms: drip.toString(), alreadyClaimed: true };
                if (prior && !prior.wire) throw new RequestError(409, 'This wallet already has a faucet request. Check the wallet balance.');
                const persist = async record => {
                    const next = new Map(claims);
                    if (record) next.set(input.address, record);
                    else next.delete(input.address);
                    await save(claimsPath, next);
                    if (record) claims.set(input.address, record);
                    else claims.delete(input.address);
                };
                let prepared;
                let requested;
                if (prior) {
                    prepared = { ...prior, wire: Buffer.from(prior.wire, 'base64') };
                    requested = prior.requested;
                } else {
                    const payer = new PublicKey(faucet.address);
                    const balance = BigInt(await app.chain.getBalance(payer));
                    const rent = BigInt(await app.chain.getMinimumBalanceForRentExemption(0));
                    if (balance < drip + rent + 5_000n) throw new RequestError(503, 'The test faucet has run out. Try again after it is refilled.');
                    prepared = await app.prepare(faucet, [SystemProgram.transfer({
                        fromPubkey: payer, toPubkey: new PublicKey(input.address), lamports: drip,
                    })]);
                    requested = new Date().toISOString();
                    await persist({ ...prepared, requested, wire: Buffer.from(prepared.wire).toString('base64') });
                }
                try {
                    const signature = await app.submit(prepared, Boolean(prior));
                    await persist({ requested, signature });
                    return { signature, atoms: drip.toString() };
                } catch (error) {
                    if (error.mayResign) {
                        await persist(null);
                        throw new RequestError(503, 'The faucet transfer did not go through. You can try again.');
                    }
                    throw new RequestError(503, 'The faucet is checking your previous request. Try again to see its status.');
                }
            });
            return sendJson(res, 200, result);
        }
        const appPage = ['/', '/board', '/create', '/bridge'].includes(pathname);
        const heroVideo = /^\/assets\/network-hero-motion-[a-zA-Z0-9]+\.mp4$/.test(pathname);
        if ((heroVideo && ['GET', 'HEAD'].includes(req.method)) ||
            (req.method === 'GET' && (appPage || pathname === '/BOARD-LICENSE.txt' || /^\/(?:assets\/)?[a-zA-Z0-9._-]+\.(?:js|css|woff2?|png|webp)$/.test(pathname)))) {
            const name = appPage ? 'index.html' : pathname.slice(1);
            let bytes;
            try {
                bytes = await readFile(join(www, name));
            } catch (error) {
                if (error.code === 'ENOENT') throw new RequestError(404, 'File not found.');
                throw error;
            }
            if (heroVideo) return sendHeroVideo(req, res, bytes);
            res.writeHead(200, { 'content-type': mime[name.split('.').at(-1)] });
            return res.end(bytes);
        }
        throw new RequestError(404, 'Page not found.');
    } catch (error) {
        if (!error.status) console.error(error.message.slice(0, 1200));
        if (!res.headersSent) sendJson(res, error.status ?? 502, { error: error.status ? error.message : 'The local service did not complete the request. Try again.' });
        else res.end();
    }
}).listen(port, '127.0.0.1', () => console.log(`Quantana Launchpad: ${origin}`));
