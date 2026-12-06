import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Connection, Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import {
    AuthorityType, TOKEN_2022_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction,
    createInitializeMint2Instruction, createMintToInstruction, createSetAuthorityInstruction,
    getAssociatedTokenAddressSync, getMintLen,
} from '@solana/spl-token';
import { Rpc } from './dist/sdk.js';
import { BRIDGE_CAP, BRIDGE_DECIMALS } from './bridge-instructions.mjs';

const [state, solana, quantana] = process.argv.slice(2);
if (!state || ![solana, quantana].every(url => /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(url ?? ''))) {
    throw new Error('Provide the custody state directory and both loopback RPC URLs');
}
const classic = async name => Keypair.fromSecretKey(Uint8Array.from(
    JSON.parse(await readFile(join(state, `${name}-keypair.json`), 'utf8')),
));
const [operator, demo, mintKey] = await Promise.all(['solana-operator', 'solana-user', 'mint'].map(classic));
const mint = mintKey.publicKey;
const source = new Rpc(solana);
const destination = new Rpc(quantana);
const [solanaGenesis, quantanaGenesis] = await Promise.all([
    source.request('getGenesisHash'), destination.request('getGenesisHash'),
]);
if (solanaGenesis === quantanaGenesis) throw new Error('Distinct test chains required');
const chain = new Connection(solana, 'confirmed');
const token = TOKEN_2022_PROGRAM_ID;
const holding = getAssociatedTokenAddressSync(mint, demo.publicKey, false, token);
const vault = getAssociatedTokenAddressSync(mint, operator.publicKey, false, token);

if (!await chain.getAccountInfo(mint, 'finalized')) {
    const space = getMintLen([]);
    const rent = await chain.getMinimumBalanceForRentExemption(space);
    const lifetime = await source.lifetime();
    const tx = new Transaction({ feePayer: operator.publicKey, recentBlockhash: lifetime.blockhash }).add(
        SystemProgram.createAccount({ fromPubkey: operator.publicKey, newAccountPubkey: mint, space, lamports: rent, programId: token }),
        createInitializeMint2Instruction(mint, BRIDGE_DECIMALS, operator.publicKey, null, token),
        createAssociatedTokenAccountIdempotentInstruction(operator.publicKey, holding, demo.publicKey, mint, token),
        createAssociatedTokenAccountIdempotentInstruction(operator.publicKey, vault, operator.publicKey, mint, token),
        createMintToInstruction(mint, holding, operator.publicKey, 8n * BRIDGE_CAP, [], token),
        createSetAuthorityInstruction(mint, operator.publicKey, AuthorityType.MintTokens, null, [], token),
        SystemProgram.transfer({ fromPubkey: operator.publicKey, toPubkey: demo.publicKey, lamports: 100_000_000 }),
    );
    tx.sign(operator, mintKey);
    const wire = tx.serialize();
    const result = await source.simulate(wire);
    if (result.err) throw new Error(`Test mint initialization failed: ${JSON.stringify(result)}`);
    const signature = await source.send(wire);
    await source.confirm(signature, 'finalized', 120_000);
    console.log(`Test mint creation finalized ${signature}`);
}
const config = { mint: mint.toBase58(), solana, quantana, solanaGenesis, quantanaGenesis };
const path = join(state, 'config.json');
try {
    await writeFile(path, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
} catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const previous = JSON.parse(await readFile(path, 'utf8'));
    if (Object.entries(config).some(([field, value]) => previous[field] !== value)) throw new Error('Custody config belongs to another route');
}
console.log(JSON.stringify(config));
