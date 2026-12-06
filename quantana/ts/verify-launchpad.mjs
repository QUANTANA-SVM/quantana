import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Connection, Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { getAccount, getAssociatedTokenAddressSync, getMint, NATIVE_MINT_2022, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { Rpc, Wallet } from './dist/sdk.js';
import { CAP, QTA, connect, loadWallet, reserveAt } from './launchpad.mjs';
import { MIGRATION_QUOTE } from './launchpad-client.mjs';

const [state, cluster] = process.argv.slice(2);
const app = await connect();
const { chain, rpc } = app;
const target = BigInt(process.env.QTA_VERIFY_MIGRATION_TARGET_ATOMS ?? MIGRATION_QUOTE);
const reserve = sold => reserveAt(sold, target);
const report = { config: app.config, transactions: {}, checks: [] };
const { transactions, checks } = report;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const admin = new PublicKey(app.config.admin);
const walletPath = join(state, 'demo-wallet.json');
let wallet;
try {
    wallet = await loadWallet(walletPath);
} catch (error) {
    if (error.code !== 'ENOENT') throw error;
    wallet = Wallet.generate();
    await writeFile(walletPath, JSON.stringify(wallet.export()), { mode: 0o600, flag: 'wx' });
}
const user = new PublicKey(wallet.address);
const balance = BigInt(await chain.getBalance(user));
const verificationBudget = target + target / 40n + 8n * QTA;
if (balance < verificationBudget) {
    const funder = await loadWallet(join(cluster, 'payer.json'));
    const topUp = verificationBudget - balance;
    assert.ok(BigInt(await chain.getBalance(new PublicKey(funder.address))) > topUp,
        'Use an isolated verification ledger funded for the full migration target');
    transactions.funding = await app.send(funder, [SystemProgram.transfer({
        fromPubkey: new PublicKey(funder.address), toPubkey: user, lamports: topUp,
    })]);
}

const nonce = randomBytes(8).readBigUInt64LE(0);
const launch = app.launchIx(user, nonce);
const { curve, mint } = launch;
const { vault, inventory } = app.addresses(curve);
const { pool, lpMint, baseVault, quoteVault } = app.poolAddresses(mint);
const holding = getAssociatedTokenAddressSync(mint, user, true);
const quoteHolding = getAssociatedTokenAddressSync(NATIVE_MINT_2022, user, true, TOKEN_2022_PROGRAM_ID);
const treasuryBefore = BigInt(await chain.getBalance(admin));

// A valid legacy Ed25519 wallet must fail the same application instruction.
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(join(state, 'deployer-keypair.json'), 'utf8'))));
const { blockhash } = await chain.getLatestBlockhash();
const classic = new Transaction({ feePayer: deployer.publicKey, recentBlockhash: blockhash });
classic.add(app.launchIx(deployer.publicKey, nonce).instruction);
classic.sign(deployer);
const { value: rejected } = await rpc.request('simulateTransaction', [classic.serialize().toString('base64'), {
    encoding: 'base64', commitment: 'confirmed', sigVerify: true,
}]);
assert.ok(rejected.err && rejected.logs.some(line => line.includes('FalconRequired')), JSON.stringify(rejected));
checks.push('ed25519-rejected-by-launchpad');

transactions.launch = await app.send(wallet, [launch.instruction]);
assert.equal((await app.status(curve)).migrationTargetAtoms, target.toString());
const newMint = await getMint(chain, mint);
assert.equal(newMint.mintAuthority, null);
assert.equal(newMint.freezeAuthority, null);
assert.equal(newMint.supply, 3n * CAP / 2n);
assert.equal((await getAccount(chain, inventory)).amount, 3n * CAP / 2n);
const rent = BigInt(await chain.getBalance(vault));
assert.ok(rent > 0);
await assert.rejects(app.send(wallet, app.migrateIxs(user, curve)), /NotGraduating/);
checks.push('fixed-supply-and-early-migration-rejected');

await assert.rejects(app.send(wallet, app.tradeIxs(user, curve, 'buy', CAP / 2n, 0n)), /Slippage/);
let sold = CAP / 2n;
transactions.buy = await app.send(wallet, app.tradeIxs(user, curve, 'buy', sold, reserve(sold)));
assert.equal((await getAccount(chain, holding)).amount, sold);
assert.equal(BigInt(await chain.getBalance(vault)), rent + reserve(sold));
const sellAmount = CAP / 10n;
transactions.sell = await app.send(wallet, app.tradeIxs(user, curve, 'sell', sellAmount, reserve(sold) - reserve(sold - sellAmount)));
sold -= sellAmount;
assert.equal((await getAccount(chain, holding)).amount, sold);
assert.equal(BigInt(await chain.getBalance(vault)), rent + reserve(sold));
checks.push('buy-sell-curve-reserves-and-slippage');

transactions.fill = await app.send(wallet, app.tradeIxs(user, curve, 'buy', CAP - sold, reserve(CAP) - reserve(sold)));
assert.equal((await app.status(curve)).raisedAtoms, target.toString());
assert.equal(BigInt(await chain.getBalance(vault)), rent + target);
transactions.migrate = await app.send(wallet, app.migrateIxs(user, curve));
assert.equal((await app.status(curve)).pool, pool.toBase58());
assert.equal((await getAccount(chain, baseVault)).amount, CAP / 2n);
assert.equal((await getAccount(chain, quoteVault, 'confirmed', TOKEN_2022_PROGRAM_ID)).amount, target);
assert.equal((await getMint(chain, lpMint)).supply, 0n);
assert.equal(BigInt(await chain.getBalance(admin)) - treasuryBefore, 5n * QTA);
await assert.rejects(app.send(wallet, app.migrateIxs(user, curve)), /NotGraduating/);
await assert.rejects(app.send(wallet, app.tradeIxs(user, curve, 'sell', 1n, 0n)), /CurveClosed/);
checks.push('atomic-raydium-migration-lp-burn-no-repeat-and-one-qta-per-action');

await pause(2200);
transactions.swapBuy = await app.send(wallet, app.swapIxs(user, mint, 'buy', target / 40n, 10_000_000n));
const afterBuy = (await getAccount(chain, holding)).amount;
assert.ok(afterBuy >= CAP + 10_000_000n);
transactions.swapSell = await app.send(wallet, app.swapIxs(user, mint, 'sell', 10_000_000n, target / 100n));
assert.equal((await getAccount(chain, holding)).amount, afterBuy - 10_000_000n);
assert.ok((await getAccount(chain, quoteHolding, 'confirmed', TOKEN_2022_PROGRAM_ID)).amount >= target / 100n);
checks.push('raydium-wrapped-qta-swaps-both-directions');
const beforeUnwrap = await chain.getBalance(user);
const wrappedLamports = await chain.getBalance(quoteHolding);
transactions.unwrap = await app.send(wallet, [app.unwrapIx(user)]);
const unwrap = await rpc.request('getTransaction', [transactions.unwrap, {
    commitment: 'confirmed', maxSupportedTransactionVersion: 1,
}]);
assert.equal(await chain.getBalance(user), beforeUnwrap + wrappedLamports - unwrap.meta.fee);
assert.equal(await chain.getAccountInfo(quoteHolding), null);
report.networkFeeAtoms = unwrap.meta.fee;
checks.push('unwrap-to-native-qta');

const allSignatures = Object.values(transactions);
for (const signature of allSignatures) await rpc.confirm(signature, 'finalized');
const peers = (process.env.QTA_LAUNCHPAD_PEERS ?? `${rpc.url},http://127.0.0.1:28901,http://127.0.0.1:28903`).split(',');
report.validators = await Promise.all(peers.map(async url => {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(url)) throw new Error('Expected loopback peer');
    const peer = new Rpc(url);
    assert.equal(await peer.request('getGenesisHash'), app.config.genesis);
    await peer.confirm(transactions.unwrap, 'finalized');
    const { value: statuses } = await peer.request('getSignatureStatuses', [allSignatures, { searchTransactionHistory: true }]);
    assert.ok(statuses.every(status => status?.confirmationStatus === 'finalized' && !status.err));
    const c = new Connection(url, 'finalized');
    const account = await c.getAccountInfo(pool);
    assert.equal(account.owner.toBase58(), app.config.raydium);
    return { rpc: url, finalizedSlot: await peer.request('getSlot', [{ commitment: 'finalized' }]) };
}));
report.wallet = wallet.address;
Object.assign(report, await app.status(curve));
report.slot = await rpc.request('getSlot', [{ commitment: 'finalized' }]);
const path = join(state, 'verification.json');
await writeFile(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify(report, null, 2));
