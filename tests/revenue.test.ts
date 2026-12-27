import { expect, test } from "bun:test";
import { RevenueTracker, type BalanceTransaction, type ListTransactions } from "../revenue";

function txn(id: string, amount: number, created: number, type = "charge", currency = "usd"): BalanceTransaction {
  return { id, amount, created, type, currency };
}

/** Stands in for `stripe.balanceTransactions.list`: newest first, with optional failure. */
function fakeStripe(history: BalanceTransaction[]) {
  const state = { history, failAfter: Infinity, calls: [] as Parameters<ListTransactions>[0][] };
  const list: ListTransactions = async function* (params) {
    state.calls.push(params);
    const from = params.created?.gte ?? 0;
    const page = state.history.filter((t) => t.created >= from).sort((a, b) => b.created - a.created);
    let sent = 0;
    for (const t of page) {
      if (sent++ >= state.failAfter) throw new Error("connection lost");
      yield t;
    }
  };
  return { state, tracker: new RevenueTracker(list) };
}

test("adds charges and subtracts refunds", async () => {
  const { tracker } = fakeStripe([txn("a", 1000, 10), txn("b", -300, 20, "refund")]);
  await tracker.sync();
  expect(tracker.totalCents).toBe(700);
});

test("counts non-card payments, their refunds and reversed entries", async () => {
  const { tracker } = fakeStripe([
    txn("a", 1000, 10, "payment"),
    txn("b", -200, 11, "payment_refund"),
    txn("c", 500, 12, "payment"),
    txn("d", -500, 13, "payment_failure_refund"),
    txn("e", -100, 14, "refund"),
    txn("f", 100, 15, "refund_failure"),
  ]);
  await tracker.sync();
  expect(tracker.totalCents).toBe(800);
});

test("ignores payouts, fees, disputes and adjustments", async () => {
  const { tracker } = fakeStripe([
    txn("a", 1000, 10),
    txn("b", -900, 11, "payout"),
    txn("c", -30, 12, "stripe_fee"),
    txn("d", -1000, 13, "adjustment"),
  ]);
  await tracker.sync();
  expect(tracker.totalCents).toBe(1000);
});

test("a sync that fails part-way changes nothing and can be retried", async () => {
  const { state, tracker } = fakeStripe([txn("a", 1000, 1000)]);
  await tracker.sync();

  state.history.push(txn("b", 200, 2000), txn("c", 300, 2001));
  state.failAfter = 1;
  await expect(tracker.sync()).rejects.toThrow("connection lost");
  await expect(tracker.sync()).rejects.toThrow("connection lost");
  expect(tracker.totalCents).toBe(1000);

  state.failAfter = Infinity;
  await tracker.sync();
  expect(tracker.totalCents).toBe(1500);
});

test("a failed first sync does not count history twice", async () => {
  const { state, tracker } = fakeStripe([txn("a", 1000, 10), txn("b", 500, 20)]);
  state.failAfter = 1;
  await expect(tracker.sync()).rejects.toThrow();
  state.failAfter = Infinity;
  await tracker.sync();
  expect(tracker.totalCents).toBe(1500);
});

test("counts a transaction created in the same second as the newest one seen", async () => {
  const { state, tracker } = fakeStripe([txn("a", 1000, 1000)]);
  await tracker.sync();
  state.history.push(txn("b", 500, 1000));
  await tracker.sync();
  expect(tracker.totalCents).toBe(1500);
  await tracker.sync();
  expect(tracker.totalCents).toBe(1500);
});

test("later syncs read only recent transactions", async () => {
  const { state, tracker } = fakeStripe([txn("a", 1000, 1000), txn("b", 1000, 100_000)]);
  await tracker.sync();
  await tracker.sync();
  expect(state.calls).toHaveLength(2);
  expect(state.calls[0]!.created).toBeUndefined();
  expect(state.calls[1]!.created!.gte).toBeGreaterThan(1000);
  expect(tracker.totalCents).toBe(2000);
});

test("overlapping calls share one read", async () => {
  const { state, tracker } = fakeStripe([txn("a", 1000, 10)]);
  await Promise.all([tracker.sync(), tracker.sync()]);
  expect(state.calls).toHaveLength(1);
  expect(tracker.totalCents).toBe(1000);
});

test("reports every settlement currency it has seen", async () => {
  const { tracker } = fakeStripe([txn("a", 1000, 10), txn("b", 1000, 11, "charge", "eur")]);
  await tracker.sync();
  expect(tracker.currencies).toEqual(["eur", "usd"]);
});
