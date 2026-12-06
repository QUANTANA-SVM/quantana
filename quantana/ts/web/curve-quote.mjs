import { CAP, reserveAt } from '../launchpad-client.mjs';

const buyLimit = cost => (cost * 101n + 99n) / 100n;

export function budgetToFinishCurve(sold, fee, migrationQuote) {
    return buyLimit(reserveAt(CAP, migrationQuote) - reserveAt(sold, migrationQuote)) + fee;
}

export function buyForBudget(sold, budget, fee, migrationQuote) {
    if (budget <= fee) throw new Error('Enter a budget above the 1 QUANTANA launchpad fee.');
    const reserve = reserveAt(sold, migrationQuote);
    let low = 0n;
    let high = CAP - sold;
    while (low < high) {
        const mid = (low + high + 1n) / 2n;
        if (buyLimit(reserveAt(sold + mid, migrationQuote) - reserve) + fee <= budget) low = mid;
        else high = mid - 1n;
    }
    const cost = reserveAt(sold + low, migrationQuote) - reserve;
    if (low === 0n || cost === 0n) throw new Error('This budget is too small to buy tokens.');
    return { amount: low, pay: cost, get: low, limit: buyLimit(cost) };
}
