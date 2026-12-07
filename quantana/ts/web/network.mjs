const finality = { commitment: 'finalized' };

export function networkSnapshot(rpc, genesis, readSupply) {
    let updated = 0;
    let snapshot;
    let inFlight;

    async function read() {
        const [slot, height, votes, samples, transactionCount, version, health, supplyAtoms] = await Promise.all([
            rpc('getSlot', [finality]), rpc('getBlockHeight', [finality]), rpc('getVoteAccounts', [finality]),
            rpc('getRecentPerformanceSamples', [5]), rpc('getTransactionCount', [finality]), rpc('getVersion'),
            rpc('getHealth').catch(() => null),
            readSupply().catch(() => null),
        ]);
        const slots = await rpc('getBlocks', [Math.max(0, slot - 16), slot, finality]);
        const blocks = await Promise.all(slots.slice(-5).reverse().map(async slot => {
            const block = await rpc('getBlock', [slot, {
                ...finality, transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 1,
            }]).catch(() => null);
            return block && { slot, hash: block.blockhash, time: block.blockTime, transactions: block.signatures.length };
        }));
        return { genesis, slot, height, validators: votes.current.length + votes.delinquent.length,
            activeValidators: votes.current.length, transactionCount, version: version['solana-core'],
            healthy: health === 'ok', supplyAtoms, sampledAt: new Date().toISOString(), blocks: blocks.filter(Boolean),
            samples: [...samples].reverse().map(sample => ({ slot: sample.slot, seconds: sample.samplePeriodSecs,
                transactions: sample.numTransactions, userTransactions: sample.numNonVoteTransactions, slots: sample.numSlots })),
        };
    }

    return async () => {
        if (Date.now() - updated < 8_000) return snapshot;
        inFlight ??= read().then(value => {
            snapshot = value;
            updated = Date.now();
            return value;
        }).finally(() => { inFlight = undefined; });
        return await inFlight;
    };
}
