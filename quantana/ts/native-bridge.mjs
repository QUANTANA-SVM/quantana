import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountRole } from '@solana/kit';
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import {
    ASSOCIATED_TOKEN_PROGRAM_ID, AuthorityType, ExtensionType, TOKEN_2022_PROGRAM_ID,
    createAssociatedTokenAccountIdempotentInstruction, createInitializeMetadataPointerInstruction,
    createInitializeMint2Instruction, createMintToInstruction, createSetAuthorityInstruction,
    getAssociatedTokenAddressSync, getMintLen,
} from '@solana/spl-token';
import { Rpc, Wallet, signTransaction, transactionId } from './dist/sdk.js';
import { BRIDGE_CAP as cap, BRIDGE_DECIMALS as decimals, bridgeNonce as u64, bridgePda as pda, lockQtaIx, outboundAddress } from './bridge-instructions.mjs';
export { QTA_RATIO } from './bridge-instructions.mjs';

const configPath = process.env.QTA_NATIVE_BRIDGE_CONFIG ?? fileURLToPath(new URL('../../quantana-state/native-bridge/config.json', import.meta.url));
const system = SystemProgram.programId;
const token = TOKEN_2022_PROGRAM_ID;
const associated = ASSOCIATED_TOKEN_PROGRAM_ID;
export const CONFIRM_TIMEOUT_MS = 120_000;
const testSupply = 8n * cap;
const key = value => new PublicKey(value);
const ro = pubkey => ({ pubkey, isSigner: false, isWritable: false });
const rw = pubkey => ({ pubkey, isSigner: false, isWritable: true });
const signer = pubkey => ({ pubkey, isSigner: true, isWritable: true });
const disc = (kind, name) => createHash('sha256').update(`${kind}:${name}`).digest().subarray(0, 8);
const ix = (programId, name, keys, ...args) => new TransactionInstruction({
    programId, keys, data: Buffer.concat([disc('global', name), ...args]),
});
const ata = (mint, holder) => getAssociatedTokenAddressSync(mint, holder, true, token);
const createAta = (payer, mint, holder) =>
    createAssociatedTokenAccountIdempotentInstruction(payer, ata(mint, holder), holder, mint, token);
const kitIx = ({ programId, keys, data }) => ({
    programAddress: programId.toBase58(), data,
    accounts: keys.map(({ pubkey, isSigner, isWritable }) => ({
        address: pubkey.toBase58(),
        role: isSigner
            ? (isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER)
            : (isWritable ? AccountRole.WRITABLE : AccountRole.READONLY),
    })),
});
const loadClassic = async path => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(path, 'utf8'))));
const loadFalcon = async path => Wallet.import(JSON.parse(await readFile(path, 'utf8')));
const encodeJson = value => JSON.stringify(value, (_, member) => typeof member === 'bigint' ? member.toString() : member, 2);

function loopback(url) {
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(url)) throw new Error('Bridge test mode accepts loopback RPC only');
    return new Rpc(url);
}

async function openLeg(url) {
    const rpc = loopback(url);
    return { rpc, chain: new Connection(url, 'confirmed'), genesis: key(await rpc.request('getGenesisHash')) };
}

async function keys(state) {
    const classic = name => loadClassic(join(state, `${name}-keypair.json`));
    return {
        program: (await classic('program')).publicKey,
        mintKey: await classic('mint'), solanaOperator: await classic('solana-operator'), solanaUser: await classic('solana-user'),
        qtaOperator: await loadFalcon(join(state, 'qta-operator.json')), qtaUser: await loadFalcon(join(state, 'qta-user.json')),
    };
}

export async function connect(path = configPath, urls) {
    const wallets = await keys(dirname(path));
    const { program, mintKey, solanaOperator, solanaUser, qtaOperator, qtaUser } = wallets;
    const mint = mintKey.publicKey;
    let configured;
    if (!urls) {
        configured = JSON.parse(await readFile(path, 'utf8'));
        urls = [configured.solana, configured.quantana];
    }
    const [spl, native] = await Promise.all(urls.map(openLeg));
    if (spl.genesis.equals(native.genesis)) throw new Error('Distinct chains required');
    const config = {
        program: program.toBase58(), mint: mint.toBase58(),
        solana: spl.rpc.url, quantana: native.rpc.url,
        solanaGenesis: spl.genesis.toBase58(), quantanaGenesis: native.genesis.toBase58(),
    };
    if (configured && Object.entries(config).some(([field, value]) => configured[field] !== value)) {
        throw new Error('Configured bridge genesis or program mismatch');
    }
    spl.operator = solanaOperator.publicKey;
    native.operator = key(qtaOperator.address);
    spl.route = pda(program, 'route', spl.operator);
    native.route = pda(program, 'route', native.operator);
    for (const leg of [spl, native]) leg.vault = pda(program, 'qta', leg.route);
    const escrow = ata(mint, spl.route);
    const holding = ata(mint, solanaUser.publicKey);
    const nativeUser = key(qtaUser.address);
    const out = (route, sender, nonce) => outboundAddress(program, route, sender, nonce);
    const inbound = (route, id) => pda(program, 'in', route, id);

    async function classicWire(wallet, instructions, extraSigners = []) {
        const { blockhash } = await spl.chain.getLatestBlockhash('confirmed');
        const tx = new Transaction({ feePayer: wallet.publicKey, recentBlockhash: blockhash });
        tx.add(...instructions);
        tx.sign(wallet, ...extraSigners);
        return tx.serialize();
    }

    async function send(leg, wallet, instructions, extraSigners = []) {
        const wire = leg === native ? await signTransaction({
            payer: wallet.address, wallets: [wallet], instructions: instructions.map(kitIx),
            lifetime: await leg.rpc.lifetime(), computeUnitLimit: 400_000,
        }) : await classicWire(wallet, instructions, extraSigners);
        let signature;
        try {
            signature = await leg.rpc.send(wire);
        } catch (error) {
            throw new Error(`${error.message}\n${JSON.stringify(error.data)}`, { cause: error });
        }
        if (leg === native && signature !== transactionId(wire)) throw new Error('Unexpected Falcon transaction ID');
        await leg.rpc.confirm(signature, 'confirmed', CONFIRM_TIMEOUT_MS);
        return signature;
    }

    async function account(leg, address, name, length, commitment = 'finalized') {
        const info = await leg.chain.getAccountInfo(address, commitment);
        if (!info) return null;
        if (!info.owner.equals(program) || info.data.length !== length || !info.data.subarray(0, 8).equals(disc('account', name))) {
            throw new Error(`Invalid ${name} account ${address}`);
        }
        return info.data;
    }

    async function readRoute(leg, remote, commitment = 'finalized') {
        const data = await account(leg, leg.route, 'Route', 153, commitment);
        if (!data) throw new Error(`Missing bridge route on ${leg.rpc.url}`);
        if (!key(data.subarray(8, 40)).equals(leg.operator) || data[40] !== Number(leg === native)
            || !key(data.subarray(41, 73)).equals(remote.genesis) || !key(data.subarray(73, 105)).equals(remote.route)
            || !key(data.subarray(105, 137)).equals(mint) || data.readBigUInt64LE(137) !== cap) {
            throw new Error('Bridge routes disagree on genesis, mint or reserve cap');
        }
        return data.readBigUInt64LE(145);
    }

    async function initialize() {
        const signatures = {};
        const userFunds = await spl.chain.getBalance(solanaUser.publicKey);
        if (userFunds < 10_000_000) {
            signatures.solanaUserFunding = await send(spl, solanaOperator, [SystemProgram.transfer({
                fromPubkey: spl.operator, toPubkey: solanaUser.publicKey, lamports: 100_000_000 - userFunds,
            })]);
            await spl.rpc.confirm(signatures.solanaUserFunding, 'finalized', CONFIRM_TIMEOUT_MS);
        }
        if (!await spl.chain.getAccountInfo(mint)) {
            const length = getMintLen([ExtensionType.MetadataPointer]);
            const rent = await spl.chain.getMinimumBalanceForRentExemption(length);
            signatures.mint = await send(spl, solanaOperator, [
                SystemProgram.createAccount({ fromPubkey: spl.operator, newAccountPubkey: mint, space: length, lamports: rent, programId: token }),
                createInitializeMetadataPointerInstruction(mint, null, mint, token),
                createInitializeMint2Instruction(mint, decimals, spl.operator, null, token),
                createAta(spl.operator, mint, solanaUser.publicKey),
                createMintToInstruction(mint, holding, spl.operator, testSupply, [], token),
                createSetAuthorityInstruction(mint, spl.operator, AuthorityType.MintTokens, null, [], token),
            ], [mintKey]);
        }
        for (const [leg, remote, wallet, name] of [[spl, native, solanaOperator, 'solanaRoute'], [native, spl, qtaOperator, 'quantanaRoute']]) {
            if (!await leg.chain.getAccountInfo(leg.route)) {
                const instructions = [ix(program, 'initialize', [signer(leg.operator), rw(leg.route), rw(leg.vault), ro(system)],
                    Buffer.of(Number(leg === native)), remote.genesis.toBuffer(), remote.route.toBuffer(), mint.toBuffer(), u64(cap))];
                if (leg === spl) instructions.push(createAta(spl.operator, mint, spl.route));
                signatures[name] = await send(leg, wallet, instructions);
                await leg.rpc.confirm(signatures[name], 'finalized', CONFIRM_TIMEOUT_MS);
            }
            await readRoute(leg, remote);
        }
        return signatures;
    }

    function lockIx(leg, user, recipient, amount, nonce) {
        if (leg === native) return lockQtaIx(program, native.route, user, recipient, amount, nonce);
        const address = out(leg.route, user, nonce);
        const accounts = [signer(user), rw(spl.route), ro(mint), rw(ata(mint, user)), rw(escrow), rw(address), ro(token), ro(associated), ro(system)];
        return { record: address, instruction: ix(program, 'lock_spl', accounts,
            u64(nonce), recipient.toBuffer(), u64(amount)) };
    }

    async function lock(leg, recipient, amount, nonce = randomBytes(8).readBigUInt64LE(0)) {
        const user = leg === native ? nativeUser : solanaUser.publicKey;
        const { record, instruction } = lockIx(leg, user, recipient, amount, nonce);
        const signature = await send(leg, leg === native ? qtaUser : solanaUser, [instruction]);
        return { record: record.toBase58(), signature, nonce };
    }

    async function sourceRecord(source, record, commitment = 'finalized') {
        const data = await account(source, record, 'Outbound', 120, commitment);
        if (!data) return null;
        const route = key(data.subarray(8, 40));
        const sender = key(data.subarray(40, 72));
        const nonce = data.readBigUInt64LE(72);
        const recipient = key(data.subarray(80, 112));
        const amount = data.readBigUInt64LE(112);
        if (!route.equals(source.route) || !record.equals(out(route, sender, nonce)) || !amount || amount > cap) {
            throw new Error('Source record belongs to a different route or amount');
        }
        return { sender, nonce, recipient, amount };
    }

    async function prepareRelay(source, record) {
        const destination = source === spl ? native : spl;
        const [, , outbound] = await Promise.all([readRoute(source, destination), readRoute(destination, source), sourceRecord(source, record)]);
        if (!outbound) throw new Error('No finalized source record');
        const { recipient, amount } = outbound;
        const id = createHash('sha256').update('quantana:native-bridge:receipt:v1').update(source.genesis.toBuffer())
            .update(program.toBuffer()).update(source.route.toBuffer()).update(record.toBuffer()).digest();
        const receipt = inbound(destination.route, id);
        const instructions = destination === native
            ? [ix(program, 'release_qta', [signer(native.operator), rw(native.route), rw(native.vault), rw(recipient), rw(receipt), ro(system)], id, u64(amount))]
            : [createAta(spl.operator, mint, recipient), ix(program, 'release_spl', [signer(spl.operator), rw(spl.route), ro(mint),
                rw(escrow), rw(ata(mint, recipient)), rw(receipt), ro(token), ro(associated), ro(system)], id, recipient.toBuffer(), u64(amount))];
        return { destination, receipt, instructions, id, amount, recipient };
    }

    async function received({ destination, receipt, id, amount, recipient }, commitment) {
        const prior = await account(destination, receipt, 'Receipt', 80, commitment);
        if (prior) {
            if (!prior.subarray(8, 40).equals(id) || !key(prior.subarray(40, 72)).equals(recipient) || prior.readBigUInt64LE(72) !== amount) {
                throw new Error('Existing receipt does not match the finalized source record');
            }
        }
        return Boolean(prior);
    }

    async function relay(source, record) {
        const prepared = await prepareRelay(source, record);
        const { destination, receipt, instructions } = prepared;
        if (await received(prepared, 'confirmed')) return { receipt: receipt.toBase58(), alreadyRelayed: true };
        const signature = await send(destination, destination === native ? qtaOperator : solanaOperator, instructions);
        return { receipt: receipt.toBase58(), signature };
    }

    const status = async () => ({ ...config, solanaRoute: spl.route.toBase58(), quantanaRoute: native.route.toBase58(),
        escrow: escrow.toBase58(), nativeVault: native.vault.toBase58(), testSolanaWallet: solanaUser.publicKey.toBase58(),
        testQuantanaWallet: nativeUser.toBase58(),
        lockedSplAtoms: await readRoute(spl, native), redeemableSplAtoms: await readRoute(native, spl) });
    return { config, wallets, spl, native, mint, holding, escrow, nativeUser, send, initialize, lock, lockIx, sourceRecord, prepareRelay, received, relay, status };
}

async function run([command, ...args]) {
    if (command === 'init' && args.length === 2) {
        let app;
        try {
            app = await connect(configPath);
            if (app.config.solana !== args[0] || app.config.quantana !== args[1]) throw new Error('Configured RPCs differ');
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            app = await connect(configPath, args);
            await writeFile(configPath, encodeJson(app.config) + '\n', { flag: 'wx', mode: 0o600 });
        }
        return { initialized: await app.initialize(), ...await app.status() };
    }
    const app = await connect();
    if (command === 'status' && !args.length) return app.status();
    if (command === 'relay' && args.length === 2 && ['solana', 'quantana'].includes(args[0])) {
        return app.relay(args[0] === 'solana' ? app.spl : app.native, key(args[1]));
    }
    if (['lock-spl', 'lock-qta'].includes(command) && args.length === 2) {
        return app.lock(command === 'lock-spl' ? app.spl : app.native, key(args[1]), BigInt(args[0]));
    }
    throw new Error('Usage: init SOLANA_RPC QUANTANA_RPC | status | lock-spl SPL_ATOMS RECIPIENT | lock-qta SPL_ATOMS RECIPIENT | relay solana|quantana FINALIZED_RECORD');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        console.log(encodeJson(await run(process.argv.slice(2))));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
