import assert from 'node:assert/strict';
import test from 'node:test';
import { CAP, MIGRATION_QUOTE, QTA, reserveAt } from '../launchpad-client.mjs';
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

test('new curve quotes respect the recorded 100,000 QUANTANA target', () => {
    assert.equal(reserveAt(CAP), 10n * QTA);
    assert.equal(reserveAt(CAP, MIGRATION_QUOTE), 100_000n * QTA);
    const budget = budgetToFinishCurve(0n, QTA, MIGRATION_QUOTE);
    assert.equal(budget, 101_001n * QTA);
    const quote = buyForBudget(0n, budget, QTA, MIGRATION_QUOTE);
    assert.equal(quote.amount, CAP);
    assert.equal(quote.pay, 100_000n * QTA);
});
