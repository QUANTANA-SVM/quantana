import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { AccountRole } from '@solana/kit';
import { Rpc, Wallet, signTransaction } from './dist/sdk.js';

const rpc = new Rpc(process.env.QTA_RPC);
const total = Number(process.argv[2] ?? 96);
assert.ok(Number.isInteger(total) && total >= 4 && total <= 256, 'Expected 4–256 transfers');
const pairs = Array.from({ length: 4 }, () => [Wallet.generate(), Wallet.generate()]);
await Promise.all(pairs.flat().map(wallet => rpc.airdrop(wallet.address, 1_000_000_000)));
const lifetime = await rpc.lifetime();
const staged = await Promise.all(Array.from({ length: total }, (_, index) => {
    const [sender, recipient] = pairs[index % pairs.length];
    const data = Buffer.alloc(12);
    data.writeUInt32LE(2);
    data.writeBigUInt64LE(BigInt(index + 1), 4);
    return signTransaction({
        payer: sender.address,
        lifetime,
        wallets: [sender],
        instructions: [{
            programAddress: '11111111111111111111111111111111',
            accounts: [
                { address: sender.address, role: AccountRole.WRITABLE_SIGNER },
                { address: recipient.address, role: AccountRole.WRITABLE },
            ],
            data,
        }],
    });
}));

// Time from the first HTTP submission through confirmation of every transfer.
// Funding, key generation and signing are outside this interval.
const start = performance.now();
const ids = [];
for (let offset = 0; offset < staged.length; offset += 24) {
    ids.push(...await Promise.all(staged.slice(offset, offset + 24).map(wire => rpc.send(wire, true))));
}
let confirmed = 0;
while (performance.now() - start < 30_000) {
    const { value } = await rpc.request('getSignatureStatuses', [ids]);
    assert.ok(value.every(status => !status?.err), JSON.stringify(value.filter(status => status?.err)));
    confirmed = value.filter(status => ['confirmed', 'finalized'].includes(status?.confirmationStatus)).length;
    if (confirmed === total) break;
    await new Promise(resolve => setTimeout(resolve, 100));
}
assert.equal(confirmed, total);
const seconds = (performance.now() - start) / 1000;
console.log(JSON.stringify({ submitted: total, confirmed, seconds, tps: total / seconds, bytes: staged[0].length }));
