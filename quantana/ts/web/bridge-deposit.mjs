import { Buffer } from 'buffer';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { QTA_RATIO } from '../bridge-instructions.mjs';
import { BRIDGE_MEMO_PROGRAM, bridgeMemo } from './proofs.mjs';

export function bridgeDepositInstructions(wallet, vault, amount, order) {
    return [
        SystemProgram.transfer({ fromPubkey: new PublicKey(wallet), toPubkey: new PublicKey(vault),
            lamports: BigInt(amount) * QTA_RATIO }),
        new TransactionInstruction({ programId: new PublicKey(BRIDGE_MEMO_PROGRAM), keys: [],
            data: Buffer.from(bridgeMemo(order)) }),
    ];
}
