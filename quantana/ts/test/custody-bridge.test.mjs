import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountRole } from '@solana/kit';
import { ExtensionType, MintLayout, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getMintLen } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';
import { Wallet, signTransaction, transactionId } from '../dist/sdk.js';
import { bridgeDepositInstructions } from '../web/bridge-deposit.mjs';
import { bridgeTokenProgram, nativeDeposit } from '../web/bridge-service.mjs';

test('mainnet accepts ordinary SPL and metadata-only Token-2022 mints', () => {
    function mintAccount(owner, extension, fields = {}) {
        const data = Buffer.alloc(extension === undefined ? MintLayout.span : getMintLen([extension]));
        MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default,
            supply: 10n, decimals: 6, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default,
            ...fields }, data);
        if (extension !== undefined) {
            data.writeUInt8(1, 165);
            data.writeUInt16LE(extension, 166);
            data.writeUInt16LE(data.length - 170, 168);
        }
        return { owner, data };
    }
    const mint = PublicKey.unique();
    const legacy = mintAccount(TOKEN_PROGRAM_ID);
    const metadata = mintAccount(TOKEN_2022_PROGRAM_ID, ExtensionType.MetadataPointer);
    assert.equal(bridgeTokenProgram(mint, legacy, true), TOKEN_PROGRAM_ID);
    assert.equal(bridgeTokenProgram(mint, metadata, true), TOKEN_2022_PROGRAM_ID);
    assert.throws(() => bridgeTokenProgram(mint, legacy, false), /Unsupported Solana mint owner/);
    assert.throws(() => bridgeTokenProgram(mint, metadata, false), /Unsupported Solana mint configuration/);
    for (const info of [mintAccount(TOKEN_PROGRAM_ID, undefined, { decimals: 9 }),
        mintAccount(TOKEN_PROGRAM_ID, undefined, { mintAuthorityOption: 1 }),
        mintAccount(TOKEN_PROGRAM_ID, undefined, { freezeAuthorityOption: 1 }),
        mintAccount(TOKEN_2022_PROGRAM_ID, ExtensionType.TransferFeeConfig)]) {
        assert.throws(() => bridgeTokenProgram(mint, info, true), /Unsupported Solana mint configuration/);
    }
});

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
