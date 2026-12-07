import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PublicKey } from '@solana/web3.js';
import { Wallet } from './dist/sdk.js';
import { connectLaunchpad } from './launchpad-client.mjs';
export { QTA, CAP, reserveAt } from './launchpad-client.mjs';

const defaultConfig = fileURLToPath(new URL('../../quantana-state/launchpad/config.json', import.meta.url));
const key = value => new PublicKey(value);
export const loadWallet = async path => Wallet.import(JSON.parse(await readFile(path, 'utf8')));

export async function connect(path = process.env.QTA_LAUNCHPAD_CONFIG ?? defaultConfig) {
    const config = JSON.parse(await readFile(path, 'utf8'));
    if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(config.rpc)) throw new Error('Expected loopback Quantana RPC');
    return connectLaunchpad(config);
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
        return { signature: await app.send(wallet, app.swapIxs(user, key(mint), args[2], BigInt(args[3]), BigInt(args[4]), curve)) };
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
