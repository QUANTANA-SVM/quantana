import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountRole } from '@solana/kit';
import { Wallet, signTransaction, transactionId } from '../dist/sdk.js';
import { bridgeDepositInstructions } from '../web/bridge-deposit.mjs';
import { nativeDeposit } from '../web/bridge-service.mjs';

test('reads the v1 Falcon deposit and rejects a different order, amount or vault', async () => {
    const sender = Wallet.generate();
    const vault = Wallet.generate().address;
    const order = { id: 'a'.repeat(64), wallet: sender.address, amount: 1_250_000 };
    const deposit = bridgeDepositInstructions(sender.address, vault, order.amount, order.id);
    const wire = await signTransaction({
        payer: sender.address, wallets: [sender],
        lifetime: { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 },
        instructions: deposit.map(instruction => ({
            programAddress: instruction.programId.toBase58(),
            accounts: instruction.keys.map(meta => ({
                address: meta.pubkey.toBase58(),
                role: meta.isSigner ? AccountRole.WRITABLE_SIGNER : AccountRole.WRITABLE,
            })),
            data: instruction.data,
        })),
    });
    const encoded = Buffer.from(wire).toString('base64');
    assert.equal(nativeDeposit(encoded, order, vault).signature, transactionId(wire));
    for (const change of [{ id: 'b'.repeat(64) }, { amount: order.amount + 1 }]) {
        assert.throws(() => nativeDeposit(encoded, { ...order, ...change }, vault), { status: 400 });
    }
    assert.throws(() => nativeDeposit(encoded, order, Wallet.generate().address), { status: 400 });
});
