import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Wallet } from '../dist/sdk.js';
import {
    MAX_MESSAGE_BYTES, decryptMessage, encryptMessage, messageKeyCertificate, messagingKeys,
    readMessageTransaction, signMessageTransaction, toBase64, verifyMessageKey,
} from '../web/message-crypto.mjs';
import { messageService } from '../web/message-service.mjs';

const genesis = 'quantana-message-test-genesis';
const lifetime = { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 };

test('only the two wallets can decrypt a Falcon-authenticated message, including after restoration', async () => {
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const sender = Wallet.fromRecoverySeed(seed);
    const recipient = Wallet.generate();
    const outsider = Wallet.generate();
    const sendKeys = messagingKeys(sender, genesis);
    const receiveKeys = messagingKeys(recipient, genesis);
    const strangerKeys = messagingKeys(outsider, genesis);
    const recipientKey = verifyMessageKey(messageKeyCertificate(recipient, genesis, receiveKeys), genesis, recipient.address);
    const message = 'Private text 🔒 Привет';
    const memo = await encryptMessage({ genesis, sender: sender.address, recipient: recipient.address, message,
        recipientKey, historyKey: sendKeys.historyKey });
    const wire = await signMessageTransaction(sender, lifetime, memo);
    const packet = readMessageTransaction(toBase64(wire));
    const read = (address, keys, overrides) => decryptMessage({ genesis, packet, address, keys, ...overrides });

    assert.equal(packet.sender, sender.address);
    assert.equal(packet.recipient, recipient.address);
    assert.ok(!Buffer.from(wire).includes(Buffer.from(message)));
    assert.equal(await read(recipient.address, receiveKeys), message);
    assert.equal(await read(sender.address, messagingKeys(Wallet.fromRecoverySeed(seed), genesis)), message);
    assert.equal(await read(recipient.address, messagingKeys(Wallet.import(recipient.export()), genesis)), message);
    await assert.rejects(() => read(outsider.address, strangerKeys));
    await assert.rejects(() => read(recipient.address, strangerKeys));
    await assert.rejects(() => read(sender.address, strangerKeys));
    await assert.rejects(() => read(recipient.address, receiveKeys, { genesis: 'another-network' }));

    const altered = Buffer.from(wire);
    altered[altered.indexOf(Buffer.from(memo)) + memo.length - 7] ^= 1;
    assert.throws(() => readMessageTransaction(toBase64(altered)));
    const badCiphertext = Uint8Array.from(packet.encrypted);
    badCiphertext[0] ^= 1;
    await assert.rejects(() => read(recipient.address, receiveKeys, { packet: { ...packet, encrypted: badCiphertext } }));
});

test('key certificates bind the directory key to the wallet and genesis', () => {
    const owner = Wallet.generate();
    const other = Wallet.generate();
    const ownerKey = messagingKeys(owner, genesis);
    const otherKey = messagingKeys(other, genesis);
    const certificate = messageKeyCertificate(owner, genesis, ownerKey);
    assert.deepEqual(verifyMessageKey(certificate, genesis, owner.address), Buffer.from(ownerKey.publicKey));
    assert.throws(() => verifyMessageKey(certificate, genesis, other.address));
    assert.throws(() => verifyMessageKey(certificate, 'another-network', owner.address));
    assert.throws(() => verifyMessageKey({ ...certificate, encryptionKey: toBase64(otherKey.publicKey) }, genesis, owner.address));
});

test('the 400-byte message fits in a Falcon v1 packet and oversized UTF-8 is refused', async () => {
    const sender = Wallet.generate();
    const recipient = Wallet.generate();
    const args = { genesis, sender: sender.address, recipient: recipient.address,
        recipientKey: messagingKeys(recipient, genesis).publicKey, historyKey: messagingKeys(sender, genesis).historyKey };
    const memo = await encryptMessage({ ...args, message: '🔒'.repeat(MAX_MESSAGE_BYTES / 4) });
    const wire = await signMessageTransaction(sender, lifetime, memo);
    assert.ok(wire.length <= 4096);
    assert.throws(() => readMessageTransaction(toBase64(Buffer.concat([wire, Buffer.alloc(4096 - wire.length + 1)]))));
    await assert.rejects(() => encryptMessage({ ...args, message: '🔒'.repeat(MAX_MESSAGE_BYTES / 4 + 1) }));
});

test('a queued message survives a restart and finalizes without another send', { timeout: 5000 }, async () => {
    const sender = Wallet.generate();
    const recipient = Wallet.generate();
    const sendKeys = messagingKeys(sender, genesis);
    const receiveKeys = messagingKeys(recipient, genesis);
    const memo = await encryptMessage({ genesis, sender: sender.address, recipient: recipient.address, message: 'Persistent queue',
        recipientKey: receiveKeys.publicKey, historyKey: sendKeys.historyKey });
    const wire = toBase64(await signMessageTransaction(sender, lifetime, memo));
    const { signature } = readMessageTransaction(wire);
    const temporary = await mkdtemp(join(tmpdir(), 'quantana-message-test-'));
    const received = Promise.withResolvers();
    let sent = 0;
    let status = null;
    const rpc = {
        simulate: async () => ({ err: null }),
        lifetime: async () => lifetime,
        request: async method => method === 'getSignatureStatuses' ? { value: [status] } : 0,
        send: async bytes => {
            assert.equal(toBase64(bytes), wire);
            sent++;
            received.resolve();
            return signature;
        },
    };
    const options = { path: join(temporary, 'messages.sqlite'), genesis, rpc, pollMs: 0 };
    let archive;
    try {
        archive = messageService(options);
        archive.register(messageKeyCertificate(sender, genesis, sendKeys));
        archive.register(messageKeyCertificate(recipient, genesis, receiveKeys));
        assert.deepEqual(await archive.submit({ wire }), { signature, stage: 'pending' });
        await received.promise;
        assert.equal(archive.list(recipient.address, null).entries.length, 0);
        archive.close();
        archive = undefined;

        status = { confirmationStatus: 'finalized', err: null, slot: 1 };
        archive = messageService(options);
        await archive.reconcile();
        assert.equal(archive.list(sender.address, null).entries[0].stage, 'finalized');
        assert.equal(archive.list(recipient.address, null).entries[0].wire, wire);
        assert.deepEqual(await archive.submit({ wire }), { signature, stage: 'finalized' });
        assert.equal(sent, 1);
    } finally {
        archive?.close();
        await rm(temporary, { recursive: true, force: true });
    }
});
