export type PaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID' | 'OVERPAID' | 'EXPIRED' | 'CANCELLED';
export type TxStatus = 'PENDING' | 'CONFIRMED';

export interface Transaction {
  txid: string;
  amount_usdt: string;
  confirmations: number;
  required_confirmations: number;
  status: TxStatus;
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
}

export function isPaid(invoice: Invoice): boolean {
  return invoice.payment_status === 'PAID' || invoice.payment_status === 'OVERPAID';
}

export function isExpired(invoice: Invoice): boolean {
  return invoice.payment_status === 'EXPIRED';
}

export function isCancelled(invoice: Invoice): boolean {
  return invoice.payment_status === 'CANCELLED';
}

export function isPending(invoice: Invoice): boolean {
  return invoice.payment_status === 'UNPAID' || invoice.payment_status === 'PARTIAL';
}

export interface CreatePaymentOptions {
  external_id?: string;
  callback_url?: string;
  success_url?: string;
  metadata?: Record<string, unknown>;
  amount_fiat?: number;
  fiat_currency?: string;
}
