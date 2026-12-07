import { messageKeyCertificate, messagingKeys, verifyMessageKey } from './message-crypto.mjs';

export async function messageApi(path, body, signal) {
    const timeout = AbortSignal.timeout(20_000);
    const response = await fetch(path, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
    return result;
}

export const messageKeyPath = address => `/api/messages/key?wallet=${encodeURIComponent(address)}`;

export function wipeMessageKeys(keys) {
    keys.secretKey.fill(0);
    keys.historyKey.fill(0);
}

export async function registerWalletMessages(wallet, genesis, signal) {
    const existing = await messageApi(messageKeyPath(wallet.address), undefined, signal);
    if (existing) {
        verifyMessageKey(existing, genesis, wallet.address);
        return;
    }

    signal.throwIfAborted();
    const keys = messagingKeys(wallet, genesis);
    let certificate;
    try { certificate = messageKeyCertificate(wallet, genesis, keys); }
    finally { wipeMessageKeys(keys); }

    const stored = await messageApi('/api/messages/key', certificate, signal);
    verifyMessageKey(stored, genesis, wallet.address);
    if (stored.encryptionKey !== certificate.encryptionKey) throw new Error('The saved messaging key does not match this wallet.');
}
