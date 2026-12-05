import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { falcon512padded } from '@noble/post-quantum/falcon.js';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { addressFromFalconKey, Wallet } from '../dist/sdk.js';
import { connectLaunchpad } from '../launchpad-client.mjs';
import { faucetScope, labelScope, proofDigest } from './proofs.mjs';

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
const www = fileURLToPath(new URL('../dist/web/', import.meta.url));
const drip = 5_000_000_000n;
await mkdir(state, { recursive: true, mode: 0o700 });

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

async function body(req) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new RequestError(415, 'JSON is required.');
    let bytes = 0;
    const chunks = [];
    for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 20_000) throw new RequestError(413, 'Request is too large.');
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

const methods = new Set(['getGenesisHash', 'getHealth', 'getAccountInfo', 'getMultipleAccounts', 'getBalance',
    'getLatestBlockhash', 'getSignatureStatuses', 'getProgramAccounts', 'sendTransaction', 'simulateTransaction']);
const mime = { txt: 'text/plain; charset=utf-8', html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2', woff: 'font/woff' };

createServer(async (req, res) => {
    res.setHeader('content-security-policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'; img-src 'self' data:; style-src 'self'");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    try {
        if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) {
            throw new RequestError(403, 'Use the local Quantana address.');
        }
        const { pathname } = new URL(req.url, origin);
        if (req.method === 'GET' && pathname === '/api/config') {
            return sendJson(res, 200, { genesis, launchpad, raydium, admin, fee, faucet: Boolean(faucet), drip: drip.toString() });
        }
        if (req.method === 'GET' && pathname === '/api/labels') return sendJson(res, 200, Object.fromEntries(labels));
        if (req.method === 'POST' && pathname === '/rpc') {
            const command = await body(req);
            if (!methods.has(command.method) || (command.method === 'getProgramAccounts' && command.params?.[0] !== launchpad)) {
                return sendJson(res, 200, { jsonrpc: '2.0', id: command.id ?? null, error: { code: -32601, message: 'RPC method unavailable' } });
            }
            const reply = await fetch(config.rpc, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command), signal: AbortSignal.timeout(10_000),
            });
            res.writeHead(reply.status, { 'content-type': 'application/json; charset=utf-8' });
            return res.end(await reply.text());
        }
        if (req.method === 'POST' && pathname === '/api/labels') {
            const input = await body(req);
            const { name, symbol, curve } = input;
            if (typeof name !== 'string' || name.trim() !== name || name.length < 2 || name.length > 28 || !/^[a-zA-Z0-9 ._-]+$/u.test(name) ||
                typeof symbol !== 'string' || !/^[A-Z0-9]{2,8}$/.test(symbol) || typeof curve !== 'string' || curve.length > 44) {
                throw new RequestError(400, 'Check the name and ticker.');
            }
            verify(input, labelScope(genesis, curve, name, symbol));
            const market = await app.status(new PublicKey(curve));
            if (market.creator !== input.address) throw new RequestError(403, 'Only the coin creator can set its name.');
            await serialized(async () => {
                labels.set(curve, { name, symbol });
                await save(labelsPath, labels);
            });
            return sendJson(res, 200, { name, symbol });
        }
        if (req.method === 'POST' && pathname === '/api/faucet') {
            if (!faucet) throw new RequestError(503, 'The faucet is not funded yet.');
            const input = await body(req);
            verify(input, faucetScope(genesis, input.address));
            const result = await serialized(async () => {
                if (claims.has(input.address)) throw new RequestError(409, 'This wallet already claimed test QTA.');
                const balance = BigInt(await app.chain.getBalance(new PublicKey(faucet.address)));
                if (balance < drip + 5_000n) throw new RequestError(503, 'The test faucet has run out.');
                claims.set(input.address, { requested: new Date().toISOString() });
                await save(claimsPath, claims);
                const signature = await app.send(faucet, [SystemProgram.transfer({
                    fromPubkey: new PublicKey(faucet.address), toPubkey: new PublicKey(input.address), lamports: drip,
                })]);
                claims.set(input.address, { ...claims.get(input.address), signature });
                await save(claimsPath, claims);
                return { signature, atoms: drip.toString() };
            });
            return sendJson(res, 200, result);
        }
        if (req.method === 'GET' && (pathname === '/' || pathname === '/BOARD-LICENSE.txt' || /^\/(?:assets\/)?[a-zA-Z0-9._-]+\.(?:js|css|woff2?)$/.test(pathname))) {
            const name = pathname === '/' ? 'index.html' : pathname.slice(1);
            let bytes;
            try {
                bytes = await readFile(join(www, name));
            } catch (error) {
                if (error.code === 'ENOENT') throw new RequestError(404, 'File not found.');
                throw error;
            }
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
