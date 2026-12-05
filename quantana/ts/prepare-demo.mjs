import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AccountLayout, NATIVE_MINT, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';
import { Wallet } from './dist/sdk.js';

const assets = process.argv[2];
if (!assets) throw new Error('Expected the output directory');
await mkdir(assets, { recursive: true });
const walletPath = join(assets, 'amm-admin.json');
let admin;
try {
    admin = Wallet.import(JSON.parse(await readFile(walletPath, 'utf8')));
} catch (error) {
    if (error.code !== 'ENOENT') throw error;
    admin = Wallet.generate();
    await writeFile(walletPath, JSON.stringify(admin.export()), { flag: 'wx', mode: 0o600 });
}

const address = new PublicKey('DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8');
const rent = 2_039_280;
const data = Buffer.alloc(AccountLayout.span);
AccountLayout.encode({
    mint: NATIVE_MINT, owner: address, amount: 0n,
    delegateOption: 0, delegate: PublicKey.default, state: 1,
    isNativeOption: 1, isNative: BigInt(rent), delegatedAmount: 0n,
    closeAuthorityOption: 0, closeAuthority: PublicKey.default,
}, data);
await writeFile(join(assets, 'amm-fee-account.json'), JSON.stringify({
    pubkey: address.toBase58(),
    account: {
        lamports: rent,
        owner: TOKEN_PROGRAM_ID.toBase58(),
        data: [data.toString('base64'), 'base64'],
        executable: false,
        rentEpoch: 0,
    },
}));
console.log(admin.address);
