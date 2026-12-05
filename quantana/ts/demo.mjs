import assert from 'node:assert/strict';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AccountRole } from '@solana/kit';
import {
    Connection, Keypair, PublicKey, SYSVAR_RENT_PUBKEY, SystemProgram, Transaction, TransactionInstruction,
} from '@solana/web3.js';
import {
    ASSOCIATED_TOKEN_PROGRAM_ID, MINT_SIZE, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,
    createAssociatedTokenAccountInstruction, createInitializeMint2Instruction, createMintToInstruction,
    createTransferCheckedInstruction, getAccount, getAssociatedTokenAddressSync, getMint,
} from '@solana/spl-token';
import { Rpc, Wallet, signTransaction, transactionId } from './dist/sdk.js';

const anchorDemo = new PublicKey('EVvJsyQrYhaE7v8pK8xzGfyAkGB93u76pDXaQ6x5yoCc');
const cpSwap = new PublicKey('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C');
const feeAccount = new PublicKey('DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8');
const rpc = new Rpc(process.env.QTA_RPC);
const cluster = new Connection(rpc.url, 'confirmed');
const secondRpc = new Rpc(process.env.QTA_BRIDGE_RPC ?? 'http://127.0.0.1:18999');
const secondCluster = new Connection(secondRpc.url, 'confirmed');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const pubkey = wallet => new PublicKey(wallet.address);
const readOnly = pubkey => ({ pubkey, isSigner: false, isWritable: false });
const writable = pubkey => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey, isWritable = true) => ({ pubkey, isSigner: true, isWritable });
const u64 = value => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(value));
    return bytes;
};
const discriminator = (prefix, name) => createHash('sha256').update(`${prefix}:${name}`).digest().subarray(0, 8);
const pda = (program, ...seeds) => PublicKey.findProgramAddressSync(
    seeds.map(seed => seed instanceof PublicKey ? seed.toBuffer() : Buffer.from(seed)), program,
)[0];
const ix = (programId, name, keys, ...args) => new TransactionInstruction({
    programId, keys, data: Buffer.concat([discriminator('global', name), ...args]),
});
const kitInstruction = ({ programId, keys, data }) => ({
    programAddress: programId.toBase58(),
    accounts: keys.map(({ pubkey, isSigner, isWritable }) => ({
        address: pubkey.toBase58(),
        role: isSigner
            ? (isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER)
            : (isWritable ? AccountRole.WRITABLE : AccountRole.READONLY),
    })),
    data,
});

async function wireFor(rpc, payer, instructions, options = {}) {
    return signTransaction({
        payer: payer.address,
        instructions: instructions.map(kitInstruction),
        lifetime: options.lifetime ?? await rpc.lifetime(),
        wallets: [payer, ...(options.wallets ?? [])],
        computeUnitLimit: options.computeUnitLimit,
    });
}

async function submit(rpc, payer, instructions, options = {}) {
    const wire = await wireFor(rpc, payer, instructions, options);
    let id;
    try {
        id = await rpc.send(wire);
    } catch (error) {
        throw new Error(`RPC submission failed: ${error.message} ${JSON.stringify(error.data)}`, { cause: error });
    }
    assert.equal(id, transactionId(wire));
    await rpc.confirm(id, options.commitment);
    return { id, bytes: wire.length };
}

async function nativeChecks(alice, bob) {
    await rpc.airdrop(alice.address, 6_000_000_000);
    const lifetime = await rpc.lifetime();
    const instructions = [SystemProgram.transfer({
        fromPubkey: pubkey(alice), toPubkey: pubkey(bob), lamports: 1_000_000_000,
    })];
    const valid = await wireFor(rpc, alice, instructions, { lifetime });
    const tampered = Buffer.from(valid);
    tampered[tampered.length - 80] ^= 0x80;
    tampered[tampered.length - 64] ^= 0x01;
    assert.equal((await rpc.simulate(tampered)).err, 'SignatureFailure');
    await assert.rejects(rpc.send(tampered));
    const validId = await rpc.send(valid);
    await rpc.confirm(validId);
    assert.equal(await cluster.getBalance(pubkey(bob)), 1_000_000_000);

    const receipt = await rpc.request('getTransaction', [
        validId, { maxSupportedTransactionVersion: 1, encoding: 'json', commitment: 'confirmed' },
    ]);
    assert.equal(receipt.version, 1);
    assert.equal(receipt.meta.err, null);
    assert.ok(receipt.meta.computeUnitsConsumed > 0);

    const resigned = await wireFor(rpc, alice, instructions, { lifetime });
    assert.notEqual(transactionId(resigned), validId);
    await assert.rejects(rpc.send(resigned), error => error.data?.err === 'AlreadyProcessed');

    // A classical wallet signs this exact legacy message using its own private key.
    // The address in the required signer position is still Alice's Falcon address.
    const attacker = Keypair.generate();
    const key = createPrivateKey({
        key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), attacker.secretKey.subarray(0, 32)]),
        format: 'der',
        type: 'pkcs8',
    });
    const legacy = new Transaction({ feePayer: pubkey(alice), recentBlockhash: (await rpc.lifetime()).blockhash }).add(...instructions);
    legacy.addSignature(pubkey(alice), sign(null, legacy.serializeMessage(), key));
    const classicalAttempt = legacy.serialize({ verifySignatures: false });
    assert.equal((await rpc.simulate(classicalAttempt)).err, 'SignatureFailure');
    await assert.rejects(rpc.send(classicalAttempt));

    const dropped = await Promise.all([rpc.send(tampered, true), rpc.send(classicalAttempt, true)]);
    await delay(1500);
    const { value: statuses } = await rpc.request('getSignatureStatuses', [dropped]);
    assert.deepEqual(statuses, [null, null]);
    assert.equal(await cluster.getBalance(pubkey(bob)), 1_000_000_000);
    console.log(JSON.stringify({ check: 'native-rpc-auth-replay', ...{ id: validId, bytes: valid.length }, units: receipt.meta.computeUnitsConsumed }));
}

async function newMint(owner, tokenProgram) {
    const mintWallet = Wallet.generate();
    const mint = pubkey(mintWallet);
    const lamports = await cluster.getMinimumBalanceForRentExemption(MINT_SIZE);
    const setup = await submit(rpc, owner, [
        SystemProgram.createAccount({ fromPubkey: pubkey(owner), newAccountPubkey: mint, space: MINT_SIZE, lamports, programId: tokenProgram }),
        createInitializeMint2Instruction(mint, 6, pubkey(owner), null, tokenProgram),
    ], { wallets: [mintWallet] });
    const metadata = await getMint(cluster, mint, 'confirmed', tokenProgram);
    assert.equal(metadata.mintAuthority.toBase58(), owner.address);
    const ata = getAssociatedTokenAddressSync(mint, pubkey(owner), true, tokenProgram);
    await submit(rpc, owner, [
        createAssociatedTokenAccountInstruction(pubkey(owner), ata, pubkey(owner), mint, tokenProgram),
        createMintToInstruction(mint, ata, pubkey(owner), 3_000_000_000n, [], tokenProgram),
    ]);
    return { mint, ata, tokenProgram, setup };
}

async function tokenChecks(alice, bob, asset) {
    const { mint, ata, tokenProgram } = asset;
    const recipient = getAssociatedTokenAddressSync(mint, pubkey(bob), true, tokenProgram);
    const result = await submit(rpc, alice, [
        createAssociatedTokenAccountInstruction(pubkey(alice), recipient, pubkey(bob), mint, tokenProgram),
        createTransferCheckedInstruction(ata, mint, recipient, pubkey(alice), 10_000n, 6, [], tokenProgram),
    ]);
    assert.equal((await getAccount(cluster, recipient, 'confirmed', tokenProgram)).amount, 10_000n);
    console.log(JSON.stringify({ check: 'mint-and-transfer', tokenProgram: tokenProgram.toBase58(), mintBytes: asset.setup.bytes, transferBytes: result.bytes }));
}

async function counterCheck(alice) {
    const owner = pubkey(alice);
    const counter = pda(anchorDemo, 'counter', owner);
    const result = await submit(rpc, alice, [
        ix(anchorDemo, 'initialize_counter', [signer(owner), writable(counter), readOnly(SystemProgram.programId)]),
        ix(anchorDemo, 'increment', [signer(owner, false), writable(counter)]),
    ]);
    const account = await cluster.getAccountInfo(counter);
    assert.ok(account.owner.equals(anchorDemo));
    assert.deepEqual(account.data.subarray(8, 40), owner.toBuffer());
    assert.equal(account.data.readBigUInt64LE(40), 1n);
    console.log(JSON.stringify({ check: 'anchor-counter-pda-cpi', ...result }));
}

async function ammCheck(alice, assets) {
    const admin = Wallet.import(JSON.parse(await readFile(process.env.QTA_AMM_WALLET, 'utf8')));
    await rpc.airdrop(admin.address, 2_000_000_000);
    const index = Buffer.alloc(2);
    const config = pda(cpSwap, 'amm_config', index);
    if (!await cluster.getAccountInfo(config)) {
        await submit(rpc, admin, [ix(cpSwap, 'create_amm_config', [
            signer(pubkey(admin)), writable(config), readOnly(SystemProgram.programId),
        ], index, u64(3000), u64(0), u64(0), u64(0), u64(0))]);
    }

    const [a, b] = [...assets].sort((a, b) => Buffer.compare(a.mint.toBuffer(), b.mint.toBuffer()));
    const trader = pubkey(alice);
    const authority = pda(cpSwap, 'vault_and_lp_mint_auth_seed');
    const pool = pda(cpSwap, 'pool', config, a.mint, b.mint);
    const lpMint = pda(cpSwap, 'pool_lp_mint', pool);
    const lp = getAssociatedTokenAddressSync(lpMint, trader, true);
    const vault0 = pda(cpSwap, 'pool_vault', pool, a.mint);
    const vault1 = pda(cpSwap, 'pool_vault', pool, b.mint);
    const observation = pda(cpSwap, 'observation', pool);
    const setup = await submit(rpc, alice, [ix(cpSwap, 'initialize', [
        signer(trader), readOnly(config), readOnly(authority), writable(pool),
        readOnly(a.mint), readOnly(b.mint), writable(lpMint), writable(a.ata), writable(b.ata),
        writable(lp), writable(vault0), writable(vault1), writable(feeAccount), writable(observation),
        readOnly(TOKEN_PROGRAM_ID), readOnly(a.tokenProgram), readOnly(b.tokenProgram),
        readOnly(ASSOCIATED_TOKEN_PROGRAM_ID), readOnly(SystemProgram.programId), readOnly(SYSVAR_RENT_PUBKEY),
    ], u64(1_000_000_000n), u64(1_000_000_000n), u64(0))], { computeUnitLimit: 1_000_000 });
    assert.equal((await getAccount(cluster, vault0, 'confirmed', a.tokenProgram)).amount, 1_000_000_000n);
    assert.equal((await getAccount(cluster, vault1, 'confirmed', b.tokenProgram)).amount, 1_000_000_000n);
    assert.ok((await getAccount(cluster, lp)).amount > 0n);

    await delay(2200);
    const before = (await getAccount(cluster, b.ata, 'confirmed', b.tokenProgram)).amount;
    const swap = await submit(rpc, alice, [ix(cpSwap, 'swap_base_input', [
        signer(trader, false), readOnly(authority), readOnly(config), writable(pool),
        writable(a.ata), writable(b.ata), writable(vault0), writable(vault1),
        readOnly(a.tokenProgram), readOnly(b.tokenProgram), readOnly(a.mint), readOnly(b.mint), writable(observation),
    ], u64(1_000_000n), u64(900_000n))]);
    const received = (await getAccount(cluster, b.ata, 'confirmed', b.tokenProgram)).amount - before;
    assert.ok(received >= 900_000n);
    console.log(JSON.stringify({ check: 'raydium-pool-and-swap', pool: pool.toBase58(), poolBytes: setup.bytes, swapBytes: swap.bytes, received: received.toString() }));
}

async function bridgeCheck(alice, bob, asset) {
    const { mint, ata } = asset;
    const sourceGenesis = new PublicKey(await cluster.getGenesisHash());
    const destinationGenesis = new PublicKey(await secondCluster.getGenesisHash());
    assert.ok(!sourceGenesis.equals(destinationGenesis));
    const operator = Wallet.generate();
    const operatorId = pubkey(operator);
    await secondRpc.airdrop(operator.address, 2_000_000_000);
    const config = pda(anchorDemo, 'bridge', operatorId);
    const wrappedMint = pda(anchorDemo, 'wrapped', config);
    const destination = getAssociatedTokenAddressSync(wrappedMint, pubkey(bob), true);
    await submit(secondRpc, operator, [
        ix(anchorDemo, 'initialize_bridge', [signer(operatorId), writable(config), writable(wrappedMint),
            readOnly(TOKEN_PROGRAM_ID), readOnly(SystemProgram.programId)], sourceGenesis.toBuffer()),
        createAssociatedTokenAccountInstruction(operatorId, destination, pubkey(bob), wrappedMint),
    ]);
    const destinationConfig = await secondCluster.getAccountInfo(config);
    assert.ok(destinationConfig.owner.equals(anchorDemo));
    assert.deepEqual(destinationConfig.data.subarray(40, 72), sourceGenesis.toBuffer());

    const nonce = u64(0);
    const outbound = pda(anchorDemo, 'out', pubkey(alice), nonce);
    const amount = 100_000n;
    const balanceBefore = (await getAccount(cluster, ata)).amount;
    const burn = await submit(rpc, alice, [ix(anchorDemo, 'bridge_out', [
        signer(pubkey(alice)), writable(ata), writable(mint), writable(outbound),
        readOnly(TOKEN_PROGRAM_ID), readOnly(SystemProgram.programId),
    ], nonce, destinationGenesis.toBuffer(), pubkey(bob).toBuffer(), u64(amount))], { commitment: 'finalized' });
    assert.equal((await getAccount(cluster, ata)).amount, balanceBefore - amount);

    // The mock relayer reads and checks a finalized source record before signing.
    const burnRecord = await cluster.getAccountInfo(outbound, 'finalized');
    assert.ok(burnRecord.owner.equals(anchorDemo));
    assert.deepEqual(burnRecord.data, Buffer.concat([
        discriminator('account', 'Outbound'), pubkey(alice).toBuffer(), mint.toBuffer(), nonce,
        destinationGenesis.toBuffer(), pubkey(bob).toBuffer(), u64(amount),
    ]));
    const burnId = createHash('sha256').update(sourceGenesis.toBuffer()).update(outbound.toBuffer()).digest();
    const receipt = pda(anchorDemo, 'in', config, burnId);
    const creditIx = ix(anchorDemo, 'bridge_in', [
        signer(operatorId), readOnly(config), writable(wrappedMint), writable(destination),
        writable(receipt), readOnly(TOKEN_PROGRAM_ID), readOnly(SystemProgram.programId),
    ], burnId, burnRecord.data.subarray(144, 152));
    const mintResult = await submit(secondRpc, operator, [creditIx]);
    assert.equal((await getAccount(secondCluster, destination)).amount, amount);
    const replay = await wireFor(secondRpc, operator, [creditIx], { computeUnitLimit: 500_000 });
    const replaySimulation = await secondRpc.simulate(replay);
    assert.ok(replaySimulation.err);
    assert.ok(replaySimulation.logs?.some(line => /already in use/i.test(line)), JSON.stringify(replaySimulation));
    assert.equal((await getAccount(secondCluster, destination)).amount, amount);
    console.log(JSON.stringify({ check: 'mock-bridge-burn-and-mint', burnBytes: burn.bytes, mintBytes: mintResult.bytes }));
}

const alice = Wallet.generate();
const bob = Wallet.generate();
await nativeChecks(alice, bob);
if (process.argv.includes('--native-only')) process.exit(0);
const assets = [await newMint(alice, TOKEN_PROGRAM_ID), await newMint(alice, TOKEN_2022_PROGRAM_ID)];
for (const asset of assets) await tokenChecks(alice, bob, asset);
await counterCheck(alice);
if (process.env.QTA_AMM_WALLET) await ammCheck(alice, assets);
if (!process.argv.includes('--single-chain')) await bridgeCheck(alice, bob, assets[0]);
