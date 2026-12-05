import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountRole } from '@solana/kit';
import { Connection, PublicKey, SYSVAR_RENT_PUBKEY, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import {
    ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT_2022, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
    createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createCreateNativeMintInstruction,
    createSyncNativeInstruction, getAssociatedTokenAddressSync, getMint,
} from '@solana/spl-token';
import { Rpc, Wallet, signTransaction, transactionId } from './dist/sdk.js';

export const QTA = 1_000_000_000n;
export const CAP = 1_000_000_000n;
const virtualBase = 2n * CAP;
const virtualQuote = 10n * QTA;
const defaultConfig = fileURLToPath(new URL('../../quantana-state/launchpad/config.json', import.meta.url));
const system = SystemProgram.programId;
const quote = NATIVE_MINT_2022;
const token = TOKEN_PROGRAM_ID;
const quoteProgram = TOKEN_2022_PROGRAM_ID;
const associated = ASSOCIATED_TOKEN_PROGRAM_ID;
const key = value => new PublicKey(value);
const r = pubkey => ({ pubkey, isSigner: false, isWritable: false });
const w = pubkey => ({ pubkey, isSigner: false, isWritable: true });
const s = pubkey => ({ pubkey, isSigner: true, isWritable: true });
const u64 = value => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(value));
    return bytes;
};
const discriminator = (domain, name) => createHash('sha256').update(`${domain}:${name}`).digest().subarray(0, 8);
const pda = (program, ...seeds) => PublicKey.findProgramAddressSync(
    seeds.map(seed => seed instanceof PublicKey ? seed.toBuffer() : Buffer.from(seed)), program,
)[0];
const ix = (programId, name, keys, ...args) => new TransactionInstruction({
    programId, keys, data: Buffer.concat([discriminator('global', name), ...args]),
});
const ata = (mint, holder, program = token) => getAssociatedTokenAddressSync(mint, holder, true, program);
const createAta = (payer, mint, holder, program = token) =>
    createAssociatedTokenAccountIdempotentInstruction(payer, ata(mint, holder, program), holder, mint, program);
const toKit = ({ programId, keys, data }) => ({
    programAddress: programId.toBase58(), data,
    accounts: keys.map(({ pubkey, isSigner, isWritable }) => ({
        address: pubkey.toBase58(),
        role: isSigner
            ? (isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER)
            : (isWritable ? AccountRole.WRITABLE : AccountRole.READONLY),
    })),
});

export const loadWallet = async path => Wallet.import(JSON.parse(await readFile(path, 'utf8')));
export const reserveAt = sold => {
    if (sold < 0n || sold > CAP) throw new RangeError('Outside curve range');
    return (virtualQuote * sold + virtualBase - sold - 1n) / (virtualBase - sold);
};

export async function connect(path = process.env.QTA_LAUNCHPAD_CONFIG ?? defaultConfig) {
    const config = JSON.parse(await readFile(path, 'utf8'));
    const { rpc: url } = config;
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(url)) throw new Error('Expected loopback Quantana RPC');
    const rpc = new Rpc(url);
    if (await rpc.request('getGenesisHash') !== config.genesis) throw new Error('Quantana genesis mismatch');
    const chain = new Connection(url, 'confirmed');
    const launchpad = key(config.launchpad);
    const raydium = key(config.raydium);
    const admin = key(config.admin);
    const fee = key(config.fee);
    if (!fee.equals(ata(quote, admin, quoteProgram))) throw new Error('Unexpected Raydium fee account');
    const index = Buffer.alloc(2);
    const ammConfig = pda(raydium, 'amm_config', index);
    const ammAuthority = pda(raydium, 'vault_and_lp_mint_auth_seed');

    const addresses = curve => {
        const mint = pda(launchpad, 'mint', curve);
        const vault = pda(launchpad, 'vault', curve);
        return { curve, mint, vault, inventory: pda(launchpad, 'inventory', curve) };
    };
    const poolAddresses = mint => {
        const pool = pda(launchpad, 'raydium-pool', mint);
        return {
            pool,
            lpMint: pda(raydium, 'pool_lp_mint', pool),
            baseVault: pda(raydium, 'pool_vault', pool, mint),
            quoteVault: pda(raydium, 'pool_vault', pool, quote),
            observation: pda(raydium, 'observation', pool),
        };
    };

    async function send(wallet, instructions) {
        const wire = await signTransaction({
            payer: wallet.address, wallets: [wallet], instructions: instructions.map(toKit),
            lifetime: await rpc.lifetime(), computeUnitLimit: 700_000,
        });
        let signature;
        try {
            signature = await rpc.send(wire);
        } catch (error) {
            throw new Error(`${error.message}\n${JSON.stringify(error.data)}`, { cause: error });
        }
        if (signature !== transactionId(wire)) throw new Error('Unexpected transaction ID');
        await rpc.confirm(signature);
        return signature;
    }

    function launchIx(user, nonce) {
        const curve = pda(launchpad, 'curve', user, u64(nonce));
        const { mint, vault, inventory } = addresses(curve);
        return { curve, mint, instruction: ix(launchpad, 'launch', [
            s(user), w(admin), w(curve), w(mint), w(vault), w(inventory), r(token), r(system),
        ], u64(nonce)) };
    }

    function tradeIxs(user, curve, side, amount, limit) {
        const { mint, vault, inventory } = addresses(curve);
        const trade = ix(launchpad, side, [
            s(user), w(admin), w(curve), r(mint), w(vault), w(inventory), w(ata(mint, user)), r(token), r(system),
        ], u64(amount), u64(limit));
        return side === 'buy' ? [createAta(user, mint, user), trade] : [trade];
    }

    function migrateIxs(user, curve) {
        const { mint, vault, inventory } = addresses(curve);
        const { pool, lpMint, baseVault, quoteVault, observation } = poolAddresses(mint);
        return [createAta(user, quote, vault, quoteProgram), ix(launchpad, 'migrate', [
            s(user), w(admin), w(curve), r(mint), w(vault), w(inventory), r(quote), w(ata(quote, vault, quoteProgram)),
            r(raydium), r(ammConfig), r(ammAuthority), w(pool), w(lpMint), w(ata(lpMint, vault)),
            w(baseVault), w(quoteVault), w(fee), w(observation), r(token), r(quoteProgram), r(associated),
            r(system), r(SYSVAR_RENT_PUBKEY),
        ])];
    }

    function swapIxs(user, mint, side, amount, minimum) {
        const { pool, baseVault, quoteVault, observation } = poolAddresses(mint);
        const baseAta = ata(mint, user);
        const quoteAta = ata(quote, user, quoteProgram);
        const base = [w(baseAta), w(baseVault), r(token), r(mint)];
        const native = [w(quoteAta), w(quoteVault), r(quoteProgram), r(quote)];
        const [input, output] = side === 'buy' ? [native, base] : [base, native];
        const instructions = [createAta(user, mint, user), createAta(user, quote, user, quoteProgram)];
        if (side === 'buy') {
            instructions.push(SystemProgram.transfer({ fromPubkey: user, toPubkey: quoteAta, lamports: amount }));
            instructions.push(createSyncNativeInstruction(quoteAta, quoteProgram));
        }
        instructions.push(ix(raydium, 'swap_base_input', [
            s(user), r(ammAuthority), r(ammConfig), w(pool),
            input[0], output[0], input[1], output[1], input[2], output[2], input[3], output[3], w(observation),
        ], u64(amount), u64(minimum)));
        return instructions;
    }

    function unwrapIx(user) {
        return createCloseAccountInstruction(ata(quote, user, quoteProgram), user, user, [], quoteProgram);
    }

    async function status(curve) {
        const account = await chain.getAccountInfo(curve);
        if (!account?.owner.equals(launchpad) || account.data.length !== 120
            || !account.data.subarray(0, 8).equals(discriminator('account', 'Curve'))) {
            throw new Error('Invalid curve account');
        }
        const mint = key(account.data.subarray(40, 72));
        if (!mint.equals(addresses(curve).mint)) throw new Error('Unexpected curve mint');
        const creator = key(account.data.subarray(8, 40));
        const nonce = account.data.readBigUInt64LE(72);
        if (!curve.equals(launchIx(creator, nonce).curve)) throw new Error('Unexpected curve address');
        const sold = account.data.readBigUInt64LE(80);
        const pool = key(account.data.subarray(88, 120));
        if (!pool.equals(PublicKey.default) && !pool.equals(poolAddresses(mint).pool)) throw new Error('Unexpected pool');
        return {
            curve: curve.toBase58(), creator: creator.toBase58(), mint: mint.toBase58(), nonce: nonce.toString(),
            sold: sold.toString(), raisedAtoms: reserveAt(sold).toString(), pool: pool.equals(PublicKey.default) ? null : pool.toBase58(),
        };
    }

    async function bootstrap(wallet) {
        if (wallet.address !== config.admin) throw new Error('Expected configured Falcon admin');
        if (!await chain.getAccountInfo(quote)) await send(wallet, [createCreateNativeMintInstruction(admin)]);
        const wrapped = await getMint(chain, quote, 'confirmed', quoteProgram);
        if (wrapped.decimals !== 9 || wrapped.mintAuthority !== null) throw new Error('Invalid native mint');
        if (!await chain.getAccountInfo(fee)) await send(wallet, [createAta(admin, quote, admin, quoteProgram)]);
        if (!await chain.getAccountInfo(ammConfig)) {
            const signature = await send(wallet, [ix(raydium, 'create_amm_config', [s(admin), w(ammConfig), r(system)],
                index, u64(3000), u64(0), u64(0), u64(0), u64(0))]);
            await rpc.confirm(signature, 'finalized');
        }
        return { nativeMint: quote.toBase58(), ammConfig: ammConfig.toBase58() };
    }

    return { rpc, chain, config, addresses, poolAddresses, send, launchIx, tradeIxs, migrateIxs, swapIxs, unwrapIx, bootstrap, status };
}

async function run([command, ...args]) {
    if (command === 'new-wallet' && args.length === 1) {
        const wallet = Wallet.generate();
        await writeFile(args[0], JSON.stringify(wallet.export()), { mode: 0o600, flag: 'wx' });
        return { address: wallet.address };
    }
    const arities = { bootstrap: 1, status: 1, launch: 2, buy: 4, sell: 4, migrate: 2, swap: 5, unwrap: 1 };
    if (!Object.hasOwn(arities, command) || args.length !== arities[command]) {
        throw new Error('Usage: new-wallet FILE | bootstrap ADMIN | status CURVE | launch WALLET NONCE | buy/sell WALLET CURVE BASE_ATOMS QUOTE_LIMIT | migrate WALLET CURVE | swap WALLET CURVE buy/sell INPUT_ATOMS MIN_OUTPUT | unwrap WALLET');
    }
    const app = await connect();
    if (command === 'status') return app.status(key(args[0]));
    const wallet = await loadWallet(args[0]);
    if (command === 'bootstrap') return app.bootstrap(wallet);
    const user = key(wallet.address);
    if (command === 'unwrap') return { signature: await app.send(wallet, [app.unwrapIx(user)]) };
    if (command === 'launch') {
        const { curve, instruction } = app.launchIx(user, BigInt(args[1]));
        await app.send(wallet, [instruction]);
        return app.status(curve);
    }
    const curve = key(args[1]);
    if (command === 'migrate') return { signature: await app.send(wallet, app.migrateIxs(user, curve)), ...await app.status(curve) };
    if (command === 'swap') {
        if (!['buy', 'sell'].includes(args[2])) throw new Error('Expected buy or sell');
        const { mint, pool } = await app.status(curve);
        if (!pool) throw new Error('Curve has not graduated');
        return { signature: await app.send(wallet, app.swapIxs(user, key(mint), args[2], BigInt(args[3]), BigInt(args[4]))) };
    }
    return { signature: await app.send(wallet, app.tradeIxs(user, curve, command, BigInt(args[2]), BigInt(args[3]))) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
