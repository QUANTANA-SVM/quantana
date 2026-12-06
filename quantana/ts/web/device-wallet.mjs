export const deviceWalletSlot = 'quantana:browser-wallet:device-unlock:v1';

async function deviceKey(mode, operation) {
    const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('quantana-wallet', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('device-keys');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    try {
        return await new Promise((resolve, reject) => {
            const transaction = db.transaction('device-keys', mode);
            const request = operation(transaction.objectStore('device-keys'));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally {
        db.close();
    }
}

export async function rememberDeviceKey(record, key) {
    const id = crypto.randomUUID();
    try {
        await deviceKey('readwrite', store => store.put({ id, address: record.address, salt: record.salt, key }, 'active'));
        localStorage.setItem(deviceWalletSlot, id);
    } catch {
        await forgetDeviceKey();
    }
}

export async function forgetDeviceKey() {
    // Revoke the session before attempting deletion, even if IndexedDB is unavailable.
    localStorage.removeItem(deviceWalletSlot);
    await deviceKey('readwrite', store => store.delete('active')).catch(() => {});
}

export async function readDeviceKey(record) {
    const id = localStorage.getItem(deviceWalletSlot);
    if (!id) return null;
    const entry = await deviceKey('readonly', store => store.get('active'));
    return entry?.id === id && entry.address === record.address && entry.salt === record.salt ? entry : null;
}
