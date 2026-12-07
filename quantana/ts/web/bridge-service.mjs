import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AccountRole, createSolanaRpc, getBase58Decoder, getCompiledTransactionMessageDecoder } from '@solana/kit';
import { Connection, Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import {
    createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAccount,
    ExtensionType, getAssociatedTokenAddressSync, getExtensionTypes, TOKEN_2022_PROGRAM_ID,
    TOKEN_PROGRAM_ID, unpackAccount, unpackMint,
} from '@solana/spl-token';
import { AUTHORIZATION_PROGRAM, Rpc, signTransaction, transactionId, Wallet } from '../dist/sdk.js';
import { BRIDGE_CAP, BRIDGE_DECIMALS, BRIDGE_DEPOSIT_WINDOW_MS, BRIDGE_POLL_MS,
    MAX_CUSTODY_CAPACITY, QTA_RATIO, QUANTANA_TRANSFER_FEE } from '../bridge-instructions.mjs';
import { addressDepositScope, BRIDGE_MEMO_PROGRAM as memoProgram, bridgeMemo, bridgeOrderId, bridgeScope } from './proofs.mjs';

const finality = 'finalized';
const systemProgram = SystemProgram.programId.toBase58();
const messageDecoder = getCompiledTransactionMessageDecoder();
const key = value => new PublicKey(value);
const publicKey = value => key(value).toBase58();
const solanaMainnetGenesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const ata = (mint, owner, token) => getAssociatedTokenAddressSync(mint, owner, false, token);
const memo = id => ({ programId: key(memoProgram), keys: [], data: Buffer.from(bridgeMemo(id)) });

function fail(status, message) {
    throw Object.assign(new Error(message), { status });
}

function rpcUrl(url) {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(url)) throw new Error('The bridge requires loopback RPC endpoints');
    return url;
}

export function bridgeTokenProgram(mint, info, mainnet) {
    const token = info?.owner;
    if (!token?.equals(TOKEN_2022_PROGRAM_ID) && !(mainnet && token?.equals(TOKEN_PROGRAM_ID))) {
        throw new Error('Unsupported Solana mint owner');
    }
    const state = unpackMint(mint, info, token);
    const extensions = getExtensionTypes(state.tlvData);
    if (!state.isInitialized || state.decimals !== BRIDGE_DECIMALS || state.mintAuthority || state.freezeAuthority
        || extensions.some(extension => !mainnet ||
            (extension !== ExtensionType.MetadataPointer && extension !== ExtensionType.TokenMetadata))) {
        throw new Error('Unsupported Solana mint configuration');
    }
    return token;
}

const positiveAtoms = /^[1-9]\d{0,15}$/;

function routeCapacity(value = String(BRIDGE_CAP)) {
    if (typeof value !== 'string' || !positiveAtoms.test(value) || BigInt(value) > MAX_CUSTODY_CAPACITY) {
        throw new Error('Invalid custody bridge capacity');
    }
    return BigInt(value);
}

function amountAndNonce(input) {
    const { amount, nonce } = input;
    if (typeof amount !== 'string' || !positiveAtoms.test(amount)
        || BigInt(amount) > MAX_CUSTODY_CAPACITY || typeof nonce !== 'string'
        || !/^(?:0|[1-9]\d{0,19})$/.test(nonce) || BigInt(nonce) >= 2n ** 64n) {
        fail(400, 'Invalid bridge amount or nonce.');
    }
    return { amount: Number(amount), nonce };
}

export function nativeDeposit(input, { wallet, amount, id }, vault) {
    if (typeof input !== 'string' || input.length > 5464) fail(400, 'Invalid signed Falcon transaction.');
    try {
        const wire = Buffer.from(input, 'base64');
        if (wire.length > 4096 || wire.toString('base64') !== input || wire[1] !== 1) throw new Error();
        const signature = transactionId(wire);
        const message = wire.subarray(0, -64);
        const [decoded, end] = messageDecoder.read(message, 0);
        if (end !== message.length || decoded.version !== 1 || decoded.header.numSignerAccounts !== 1
            || decoded.numInstructions !== 3 || decoded.staticAccounts[0] !== wallet) throw new Error();
        const { staticAccounts } = decoded;
        const [transfer, reference, authorization] = decoded.instructionPayloads;
        const programs = decoded.instructionHeaders.map(header => staticAccounts[header.programAccountIndex]);
        const accounts = transfer.instructionAccountIndices.map(index => staticAccounts[index]);
        const data = Buffer.from(transfer.instructionData);
        if (programs[0] !== systemProgram || accounts.length !== 2
            || accounts[0] !== wallet || accounts[1] !== vault || data.length !== 12 || data.readUInt32LE(0) !== 2
            || data.readBigUInt64LE(4) !== BigInt(amount) * QTA_RATIO || programs[1] !== memoProgram
            || reference.instructionAccountIndices.length || !Buffer.from(reference.instructionData).equals(Buffer.from(bridgeMemo(id)))
            || programs[2] !== AUTHORIZATION_PROGRAM || authorization.instructionAccountIndices.length
            || Buffer.from(authorization.instructionData).subarray(0, 4).toString() !== 'QF01') throw new Error();
        return { wire, signature };
    } catch {
        fail(400, 'The signed transaction must contain this order’s QUANTANA transfer and memo.');
    }
}

function openJournal(path, route) {
    const db = new DatabaseSync(path);
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS route (id INTEGER PRIMARY KEY CHECK(id = 1), fingerprint TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS orders (
            id TEXT PRIMARY KEY, source TEXT NOT NULL, wallet TEXT NOT NULL, amount INTEGER NOT NULL,
            stage TEXT NOT NULL, source_wire TEXT NOT NULL, source_signature TEXT NOT NULL UNIQUE,
            source_height INTEGER NOT NULL,
            destination_wire TEXT, destination_signature TEXT UNIQUE, destination_height INTEGER
        );
        CREATE TABLE IF NOT EXISTS address_deposits (
            id TEXT PRIMARY KEY, wallet TEXT NOT NULL, amount INTEGER NOT NULL,
            fee_amount INTEGER NOT NULL, fee_wallet TEXT, deposit_owner TEXT NOT NULL UNIQUE,
            deposit_account TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, stage TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS solana_payouts (
            id TEXT PRIMARY KEY, recipient TEXT NOT NULL
        );
    `);
    const fingerprint = JSON.stringify(route);
    db.prepare('INSERT OR IGNORE INTO route VALUES (1, ?)').run(fingerprint);
    if (db.prepare('SELECT fingerprint FROM route WHERE id = 1').get().fingerprint !== fingerprint) {
        db.close();
        throw new Error('Bridge journal is bound to another route');
    }
    return db;
}

function depositSigner(secret, id) {
    const seed = createHmac('sha256', secret).update('quantana/bridge/solana-deposit/v1\0').update(id).digest();
    try { return Keypair.fromSeed(seed); }
    finally { seed.fill(0); }
}

function solanaRecipient(value, status = 400) {
    let address;
    try { address = key(value); }
    catch { fail(status, 'A valid Solana wallet address is required.'); }
    if (typeof value !== 'string' || address.toBase58() !== value || !PublicKey.isOnCurve(address.toBytes())) {
        fail(status, 'A valid Solana wallet address is required.');
    }
    return address;
}

async function addressDepositSettings(state, config, db) {
    if (!config) {
        if (db.prepare("SELECT 1 FROM address_deposits WHERE stage = 'awaiting-deposit' LIMIT 1").get()) {
            throw new Error('Pending deposit addresses require the original signer configuration');
        }
        return null;
    }
    const secret = await readFile(join(state, 'solana-deposit-seed'));
    if (secret.length !== 32) throw new Error('Unexpected deposit signer seed length');
    const { feeAtoms = '0', feeWallet = null } = config;
    if (typeof feeAtoms !== 'string' || !/^(?:0|[1-9]\d{0,6})$/.test(feeAtoms) || BigInt(feeAtoms) > BRIDGE_CAP
        || (feeAtoms !== '0' && !feeWallet)) throw new Error('Invalid address deposit fee');
    if (feeWallet) solanaRecipient(feeWallet, 503);
    const existing = db.prepare('SELECT id, deposit_owner FROM address_deposits LIMIT 1').get();
    if (existing && depositSigner(secret, existing.id).publicKey.toBase58() !== existing.deposit_owner) {
        throw new Error('Address deposits require the original signer seed');
    }
    return { secret, feeAtoms, feeWallet };
}

async function connect(state, genesis) {
    const read = async file => JSON.parse(await readFile(join(state, file), 'utf8'));
    const config = await read('config.json');
    const mainnet = config.solanaNetwork === 'mainnet';
    if (mainnet && (!config.addressDeposits || !config.solanaFeePayer)) {
        throw new Error('Solana Mainnet requires deposit addresses and a dedicated SOL fee payer');
    }
    const capacity = routeCapacity(config.capacityAtoms);
    const spl = new Rpc(rpcUrl(config.solana));
    const native = new Rpc(rpcUrl(config.quantana));
    const nativeBalances = createSolanaRpc(native.url);
    const chain = new Connection(spl.url, {
        commitment: 'confirmed', disableRetryOnRateLimit: true,
        fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(8_000) }),
    });
    const [solanaGenesis, quantanaGenesis, emptyAccountRent] = await Promise.all([
        spl.request('getGenesisHash'), native.request('getGenesisHash'),
        nativeBalances.getMinimumBalanceForRentExemption(0n, { commitment: finality })
            .send({ abortSignal: AbortSignal.timeout(8_000) }),
    ]);
    if (solanaGenesis !== config.solanaGenesis || quantanaGenesis !== genesis
        || quantanaGenesis !== config.quantanaGenesis || solanaGenesis === quantanaGenesis
        || mainnet !== (solanaGenesis === solanaMainnetGenesis)) throw new Error('Unexpected bridge genesis');

    const classic = async name => Keypair.fromSecretKey(Uint8Array.from(await read(`${name}-keypair.json`)));
    const [operator, demo, falcon, solanaFeePayer] = await Promise.all([
        classic('solana-operator'), mainnet ? null : classic('solana-user'), read('qta-operator.json').then(value => Wallet.import(value)),
        config.solanaFeePayer == null ? null : classic('solana-fee-payer'),
    ]);
    if (solanaFeePayer && solanaFeePayer.publicKey.toBase58() !== config.solanaFeePayer) {
        throw new Error('Configured Solana fee payer does not match the signer');
    }
    const mint = key(config.mint);
    const token = bridgeTokenProgram(mint, await chain.getAccountInfo(mint, finality), mainnet);
    const vault = ata(mint, operator.publicKey, token);
    const holding = demo ? ata(mint, demo.publicKey, token) : null;
    const route = {
        mint: mint.toBase58(), solanaGenesis, quantanaGenesis, solanaVault: vault.toBase58(),
        quantanaVault: falcon.address, ...(demo ? { testSolanaWallet: demo.publicKey.toBase58() } : {
            solanaNetwork: 'mainnet', solanaTokenProgram: token.toBase58(),
        }),
    };
    const db = openJournal(join(state, 'orders.sqlite'), route);
    const deposits = await addressDepositSettings(state, config.addressDeposits, db).catch(error => {
        db.close();
        throw error;
    });
    // The payout must still succeed if its recipient has emptied the account since opening the order.
    const minForwardAtoms = (emptyAccountRent + QTA_RATIO - 1n) / QTA_RATIO || 1n;
    return { route, spl, native, nativeBalances, capacity, minForwardAtoms, chain, vault, holding, mint, token, operator, demo, falcon, db, deposits, solanaFeePayer };
}

async function classicWire(rpc, payer, instructions, extraSigners = []) {
    const lifetime = await rpc.lifetime();
    const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: lifetime.blockhash }).add(...instructions);
    tx.sign(payer, ...extraSigners.filter(authority => !authority.publicKey.equals(payer.publicKey)));
    return { wire: tx.serialize(), signature: getBase58Decoder().decode(tx.signature), height: lifetime.lastValidBlockHeight };
}

async function classicPayment(bridge, id, inbound, amount, recipient) {
    const { spl, demo, operator, vault, holding, mint, token, solanaFeePayer } = bridge;
    const signer = inbound ? demo : operator;
    const payer = solanaFeePayer ?? signer;
    const instructions = [];
    const destination = recipient ? ata(mint, recipient, token) : holding;
    if (recipient) instructions.push(createAssociatedTokenAccountIdempotentInstruction(
        payer.publicKey, destination, recipient, mint, token,
    ));
    const transfer = createTransferCheckedInstruction(inbound ? holding : vault, mint, inbound ? vault : destination,
        signer.publicKey, BigInt(amount), BRIDGE_DECIMALS, [], token);
    return classicWire(spl, payer, [...instructions, transfer, memo(id)], [signer]);
}

async function sweepDeposit(bridge, deposit, authority) {
    const { operator, mint, token, vault, spl, solanaFeePayer } = bridge;
    const payer = solanaFeePayer ?? operator;
    const origin = key(deposit.deposit_account);
    const instructions = [
        createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, vault, operator.publicKey, mint, token),
        createTransferCheckedInstruction(origin, mint, vault, authority.publicKey, BigInt(deposit.amount), BRIDGE_DECIMALS, [], token),
    ];
    if (deposit.fee_amount > 0) {
        const wallet = key(deposit.fee_wallet);
        const destination = ata(mint, wallet, token);
        instructions.push(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, destination, wallet, mint, token));
        instructions.push(createTransferCheckedInstruction(
            origin, mint, destination, authority.publicKey, BigInt(deposit.fee_amount), BRIDGE_DECIMALS, [], token,
        ));
    }
    return classicWire(spl, payer, [...instructions, memo(deposit.id)], [authority]);
}

async function falconPayment(bridge, order) {
    const { native, falcon } = bridge;
    const transfer = SystemProgram.transfer({ fromPubkey: key(falcon.address), toPubkey: key(order.wallet),
        lamports: BigInt(order.amount) * QTA_RATIO });
    const lifetime = await native.lifetime();
    const wire = await signTransaction({
        payer: falcon.address, wallets: [falcon], lifetime, instructions: [
            { programAddress: systemProgram, data: transfer.data, accounts: [
                { address: falcon.address, role: AccountRole.WRITABLE_SIGNER },
                { address: order.wallet, role: AccountRole.WRITABLE },
            ] },
            { programAddress: memoProgram, data: memo(order.id).data },
        ],
    });
    return { wire, signature: transactionId(wire), height: lifetime.lastValidBlockHeight };
}

function availability(db) {
    const orders = db.prepare(`
        SELECT
            COALESCE(SUM(CASE WHEN source = 'solana' AND stage != 'failed' THEN amount
                WHEN source = 'quantana' AND stage = 'complete' THEN -amount ELSE 0 END), 0) AS exposure,
            COALESCE(SUM(CASE WHEN source = 'solana' AND stage = 'complete' THEN amount
                WHEN source = 'quantana' AND stage != 'failed' THEN -amount ELSE 0 END), 0) AS redeemable,
            COALESCE(SUM(CASE WHEN source = 'solana' AND stage NOT IN ('complete', 'failed')
                THEN amount ELSE 0 END), 0) AS pendingNative,
            COUNT(CASE WHEN source = 'solana' AND stage NOT IN ('complete', 'failed')
                THEN 1 END) AS pendingNativeCount,
            COALESCE(SUM(CASE WHEN source = 'quantana' AND stage NOT IN ('complete', 'failed')
                THEN amount ELSE 0 END), 0) AS pendingSpl
        FROM orders
    `);
    const pending = db.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS reserved, COUNT(*) AS count
        FROM address_deposits WHERE stage = 'awaiting-deposit'
    `);
    orders.setReadBigInts(true);
    pending.setReadBigInts(true);
    const { exposure, redeemable, pendingNative, pendingNativeCount, pendingSpl } = orders.get();
    const { reserved, count } = pending.get();
    return {
        exposure: exposure + reserved, redeemable, pendingSpl,
        pendingNative: pendingNative + reserved, pendingNativeCount: pendingNativeCount + count,
    };
}

const minimum = (a, b) => a < b ? a : b;
const nonnegative = value => value > 0n ? value : 0n;

function checkForwardAmount({ minForwardAtoms, capacity }, amount) {
    if (BigInt(amount) < minForwardAtoms) fail(400, 'The deposit is below the minimum needed to fund a Quantana address.');
    if (BigInt(amount) > capacity) fail(400, 'This amount exceeds the configured bridge capacity.');
}

async function liquidity(bridge) {
    const { route, capacity, chain, holding, mint, operator, vault, token, nativeBalances, db, deposits } = bridge;
    const { exposure, redeemable, pendingSpl, pendingNative, pendingNativeCount } = availability(db);
    const [{ value: nativeLamports }, demo, vaultInfo] = await Promise.all([
        nativeBalances.getBalance(route.quantanaVault, { commitment: finality }).send({ abortSignal: AbortSignal.timeout(10_000) }),
        holding ? getAccount(chain, holding, finality, token) : { amount: 0n },
        chain.getAccountInfo(vault, finality),
    ]);
    const escrow = vaultInfo ? unpackAccount(vault, vaultInfo, token) : null;
    if (escrow && (!escrow.owner.equals(operator.publicKey) || !escrow.mint.equals(mint) || escrow.isFrozen)) {
        throw new Error('Invalid Solana reserve account');
    }
    const vaultAtoms = escrow?.amount ?? 0n;
    const nativeFees = (pendingNativeCount + 1n) * QUANTANA_TRANSFER_FEE;
    const availableNative = nonnegative(nativeLamports - nativeFees) / QTA_RATIO - pendingNative;
    const forwardLimit = minimum(capacity - exposure, availableNative);
    return {
        exposure, redeemable, vaultAtoms, demoBalanceAtoms: demo.amount,
        forwardAvailableAtoms: nonnegative(deposits ? forwardLimit : minimum(forwardLimit, demo.amount)),
        reverseAvailableAtoms: nonnegative(minimum(redeemable, vaultAtoms - pendingSpl)),
    };
}

function receipt(order, deposit) {
    const record = order ?? deposit;
    if (!record) return { stage: 'source-missing' };
    return { record: record.id, stage: record.stage, sourceSignature: order?.source_signature ?? null,
        destinationSignature: order?.destination_signature ?? null, ...(deposit ? {
            depositWallet: deposit.deposit_owner, depositAccount: deposit.deposit_account,
            expectedAtoms: String(deposit.amount + deposit.fee_amount), feeAtoms: String(deposit.fee_amount),
            expiresAt: deposit.expires_at,
        } : {}) };
}

async function progress(rpc, wire, signature, height) {
    const { value: [status] } = await rpc.request('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]);
    if (status?.confirmationStatus === finality) return status.err ? 'failed' : 'complete';
    if (status) return 'pending';
    if (await rpc.request('getBlockHeight', [{ commitment: finality }]) > height) return 'expired';
    try {
        const observed = await rpc.send(Buffer.from(wire, 'base64'));
        if (observed !== signature) throw new Error('Unexpected signed transaction ID');
    } catch (error) {
        // A send may succeed even if its response is lost. Reconcile this signature on the next tick.
        console.warn(`Bridge send ${signature}: ${error.message.slice(0, 180)}`);
    }
    return 'pending';
}

export function bridgeService({ genesis, state, verify, serialize, pendingCapacityAtoms }) {
    const pending = pendingCapacityAtoms == null ? null : routeCapacity(pendingCapacityAtoms);
    function requireActiveRoute() {
        if (pending !== null) fail(503, 'Bridge transfers open once the Solana token is configured.');
    }

    let connecting;
    function client() {
        connecting ??= connect(state, genesis).catch(error => {
            connecting = null;
            console.error(`Bridge unavailable: ${error.message}`);
            fail(503, 'The local bridge is unavailable. Try again shortly.');
        });
        return connecting;
    }

    async function status() {
        if (pending !== null) return { mode: 'awaiting-mint', capacityAtoms: pending.toString(),
            depositWindowSeconds: BRIDGE_DEPOSIT_WINDOW_MS / 1000, pollSeconds: BRIDGE_POLL_MS / 1000 };
        const bridge = await client();
        const { route, capacity, minForwardAtoms, deposits, solanaFeePayer } = bridge;
        const { exposure, redeemable, vaultAtoms, demoBalanceAtoms, forwardAvailableAtoms, reverseAvailableAtoms } = await liquidity(bridge);
        return { ...route, ...(solanaFeePayer ? { solanaFeePayer: solanaFeePayer.publicKey.toBase58() } : {}), ...(deposits ? {
            depositAddresses: true, depositFeeAtoms: deposits.feeAtoms, depositFeeWallet: deposits.feeWallet,
        } : {}), capacityAtoms: capacity.toString(), minForwardAtoms: minForwardAtoms.toString(), forwardAvailableAtoms: forwardAvailableAtoms.toString(),
            reverseAvailableAtoms: reverseAvailableAtoms.toString(), lockedAtoms: exposure.toString(),
            redeemableAtoms: redeemable.toString(), vaultAtoms: vaultAtoms.toString(),
            demoBalanceAtoms: demoBalanceAtoms.toString(), recordRentAtoms: '0' };
    }

    function orderInput(input) {
        const { amount, nonce } = amountAndNonce(input);
        let wallet;
        try {
            wallet = publicKey(input.address);
        } catch {
            fail(400, 'Invalid Falcon wallet address.');
        }
        return { wallet, amount, nonce };
    }

    async function openDeposit(input) {
        requireActiveRoute();
        const bridge = await client();
        const { route, deposits, db, mint, token } = bridge;
        if (!deposits) fail(503, 'Deposit addresses are unavailable for this route.');
        const { wallet, amount, nonce } = orderInput(input);
        const terms = { ...route, depositFeeAtoms: deposits.feeAtoms, depositFeeWallet: deposits.feeWallet };
        const scope = addressDepositScope(terms, wallet, String(amount), nonce);
        verify(input, scope);
        const id = bridgeOrderId(scope);
        const prior = db.prepare('SELECT * FROM address_deposits WHERE id = ?').get(id);
        if (prior) return receipt(db.prepare('SELECT * FROM orders WHERE id = ?').get(id), prior);
        checkForwardAmount(bridge, amount);
        if (db.prepare("SELECT 1 FROM address_deposits WHERE wallet = ? AND stage = 'awaiting-deposit'").get(wallet)) {
            fail(409, 'This wallet already has a deposit address waiting for funds.');
        }
        if (BigInt(amount) > (await liquidity(bridge)).forwardAvailableAtoms) {
            fail(409, 'This amount exceeds the available bridge reserve.');
        }
        const { publicKey: owner } = depositSigner(deposits.secret, id);
        const expiresAt = Date.now() + BRIDGE_DEPOSIT_WINDOW_MS;
        db.prepare(`INSERT INTO address_deposits (id, wallet, amount, fee_amount, fee_wallet, deposit_owner,
            deposit_account, expires_at, stage) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'awaiting-deposit')`).run(
            id, wallet, amount, Number(deposits.feeAtoms), deposits.feeWallet, owner.toBase58(), ata(mint, owner, token).toBase58(), expiresAt,
        );
        return receipt(null, db.prepare('SELECT * FROM address_deposits WHERE id = ?').get(id));
    }

    function registerSource(db, id, source, wallet, amount, transfer) {
        db.prepare(`INSERT INTO orders (id, source, wallet, amount, stage, source_wire, source_signature, source_height)
            VALUES (?, ?, ?, ?, 'source-confirming', ?, ?, ?)`).run(
            id, source, wallet, amount, Buffer.from(transfer.wire).toString('base64'), transfer.signature, transfer.height,
        );
    }

    async function lock(source, input) {
        requireActiveRoute();
        const bridge = await client();
        const { route, db, deposits } = bridge;
        const { wallet, amount, nonce } = orderInput(input);
        const fromSolana = source === 'solana';
        const recipient = !fromSolana && input.recipient != null ? solanaRecipient(input.recipient).toBase58() : null;
        const scope = bridgeScope(route, source, wallet, String(amount), nonce, recipient);
        verify(input, scope);
        const id = bridgeOrderId(scope);
        const previous = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
        if (previous) return receipt(previous);

        if (fromSolana) checkForwardAmount(bridge, amount);
        if (deposits && fromSolana) fail(409, 'Open a Solana deposit address for this route.');
        if (deposits && !recipient) fail(400, 'Enter the wallet that should receive the Solana tokens.');
        const { forwardAvailableAtoms, reverseAvailableAtoms } = await liquidity(bridge);
        if (BigInt(amount) > (fromSolana ? forwardAvailableAtoms : reverseAvailableAtoms)) {
            fail(409, 'This amount exceeds the available bridge reserve.');
        }
        const sourceRpc = fromSolana ? bridge.spl : bridge.native;
        const transfer = fromSolana ? await classicPayment(bridge, id, true, amount) : {
            ...nativeDeposit(input.wire, { wallet, amount, id }, route.quantanaVault),
            height: (await sourceRpc.lifetime()).lastValidBlockHeight,
        };
        if (db.prepare('SELECT 1 FROM orders WHERE source_signature = ?').get(transfer.signature)) fail(409, 'This deposit is already registered.');
        const simulation = await sourceRpc.simulate(transfer.wire);
        if (simulation.err) fail(409, 'The source transaction failed simulation. Check funds and network fees.');
        db.exec('BEGIN IMMEDIATE');
        try {
            registerSource(db, id, source, wallet, amount, transfer);
            if (recipient) db.prepare('INSERT INTO solana_payouts VALUES (?, ?)').run(id, recipient);
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
        return receipt(db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
    }

    async function settle(input) {
        requireActiveRoute();
        if (typeof input.record !== 'string' || !/^[0-9a-f]{64}$/.test(input.record)) fail(400, 'Invalid bridge order.');
        const { db } = await client();
        return receipt(db.prepare('SELECT * FROM orders WHERE id = ?').get(input.record),
            db.prepare('SELECT * FROM address_deposits WHERE id = ?').get(input.record));
    }

    async function reconcileDeposit(bridge, deposit, info) {
        const { db, deposits, mint, token } = bridge;
        const stage = value => db.prepare('UPDATE address_deposits SET stage = ? WHERE id = ?').run(value, deposit.id);
        if (Date.now() >= deposit.expires_at) {
            stage('expired');
            return;
        }
        if (!info) return;
        const authority = depositSigner(deposits.secret, deposit.id);
        if (authority.publicKey.toBase58() !== deposit.deposit_owner
            || ata(mint, authority.publicKey, token).toBase58() !== deposit.deposit_account) {
            throw new Error('Deposit address does not match the signer');
        }
        const account = unpackAccount(key(deposit.deposit_account), info, token);
        const expected = BigInt(deposit.amount + deposit.fee_amount);
        if (!account.owner.equals(authority.publicKey) || !account.mint.equals(mint) || account.isFrozen || account.amount > expected) {
            stage('review');
            return;
        }
        if (account.amount < expected) return;
        const transfer = await sweepDeposit(bridge, deposit, authority);
        const simulation = await bridge.spl.simulate(transfer.wire);
        if (simulation.err) {
            stage('review');
            return;
        }
        db.exec('BEGIN IMMEDIATE');
        try {
            registerSource(db, deposit.id, 'solana', deposit.wallet, deposit.amount, transfer);
            stage('sweeping');
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    async function reconcile(bridge, order) {
        const { db } = bridge;
        const fromSolana = order.source === 'solana';
        const changeStage = stage => db.prepare('UPDATE orders SET stage = ? WHERE id = ? AND stage = ?').run(stage, order.id, order.stage);
        if (!order.destination_signature) {
            const source = fromSolana ? bridge.spl : bridge.native;
            const state = await progress(source, order.source_wire, order.source_signature, order.source_height);
            if (state === 'failed') changeStage('failed');
            if (state === 'expired') changeStage('review');
            if (state !== 'complete') return;
            const destination = fromSolana ? bridge.native : bridge.spl;
            const recipient = db.prepare('SELECT recipient FROM solana_payouts WHERE id = ?').get(order.id)?.recipient;
            const transfer = fromSolana ? await falconPayment(bridge, order)
                : await classicPayment(bridge, order.id, false, order.amount, recipient ? key(recipient) : null);
            const simulation = await destination.simulate(transfer.wire);
            if (simulation.err) {
                changeStage('review');
                return;
            }
            db.prepare(`UPDATE orders SET stage = 'destination-confirming', destination_wire = ?,
                destination_signature = ?, destination_height = ? WHERE id = ? AND stage = 'source-confirming'
                AND destination_signature IS NULL`).run(
                Buffer.from(transfer.wire).toString('base64'), transfer.signature, transfer.height, order.id,
            );
            return;
        }
        const destination = fromSolana ? bridge.native : bridge.spl;
        const state = await progress(destination, order.destination_wire, order.destination_signature, order.destination_height);
        if (state === 'complete') changeStage('complete');
        if (state === 'failed' || state === 'expired') changeStage('review');
    }

    let ticking = false;
    const timer = setInterval(async () => {
        if (pending !== null || ticking) return;
        ticking = true;
        try {
            const bridge = await client();
            if (bridge.deposits) {
                await serialize(() => bridge.db.prepare(
                    "UPDATE address_deposits SET stage = 'expired' WHERE stage = 'awaiting-deposit' AND expires_at <= ?",
                ).run(Date.now()));
                const deposits = bridge.db.prepare("SELECT * FROM address_deposits WHERE stage = 'awaiting-deposit' ORDER BY rowid").all();
                for (let offset = 0; offset < deposits.length; offset += 64) {
                    const batch = deposits.slice(offset, offset + 64);
                    const accounts = await bridge.chain.getMultipleAccountsInfo(batch.map(deposit => key(deposit.deposit_account)), finality)
                        .catch(error => { console.error(`Bridge deposit lookup: ${error.message.slice(0, 180)}`); return null; });
                    if (!accounts) break;
                    for (const [index, deposit] of batch.entries()) {
                        if (!accounts[index]) continue;
                        await serialize(() => reconcileDeposit(bridge, deposit, accounts[index]))
                            .catch(error => console.error(`Bridge deposit ${deposit.id}: ${error.message.slice(0, 180)}`));
                    }
                }
            }
            const pending = bridge.db.prepare(
                "SELECT * FROM orders WHERE stage IN ('source-confirming', 'destination-confirming') ORDER BY rowid LIMIT 64",
            ).all();
            for (const { id } of pending) {
                await serialize(async () => {
                    const order = bridge.db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
                    await reconcile(bridge, order);
                }).catch(error => console.error(`Bridge order ${id}: ${error.message.slice(0, 180)}`));
            }
        } catch {
            // The test networks may still be starting.
        } finally {
            ticking = false;
        }
    }, BRIDGE_POLL_MS);
    timer.unref();
    return { status, openDeposit, lockSolana: input => lock('solana', input), lockQuantana: input => lock('quantana', input), settle };
}
