import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountRole } from '@solana/kit';
import { Wallet, signTransaction, transactionId } from '../dist/sdk.js';

const system = '11111111111111111111111111111111';
const lifetime = { blockhash: system, lastValidBlockHeight: 100 };

test('Falcon wallet export and v1 authorization frame', async () => {
    const wallet = Wallet.generate();
    const restored = Wallet.import(wallet.export());
    assert.equal(restored.address, wallet.address);
    const instructions = [{
        programAddress: system,
        accounts: [{ address: wallet.address, role: AccountRole.WRITABLE_SIGNER }],
        data: Uint8Array.of(9),
    }];
    const tx = await signTransaction({ payer: wallet.address, instructions, lifetime, wallets: [restored] });
    assert.equal(tx[0], 129);
    assert.equal(tx[1], 1);
    assert.equal(Buffer.from(tx).subarray(-64 - 1568, -64 - 1564).toString(), 'QF01');
    assert.match(transactionId(tx), /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
    await assert.rejects(signTransaction({
        payer: wallet.address, instructions, lifetime, wallets: [wallet, restored],
    }), /Duplicate signer/);
});

test('rejects wallet files with mismatched key material', () => {
    const wallet = Wallet.generate();
    const other = Wallet.generate();
    assert.throws(() => Wallet.import({ ...wallet.export(), secret_key: other.export().secret_key }), /do not match/);
});

test('a recovery seed always restores the same off-curve Falcon wallet', () => {
    const seed = new Uint8Array(32).fill(42);
    const wallet = Wallet.fromRecoverySeed(seed);
    assert.equal(wallet.address, 'HkMgBaHajbjHMZQRwKWPkcgU4yw8WecQ15C2PnL3bCWJ');
    assert.deepEqual(Wallet.fromRecoverySeed(seed).export(), wallet.export());
    assert.equal(Wallet.import(wallet.export()).address, wallet.address);
    assert.throws(() => Wallet.fromRecoverySeed(new Uint8Array(31)), /32-byte recovery seed/);
});
