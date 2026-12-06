const readMethods = new Set([
    'getAccountInfo', 'getBalance', 'getBlock', 'getBlockHeight', 'getBlocks', 'getBlockTime', 'getEpochInfo',
    'getEpochSchedule', 'getFirstAvailableBlock', 'getGenesisHash', 'getHealth', 'getInflationReward', 'getLatestBlockhash',
    'getMultipleAccounts', 'getRecentPerformanceSamples', 'getSignaturesForAddress', 'getSignatureStatuses',
    'getSlot', 'getSlotLeaders', 'getSupply', 'getTokenAccountBalance', 'getTokenAccountsByOwner', 'getTokenSupply',
    'getTransaction', 'getTransactionCount', 'getVersion', 'getVoteAccounts', 'minimumLedgerSlot',
]);
const integer = (value, limit) => Number.isSafeInteger(value) && value >= 0 && value <= limit;

export function explorerCommand(command) {
    if (!readMethods.has(command.method)) return { code: -32601, message: 'RPC method unavailable' };
    const params = command.params ?? [];
    if (!Array.isArray(params) || params.length > 3) return { code: -32602, message: 'Invalid RPC parameters' };
    const [first, second] = params;
    const manyAddresses = ['getMultipleAccounts', 'getSignatureStatuses', 'getInflationReward'].includes(command.method);
    if ((manyAddresses && (!Array.isArray(first) || first.length > 100)) ||
        (command.method === 'getBlocks' && (!integer(first, Number.MAX_SAFE_INTEGER) ||
            !integer(second, Number.MAX_SAFE_INTEGER) || second < first || second - first > 1_000)) ||
        (command.method === 'getSlotLeaders' && !integer(second, 1_000)) ||
        (command.method === 'getRecentPerformanceSamples' && first !== undefined && !integer(first, 720)) ||
        (command.method === 'getSignaturesForAddress' && !integer(second?.limit ?? 1_000, 1_000))) {
        return { code: -32602, message: 'RPC request exceeds the explorer limits' };
    }
    return null;
}
