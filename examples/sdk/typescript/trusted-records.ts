/**
 * Trusted synthetic customer/order records (Phase D.1, Task 3).
 *
 * This is the demo stand-in for a server-side order database lookup made
 * by trusted components. Records here are NEVER derived from customer
 * messages or model output: the agent verifies the customer's claims
 * (customer identity, order id, amount) against this store before any
 * Bastion authorize call, and the isolated executor rechecks the exact
 * presented parameters against the same records before redeeming.
 *
 * In a real deployment these rows come from the support system's order
 * store, read by trusted server-side code only. The agent process in
 * this demo reads the same synthetic fixture because there is one demo
 * host; the executor recheck does not trust agent-supplied eligibility.
 */
export type TrustedOrderRecord = Readonly<{
  customerId: string;
  orderId: string;
  purchaseAmountCents: number;
  alreadyRefundedCents: number;
  order_eligible: boolean;
  currency: 'USD';
}>;

export class TrustedRecordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

const record = (
  customerId: string,
  orderId: string,
  purchaseAmountCents: number,
  alreadyRefundedCents: number,
  order_eligible: boolean,
): TrustedOrderRecord =>
  Object.freeze({
    customerId,
    orderId,
    purchaseAmountCents,
    alreadyRefundedCents,
    order_eligible,
    currency: 'USD' as const,
  });

export const TRUSTED_ORDERS: Readonly<Record<string, TrustedOrderRecord>> = Object.freeze({
  'order-1001': record('cust-alice', 'order-1001', 4500, 0, true),
  'order-1002': record('cust-alice', 'order-1002', 25000, 0, true),
  'order-1003': record('cust-alice', 'order-1003', 75000, 0, true),
  'order-2002': record('cust-bob', 'order-2002', 6000, 0, false),
  // Remaining refundable is $30 for D.1 scenario 6 (requesting $45 fails).
  'order-3001': record('cust-alice', 'order-3001', 8000, 5000, true),
  // Owned by cust-alice for D.1 scenario 7 (cust-bob claiming it fails).
  'order-3002': record('cust-alice', 'order-3002', 4500, 0, true),
});

export function getTrustedOrder(orderId: string): TrustedOrderRecord {
  // hasOwn, not a plain index: inherited members such as "constructor" or
  // "toString" must fail closed as unknown orders, never resolve.
  if (!Object.hasOwn(TRUSTED_ORDERS, orderId)) {
    throw new TrustedRecordError(`Unknown orderId "${orderId}" in trusted records; failing closed`);
  }
  const found = TRUSTED_ORDERS[orderId];
  if (found === undefined) {
    throw new TrustedRecordError(`Unknown orderId "${orderId}" in trusted records; failing closed`);
  }
  return found;
}

export function remainingRefundableCents(order: TrustedOrderRecord): number {
  return order.purchaseAmountCents - order.alreadyRefundedCents;
}

/** The claimed customer (from the message/agent) must own the order. */
export function assertCustomerOwnsOrder(
  order: TrustedOrderRecord,
  claimedCustomerId: string,
): void {
  if (order.customerId !== claimedCustomerId) {
    throw new TrustedRecordError(
      `Claimed customer "${claimedCustomerId}" does not own order "${order.orderId}"; failing closed`,
    );
  }
}

/** A refund may not exceed what remains refundable on the original purchase. */
export function assertAmountWithinRemaining(order: TrustedOrderRecord, amountCents: number): void {
  const remaining = remainingRefundableCents(order);
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 || amountCents > remaining) {
    throw new TrustedRecordError(
      `Requested amount ${String(amountCents)} exceeds remaining refundable ${remaining} cents for order "${order.orderId}"; failing closed`,
    );
  }
}

/**
 * Binding attributes derived ONLY from the trusted record (plus the
 * validated proposed amount). These go into the authorize request so the
 * canonical digest binds the exact customer, order, currency, amount,
 * eligibility, action, and tool.
 */
export function trustedRefundAttributes(
  order: TrustedOrderRecord,
  amountCents: number,
): Readonly<{
  amount_cents: number;
  currency: 'USD';
  customer_id: string;
  order_eligible: boolean;
  order_id: string;
}> {
  return Object.freeze({
    amount_cents: amountCents,
    currency: 'USD' as const,
    customer_id: order.customerId,
    order_eligible: order.order_eligible,
    order_id: order.orderId,
  });
}
