import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

export const BRIDGE_DECIMALS = 6;
export const QTA_RATIO = 1000n;
export const BRIDGE_CAP = 2_000_000n;
export const MAX_CUSTODY_CAPACITY = 1_000_000_000n * 10n ** BigInt(BRIDGE_DECIMALS);
export const QUANTANA_TRANSFER_FEE = 5_000n;
export const BRIDGE_DEPOSIT_WINDOW_MS = 15 * 60_000;
export const BRIDGE_POLL_MS = 5_000;

export const bridgePda = (program, ...seeds) => PublicKey.findProgramAddressSync(seeds.map(seed =>
    seed instanceof PublicKey ? seed.toBuffer() : Buffer.from(seed)), program)[0];

export function bridgeNonce(value) {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(value);
    return bytes;
}

export const outboundAddress = (program, route, sender, nonce) => bridgePda(program, 'out', route, sender, bridgeNonce(nonce));

export function lockQtaIx(program, route, sender, recipient, amount, nonce) {
    const record = outboundAddress(program, route, sender, nonce);
    const vault = bridgePda(program, 'qta', route);
    const discriminator = sha256(Buffer.from('global:lock_qta')).subarray(0, 8);
    const instruction = new TransactionInstruction({
        programId: program,
        keys: [
            { pubkey: sender, isSigner: true, isWritable: true },
            ...[route, vault, record].map(pubkey => ({ pubkey, isSigner: false, isWritable: true })),
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([discriminator, bridgeNonce(nonce), recipient.toBuffer(), bridgeNonce(amount)]),
    });
    return { record, instruction };
}
