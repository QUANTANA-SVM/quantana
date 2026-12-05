import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
    AccountRole, appendTransactionMessageInstructions, compileTransactionMessage,
    createTransactionMessage, getAddressDecoder, getCompiledTransactionMessageEncoder,
    setTransactionMessageComputeUnitLimit, setTransactionMessageFeePayer,
    setTransactionMessageLifetimeUsingBlockhash, setTransactionMessageLoadedAccountsDataSizeLimit,
} from '@solana/kit';
import { Rpc, Wallet, signTransaction, transactionId } from './dist/sdk.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const state = resolve(process.env.QTA_CLUSTER_DIR ?? join(root, 'quantana-state/three-validators'));
const control = join(root, 'quantana/local/three-validators.sh');
const env = { ...process.env, QTA_CLUSTER_DIR: state, NO_DNA: '1' };
const nodes = [28899, 28901, 28903].map(port => new Rpc(`http://127.0.0.1:${port}`));
const [sender, observer, third] = nodes;
const batchSize = Number(process.argv[2] ?? 4096);
const repetitions = Number(process.argv[3] ?? 3);
const targetTps = Number(process.argv[4] ?? 0);
const selection = process.argv[5] ?? 'all';
const payerCount = 64;
const concurrency = 64;
const pollMs = 125;
const retryLimit = 5;
const feeBudget = 100_000;
const computeUnitLimit = 2_000;
const dataSizeLimit = 16 * 1024;
const finalized = { commitment: 'finalized' };

assert.ok(Number.isInteger(batchSize) && batchSize >= 64 && batchSize <= 16384);
assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 6);
assert.ok(Number.isInteger(targetTps) && (targetTps === 0 || targetTps >= 100 && targetTps <= 5000));
assert.ok(['all', 'offline', 'offline-falcon'].includes(selection),
    'Expected all, offline, or offline-falcon');
const genesis = (await readFile(join(state, 'genesis.hash'), 'utf8')).trim();
const identities = await Promise.all(nodes.map((_, index) =>
    readFile(join(state, `node-${index + 1}/identity.pubkey`), 'utf8').then(value => value.trim()),
));
const profile = targetTps === 0 ? 'burst' : 'paced';
const directory = join(state, `load-${profile}-${new Date().toISOString().replaceAll(':', '-')}`);
await mkdir(directory, { mode: 0o700 });
console.log('Report directory:', directory);

async function waitFor(description, check, timeoutMs = 120_000) {
    const until = performance.now() + timeoutMs;
    let lastError;
    while (performance.now() < until) {
        try {
            const result = await check();
            if (result) return result;
        } catch (error) {
            lastError = error;
        }
        await sleep(350);
    }
    throw new Error(`Timed out waiting for ${description}`, { cause: lastError });
}

async function offline() {
    try {
        await third.request('getIdentity');
        return false;
    } catch (error) {
        if (error.cause?.code === 'ECONNREFUSED') return true;
        throw error;
    }
}

async function checkGenesis(active) {
    await Promise.all(active.map(async node => {
        assert.equal(await node.request('getGenesisHash'), genesis);
        assert.equal((await node.request('getIdentity')).identity, identities[nodes.indexOf(node)]);
    }));
}

async function readyAll(minimumSlot = 1) {
    return waitFor('three validators to finalize and vote', async () => {
        const slots = await Promise.all(nodes.map(node => node.request('getSlot', [finalized])));
        if (Math.min(...slots) < minimumSlot || Math.max(...slots) - Math.min(...slots) > 4) return false;
        const { current } = await observer.request('getVoteAccounts', [{ commitment: 'confirmed' }]);
        return identities.every(identity => current.some(
            vote => vote.nodePubkey === identity && vote.activatedStake > 0 && vote.lastVote >= minimumSlot,
        )) && slots;
    });
}

function createEdWallet() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const address = getAddressDecoder().decode(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32));
    return { address, privateKey };
}

function transfer(from, to, atoms) {
    const data = Buffer.alloc(12);
    data.writeUInt32LE(2);
    data.writeBigUInt64LE(BigInt(atoms), 4);
    return {
        programAddress: '11111111111111111111111111111111',
        accounts: [
            { address: from, role: AccountRole.WRITABLE_SIGNER },
            { address: to, role: AccountRole.WRITABLE },
        ],
        data,
    };
}

function signEd(wallet, instruction, lifetime) {
    const message = setTransactionMessageLifetimeUsingBlockhash(
        { ...lifetime, lastValidBlockHeight: BigInt(lifetime.lastValidBlockHeight) },
        setTransactionMessageFeePayer(wallet.address, createTransactionMessage({ version: 1 })),
    );
    const compiled = compileTransactionMessage(appendTransactionMessageInstructions([instruction],
        setTransactionMessageLoadedAccountsDataSizeLimit(
            dataSizeLimit, setTransactionMessageComputeUnitLimit(computeUnitLimit, message),
        ),
    ));
    const bytes = Buffer.from(getCompiledTransactionMessageEncoder().encode(compiled));
    return Buffer.concat([bytes, sign(null, bytes, wallet.privateKey)]);
}

const wallets = {
    falcon: Array.from({ length: payerCount }, () => Wallet.generate()),
    ed25519: Array.from({ length: payerCount }, createEdWallet),
};
const recipients = Array.from({ length: payerCount }, () => createEdWallet().address);
const funder = Wallet.import(JSON.parse(await readFile(join(state, 'payer.json'), 'utf8')));
const maximumTransfer = repetitions * 2 * batchSize;
const fundingPerPayer = Math.ceil(batchSize / payerCount) * repetitions * 2 *
    (feeBudget + maximumTransfer) + 2_000_000;
const fundingPerRecipient = 2_000_000;

async function fundAccounts() {
    const plans = [
        ...Object.values(wallets).flat().map(wallet => transfer(funder.address, wallet.address, fundingPerPayer)),
        ...recipients.map(address => transfer(funder.address, address, fundingPerRecipient)),
    ];
    const { value: balance } = await sender.request('getBalance', [funder.address, finalized]);
    assert.ok(balance >= payerCount * (2 * fundingPerPayer + fundingPerRecipient) + feeBudget * 16,
        'Insufficient balance in the local test funder');
    const lifetime = await sender.lifetime();
    const signatures = [];
    for (let offset = 0; offset < plans.length; offset += 16) {
        const wire = await signTransaction({
            payer: funder.address, instructions: plans.slice(offset, offset + 16), lifetime, wallets: [funder],
        });
        signatures.push(await sender.send(wire));
    }
    await Promise.all(signatures.map(signature => observer.confirm(signature, 'finalized')));
    console.log(`Funded ${payerCount} payers per scheme and ${payerCount} shared recipients`);
}

async function prepareTrial(scheme, ordinal) {
    const lifetime = await sender.lifetime();
    const records = [];
    for (let index = 0; index < batchSize; index++) {
        const lane = index % payerCount;
        const payer = wallets[scheme][lane];
        const amount = 1 + ordinal * batchSize + index;
        // The schedule uses the same amounts for both schemes in each repetition and topology.
        const instruction = transfer(payer.address, recipients[lane], amount);
        const wire = scheme === 'falcon' ? await signTransaction({
            payer: payer.address, instructions: [instruction], lifetime, wallets: [payer],
            computeUnitLimit, loadedAccountsDataSizeLimit: dataSizeLimit,
        }) : signEd(payer, instruction, lifetime);
        records.push({ wire, id: transactionId(wire) });
    }
    assert.equal(new Set(records.map(record => record.id)).size, batchSize);
    const simulation = await sender.simulate(records[0].wire);
    assert.equal(simulation.err, null, JSON.stringify(simulation));
    return { records, lastValidBlockHeight: lifetime.lastValidBlockHeight, simulationUnits: simulation.unitsConsumed };
}

async function submit(record, start) {
    record.sentMs = performance.now() - start;
    try {
        const signature = await sender.request('sendTransaction', [
            Buffer.from(record.wire).toString('base64'),
            { encoding: 'base64', skipPreflight: true, preflightCommitment: 'confirmed', maxRetries: retryLimit },
        ]);
        assert.equal(signature, record.id);
        record.accepted = true;
    } catch (error) {
        record.rpcError = String(error);
    } finally {
        record.ackMs = performance.now() - start;
    }
}

async function observe(records, start) {
    const pending = records.filter(record => record.sentMs !== undefined && !record.statusError && record.finalMs === undefined);
    const pages = [];
    for (let offset = 0; offset < pending.length; offset += 256) pages.push(pending.slice(offset, offset + 256));
    for (let offset = 0; offset < pages.length; offset += 4) {
        await Promise.all(pages.slice(offset, offset + 4).map(async page => {
            const { value } = await observer.request('getSignatureStatuses', [page.map(record => record.id)]);
            const seenMs = performance.now() - start;
            assert.equal(value.length, page.length);
            for (const [index, status] of value.entries()) {
                if (!status) continue;
                const record = page[index];
                if (status.err && status.confirmationStatus === 'finalized') {
                    record.statusError = status.err;
                    continue;
                }
                if (status.err) continue;
                record.slot = status.slot;
                record.firstSeenMs ??= seenMs;
                if (status.confirmationStatus === 'finalized') record.finalMs = seenMs;
            }
        }));
    }
}

function percentile(sorted, fraction) {
    if (!sorted.length) return null;
    const index = (sorted.length - 1) * fraction;
    const lower = Math.floor(index);
    return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

function latencySummary(values) {
    const sorted = values.slice().sort((left, right) => left - right);
    return Object.fromEntries([0.5, 0.95, 0.99].map(fraction => [`p${fraction * 100}`, percentile(sorted, fraction)]));
}

async function runTrial(topology, scheme, repetition, ordinal) {
    const { records, lastValidBlockHeight, simulationUnits } = await prepareTrial(scheme, ordinal);
    const startedAt = new Date().toISOString();
    const start = performance.now();
    console.log(`Starting ${scheme} on ${topology} validators at ${startedAt}`);
    let next = 0;
    let sentAllMs;
    const sends = Promise.all(Array.from({ length: concurrency }, async () => {
        while (next < records.length) {
            const index = next++;
            if (targetTps) {
                const waitMs = start + index * 1000 / targetTps - performance.now();
                if (waitMs > 0) await sleep(waitMs);
            }
            await submit(records[index], start);
        }
    })).then(() => { sentAllMs = performance.now() - start; });
    let pollingErrors = 0;
    while (performance.now() - start < 105_000) {
        try {
            await observe(records, start);
        } catch (error) {
            pollingErrors++;
            if (pollingErrors === 1) console.error('First status-poll error:', error.message);
        }
        const terminal = records.filter(record => record.finalMs !== undefined || record.statusError).length;
        if (sentAllMs !== undefined && (terminal === batchSize || performance.now() - start - sentAllMs > 60_000)) break;
        await sleep(pollMs);
    }
    await sends;

    if (records.some(record => record.finalMs === undefined && !record.statusError)) {
        // A finalized height beyond the lifetime closes the window for inclusion.
        // Keep polling during the drain so late finalized statuses are counted.
        await waitFor('remaining submissions to settle or expire', async () => {
            await observe(records, start);
            return records.every(record => record.finalMs !== undefined || record.statusError) ||
                (await observer.request('getBlockHeight', [finalized])) > lastValidBlockHeight;
        });
        await observe(records, start);
    }

    const completed = records.filter(record => record.finalMs !== undefined);
    const lastIncludedMs = Math.max(...completed.map(record => record.firstSeenMs));
    const lastFinalizedMs = Math.max(...completed.map(record => record.finalMs));
    const slots = completed.map(record => record.slot);
    const finalizationLatencyMs = latencySummary(completed.map(record => record.finalMs - record.sentMs));
    const result = {
        topology, scheme, repetition, profile, targetTps, startedAt, attempted: batchSize,
        accepted: records.filter(record => record.accepted).length,
        finalized: completed.length,
        executionErrors: records.filter(record => record.statusError).length,
        pollingErrors, simulationUnits, lastValidBlockHeight,
        wireBytes: records[0].wire.length,
        submitSeconds: sentAllMs / 1000,
        slots: slots.length ? [Math.min(...slots), Math.max(...slots)] : null,
        includedTps: completed.length ? completed.length * 1000 / lastIncludedMs : null,
        finalizedBatchTps: completed.length ? completed.length * 1000 / lastFinalizedMs : null,
        finalizationLatencyMs,
    };
    await writeFile(join(directory, `nodes-${topology}-${scheme}-${repetition}.json`),
        JSON.stringify({ ...result, records: records.map(({ wire, ...record }) => record) }) + '\n');

    console.log(JSON.stringify(result));
    return result;
}

function startThird() {
    const log = openSync(join(state, 'node-3/console.log'), 'a');
    try {
        const child = spawn(control, ['run', '3'], { env, detached: true, stdio: ['ignore', log, log] });
        child.unref();
    } finally {
        closeSync(log);
    }
}

const report = { genesis, ports: [28899, 28901, 28903], batchSize, repetitions, profile, targetTps, selection,
    payerCount, concurrency, pollMs, retryLimit, computeUnitLimit, dataSizeLimit, trials: [] };
const persist = () => writeFile(join(directory, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
let shutdownRequested = false;
try {
    await checkGenesis(nodes);
    await readyAll();
    await waitFor('the submitting RPC to become healthy', async () => await sender.request('getHealth') === 'ok');
    await fundAccounts();
    for (const topology of selection === 'all' ? [3, 2] : [2]) {
        if (topology === 2) {
            const before = await observer.request('getSlot', [finalized]);
            execFileSync(control, ['stop', '3'], { env, timeout: 30_000 });
            shutdownRequested = true;
            await waitFor('validator 3 shutdown', offline, 30_000);
            await checkGenesis([sender, observer]);
            await waitFor('two validators to advance finality', async () =>
                (await observer.request('getSlot', [finalized])) >= before + 4,
            );
            console.log('Validator 3 is offline; the remaining quorum continues finalizing');
        }
        for (let repetition = 1; repetition <= repetitions; repetition++) {
            const schemes = selection === 'offline-falcon' ? ['falcon'] :
                repetition % 2 === (topology === 3 ? 1 : 0)
                    ? ['falcon', 'ed25519'] : ['ed25519', 'falcon'];
            const ordinal = (3 - topology) * repetitions + repetition - 1;
            for (const scheme of schemes) {
                if (topology === 2) assert.ok(await offline(), 'Validator 3 returned during the outage test');
                report.trials.push(await runTrial(topology, scheme, repetition, ordinal));
                await persist();
            }
        }
        if (topology === 2) assert.ok(await offline());
    }
} finally {
    if (shutdownRequested) {
        startThird();
        const target = await observer.request('getSlot', [finalized]);
        const slots = await readyAll(target);
        await checkGenesis(nodes);
        report.restoredFinalizedSlots = slots;
        console.log('Validator 3 restored. Finalized slots:', slots);
    }
    await persist();
}
