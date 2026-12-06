import { Wallet } from '../dist/sdk.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { deviceWalletSlot, forgetDeviceKey, readDeviceKey, rememberDeviceKey } from './device-wallet.mjs';

const slot = 'quantana:browser-wallet:v1';
const previousSlot = 'quantana:browser-wallet:previous:v1';
const tag = 'quantana-falcon-wallet-backup-v1';
const aad = new TextEncoder().encode(tag);
const iterations = 600_000;
const encode = bytes => btoa(String.fromCharCode(...bytes));
const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const codePrefix = 'QTA1-';
const codeFormat = 'recovery-code';
const base64url = bytes => encode(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const encodeSeed = seed => codePrefix + base64url(seed) + '.' + base64url(sha256(seed).subarray(0, 3));

export function newRecoveryCode() {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    try { return encodeSeed(seed); }
    finally { seed.fill(0); }
}

function recoverySeed(value) {
    const code = value.trim();
    if (!/^QTA1-[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{4}$/.test(code)) throw new Error('Enter the complete recovery code, starting with QTA1-.');
    const seed = decode(code.slice(codePrefix.length, code.indexOf('.')).replaceAll('-', '+').replaceAll('_', '/'));
    if (encodeSeed(seed) !== code) {
        seed.fill(0);
        throw new Error('Enter the recovery code exactly as saved.');
    }
    return seed;
}

export function hasRecoveryCode(record) {
    return record?.unlock === codeFormat;
}

export function storedVault() {
    const raw = localStorage.getItem(slot);
    return raw ? JSON.parse(raw) : null;
}

function previousVaults() {
    const raw = localStorage.getItem(previousSlot);
    return raw ? JSON.parse(raw) : {};
}

export function localVaults() {
    const current = storedVault();
    return [
        ...(current ? [current] : []),
        ...Object.values(previousVaults()).filter(record => record.address !== current?.address),
    ];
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

async function deriveKey(credential, salt) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(credential), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base,
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const withVaultLock = work => navigator.locks ? navigator.locks.request(slot, work) : work();

function saveRecord(record, { replaceAddress, key, remember }) {
    return withVaultLock(async () => {
        const current = storedVault();
        if (current && current.address !== record.address) {
            if (current.address !== replaceAddress) {
                throw new Error(replaceAddress ? 'The active wallet changed. Reopen the wallet dialog and try again.'
                    : 'To use another wallet, open the app in a separate browser profile.');
            }
            const previous = previousVaults();
            previous[current.address] = current;
            // Preserve the encrypted record before changing the active address.
            localStorage.setItem(previousSlot, JSON.stringify(previous));
        }
        localStorage.setItem(slot, JSON.stringify(record));
        if (remember) await rememberDeviceKey(record, key);
        else await forgetDeviceKey();
    });
}

export function lockDeviceWallet() {
    return withVaultLock(forgetDeviceKey);
}

export async function restoreDeviceWallet() {
    try {
        const record = storedVault();
        if (!record) return null;
        checkRecord(record);
        const entry = await readDeviceKey(record);
        if (!entry) return null;
        const wallet = await decryptVault(record, entry.key);
        return localStorage.getItem(deviceWalletSlot) === entry.id ? wallet : null;
    } catch {
        return null;
    }
}

export async function makeVault(recoveryCode, { replaceAddress, remember } = {}) {
    const seed = recoverySeed(recoveryCode);
    let wallet;
    try { wallet = Wallet.fromRecoverySeed(seed); }
    finally { seed.fill(0); }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(wallet.export()));
    try {
        const key = await deriveKey(recoveryCode.trim(), salt);
        const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain);
        const record = { format: tag, unlock: codeFormat, address: wallet.address, salt: encode(salt), iv: encode(iv), ciphertext: encode(new Uint8Array(bytes)) };
        await saveRecord(record, { replaceAddress, key, remember });
        return wallet;
    } finally {
        plain.fill(0);
    }
}

export async function openLocalVault(record, credential, { replaceAddress, remember } = {}) {
    const { wallet, key } = await unlockVault(record, credential);
    await saveRecord(record, { replaceAddress, key, remember });
    return wallet;
}

async function unlockVault(record, credential) {
    checkRecord(record);
    const key = await deriveKey(hasRecoveryCode(record) ? credential.trim() : credential, decode(record.salt));
    return { wallet: await decryptVault(record, key), key };
}

async function decryptVault(record, key) {
    let bytes;
    try {
        bytes = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(record.iv), additionalData: aad }, key,
            decode(record.ciphertext)));
    } catch {
        throw new Error(hasRecoveryCode(record) ? 'Incorrect recovery code or damaged backup file.' : 'Incorrect password or damaged backup file.');
    }
    try {
        const wallet = Wallet.import(JSON.parse(new TextDecoder().decode(bytes)));
        if (wallet.address !== record.address) throw new Error('The backup wallet address does not match.');
        return wallet;
    } finally {
        bytes.fill(0);
    }
}

export async function restoreVault(file, credential, { remember } = {}) {
    if (file.size > 24_000) throw new Error('The backup file is too large.');
    let record;
    try { record = JSON.parse(await file.text()); }
    catch { throw new Error('Backup file is not recognized.'); }
    const { wallet, key } = await unlockVault(record, credential);
    await saveRecord(record, { key, remember });
    return wallet;
}

function download(value, type, filename) {
    const url = URL.createObjectURL(new Blob([value], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadRecoveryCode(code) {
    download(code + '\n', 'text/plain', 'quantana-recovery-code.txt');
}

export function downloadVault(address) {
    const record = localVaults().find(entry => entry.address === address);
    if (record) download(JSON.stringify(record, null, 2), 'application/json', `quantana-${record.address.slice(0, 8)}.json`);
}
