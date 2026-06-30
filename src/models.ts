export type PaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'OVERPAID' | 'EXPIRED' | 'CANCELLED';
export type TxStatus = 'PENDING' | 'CONFIRMED';

export interface Transaction {
  txid: string;
  amount_usdt: string;
  confirmations: number;
  required_confirmations: number;
  status: TxStatus;
  from_address?: string | null;
}

export interface Invoice {
  invoice_id: number;
  deposit_address: string;
  amount_usdt: string;
  payment_status: PaymentStatus;
  network: string;
  token: string;
  expires_at: string | null;
  transactions: Transaction[];
  external_id: string | null;
  created_at: string | null;
  payment_url: string | null;
  merchant_amount_usdt: string | null;
  platform_fee_usdt: string | null;
  // Amount fields populated by /status and webhook payloads.
  // amount_received: total USDT confirmed on-chain for this invoice
  // shortfall:       how much more is needed (0 when PAID/OVERPAID)
  // overpaid_by:     how much extra was sent (0 when PARTIAL/PAID)
  amount_received?: string | null;
  shortfall?: string | null;
  overpaid_by?: string | null;
}

/** True when PAID or OVERPAID — safe to fulfil the order. */
export function isPaid(invoice: Invoice): boolean {
  return invoice.payment_status === 'PAID' || invoice.payment_status === 'OVERPAID';
}

/**
 * True when a confirmed payment exists but is below the required amount.
 * The invoice stays open with an extended expiry so the customer can top up
 * to the same deposit address. Do NOT fulfil the order on PARTIAL.
 */
export function isPartial(invoice: Invoice): boolean {
  return invoice.payment_status === 'PARTIAL';
}

/** True when the invoice timed out. Check amount_received > 0 for partial-then-expired. */
export function isExpired(invoice: Invoice): boolean {
  return invoice.payment_status === 'EXPIRED';
}

/** True when the customer manually cancelled the order. */
export function isCancelled(invoice: Invoice): boolean {
  return invoice.payment_status === 'CANCELLED';
}

/** True while the invoice is still waiting for sufficient payment. */
export function isPending(invoice: Invoice): boolean {
  return invoice.payment_status === 'UNPAID' || invoice.payment_status === 'PARTIAL';
}

/**
 * True when funds were received but the invoice cannot be completed.
 * EXPIRED or CANCELLED with amount_received > 0 → a refund or resume is needed.
 */
export function needsRefund(invoice: Invoice): boolean {
  const received = parseFloat(invoice.amount_received ?? '0');
  if (received <= 0) return false;
  return invoice.payment_status === 'EXPIRED' || invoice.payment_status === 'CANCELLED';
}

/** Sum of all CONFIRMED transaction amounts. Prefers server-provided amount_received. */
export function totalConfirmed(invoice: Invoice): number {
  if (invoice.amount_received) return parseFloat(invoice.amount_received);
  return invoice.transactions
    .filter(t => t.status === 'CONFIRMED')
    .reduce((acc, t) => acc + parseFloat(t.amount_usdt), 0);
}

export interface CreatePaymentOptions {
  external_id?: string;
  callback_url?: string;
  success_url?: string;
  /**
   * Arbitrary JSON dict stored with the invoice. Use this for custom merchant
   * data, including any original fiat reference price for your own bookkeeping
   * (e.g. {"price_eur": 30}). openbcp always charges in USDT.
   */
  metadata?: Record<string, unknown>;
}

/** Response from POST /api/v1/payment/:id/resume */
export interface ResumePaymentResponse {
  status: string;
  continuation_invoice_id: number;
  original_invoice_id: number;
  amount_usdt: string;            // the shortfall
  amount_already_received?: string;
  deposit_address: string;        // SAME as original
  payment_url: string;
  expires_at: string;
  cancelled_refund_count?: number;
  resumed_existing?: boolean;     // true if invoice was already resumed before (idempotent)
}

/** Webhook payload sent to your callback_url on every status change. */
export interface WebhookPayload {
  invoice_id: number;
  external_id: string | null;
  status: PaymentStatus;
  amount_usdt: string;
  amount_received: string;
  shortfall: string;
  overpaid_by: string;
  deposit_address: string;
  txid: string | null;
  paid: boolean;
  paid_at: string;
}
