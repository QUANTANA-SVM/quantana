import { sha256 } from '@noble/hashes/sha2.js';

export const faucetScope = (genesis, address) => ['faucet', genesis, address];
export const bridgeScope = (route, source, wallet, amount, nonce, recipient) =>
    ['custody-bridge-v1', route.solanaGenesis, route.quantanaGenesis, route.mint,
        route.solanaVault, route.quantanaVault, source, wallet, amount, nonce, ...(recipient ? ['recipient', recipient] : [])];
export const addressDepositScope = (route, wallet, amount, nonce) =>
    [...bridgeScope(route, 'solana', wallet, amount, nonce), 'deposit-address', route.depositFeeAtoms, route.depositFeeWallet];
export const labelScope = (genesis, curve, name, symbol, description, hash, links) => {
    const details = [genesis, curve, name, symbol, description, hash];
    return links && Object.keys(links).length ? ['coin-details-v3', ...details, links] : ['coin-details-v2', ...details];
};
export const proofDigest = fields => sha256(new TextEncoder().encode(JSON.stringify(['quantana:web:v1', ...fields])));
export const bridgeOrderId = fields => Array.from(proofDigest(fields), byte => byte.toString(16).padStart(2, '0')).join('');
export const BRIDGE_MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const bridgeMemo = id => `quantana:bridge:v1:${id}`;

export function authorize(wallet, fields) {
    const encode = bytes => btoa(String.fromCharCode(...bytes));
    return {
        address: wallet.address,
        publicKey: encode(wallet.publicKey()),
        proof: encode(wallet.signDigest(proofDigest(fields))),
    };
}
