import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha2.js';
import { AccountRole } from '@solana/kit';
import { Connection, PublicKey, SYSVAR_RENT_PUBKEY, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import {
    ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT_2022, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
    createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createCreateNativeMintInstruction,
    createSyncNativeInstruction, getAssociatedTokenAddressSync, getMint,
} from '@solana/spl-token';
import { Rpc, signTransaction, transactionId } from './dist/sdk.js';

export const QTA = 1_000_000_000n;
export const CAP = 1_000_000_000n;
export const MIGRATION_RENT_BUDGET = 100_000_000n;
export const LEGACY_MIGRATION_QUOTE = 10n * QTA;
export const MIGRATION_QUOTE = 100_000n * QTA;
const legacyCurveSize = 120;
const curveSize = legacyCurveSize + 8;
const virtualBase = 2n * CAP;
const system = SystemProgram.programId;
const quote = NATIVE_MINT_2022;
const token = TOKEN_PROGRAM_ID;
const quoteProgram = TOKEN_2022_PROGRAM_ID;
const associated = ASSOCIATED_TOKEN_PROGRAM_ID;
export const INCINERATOR = '1nc1nerator11111111111111111111111111111111';
const key = value => new PublicKey(value);
const r = pubkey => ({ pubkey, isSigner: false, isWritable: false });
const w = pubkey => ({ pubkey, isSigner: false, isWritable: true });
const s = pubkey => ({ pubkey, isSigner: true, isWritable: true });
const u64 = value => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(value));
    return bytes;
};
const discriminator = (domain, name) => Buffer.from(sha256(Buffer.from(`${domain}:${name}`)).subarray(0, 8));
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

export const reserveAt = (sold, migrationQuote = LEGACY_MIGRATION_QUOTE) => {
    if (sold < 0n || sold > CAP) throw new RangeError('Outside curve range');
    return (migrationQuote * sold + virtualBase - sold - 1n) / (virtualBase - sold);
};

export async function connectLaunchpad(config, url = config.rpc) {
    const rpc = new Rpc(url);
    if (await rpc.request('getGenesisHash') !== config.genesis) throw new Error('Quantana genesis mismatch');
    const chain = new Connection(url, 'confirmed');
    const launchpad = key(config.launchpad);
    const raydium = key(config.raydium);
    const admin = key(config.admin);
    const fee = key(config.fee);
    const feeRecipients = config.validatorRewards ? [key(INCINERATOR), key(config.validatorRewards)] : [];
    const feeDestinations = () => feeRecipients.map(w);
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

    async function prepare(wallet, instructions) {
        const lifetime = await rpc.lifetime();
        const wire = await signTransaction({
            payer: wallet.address, wallets: [wallet], instructions: instructions.map(toKit),
            lifetime, computeUnitLimit: 700_000,
        });
        return { wire, signature: transactionId(wire), lastValidBlockHeight: lifetime.lastValidBlockHeight };
    }

    async function submit(prepared, retry = false) {
        const { wire, signature: expected, lastValidBlockHeight } = prepared;
        if (transactionId(wire) !== expected) throw Object.assign(new Error('The saved transaction does not match its signature.'), { mayResign: true });
        if (retry) {
            const { value: [status] } = await rpc.request('getSignatureStatuses', [[expected], { searchTransactionHistory: true }]);
            if (status?.err) throw Object.assign(new Error('The previous transaction failed. Review it and sign again.'), { mayResign: true });
            if (['confirmed', 'finalized'].includes(status?.confirmationStatus)) return expected;
            if (!status && await rpc.request('getBlockHeight', [{ commitment: 'finalized' }]) > lastValidBlockHeight) {
                throw Object.assign(new Error('The transaction expired. Review it and sign again.'), { mayResign: true });
            }
        }
        let signature;
        try {
            signature = await rpc.send(wire);
        } catch (error) {
            throw Object.assign(new Error(`${error.message}\n${JSON.stringify(error.data)}`, { cause: error }), {
                mayResign: !retry && error.code === -32002,
            });
        }
        if (signature !== expected) throw new Error('Unexpected transaction ID');
        await rpc.confirm(signature);
        return signature;
    }

    async function send(wallet, instructions) {
        return submit(await prepare(wallet, instructions));
    }

    function launchIx(user, nonce) {
        const curve = pda(launchpad, 'curve', user, u64(nonce));
        const { mint, vault, inventory } = addresses(curve);
        return { curve, mint, instruction: ix(launchpad, 'launch', [
            s(user), w(admin), w(curve), w(mint), w(vault), w(inventory), r(token), r(system), ...feeDestinations(),
        ], u64(nonce)) };
    }

    function tradeIxs(user, curve, side, amount, limit) {
        const { mint, vault, inventory } = addresses(curve);
        const trade = ix(launchpad, side, [
            s(user), w(admin), w(curve), r(mint), w(vault), w(inventory), w(ata(mint, user)), r(token), r(system), ...feeDestinations(),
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
            r(system), r(SYSVAR_RENT_PUBKEY), ...feeDestinations(),
        ])];
    }

    function swapIxs(user, mint, side, amount, minimum, curve) {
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
        const accounts = [
            r(ammAuthority), r(ammConfig), w(pool),
            input[0], output[0], input[1], output[1], input[2], output[2], input[3], output[3], w(observation),
        ];
        if (feeRecipients.length) {
            if (!curve) throw new Error('Provide the graduated curve for a DEX fee-split swap');
            instructions.push(ix(launchpad, 'dex_swap', [
                s(user), w(admin), r(curve), r(raydium), r(system), ...accounts, ...feeDestinations(),
            ], u64(amount), u64(minimum)));
        } else {
            instructions.push(ix(raydium, 'swap_base_input', [s(user), ...accounts], u64(amount), u64(minimum)));
        }
        return instructions;
    }

    function unwrapIx(user) {
        return createCloseAccountInstruction(ata(quote, user, quoteProgram), user, user, [], quoteProgram);
    }

    function readCurve(curve, account) {
        if (!account?.owner.equals(launchpad) || ![legacyCurveSize, curveSize].includes(account.data.length)
            || !account.data.subarray(0, 8).equals(discriminator('account', 'Curve'))) {
            throw new Error('Invalid curve account');
        }
        const mint = key(account.data.subarray(40, 72));
        if (!mint.equals(addresses(curve).mint)) throw new Error('Unexpected curve mint');
        const creator = key(account.data.subarray(8, 40));
        const nonce = account.data.readBigUInt64LE(72);
        if (!curve.equals(launchIx(creator, nonce).curve)) throw new Error('Unexpected curve address');
        const sold = account.data.readBigUInt64LE(80);
        const migrationQuote = account.data.length === legacyCurveSize
            ? LEGACY_MIGRATION_QUOTE : account.data.readBigUInt64LE(legacyCurveSize);
        if (migrationQuote === 0n) throw new Error('Invalid curve pricing terms');
        const pool = key(account.data.subarray(88, 120));
        if (!pool.equals(PublicKey.default) && !pool.equals(poolAddresses(mint).pool)) throw new Error('Unexpected pool');
        return {
            curve: curve.toBase58(), creator: creator.toBase58(), mint: mint.toBase58(), nonce: nonce.toString(),
            sold: sold.toString(), raisedAtoms: reserveAt(sold, migrationQuote).toString(),
            migrationTargetAtoms: migrationQuote.toString(), pool: pool.equals(PublicKey.default) ? null : pool.toBase58(),
        };
    }

    async function status(curve) {
        return readCurve(curve, await chain.getAccountInfo(curve));
    }

    async function markets() {
        const discriminatorBytes = discriminator('account', 'Curve').toString('base64');
        const accounts = await chain.getProgramAccounts(launchpad, {
            filters: [{ memcmp: { offset: 0, bytes: discriminatorBytes, encoding: 'base64' } }],
        });
        return accounts
            .filter(({ account }) => [legacyCurveSize, curveSize].includes(account.data.length))
            .map(({ pubkey, account }) => readCurve(pubkey, account));
    }

    async function walletBalances(user, mint) {
        const accounts = [user, ata(quote, user, quoteProgram)];
        if (mint) accounts.push(ata(mint, user));
        const [native, wrapped, holding] = await chain.getMultipleAccountsInfo(accounts, 'confirmed');
        return {
            native: BigInt(native?.lamports ?? 0),
            wrapped: wrapped ? readTokenAmount(wrapped, quote, user, quoteProgram) : 0n,
            tokens: holding ? readTokenAmount(holding, mint, user, token) : 0n,
        };
    }

    function readTokenAmount(account, mint, owner, program) {
        if (!account?.owner.equals(program) || account.data.length < 165 ||
            !key(account.data.subarray(0, 32)).equals(mint) || !key(account.data.subarray(32, 64)).equals(owner)) {
            throw new Error('Unexpected token account');
        }
        return account.data.readBigUInt64LE(64);
    }

    async function poolBalances(mint) {
        const { baseVault, quoteVault, pool } = poolAddresses(mint);
        const [base, native, config, state] = await chain.getMultipleAccountsInfo(
            [baseVault, quoteVault, ammConfig, pool], 'confirmed',
        );
        if (!config?.owner.equals(raydium) || config.data.length !== 236 ||
            !config.data.subarray(0, 8).equals(discriminator('account', 'AmmConfig')) ||
            !state?.owner.equals(raydium) || state.data.length !== 637 ||
            !state.data.subarray(0, 8).equals(discriminator('account', 'PoolState'))) {
            throw new Error('Invalid pool configuration');
        }
        const fees = side => [341, 357, 397].reduce((sum, offset) => sum + state.data.readBigUInt64LE(offset + 8 * side), 0n);
        const baseIsFirst = Buffer.compare(mint.toBuffer(), quote.toBuffer()) < 0;
        return {
            base: readTokenAmount(base, mint, ammAuthority, token) - fees(baseIsFirst ? 0 : 1),
            quote: readTokenAmount(native, quote, ammAuthority, quoteProgram) - fees(baseIsFirst ? 1 : 0),
            tradeFeeRate: config.data.readBigUInt64LE(12),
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

    return { rpc, chain, config, addresses, poolAddresses, markets, walletBalances, poolBalances, prepare, submit, send, launchIx, tradeIxs, migrateIxs, swapIxs, unwrapIx, bootstrap, status };
}
