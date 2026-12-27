/**
 * Balance transaction types that make up "charges minus refunds".
 *
 * Stripe records card payments as `charge`/`refund` and most other payment
 * methods (bank debits, iDEAL, Bancontact, ...) as `payment`/`payment_refund`.
 * The failure and reversal types undo an earlier entry, so they belong in the
 * same sum. Fees, payouts, disputes and adjustments are not revenue here.
 */
const REVENUE_TYPES: ReadonlySet<string> = new Set([
  "charge",
  "refund",
  "refund_failure",
  "payment",
  "payment_refund",
  "payment_failure_refund",
  "payment_reversal",
]);

/** Seconds of already-counted history to re-read on each poll. */
const OVERLAP_SECONDS = 300;

export interface BalanceTransaction {
  id: string;
  type: string;
  amount: number;
  created: number;
  currency: string;
}

export type ListTransactions = (params: {
  limit: number;
  created?: { gte: number };
}) => AsyncIterable<BalanceTransaction>;

/**
 * Keeps a running total of Stripe revenue, in cents.
 *
 * The first successful sync reads the whole history. Later syncs read from
 * shortly before the newest transaction seen and skip ids already counted, so
 * transactions sharing a second with the newest one are not missed. Nothing is
 * committed until every page has been read, so a failed sync can be retried.
 */
export class RevenueTracker {
  private cents = 0;
  private newest = 0;
  private recent = new Map<string, number>(); // id -> created
  private currencySeen = new Set<string>();
  private inFlight: Promise<void> | null = null;

  constructor(private readonly list: ListTransactions) {}

  get totalCents(): number {
    return this.cents;
  }

  /** Settlement currencies found so far. More than one makes the total meaningless. */
  get currencies(): string[] {
    return [...this.currencySeen].sort();
  }

  /** Reads new transactions. A call made during a running sync joins it. */
  sync(): Promise<void> {
    this.inFlight ??= this.read().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async read(): Promise<void> {
    let added = 0;
    let newest = this.newest;
    const seen = new Map(this.recent);
    const currencies = new Set(this.currencySeen);

    const params =
      this.newest > 0
        ? { limit: 100, created: { gte: this.newest - OVERLAP_SECONDS } }
        : { limit: 100 };

    for await (const txn of this.list(params)) {
      if (txn.created > newest) newest = txn.created;
      if (!REVENUE_TYPES.has(txn.type) || seen.has(txn.id)) continue;
      seen.set(txn.id, txn.created);
      currencies.add(txn.currency);
      added += txn.amount;
    }

    for (const [id, created] of seen) {
      if (created < newest - OVERLAP_SECONDS) seen.delete(id);
    }

    this.cents += added;
    this.newest = newest;
    this.recent = seen;
    this.currencySeen = currencies;
  }
}
