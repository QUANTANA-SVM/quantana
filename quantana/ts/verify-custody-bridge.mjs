import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Wallet, Rpc } from './dist/sdk.js';
import { QTA_RATIO } from './bridge-instructions.mjs';
import { connectLaunchpad } from './launchpad-client.mjs';
import { authorize, bridgeOrderId, bridgeScope } from './web/proofs.mjs';
import { bridgeDepositInstructions } from './web/bridge-deposit.mjs';

const [state, launchpadPath, web, ...peerUrls] = process.argv.slice(2);
const [config, launchpad, walletFile] = await Promise.all([
    join(state, 'config.json'), launchpadPath, join(state, 'qta-test-user.json'),
].map(async path => JSON.parse(await readFile(path, 'utf8'))));
const wallet = Wallet.import(walletFile);
const native = new Rpc(config.quantana);
const spl = new Rpc(config.solana);
const app = await connectLaunchpad(launchpad);
const finalized = { commitment: 'finalized' };
const testAmount = '1250000';
const testAtoms = BigInt(testAmount);
const testQta = Number(testAtoms * QTA_RATIO);
const resume = process.env.QTA_BRIDGE_TEST_EXISTING_ORDER;

async function api(path, body, expected = 200) {
    const response = await fetch(new URL(`/api/bridge${path}`, web), body && {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
}

const start = await api('');
assert.equal(start.mint, config.mint);
assert.equal(start.quantanaGenesis, config.quantanaGenesis);

function order(source, amount = testAmount) {
    const nonce = randomBytes(8).readBigUInt64LE().toString();
    const scope = bridgeScope(start, source, wallet.address, amount, nonce);
    const input = { ...authorize(wallet, scope), amount, nonce };
    return { input, record: bridgeOrderId(scope) };
}

async function settle(record) {
    for (let attempt = 0; attempt < 160; attempt++) {
        const state = await api('/settle', { record });
        assert(!['failed', 'review'].includes(state.stage), JSON.stringify(state));
        if (state.stage === 'complete') return state;
        await sleep(1000);
    }
    throw new Error(`Timed out while settling ${record}`);
}

async function proven(rpc, signature, falcon) {
    const tx = await rpc.request('getTransaction', [
        signature, { ...finalized, encoding: 'base64', maxSupportedTransactionVersion: 1 },
    ]);
    assert(tx && !tx.meta.err, `Missing finalized transaction ${signature} at ${rpc.url}`);
    const wire = Buffer.from(tx.transaction[0], 'base64');
    if (falcon) {
        assert.equal(tx.version, 1);
        assert.equal(wire.subarray(-1632, -1628).toString(), 'QF01');
    } else assert.equal(tx.version, 'legacy');
    return { slot: tx.slot, version: tx.version, bytes: wire.length, fee: tx.meta.fee };
}

const balance = async () => (await native.request('getBalance', [wallet.address, finalized])).value;
const startBalance = await balance() - (resume ? testQta : 0);
const outbound = order('solana');
await api('/lock-solana', { ...outbound.input, amount: '1250001' }, 403);
await api('/lock-solana', order('solana', '2000001').input, 400);

if (!resume) {
    const locks = await Promise.all([api('/lock-solana', outbound.input), api('/lock-solana', outbound.input)]);
    assert.equal(locks[0].record, outbound.record);
    assert.equal(locks[0].sourceSignature, locks[1].sourceSignature);
    console.log(JSON.stringify({ queued: locks[0] }));
}
const out = await settle(resume ?? outbound.record);
const outSolana = await proven(spl, out.sourceSignature, false);
const outQuantana = await proven(native, out.destinationSignature, true);
assert.equal(await balance(), startBalance + testQta);
const pending = await api('');
assert.equal(BigInt(pending.vaultAtoms) - BigInt(start.vaultAtoms), resume ? 0n : testAtoms);

const inbound = order('quantana');
const wrong = await app.prepare(wallet, bridgeDepositInstructions(wallet.address, start.quantanaVault, '1249999', inbound.record));
await api('/lock-quantana', { ...inbound.input, wire: Buffer.from(wrong.wire).toString('base64') }, 400);
const deposit = await app.prepare(wallet, bridgeDepositInstructions(wallet.address, start.quantanaVault, testAmount, inbound.record));
const reverseInput = { ...inbound.input, wire: Buffer.from(deposit.wire).toString('base64') };
const reverse = await api('/lock-quantana', reverseInput);
assert.equal(reverse.record, inbound.record);
assert.equal(reverse.sourceSignature, deposit.signature);
const back = await settle(inbound.record);
const backSolana = await proven(spl, back.destinationSignature, false);
const backQuantana = await proven(native, back.sourceSignature, true);
assert.equal(await balance(), startBalance - backQuantana.fee);
assert.deepEqual(await api('/lock-quantana', reverseInput), back);
if (!resume) assert.deepEqual(await api('/lock-solana', outbound.input), out);

const end = await api('');
for (const field of ['lockedAtoms', 'redeemableAtoms', 'vaultAtoms']) {
    assert.equal(BigInt(end[field]), BigInt(start[field]) - (resume ? testAtoms : 0n));
}
assert.equal(BigInt(end.demoBalanceAtoms), BigInt(start.demoBalanceAtoms) + (resume ? testAtoms : 0n));
const replay = await Promise.all(peerUrls.map(async url => {
    const rpc = new Rpc(url);
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
        try {
            const txs = await Promise.all([proven(rpc, out.destinationSignature, true), proven(rpc, back.sourceSignature, true)]);
            return { url, slots: txs.map(tx => tx.slot) };
        } catch {
            await sleep(1000);
        }
    }
    throw new Error(`Falcon transactions failed to replay on ${url}`);
}));
console.log(JSON.stringify({
    amount: '1.25', mint: start.mint, wallet: wallet.address, out, back,
    finality: { outSolana, outQuantana, backQuantana, backSolana }, replay,
}, null, 2));
