import Database from 'better-sqlite3';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { WalletTxType } from '../types';
import { getISTParts } from '../utils/ist';
import { previewRechargeOffer, recordOfferRedemption } from './offerService';
import { getSettings } from './settingsService';

export interface WalletTxParams {
  userId: string;
  type: WalletTxType;
  amountPaise: number;
  title: string;
  description?: string;
  referenceId?: string;
  idempotencyKey?: string;
  allowNegative?: boolean;
  now?: Date;
}

export interface WalletTxResult {
  alreadyProcessed: boolean;
  transaction: {
    id: string;
    type: WalletTxType;
    amount_paise: number;
    balance_after_paise: number;
    title: string;
    created_at: string;
  };
  newBalancePaise: number;
}

export class InsufficientBalanceError extends Error {
  constructor(message = 'Insufficient wallet balance') {
    super(message);
    this.name = 'InsufficientBalanceError';
  }
}

/**
 * Atomically applies a wallet credit or debit with optional idempotency key.
 * If idempotencyKey already exists in wallet_transactions, returns existing row with zero side effects.
 */
export function applyWalletTransaction(db: Database.Database, params: WalletTxParams): WalletTxResult {
  const { userId, type, amountPaise, title, description, referenceId, idempotencyKey, allowNegative = false } = params;
  if (amountPaise <= 0) {
    throw new Error('Transaction amount must be positive');
  }

  const runTx = db.transaction(() => {
    if (idempotencyKey) {
      const existing = db
        .prepare('SELECT * FROM wallet_transactions WHERE idempotency_key = ?')
        .get(idempotencyKey) as any;
      if (existing) {
        return {
          alreadyProcessed: true,
          transaction: existing,
          newBalancePaise: existing.balance_after_paise,
        };
      }
    }

    const user = db.prepare('SELECT wallet_balance_paise FROM users WHERE id = ?').get(userId) as
      | { wallet_balance_paise: number }
      | undefined;
    if (!user) {
      throw new Error(`User not found: ${userId}`);
    }

    const isDebit = type === 'DEBIT' || type === 'ADMIN_DEBIT';
    const delta = isDebit ? -amountPaise : amountPaise;
    const nextBalance = user.wallet_balance_paise + delta;

    if (isDebit && !allowNegative && nextBalance < 0) {
      throw new InsufficientBalanceError(
        `Wallet balance ₹${(user.wallet_balance_paise / 100).toFixed(2)} is less than required ₹${(amountPaise / 100).toFixed(2)}`
      );
    }

    db.prepare('UPDATE users SET wallet_balance_paise = ? WHERE id = ?').run(nextBalance, userId);

    const txId = uuidv4();
    const nowIso = getISTParts(params.now).fullIsoIst;

    db.prepare(
      `INSERT INTO wallet_transactions
        (id, user_id, type, amount_paise, balance_after_paise, title, description, reference_id, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(txId, userId, type, amountPaise, nextBalance, title, description ?? null, referenceId ?? null, idempotencyKey ?? null, nowIso);

    const inserted = db.prepare('SELECT * FROM wallet_transactions WHERE id = ?').get(txId) as any;
    return {
      alreadyProcessed: false,
      transaction: inserted,
      newBalancePaise: nextBalance,
    };
  });

  return runTx();
}

/**
 * Estimates daily average subscription cost for a customer and checks whether wallet covers < threshold days.
 */
export function getWalletCoverageInfo(db: Database.Database, userId: string) {
  const settings = getSettings(db);
  const user = db
    .prepare('SELECT wallet_balance_paise, bottles_due FROM users WHERE id = ?')
    .get(userId) as { wallet_balance_paise: number; bottles_due: number } | undefined;
  if (!user) throw new Error('User not found');

  const subs = db
    .prepare(
      `SELECT s.quantity, s.frequency, s.weekdays_json, p.price_paise
       FROM subscriptions s
       JOIN products p ON p.id = s.product_id
       WHERE s.user_id = ? AND s.status = 'ACTIVE' AND p.is_active = 1`
    )
    .all(userId) as Array<{
    quantity: number;
    frequency: string;
    weekdays_json: string | null;
    price_paise: number;
  }>;

  let dailyAvgPaise = 0;
  for (const s of subs) {
    const lineCost = s.quantity * s.price_paise;
    if (s.frequency === 'DAILY') {
      dailyAvgPaise += lineCost;
    } else if (s.frequency === 'ALTERNATE_DAYS') {
      dailyAvgPaise += Math.round(lineCost / 2);
    } else if (s.frequency === 'WEEKDAYS') {
      const days: number[] = s.weekdays_json ? JSON.parse(s.weekdays_json) : [];
      dailyAvgPaise += Math.round((lineCost * Math.max(1, days.length)) / 7);
    }
  }

  const daysCovered = dailyAvgPaise > 0 ? user.wallet_balance_paise / dailyAvgPaise : null;
  const isLowBalance =
    dailyAvgPaise > 0 && daysCovered !== null && daysCovered < settings.lowBalanceDaysThreshold;

  return {
    balancePaise: user.wallet_balance_paise,
    bottlesDue: user.bottles_due,
    dailyAverageCostPaise: dailyAvgPaise,
    estimatedDaysCovered: daysCovered !== null ? Number(daysCovered.toFixed(1)) : null,
    lowBalanceThresholdDays: settings.lowBalanceDaysThreshold,
    isLowBalance,
  };
}

export interface CreateRazorpayOrderResult {
  orderId: string;
  amountPaise: number;
  currency: string;
  keyId: string | null;
  mode: 'RAZORPAY_TEST' | 'SIMULATED';
  bonusPaise: number;
  offerId: string | null;
  offerTitle: string | null;
}

export async function createRechargeOrder(
  db: Database.Database,
  userId: string,
  amountPaise: number,
  method: 'UPI' | 'CARD' = 'UPI'
): Promise<CreateRazorpayOrderResult> {
  if (amountPaise < 1000) {
    throw new Error('Minimum recharge amount is ₹10');
  }

  const preview = previewRechargeOffer(db, userId, amountPaise);
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';

  let razorpayOrderId = `order_sim_${uuidv4().replace(/-/g, '').slice(0, 14)}`;
  let mode: 'RAZORPAY_TEST' | 'SIMULATED' = 'SIMULATED';

  if (keyId && keySecret) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const resp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt: `rcpt_${Date.now()}_${userId.slice(0, 6)}`,
        notes: {
          userId,
          offerId: preview.offer?.id ?? '',
          bonusPaise: String(preview.bonusPaise),
        },
      }),
    });

    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Razorpay order creation failed: ${text}`);
    }
    const data = (await resp.json()) as { id: string };
    razorpayOrderId = data.id;
    mode = 'RAZORPAY_TEST';
  }

  const nowIso = getISTParts().fullIsoIst;
  db.prepare(
    `INSERT INTO payment_orders
      (id, user_id, razorpay_order_id, amount_paise, bonus_paise, offer_id, method, status, mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?)`
  ).run(
    uuidv4(),
    userId,
    razorpayOrderId,
    amountPaise,
    preview.bonusPaise,
    preview.offer?.id ?? null,
    method,
    mode,
    nowIso
  );

  return {
    orderId: razorpayOrderId,
    amountPaise,
    currency: 'INR',
    keyId: keyId || null,
    mode,
    bonusPaise: preview.bonusPaise,
    offerId: preview.offer?.id ?? null,
    offerTitle: preview.offer?.title ?? null,
  };
}

export function verifyRazorpaySignature(
  orderId: string,
  paymentId: string,
  signature: string,
  secret: string
): boolean {
  const expected = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

/**
 * Verifies payment signature (or webhook) and credits wallet + recharge bonus idempotently.
 * Repeated calls or webhooks with the same paymentId / orderId never credit twice.
 */
export function verifyAndCreditRecharge(
  db: Database.Database,
  params: {
    userId?: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature?: string;
    method?: string;
    skipSignatureForWebhook?: boolean;
  }
) {
  const order = db
    .prepare('SELECT * FROM payment_orders WHERE razorpay_order_id = ?')
    .get(params.razorpayOrderId) as any;
  if (!order) {
    throw new Error('Payment order not found');
  }
  if (params.userId && order.user_id !== params.userId) {
    throw new Error('Order does not belong to current user');
  }

  if (order.mode === 'RAZORPAY_TEST' && !params.skipSignatureForWebhook) {
    const secret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
    if (!params.razorpaySignature || !verifyRazorpaySignature(params.razorpayOrderId, params.razorpayPaymentId, params.razorpaySignature, secret)) {
      throw new Error('Invalid Razorpay payment signature');
    }
  }

  const processTx = db.transaction(() => {
    const freshOrder = db
      .prepare('SELECT * FROM payment_orders WHERE razorpay_order_id = ?')
      .get(params.razorpayOrderId) as any;

    if (freshOrder.status === 'PAID') {
      const user = db.prepare('SELECT wallet_balance_paise FROM users WHERE id = ?').get(freshOrder.user_id) as {
        wallet_balance_paise: number;
      };
      return {
        alreadyCredited: true,
        orderId: freshOrder.razorpay_order_id,
        paymentId: freshOrder.razorpay_payment_id,
        creditedPaise: freshOrder.amount_paise,
        bonusPaise: freshOrder.bonus_paise,
        newBalancePaise: user.wallet_balance_paise,
      };
    }

    const nowIso = getISTParts().fullIsoIst;
    db.prepare(
      `UPDATE payment_orders
       SET status = 'PAID', razorpay_payment_id = ?, method = COALESCE(?, method), paid_at = ?
       WHERE razorpay_order_id = ?`
    ).run(params.razorpayPaymentId, params.method ?? null, nowIso, params.razorpayOrderId);

    const creditRes = applyWalletTransaction(db, {
      userId: freshOrder.user_id,
      type: 'CREDIT',
      amountPaise: freshOrder.amount_paise,
      title: `Wallet Recharge (${params.method ?? freshOrder.method ?? 'UPI'})`,
      description: `Razorpay Ref: ${params.razorpayPaymentId}`,
      referenceId: params.razorpayPaymentId,
      idempotencyKey: `rzp_credit_${params.razorpayOrderId}`,
    });

    let actualBonus = 0;
    if (freshOrder.bonus_paise > 0 && freshOrder.offer_id) {
      const redeemed = recordOfferRedemption(
        db,
        freshOrder.offer_id,
        freshOrder.user_id,
        freshOrder.bonus_paise,
        params.razorpayOrderId,
        nowIso
      );
      if (redeemed) {
        actualBonus = freshOrder.bonus_paise;
        applyWalletTransaction(db, {
          userId: freshOrder.user_id,
          type: 'OFFER',
          amountPaise: actualBonus,
          title: 'Recharge Bonus Offer',
          description: `Bonus on recharge ${params.razorpayOrderId}`,
          referenceId: freshOrder.offer_id,
          idempotencyKey: `rzp_bonus_${params.razorpayOrderId}`,
        });
      }
    }

    const finalUser = db.prepare('SELECT wallet_balance_paise FROM users WHERE id = ?').get(freshOrder.user_id) as {
      wallet_balance_paise: number;
    };

    return {
      alreadyCredited: false,
      orderId: freshOrder.razorpay_order_id,
      paymentId: params.razorpayPaymentId,
      creditedPaise: freshOrder.amount_paise,
      bonusPaise: actualBonus,
      newBalancePaise: finalUser.wallet_balance_paise,
      creditTxId: creditRes.transaction.id,
    };
  });

  return processTx();
}

export function getMonthlyStatement(db: Database.Database, userId: string, yearMonth: string) {
  const rows = db
    .prepare(
      `SELECT * FROM wallet_transactions
       WHERE user_id = ? AND substr(created_at, 1, 7) = ?
       ORDER BY created_at DESC`
    )
    .all(userId, yearMonth) as any[];

  let totalDebitsPaise = 0;
  let totalCreditsPaise = 0;
  let totalOffersPaise = 0;
  let totalRefundsPaise = 0;

  for (const r of rows) {
    if (r.type === 'DEBIT' || r.type === 'ADMIN_DEBIT') totalDebitsPaise += r.amount_paise;
    else if (r.type === 'CREDIT' || r.type === 'ADMIN_CREDIT') totalCreditsPaise += r.amount_paise;
    else if (r.type === 'OFFER') totalOffersPaise += r.amount_paise;
    else if (r.type === 'REFUND') totalRefundsPaise += r.amount_paise;
  }

  return {
    month: yearMonth,
    totalDebitsPaise,
    totalCreditsPaise,
    totalOffersPaise,
    totalRefundsPaise,
    transactions: rows,
  };
}
