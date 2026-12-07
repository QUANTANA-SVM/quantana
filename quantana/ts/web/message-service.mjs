import { DatabaseSync } from 'node:sqlite';
import { readBase64, readMessageTransaction, messagingAddress, verifyMessageKey } from './message-crypto.mjs';

const pageSize = 30;
const batchSize = 16;
const finality = { commitment: 'finalized' };
const reject = (status, message) => { throw Object.assign(new Error(message), { status }); };
const checked = (work, status, message) => {
    try { return work(); }
    catch { reject(status, message); }
};

export function messageService({ path, genesis, rpc, pollMs = 5_000 }) {
    const db = new DatabaseSync(path);
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS message_keys (
            genesis TEXT NOT NULL, address TEXT NOT NULL, certificate TEXT NOT NULL,
            PRIMARY KEY (genesis, address)
        );
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY, genesis TEXT NOT NULL, signature TEXT NOT NULL, sender TEXT NOT NULL,
            recipient TEXT NOT NULL, wire TEXT NOT NULL, last_valid_height INTEGER NOT NULL, accepted_at INTEGER NOT NULL,
            stage TEXT NOT NULL DEFAULT 'pending', slot INTEGER, UNIQUE (genesis, signature)
        );
        CREATE INDEX IF NOT EXISTS message_sender ON messages(genesis, sender, id);
        CREATE INDEX IF NOT EXISTS message_recipient ON messages(genesis, recipient, id);
        CREATE INDEX IF NOT EXISTS message_queue ON messages(genesis, stage, id);
    `);
    const readKey = db.prepare('SELECT certificate FROM message_keys WHERE genesis = ? AND address = ?');
    const readPacket = db.prepare('SELECT stage FROM messages WHERE genesis = ? AND signature = ?');
    const writeStage = db.prepare("UPDATE messages SET stage = ?, slot = ? WHERE id = ? AND stage = 'pending'");

    function certificate(address) {
        checked(() => messagingAddress(address), 400, 'Enter a Quantana Falcon wallet address.');
        const row = readKey.get(genesis, address);
        return row ? JSON.parse(row.certificate) : null;
    }

    function register(input) {
        const { address, encryptionKey, publicKey, proof } = input;
        const record = { address, encryptionKey, publicKey, proof };
        checked(() => verifyMessageKey(record, genesis, address), 403, 'The wallet encryption key failed Falcon verification.');
        db.prepare('INSERT OR IGNORE INTO message_keys VALUES (?, ?, ?)').run(genesis, address, JSON.stringify(record));
        const stored = certificate(address);
        if (stored.encryptionKey !== encryptionKey) reject(409, 'This wallet already has a different messaging key.');
        return stored;
    }

    function list(address, before) {
        checked(() => messagingAddress(address), 400, 'Enter a Quantana Falcon wallet address.');
        if (before !== null && (!/^\d{1,15}$/.test(before) || Number(before) <= 0)) reject(400, 'Invalid message history cursor.');
        const cursor = before === null ? Number.MAX_SAFE_INTEGER : Number(before);
        const rows = db.prepare(`
            SELECT id, signature, wire, accepted_at AS acceptedAt, stage FROM messages
                WHERE genesis = ? AND sender = ? AND id < ?
            UNION ALL
            SELECT id, signature, wire, accepted_at AS acceptedAt, stage FROM messages
                WHERE genesis = ? AND recipient = ? AND id < ? AND stage = 'finalized'
            ORDER BY id DESC LIMIT ?
        `).all(genesis, address, cursor, genesis, address, cursor, pageSize + 1);
        const entries = rows.slice(0, pageSize);
        return { entries, next: rows.length > pageSize ? entries.at(-1).id : null };
    }

    async function submit({ wire }) {
        const { sender, recipient, signature } = checked(() => readMessageTransaction(wire), 400, 'Invalid Falcon message transaction.');
        const existing = readPacket.get(genesis, signature);
        if (existing) return { signature, ...existing };
        if (!readKey.get(genesis, sender) || !readKey.get(genesis, recipient)) {
            reject(409, 'Both wallets must enable messages first.');
        }
        const signed = readBase64(wire, 1, 4096);
        const [simulation, latest] = await Promise.all([rpc.simulate(signed), rpc.lifetime()]);
        if (simulation.err) {
            if (/Fee|InsufficientFunds/i.test(JSON.stringify(simulation.err))) reject(400, 'Your wallet balance does not cover the network fee.');
            if (simulation.err === 'BlockhashNotFound') reject(409, 'The transaction expired. Review and send again.');
            reject(400, 'Quantana rejected the message in simulation.');
        }
        db.prepare(`
            INSERT OR IGNORE INTO messages(genesis, signature, sender, recipient, wire, last_valid_height, accepted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(genesis, signature, sender, recipient, wire, latest.lastValidBlockHeight, Date.now());
        void reconcile().catch(logWorkerError);
        return { signature, ...readPacket.get(genesis, signature) };
    }

    let running = false;
    let cursor = 0;
    async function reconcile() {
        if (running) return;
        running = true;
        try {
            const pending = db.prepare(`
                SELECT id, signature, wire, last_valid_height FROM messages WHERE genesis = ? AND stage = 'pending'
                ORDER BY (id <= ?), id LIMIT ?
            `).all(genesis, cursor, batchSize);
            if (!pending.length) return;
            const [{ value: statuses }, height] = await Promise.all([
                rpc.request('getSignatureStatuses', [pending.map(row => row.signature), { searchTransactionHistory: true }]),
                rpc.request('getBlockHeight', [finality]),
            ]);
            for (const [index, row] of pending.entries()) {
                const status = statuses[index];
                if (status?.confirmationStatus === 'finalized') {
                    writeStage.run(status.err ? 'failed' : 'finalized', status.slot, row.id);
                } else if (!status && height > row.last_valid_height) {
                    writeStage.run('expired', null, row.id);
                }
            }
            await Promise.all(pending.map(async (row, index) => {
                if (statuses[index] || height > row.last_valid_height) return;
                try {
                    const signature = await rpc.send(readBase64(row.wire, 1, 4096));
                    if (signature !== row.signature) throw new Error('RPC returned an unexpected message signature');
                } catch {
                    // The send may have landed. Check the same signature before replaying these bytes.
                }
            }));
            cursor = pending.at(-1).id;
        } finally {
            running = false;
        }
    }

    const logWorkerError = error => console.error(`Message reconciliation: ${error.message.slice(0, 180)}`);
    const timer = pollMs ? setInterval(() => void reconcile().catch(logWorkerError), pollMs) : null;
    timer?.unref();
    return { certificate, register, list, submit, reconcile, close: () => { clearInterval(timer); db.close(); } };
}
