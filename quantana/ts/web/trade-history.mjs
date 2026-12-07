import { createHash } from 'node:crypto';
import { getBase58Encoder } from '@solana/kit';
import { PublicKey } from '@solana/web3.js';

const LOOKBACK = 16;
const base58 = getBase58Encoder();
const discriminator = name => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
const sideByInstruction = new Map([
    [discriminator('buy').toString('hex'), 'buy'],
    [discriminator('sell').toString('hex'), 'sell'],
    [discriminator('swap_base_input').toString('hex'), 'swap'],
    [discriminator('swap_base_output').toString('hex'), 'swap'],
    [discriminator('dex_swap').toString('hex'), 'swap'],
]);

function tokenDelta(meta, index, mint) {
    if (!meta.preTokenBalances || !meta.postTokenBalances) return null;
    const balance = balances => balances.find(row => row.accountIndex === index && (!mint || row.mint === mint));
    const before = balance(meta.preTokenBalances);
    const after = balance(meta.postTokenBalances);
    if (!before || !after || before.mint !== after.mint) return null;
    return BigInt(after.uiTokenAmount.amount) - BigInt(before.uiTokenAmount.amount);
}

function nativeDelta(meta, index) {
    const before = meta.preBalances[index];
    const after = meta.postBalances[index];
    if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after)) return null;
    return BigInt(after) - BigInt(before);
}

function readTrade(result, signature, market, venues) {
    if (!result?.meta || result.meta.err) return null;
    const { meta, transaction: { message }, slot, blockTime, transactionIndex } = result;
    const accounts = [...message.accountKeys, ...(meta.loadedAddresses?.writable ?? []), ...(meta.loadedAddresses?.readonly ?? [])];
    const matches = [];
    for (const instruction of message.instructions) {
        if (!instruction.data) continue;
        const opcode = Buffer.from(base58.encode(instruction.data).subarray(0, 8)).toString('hex');
        const direction = sideByInstruction.get(opcode);
        if (!direction) continue;
        const venue = venues.find(item => item.isPool === (direction === 'swap') &&
            accounts[instruction.programIdIndex] === item.program && accounts[instruction.accounts[item.accountPosition]] === item.address);
        if (venue) matches.push({ venue, direction, instruction });
    }
    // Reserve deltas price a trade only when no other instruction touches either reserve.
    if (matches.length !== 1) return null;
    const [{ venue, direction, instruction }] = matches;
    const baseIndex = accounts.indexOf(venue.baseVault);
    const quoteIndex = accounts.indexOf(venue.quoteVault);
    if (message.instructions.some(other => other !== instruction &&
        (other.accounts.includes(baseIndex) || other.accounts.includes(quoteIndex)))) return null;
    const tokens = tokenDelta(meta, baseIndex, market.mint);
    const quote = venue.isPool ? tokenDelta(meta, quoteIndex) : nativeDelta(meta, quoteIndex);
    if (!tokens || !quote || (tokens > 0n) === (quote > 0n)) return null;
    const side = tokens < 0n ? 'buy' : 'sell';
    if (!venue.isPool && direction !== side) return null;
    return {
        signature, slot, blockTime, transactionIndex, side,
        trader: accounts[instruction.accounts[0]],
        venue: venue.isPool ? 'Raydium' : 'Bonding curve',
        tokenAtoms: (tokens < 0n ? -tokens : tokens).toString(),
        quoteAtoms: (quote < 0n ? -quote : quote).toString(),
    };
}

export async function recentTrades(app, market) {
    const curve = app.addresses(new PublicKey(market.curve));
    const venues = [{
        program: app.config.launchpad, accountPosition: 2, address: market.curve,
        baseVault: curve.inventory.toBase58(), quoteVault: curve.vault.toBase58(), isPool: false,
    }];
    if (market.pool) {
        const pool = app.poolAddresses(new PublicKey(market.mint));
        venues.push({
            program: app.config.raydium, accountPosition: 3, address: market.pool,
            baseVault: pool.baseVault.toBase58(), quoteVault: pool.quoteVault.toBase58(), isPool: true,
        });
        venues.push({ ...venues.at(-1), program: app.config.launchpad, accountPosition: 2, address: market.curve });
    }
    const commitment = 'confirmed';
    const lists = await Promise.all([...new Set(venues.map(venue => venue.address))].map(address =>
        app.rpc.request('getSignaturesForAddress', [address, { limit: LOOKBACK, commitment }])));
    const signatures = new Set(lists.flat().filter(row => !row.err).map(row => row.signature));
    const rows = await Promise.all([...signatures].map(async signature => {
        const result = await app.rpc.request('getTransaction', [signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment }]);
        return readTrade(result, signature, market, venues);
    }));
    return rows.filter(Boolean).sort((a, b) => b.slot - a.slot || (b.transactionIndex ?? 0) - (a.transactionIndex ?? 0)).slice(0, LOOKBACK);
}
