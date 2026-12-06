import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';
import {
    createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAccount,
    getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';
import { Wallet, Rpc } from './dist/sdk.js';
import { BRIDGE_CAP, BRIDGE_DECIMALS, BRIDGE_DEPOSIT_WINDOW_MS, QTA_RATIO } from './bridge-instructions.mjs';
import { connectLaunchpad } from './launchpad-client.mjs';
import { addressDepositScope, authorize, bridgeOrderId, bridgeScope } from './web/proofs.mjs';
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
assert.equal(start.solanaFeePayer, config.solanaFeePayer);
assert.equal(start.capacityAtoms, config.capacityAtoms ?? BRIDGE_CAP.toString());
const capacity = BigInt(start.capacityAtoms);
const forwardAvailable = BigInt(start.forwardAvailableAtoms);
const addressMode = start.depositAddresses === true;
assert(!addressMode || !resume, 'Run a new address deposit to verify its funding and treasury fee.');
const forwardEndpoint = addressMode ? '/open-deposit' : '/lock-solana';
const solanaRecipient = addressMode ? Keypair.generate().publicKey : null;

function order(source, amount = testAmount, recipient = null, signer = wallet) {
    const nonce = randomBytes(8).readBigUInt64LE().toString();
    const scope = addressMode && source === 'solana' ? addressDepositScope(start, signer.address, amount, nonce)
        : bridgeScope(start, source, signer.address, amount, nonce, recipient);
    const input = { ...authorize(signer, scope), amount, nonce, recipient };
    return { input, record: bridgeOrderId(scope) };
}

async function settle(record) {
    for (let attempt = 0; attempt < 160; attempt++) {
        const state = await api('/settle', { record });
        assert(!['failed', 'review', 'expired'].includes(state.stage), JSON.stringify(state));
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
await api(forwardEndpoint, { ...outbound.input, amount: '1250001' }, 403);
await api(forwardEndpoint, order('solana', (capacity + 1n).toString()).input, 400);
if (forwardAvailable < capacity) {
    await api(forwardEndpoint, order('solana', capacity.toString()).input, 409);
}

const chain = new Connection(config.solana, 'confirmed');
const mint = new PublicKey(start.mint);
const program = TOKEN_2022_PROGRAM_ID;
const ata = owner => getAssociatedTokenAddressSync(mint, owner, false, program);
const operatorKeypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(
    await readFile(join(state, 'solana-operator-keypair.json'), 'utf8'),
)));
const operator = operatorKeypair.publicKey.toBase58();
assert.equal(start.solanaVault, ata(operatorKeypair.publicKey).toBase58());
const solanaFeePayer = start.solanaFeePayer;

async function checkSolanaPayment(signature, authority, fallbackPayer) {
    const tx = await chain.getTransaction(signature, finalized);
    assert(tx && !tx.meta.err, `Missing finalized Solana payment ${signature}`);
    const { accountKeys, header } = tx.transaction.message;
    assert.equal(accountKeys[0].toBase58(), solanaFeePayer ?? fallbackPayer);
    assert(accountKeys.slice(0, header.numRequiredSignatures).some(account => account.toBase58() === authority));
    const debitedLamports = tx.meta.preBalances[0] - tx.meta.postBalances[0];
    assert(debitedLamports >= tx.meta.fee);
    return { payer: accountKeys[0].toBase58(), debitedLamports, feeLamports: tx.meta.fee };
}

const tokenBalance = async address => {
    if (!await chain.getAccountInfo(address, 'finalized')) return 0n;
    return (await getAccount(chain, address, 'finalized', program)).amount;
};
const fee = addressMode ? BigInt(start.depositFeeAtoms) : 0n;
const treasury = fee ? ata(new PublicKey(start.depositFeeWallet)) : null;
const treasuryStart = treasury ? await tokenBalance(treasury) : 0n;
let fundingSignature;

if (!resume) {
    const requestedAt = Date.now();
    const locks = await Promise.all([api(forwardEndpoint, outbound.input), api(forwardEndpoint, outbound.input)]);
    const openedAt = Date.now();
    assert.equal(locks[0].record, outbound.record);
    assert.deepEqual(locks[0], locks[1]);
    const afterReservation = await api('');
    assert(BigInt(afterReservation.forwardAvailableAtoms) <= forwardAvailable - testAtoms);
    await api(forwardEndpoint, order('solana', forwardAvailable.toString(), null, Wallet.generate()).input, 409);
    if (addressMode) {
        const quote = locks[0];
        assert.equal(quote.stage, 'awaiting-deposit');
        assert(quote.expiresAt >= requestedAt + BRIDGE_DEPOSIT_WINDOW_MS);
        assert(quote.expiresAt <= openedAt + BRIDGE_DEPOSIT_WINDOW_MS);
        assert.equal(BigInt(quote.expectedAtoms), testAtoms + fee);
        const owner = new PublicKey(quote.depositWallet);
        const account = ata(owner);
        assert.equal(quote.depositAccount, account.toBase58());
        assert.equal(await chain.getBalance(owner, 'finalized'), 0);
        assert.equal(quote.destinationSignature, null);
        const values = JSON.parse(await readFile(join(state, 'solana-user-keypair.json'), 'utf8'));
        const sender = Keypair.fromSecretKey(Uint8Array.from(values));
        const lifetime = await spl.lifetime();
        const tx = new Transaction({ feePayer: sender.publicKey, recentBlockhash: lifetime.blockhash }).add(
            createAssociatedTokenAccountIdempotentInstruction(sender.publicKey, account, owner, mint, program),
            createTransferCheckedInstruction(ata(sender.publicKey), mint, account, sender.publicKey,
                BigInt(quote.expectedAtoms), BRIDGE_DECIMALS, [], program),
        );
        tx.sign(sender);
        const wire = tx.serialize();
        assert.equal((await spl.simulate(wire)).err, null);
        fundingSignature = await spl.send(wire);
        await spl.confirm(fundingSignature, 'finalized', 120_000);
    }
    console.log(JSON.stringify({ queued: locks[0] }));
}
const out = await settle(resume ?? outbound.record);
const outSolana = await proven(spl, out.sourceSignature, false);
const outQuantana = await proven(native, out.destinationSignature, true);
const collectionPayment = resume ? null : await checkSolanaPayment(out.sourceSignature,
    addressMode ? out.depositWallet : start.testSolanaWallet, addressMode ? operator : start.testSolanaWallet);
if (addressMode) {
    assert.notEqual(fundingSignature, out.sourceSignature);
    assert.equal(await chain.getBalance(new PublicKey(out.depositWallet), 'finalized'), 0);
    assert.equal(await tokenBalance(new PublicKey(out.depositAccount)), 0n);
    if (treasury) assert.equal(await tokenBalance(treasury), treasuryStart + fee);
}
assert.equal(await balance(), startBalance + testQta);
const pending = await api('');
assert.equal(BigInt(pending.vaultAtoms) - BigInt(start.vaultAtoms), resume ? 0n : testAtoms);

const inbound = order('quantana', testAmount, solanaRecipient?.toBase58());
const wrong = await app.prepare(wallet, bridgeDepositInstructions(wallet.address, start.quantanaVault, '1249999', inbound.record));
await api('/lock-quantana', { ...inbound.input, wire: Buffer.from(wrong.wire).toString('base64') }, 400);
const deposit = await app.prepare(wallet, bridgeDepositInstructions(wallet.address, start.quantanaVault, testAmount, inbound.record));
const reverseInput = { ...inbound.input, wire: Buffer.from(deposit.wire).toString('base64') };
if (addressMode) await api('/lock-quantana', { ...reverseInput, recipient: start.testSolanaWallet }, 403);
const reverse = await api('/lock-quantana', reverseInput);
assert.equal(reverse.record, inbound.record);
assert.equal(reverse.sourceSignature, deposit.signature);
const back = await settle(inbound.record);
const backSolana = await proven(spl, back.destinationSignature, false);
const backQuantana = await proven(native, back.sourceSignature, true);
const payoutPayment = await checkSolanaPayment(back.destinationSignature, operator, operator);
if (solanaRecipient) assert.equal(await tokenBalance(ata(solanaRecipient)), testAtoms);
assert.equal(await balance(), startBalance - backQuantana.fee);
assert.deepEqual(await api('/lock-quantana', reverseInput), back);
if (!resume) assert.deepEqual(await api(forwardEndpoint, outbound.input), out);

const end = await api('');
for (const field of ['lockedAtoms', 'redeemableAtoms', 'vaultAtoms']) {
    assert.equal(BigInt(end[field]), BigInt(start[field]) - (resume ? testAtoms : 0n));
}
assert.equal(BigInt(end.demoBalanceAtoms), BigInt(start.demoBalanceAtoms) + (resume ? testAtoms : addressMode ? -testAtoms - fee : 0n));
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
    amount: '1.25', capacityAtoms: start.capacityAtoms, initialForwardAvailableAtoms: start.forwardAvailableAtoms,
    mint: start.mint, wallet: wallet.address, out, back,
    ...(addressMode ? { fundingSignature, solanaRecipient: solanaRecipient.toBase58(), feeAtoms: fee.toString(), depositWalletSol: 0 } : {}),
    solanaPayments: { collection: collectionPayment, payout: payoutPayment },
    finality: { outSolana, outQuantana, backQuantana, backSolana }, replay,
}, null, 2));
