import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, NATIVE_MINT_2022, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { loadWallet } from './launchpad.mjs';
import { INCINERATOR } from './launchpad-client.mjs';

const [state, cluster, rpc, launchpad, raydium, deployer] = process.argv.slice(2);
const genesis = (await readFile(join(cluster, 'genesis.hash'), 'utf8')).trim();
const { address: admin } = await loadWallet(join(state, 'admin.json'));
const fee = getAssociatedTokenAddressSync(NATIVE_MINT_2022, new PublicKey(admin), true, TOKEN_2022_PROGRAM_ID).toBase58();
const config = { rpc, genesis, launchpad, raydium, admin, fee, deployer };
if (process.env.QTA_VALIDATOR_REWARDS) {
    const rewards = new PublicKey(process.env.QTA_VALIDATOR_REWARDS);
    if (rewards.equals(PublicKey.default) || rewards.toBase58() === INCINERATOR || PublicKey.isOnCurve(rewards.toBytes())) {
        throw new Error('Use a dedicated off-curve Falcon wallet for validator funding');
    }
    config.validatorRewards = rewards.toBase58();
}
const path = join(state, 'config.json');
try {
    await writeFile(path, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
} catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = JSON.parse(await readFile(path, 'utf8'));
    if (existing.validatorRewards !== config.validatorRewards || Object.entries(config).some(([field, value]) => value !== existing[field])) {
        throw new Error('Launchpad config differs from this cluster or these keys. Choose a separate QTA_LAUNCHPAD_DIR.');
    }
}
