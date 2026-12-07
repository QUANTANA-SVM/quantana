import { Connection, PublicKey } from '@solana/web3.js';
import {
    NATIVE_MINT, NATIVE_MINT_2022, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID,
    createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync,
} from '@solana/spl-token';

const programs = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
const maxAmount = 0xffff_ffff_ffff_ffffn;

export async function readAssets(chain, address) {
    const owner = new PublicKey(address);
    const results = await Promise.all(programs.map(program => chain.getParsedTokenAccountsByOwner(owner, { programId: program }, 'confirmed')));
    const assets = new Map();
    for (const [index, result] of results.entries()) {
        const program = programs[index];
        for (const { pubkey, account } of result.value) {
            const parsed = account.data.parsed;
            const info = parsed?.info;
            if (!account.owner.equals(program) || parsed?.type !== 'account' || info?.owner !== address) continue;
            const { amount, decimals } = info.tokenAmount;
            if (!/^\d{1,20}$/.test(amount) || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) continue;
            const atoms = BigInt(amount);
            if (atoms === 0n || atoms > maxAmount) continue;
            const mint = new PublicKey(info.mint).toBase58();
            const asset = assets.get(mint) ?? { mint, program, decimals, amount: 0n, spendable: 0n, accounts: [],
                wrapped: mint === NATIVE_MINT_2022.toBase58() || mint === NATIVE_MINT.toBase58() };
            if (asset.decimals !== decimals || !asset.program.equals(program)) continue;
            asset.amount += atoms;
            if (info.state === 'initialized') {
                asset.accounts.push({ pubkey, amount: atoms });
                asset.spendable += atoms;
            }
            assets.set(mint, asset);
        }
    }
    return [...assets.values()];
}

export const walletReader = origin => new Connection(new URL('/explorer-rpc', origin).href, 'confirmed');
export const readWalletActivity = (chain, address) => chain.getSignaturesForAddress(new PublicKey(address), { limit: 12 }, 'confirmed');

export function tokenTransfer(asset, owner, recipient, amount) {
    const { program, decimals, accounts, spendable } = asset;
    if (amount > spendable || amount > maxAmount) throw new Error('The amount exceeds your spendable token balance.');
    const mint = new PublicKey(asset.mint);
    const destination = getAssociatedTokenAddressSync(mint, recipient, true, program);
    const instructions = [createAssociatedTokenAccountIdempotentInstruction(owner, destination, recipient, mint, program)];
    let remaining = amount;
    const sources = [...accounts].sort((a, b) => a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0);
    for (const source of sources) {
        const take = source.amount >= remaining ? remaining : source.amount;
        instructions.push(createTransferCheckedInstruction(source.pubkey, mint, destination, owner, take, decimals, [], program));
        remaining -= take;
        if (remaining === 0n) break;
    }
    if (remaining) throw new Error('The token balance changed. Refresh your wallet and check the amount.');
    return instructions;
}

export const isToken2022 = asset => asset.program.equals(TOKEN_2022_PROGRAM_ID);
