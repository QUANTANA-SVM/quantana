import { PublicKey } from '@solana/web3.js';
import { getAccount, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { BRIDGE_CAP } from '../bridge-instructions.mjs';
import { connect } from '../native-bridge.mjs';
import { bridgeScope } from './proofs.mjs';

class BridgeError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function address(value) {
    try {
        if (typeof value !== 'string') throw new Error();
        return new PublicKey(value);
    } catch {
        throw new BridgeError(400, 'Invalid bridge address.');
    }
}

function unsigned(value, max) {
    if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,19})$/.test(value) || BigInt(value) > max) {
        throw new BridgeError(400, 'Invalid bridge amount or nonce.');
    }
    return BigInt(value);
}

async function creationSignature(leg, account) {
    const commitment = 'finalized';
    const rows = await leg.rpc.request('getSignaturesForAddress', [account.toBase58(), { commitment, limit: 8 }]);
    for (const { signature, err } of rows.reverse()) {
        if (err) continue;
        const tx = await leg.rpc.request('getTransaction', [signature, { encoding: 'json', commitment, maxSupportedTransactionVersion: 1 }]);
        const index = tx?.transaction.message.accountKeys.indexOf(account.toBase58()) ?? -1;
        if (tx?.meta?.preBalances[index] === 0 && tx.meta.postBalances[index] > 0) return signature;
    }
    return null;
}

export function bridgeService({ genesis, verify }) {
    let connecting;
    async function client() {
        connecting ??= connect().then(async bridge => {
            if (bridge.config.quantanaGenesis !== genesis) throw new Error('Bridge is on a different Quantana genesis');
            await bridge.status();
            return bridge;
        }).catch(error => {
            connecting = null;
            console.error(`Bridge unavailable: ${error.message}`);
            throw new BridgeError(503, 'The local bridge is unavailable. Check that both test networks are running.');
        });
        return connecting;
    }

    async function status() {
        const bridge = await client();
        const [route, fixture, recordRent] = await Promise.all([
            bridge.status(), getAccount(bridge.spl.chain, bridge.holding, 'finalized', TOKEN_2022_PROGRAM_ID),
            bridge.native.chain.getMinimumBalanceForRentExemption(120),
        ]);
        if (!fixture.mint.equals(bridge.mint) || !fixture.owner.equals(bridge.wallets.solanaUser.publicKey)) {
            throw new Error('Unexpected bridge test wallet');
        }
        return {
            program: route.program, mint: route.mint, testSolanaWallet: route.testSolanaWallet,
            solanaGenesis: route.solanaGenesis, quantanaGenesis: route.quantanaGenesis,
            solanaRoute: route.solanaRoute, quantanaRoute: route.quantanaRoute,
            lockedAtoms: route.lockedSplAtoms.toString(), redeemableAtoms: route.redeemableSplAtoms.toString(),
            demoBalanceAtoms: fixture.amount.toString(),
            recordRentAtoms: String(recordRent),
        };
    }

    async function lockSolana(input) {
        const recipient = address(input.address);
        const nonce = unsigned(input.nonce, (1n << 64n) - 1n);
        const amount = unsigned(input.amount, BRIDGE_CAP);
        if (!amount || recipient.equals(PublicKey.default) || PublicKey.isOnCurve(recipient.toBytes())) {
            throw new BridgeError(400, 'Enter a positive amount and use a Falcon wallet.');
        }
        const bridge = await client();
        const route = await bridge.status();
        verify(input, bridgeScope(route, recipient.toBase58(), amount.toString(), nonce.toString()));
        const { record } = bridge.lockIx(bridge.spl, bridge.wallets.solanaUser.publicKey, recipient, amount, nonce);
        const prior = await bridge.sourceRecord(bridge.spl, record, 'confirmed');
        if (prior) {
            if (!prior.recipient.equals(recipient) || prior.amount !== amount) throw new BridgeError(409, 'This transfer nonce already has a different lock.');
            return { record: record.toBase58() };
        }
        if (amount + route.lockedSplAtoms > BRIDGE_CAP || amount + route.redeemableSplAtoms > BRIDGE_CAP) {
            throw new BridgeError(409, 'This amount exceeds the available bridge reserve.');
        }
        try {
            const result = await bridge.lock(bridge.spl, recipient, amount, nonce);
            return { record: result.record, signature: result.signature };
        } catch (error) {
            console.error(`Bridge test lock: ${error.message}`);
            throw new BridgeError(409, 'The Solana lock was not confirmed. Check this transfer before retrying.');
        }
    }

    async function settle(input) {
        if (!['solana', 'quantana'].includes(input.source)) throw new BridgeError(400, 'Invalid bridge direction.');
        const record = address(input.record);
        const bridge = await client();
        const fromSolana = input.source === 'solana';
        const source = fromSolana ? bridge.spl : bridge.native;
        const outbound = await bridge.sourceRecord(source, record, 'confirmed');
        if (!outbound) return { stage: 'source-missing' };
        const demoWallet = bridge.wallets.solanaUser.publicKey;
        if (!(fromSolana ? outbound.sender : outbound.recipient).equals(demoWallet)) {
            throw new BridgeError(403, 'This transfer does not use the local Solana test wallet.');
        }
        if (!await bridge.sourceRecord(source, record)) return { stage: 'source-confirming' };
        const prepared = await bridge.prepareRelay(source, record);
        const receipt = prepared.receipt.toBase58();
        if (await bridge.received(prepared, 'finalized')) {
            const [sourceSignature, destinationSignature] = await Promise.all([
                creationSignature(source, record).catch(() => null),
                creationSignature(prepared.destination, prepared.receipt).catch(() => null),
            ]);
            return { stage: 'complete', receipt, sourceSignature, destinationSignature };
        }
        const result = await bridge.relay(source, record);
        return { stage: 'destination-confirming', receipt, destinationSignature: result.signature };
    }

    return { status, lockSolana, settle };
}
