import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { getAssociatedTokenAddressSync, NATIVE_MINT_2022, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import { connectLaunchpad } from '../launchpad-client.mjs';
import { Wallet } from '../dist/sdk.js';

async function fixture(t) {
    const genesis = Keypair.generate().publicKey.toBase58();
    const blockhash = Keypair.generate().publicKey.toBase58();
    const admin = Keypair.generate().publicKey;
    const fee = getAssociatedTokenAddressSync(NATIVE_MINT_2022, admin, false, TOKEN_2022_PROGRAM_ID);
    const calls = [];
    const responses = {
        getGenesisHash: () => genesis,
        getLatestBlockhash: () => ({ value: { blockhash, lastValidBlockHeight: 100 } }),
        getSignatureStatuses: () => ({ value: [null] }),
        getBlockHeight: () => 99,
    };
    const server = createServer(async (req, res) => {
        const parts = [];
        for await (const chunk of req) parts.push(chunk);
        const { method, params } = JSON.parse(Buffer.concat(parts));
        calls.push({ method, params });
        const result = responses[method](params);
        res.writeHead(result?.httpError ?? 200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result?.error ? { error: result.error } : { result }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const app = await connectLaunchpad({
        rpc: `http://127.0.0.1:${server.address().port}`, genesis,
        admin: admin.toBase58(), fee: fee.toBase58(),
        launchpad: Keypair.generate().publicKey.toBase58(), raydium: Keypair.generate().publicKey.toBase58(),
    });
    const wallet = Wallet.generate();
    const prepared = await app.prepare(wallet, [SystemProgram.transfer({
        fromPubkey: new PublicKey(wallet.address), toPubkey: admin, lamports: 10_000_000n,
    })]);
    return { app, calls, responses, prepared };
}

test('a lost send response can be reconciled without a second broadcast', async t => {
    const { app, calls, responses, prepared } = await fixture(t);
    responses.sendTransaction = () => ({ httpError: 502 });
    await assert.rejects(app.submit(prepared), { mayResign: false });
    responses.getSignatureStatuses = () => ({ value: [{ err: null, confirmationStatus: 'finalized' }] });
    assert.equal(await app.submit(prepared, true), prepared.signature);
    assert.equal(calls.filter(({ method }) => method === 'sendTransaction').length, 1);
});

test('retries reuse signed bytes while valid and stop once the blockhash expires', async t => {
    const { app, calls, responses, prepared } = await fixture(t);
    responses.sendTransaction = () => {
        responses.getSignatureStatuses = () => ({ value: [{ err: null, confirmationStatus: 'confirmed' }] });
        return prepared.signature;
    };
    assert.equal(await app.submit(prepared, true), prepared.signature);
    const [sent] = calls.filter(({ method }) => method === 'sendTransaction');
    assert.deepEqual(Buffer.from(sent.params[0], 'base64'), Buffer.from(prepared.wire));
    responses.getSignatureStatuses = () => ({ value: [null] });
    responses.getBlockHeight = () => 101;
    await assert.rejects(app.submit(prepared, true), { message: /expired/, mayResign: true });
    assert.equal(calls.filter(({ method }) => method === 'sendTransaction').length, 1);
});
