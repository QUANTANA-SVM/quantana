import { Wallet } from '../dist/sdk.js';

const slot = 'quantana:browser-wallet:v1';
const tag = 'quantana-falcon-wallet-backup-v1';
const aad = new TextEncoder().encode(tag);
const iterations = 600_000;
const encode = bytes => btoa(String.fromCharCode(...bytes));
const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));

export function storedVault() {
    const raw = localStorage.getItem(slot);
    return raw ? JSON.parse(raw) : null;
}

function checkRecord(record) {
    if (record?.format !== tag || typeof record.address !== 'string' || record.address.length > 44 ||
        typeof record.salt !== 'string' || record.salt.length !== 24 ||
        typeof record.iv !== 'string' || record.iv.length !== 16 ||
        typeof record.ciphertext !== 'string' || record.ciphertext.length > 20_000 ||
        decode(record.salt).length !== 16 || decode(record.iv).length !== 12 || decode(record.ciphertext).length < 16) {
        throw new Error('Backup file is not recognized.');
    }
}

async function deriveKey(password, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base,
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function makeVault(password) {
    if (storedVault()) throw new Error('This browser already has a wallet.');
    if (password.length < 10) throw new Error('Use a password with at least 10 characters.');
    const wallet = Wallet.generate();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(wallet.export()));
    try {
        const key = await deriveKey(password, salt);
        const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain);
        const record = { format: tag, address: wallet.address, salt: encode(salt), iv: encode(iv), ciphertext: encode(new Uint8Array(bytes)) };
        localStorage.setItem(slot, JSON.stringify(record));
        return wallet;
    } finally {
        plain.fill(0);
    }
}

export async function unlockVault(record, password) {
    checkRecord(record);
    const key = await deriveKey(password, decode(record.salt));
    let bytes;
    try {
        bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(record.iv), additionalData: aad }, key,
            decode(record.ciphertext)));
    } catch {
        throw new Error('Incorrect password or damaged backup file.');
    }
    try {
        const wallet = Wallet.import(JSON.parse(new TextDecoder().decode(bytes)));
        if (wallet.address !== record.address) throw new Error('The backup wallet address does not match.');
        return wallet;
    } finally {
        bytes.fill(0);
    }
}

export async function restoreVault(file, password) {
    if (file.size > 24_000) throw new Error('The backup file is too large.');
    let record;
    try { record = JSON.parse(await file.text()); }
    catch { throw new Error('Backup file is not recognized.'); }
    const wallet = await unlockVault(record, password);
    const current = storedVault();
    if (current && current.address !== wallet.address) {
        throw new Error('To use another wallet, open the app in a separate browser profile.');
    }
    localStorage.setItem(slot, JSON.stringify(record));
    return wallet;
}

export function downloadVault() {
    const record = storedVault();
    if (!record) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `quantana-${record.address.slice(0, 8)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
