import assert from 'node:assert/strict';
import test from 'node:test';
import { CAP, QTA, reserveAt } from '../launchpad-client.mjs';
import { budgetToFinishCurve, buyForBudget } from '../web/curve-quote.mjs';

test('bonding curve buy includes fee and the full slippage allowance in the budget', () => {
    const sold = CAP / 2n;
    const budget = 2n * QTA;
    const quote = buyForBudget(sold, budget, QTA);
    const nextCost = reserveAt(sold + quote.amount + 1n) - reserveAt(sold);
    assert.ok(quote.limit + QTA <= budget);
    assert.ok((nextCost * 101n + 99n) / 100n + QTA > budget);
    assert.equal(quote.get, quote.amount);
    assert.throws(() => buyForBudget(sold, QTA, QTA), /launchpad fee/);
});

test('remaining budget buys exactly the remaining inventory', () => {
    const sold = CAP - 125_000n;
    const budget = budgetToFinishCurve(sold, QTA);
    const quote = buyForBudget(sold, budget, QTA);
    assert.equal(quote.amount, CAP - sold);
    assert.equal(quote.limit + QTA, budget);
});
