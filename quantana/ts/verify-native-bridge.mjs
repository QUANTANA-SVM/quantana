import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { getAccount, getMint, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { Rpc } from './dist/sdk.js';
import { connect, QTA_RATIO, CONFIRM_TIMEOUT_MS } from './native-bridge.mjs';

const path = process.env.QTA_NATIVE_BRIDGE_CONFIG ?? fileURLToPath(new URL('../../quantana-state/native-bridge/config.json', import.meta.url));
const app = await connect(path);
const { spl, native, nativeUser, wallets, holding, mint, escrow } = app;
const report = { phase: 'in-progress', config: await app.status(), transactions: {}, checks: [] };
const reportPath = join(dirname(path), 'verification.json');
const encode = value => JSON.stringify(value, (_, member) => typeof member === 'bigint' ? member.toString() : member, 2);
async function checkpoint() {
    const pending = `${reportPath}.${process.pid}.tmp`;
    await writeFile(pending, encode(report) + '\n', { mode: 0o600 });
    await rename(pending, reportPath);
}
const { transactions, checks } = report;
const amount = 1_250_000n;
const balanceSpl = async address => (await getAccount(spl.chain, address, 'finalized', TOKEN_2022_PROGRAM_ID)).amount;
const balanceQta = async address => BigInt(await native.chain.getBalance(address, 'finalized'));
const solanaRecipient = wallets.solanaUser.publicKey;
const token = await getMint(spl.chain, mint, 'finalized', TOKEN_2022_PROGRAM_ID);
assert.equal(token.decimals, 6);
assert.equal(token.mintAuthority, null);
assert.equal(token.freezeAuthority, null);

const before = { spl: await balanceSpl(holding), escrow: await balanceSpl(escrow), qta: await balanceQta(nativeUser), vault: await balanceQta(native.vault) };
assert.equal(report.config.lockedSplAtoms, 0n);
assert.equal(report.config.redeemableSplAtoms, 0n);
assert.equal(before.escrow, 0n);
await assert.rejects(app.lock(spl, nativeUser, 2_000_001n), /CapExceeded/);
await assert.rejects(app.lock(native, solanaRecipient, 1n), /InsufficientBacking/);
checks.push('cap-and-unbacked-redemption-rejected');

const ed = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(join(dirname(path), 'deployer-keypair.json'), 'utf8'))));
const { blockhash } = await native.chain.getLatestBlockhash();
const classic = new Transaction({ feePayer: ed.publicKey, recentBlockhash: blockhash });
classic.add(app.lockIx(native, ed.publicKey, solanaRecipient, 1n, 123n).instruction);
classic.sign(ed);
const rejected = await native.rpc.simulate(classic.serialize());
assert.ok(rejected.err && rejected.logs.some(line => line.includes('FalconRequired')), JSON.stringify(rejected));
checks.push('quantana-rejected-ed25519');

transactions.lockSpl = await app.lock(spl, nativeUser, amount);
await checkpoint();
await spl.rpc.confirm(transactions.lockSpl.signature, 'finalized', CONFIRM_TIMEOUT_MS);
assert.equal(await balanceSpl(holding), before.spl - amount);
assert.equal(await balanceSpl(escrow), before.escrow + amount);
const splRecord = new PublicKey(transactions.lockSpl.record);
await assert.rejects(app.prepareRelay(native, splRecord), /No finalized source record/);
const forward = await app.prepareRelay(spl, splRecord);
const release = forward.instructions[0];
const unauthorized = new TransactionInstruction({ programId: release.programId, data: release.data,
    keys: [{ ...release.keys[0], pubkey: nativeUser }, ...release.keys.slice(1)] });
await assert.rejects(app.send(native, wallets.qtaUser, [unauthorized]), /ConstraintHasOne/);
checks.push('wrong-source-chain-and-unauthorized-falcon-relayer-rejected');

transactions.releaseQta = await app.relay(spl, splRecord);
await checkpoint();
await native.rpc.confirm(transactions.releaseQta.signature, 'finalized', CONFIRM_TIMEOUT_MS);
assert.equal(await balanceQta(nativeUser), before.qta + amount * QTA_RATIO);
assert.equal(await balanceQta(native.vault), before.vault - amount * QTA_RATIO);
assert.equal((await app.status()).redeemableSplAtoms, amount);
const duplicateQta = await app.relay(spl, splRecord);
assert.deepEqual(duplicateQta, { receipt: transactions.releaseQta.receipt, alreadyRelayed: true });
await assert.rejects(app.send(native, wallets.qtaOperator, forward.instructions), /already in use/i);
checks.push('spl-to-native-qta-exact-balance-and-replay-protection');

transactions.lockQta = await app.lock(native, solanaRecipient, amount);
await checkpoint();
await native.rpc.confirm(transactions.lockQta.signature, 'finalized', CONFIRM_TIMEOUT_MS);
const locked = await native.rpc.request('getTransaction', [transactions.lockQta.signature, {
    commitment: 'finalized', maxSupportedTransactionVersion: 1,
}]);
assert.equal(locked.version, 1);
assert.equal(await balanceQta(native.vault), before.vault);
assert.ok(await balanceQta(nativeUser) < before.qta); // Fee and rent for the outbound account.
assert.equal((await app.status()).redeemableSplAtoms, 0n);
const qtaRecord = new PublicKey(transactions.lockQta.record);
const reverse = await app.prepareRelay(native, qtaRecord);
transactions.releaseSpl = await app.relay(native, qtaRecord);
await checkpoint();
await spl.rpc.confirm(transactions.releaseSpl.signature, 'finalized', CONFIRM_TIMEOUT_MS);
assert.equal(await balanceSpl(holding), before.spl);
assert.equal(await balanceSpl(escrow), before.escrow);
assert.equal((await app.status()).lockedSplAtoms, 0n);
assert.deepEqual(await app.relay(native, qtaRecord), { receipt: transactions.releaseSpl.receipt, alreadyRelayed: true });
await assert.rejects(app.send(spl, wallets.solanaOperator, reverse.instructions), /already in use/i);
checks.push('native-qta-to-spl-exact-vault-restoration-and-replay-protection');

const peers = (process.env.QTA_BRIDGE_PEERS ?? `${native.rpc.url},http://127.0.0.1:28901,http://127.0.0.1:28903`).split(',');
report.quantanaValidators = await Promise.all(peers.map(async url => {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(url)) throw new Error('Expected loopback peer');
    const rpc = new Rpc(url);
    assert.equal(await rpc.request('getGenesisHash'), native.genesis.toBase58());
    await rpc.confirm(transactions.lockQta.signature, 'finalized', CONFIRM_TIMEOUT_MS);
    const { value: statuses } = await rpc.request('getSignatureStatuses', [
        [transactions.releaseQta.signature, transactions.lockQta.signature], { searchTransactionHistory: true },
    ]);
    assert.ok(statuses.every(status => status?.confirmationStatus === 'finalized' && status.err === null));
    const falconTransactions = await Promise.all([transactions.releaseQta, transactions.lockQta].map(async ({ signature }) => {
        const tx = await rpc.request('getTransaction', [signature, {
            encoding: 'base64', commitment: 'finalized', maxSupportedTransactionVersion: 1,
        }]);
        assert.equal(tx.version, 1);
        assert.equal(tx.meta.err, null);
        const wire = Buffer.from(tx.transaction[0], 'base64');
        assert.equal(wire[1], 1);
        const proofOffset = wire.length - 64 - (4 + 1 + 897 + 666);
        assert.equal(wire.subarray(proofOffset, proofOffset + 4).toString(), 'QF01');
        return { signature, bytes: wire.length };
    }));
    return { rpc: url, finalizedSlot: await rpc.request('getSlot', [{ commitment: 'finalized' }]), falconTransactions };
}));
report.amountSplAtoms = amount;
report.amountQtaAtoms = amount * QTA_RATIO;
report.vaultBalanceQtaAtoms = await balanceQta(native.vault);
report.quantanaUserTransactionFeeAtoms = locked.meta.fee;
report.final = await app.status();
report.phase = 'finalized';
await checkpoint();
console.log(encode(report));
