import { Buffer } from 'buffer';
import { getAddressDecoder, getAddressEncoder, isOffCurveAddress } from '@solana/kit';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { falcon512padded } from '@noble/post-quantum/falcon.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { addressFromFalconKey, readSingleFalconTransaction, signTransaction } from '../dist/sdk.js';
import { authorize, proofDigest } from './proofs.mjs';

export const MAX_MESSAGE_BYTES = 400;
export const MESSAGE_MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const toBase64 = bytes => Buffer.from(bytes).toString('base64');
const prefix = 'quantana:message:v1:';
const text = new TextEncoder();
const ascii = new TextDecoder('utf-8', { fatal: true });
const addr = getAddressEncoder();
const nonceBytes = 12;
const wrappedBytes = 48;
const kemBytes = ml_kem768.lengths.cipherText;
const headerBytes = 32 + kemBytes + 2 * nonceBytes + wrappedBytes;

export function readBase64(encoded, min, max = min) {
    if (typeof encoded !== 'string' || encoded.length > Math.ceil(max / 3) * 4) throw new Error('Invalid byte encoding.');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length < min || bytes.length > max || toBase64(bytes) !== encoded) throw new Error('Invalid byte encoding.');
    return bytes;
}

export function messagingAddress(value) {
    if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) || !isOffCurveAddress(value)) {
        throw new Error('Enter a Quantana Falcon wallet address.');
    }
    return value;
}

export function messagingKeys(wallet, genesis) {
    const material = wallet.deriveMessagingMaterial(genesis);
    try {
        const { publicKey, secretKey } = ml_kem768.keygen(material.subarray(0, 64));
        return { publicKey, secretKey, historyKey: material.slice(64) };
    } finally {
        material.fill(0);
    }
}

const keyScope = (genesis, address, encryptionKey) => ['message-key-v1', genesis, address, encryptionKey];

export function messageKeyCertificate(wallet, genesis, keys) {
    const encryptionKey = toBase64(keys.publicKey);
    return { encryptionKey, ...authorize(wallet, keyScope(genesis, wallet.address, encryptionKey)) };
}

export function verifyMessageKey(certificate, genesis, wallet) {
    messagingAddress(wallet);
    if (certificate?.address !== wallet) throw new Error('The encryption key belongs to a different wallet.');
    const { encryptionKey, publicKey, proof } = certificate;
    const key = readBase64(encryptionKey, ml_kem768.lengths.publicKey);
    const falconKey = readBase64(publicKey, 897);
    const signature = readBase64(proof, 666);
    if (addressFromFalconKey(falconKey) !== wallet ||
        !falcon512padded.verify(signature, proofDigest(keyScope(genesis, wallet, encryptionKey)), falconKey)) {
        throw new Error('The wallet encryption key failed Falcon verification.');
    }
    return key;
}

const context = (genesis, sender, recipient) => text.encode(JSON.stringify([prefix, genesis, sender, recipient]));
const randomNonce = () => crypto.getRandomValues(new Uint8Array(nonceBytes));
const aad = (binding, role, ...parts) => Buffer.concat([binding, text.encode(role), ...parts]);
const messageKey = (shared, binding) => hkdf(sha512, shared, binding, text.encode('quantana:message:content:v1'), 32);

async function aes(op, key, iv, additionalData, input) {
    const imported = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, [op]);
    return new Uint8Array(await crypto.subtle[op]({ name: 'AES-GCM', iv, additionalData, tagLength: 128 }, imported, input));
}

export async function encryptMessage({ genesis, sender, recipient, message, recipientKey, historyKey }) {
    const content = text.encode(message);
    if (!message.trim() || content.length > MAX_MESSAGE_BYTES) throw new Error(`Enter a message up to ${MAX_MESSAGE_BYTES} bytes.`);
    if (messagingAddress(recipient) === messagingAddress(sender)) throw new Error('Enter a different wallet address.');
    const binding = context(genesis, sender, recipient);
    const { cipherText: kem, sharedSecret } = ml_kem768.encapsulate(recipientKey);
    const key = messageKey(sharedSecret, binding);
    const nonce = randomNonce();
    const historyNonce = randomNonce();
    try {
        const encrypted = await aes('encrypt', key, nonce, aad(binding, 'content', kem), content);
        const wrapped = await aes('encrypt', historyKey, historyNonce, aad(binding, 'history', kem, nonce, encrypted), sharedSecret);
        return prefix + toBase64(Buffer.concat([addr.encode(recipient), kem, nonce, historyNonce, wrapped, encrypted]));
    } finally {
        content.fill(0);
        key.fill(0);
        sharedSecret.fill(0);
    }
}

function readEnvelope(memo) {
    if (typeof memo !== 'string' || !memo.startsWith(prefix)) throw new Error('Not a Quantana message.');
    const bytes = readBase64(memo.slice(prefix.length), headerBytes + 17, headerBytes + 16 + MAX_MESSAGE_BYTES);
    const recipient = messagingAddress(getAddressDecoder().decode(bytes.subarray(0, 32)));
    const kemEnd = 32 + kemBytes;
    const nonceEnd = kemEnd + nonceBytes;
    const historyEnd = nonceEnd + nonceBytes;
    return { recipient, kem: bytes.subarray(32, kemEnd), nonce: bytes.subarray(kemEnd, nonceEnd),
        historyNonce: bytes.subarray(nonceEnd, historyEnd), wrapped: bytes.subarray(historyEnd, headerBytes),
        encrypted: bytes.subarray(headerBytes) };
}

export async function decryptMessage({ genesis, packet, address, keys }) {
    const { sender, recipient, kem, nonce, historyNonce, wrapped, encrypted } = packet;
    const binding = context(genesis, sender, recipient);
    let shared;
    if (address === sender) {
        shared = await aes('decrypt', keys.historyKey, historyNonce, aad(binding, 'history', kem, nonce, encrypted), wrapped);
    } else if (address === recipient) {
        shared = ml_kem768.decapsulate(kem, keys.secretKey);
    } else {
        throw new Error('This message belongs to another wallet.');
    }
    const key = messageKey(shared, binding);
    try {
        const plaintext = await aes('decrypt', key, nonce, aad(binding, 'content', kem), encrypted);
        try { return ascii.decode(plaintext); }
        finally { plaintext.fill(0); }
    } finally {
        key.fill(0);
        shared.fill(0);
    }
}

export async function signMessageTransaction(wallet, lifetime, memo) {
    return signTransaction({
        payer: wallet.address, wallets: [wallet], lifetime, computeUnitLimit: 1_100_000,
        instructions: [{ programAddress: MESSAGE_MEMO_PROGRAM, data: text.encode(memo) }],
    });
}

export function readMessageTransaction(encoded) {
    const wire = readBase64(encoded, 1, 4096);
    const { sender, signature, instructions } = readSingleFalconTransaction(wire);
    const [memo] = instructions;
    if (instructions.length !== 1 || memo.programAddress !== MESSAGE_MEMO_PROGRAM || memo.accounts.length || !memo.data) {
        throw new Error('Expected one encrypted memo instruction.');
    }
    const envelope = readEnvelope(ascii.decode(memo.data));
    if (sender === envelope.recipient) throw new Error('The recipient must differ from the sender.');
    return { sender, signature, ...envelope };
}
