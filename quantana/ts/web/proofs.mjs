import { sha256 } from '@noble/hashes/sha2.js';

export const faucetScope = (genesis, address) => ['faucet', genesis, address];
export const labelScope = (genesis, curve, name, symbol, description, hash, links) => {
    const details = [genesis, curve, name, symbol, description, hash];
    return links && Object.keys(links).length ? ['coin-details-v3', ...details, links] : ['coin-details-v2', ...details];
};
export const proofDigest = fields => sha256(new TextEncoder().encode(JSON.stringify(['quantana:web:v1', ...fields])));

export function authorize(wallet, fields) {
    const encode = bytes => btoa(String.fromCharCode(...bytes));
    return {
        address: wallet.address,
        publicKey: encode(wallet.publicKey()),
        proof: encode(wallet.signDigest(proofDigest(fields))),
    };
}
