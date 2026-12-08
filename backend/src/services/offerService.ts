import Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { OfferRow, ProductRow, SubscriptionRow } from '../types';
import { diffDays, getISTParts } from '../utils/ist';

export function getActiveOffersOnDate(db: Database.Database, dateStr: string): OfferRow[] {
  return db
    .prepare(
      `SELECT * FROM offers
       WHERE is_active = 1
         AND start_date <= ?
         AND end_date >= ?
       ORDER BY created_at ASC`
    )
    .all(dateStr, dateStr) as OfferRow[];
}

export function getUserOfferUsageCount(db: Database.Database, offerId: string, userId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) as cnt FROM offer_redemptions WHERE offer_id = ? AND user_id = ?')
    .get(offerId, userId) as { cnt: number };
  return row.cnt;
}

export function isUserNewSubscriber(db: Database.Database, userId: string): boolean {
  const deliveredRow = db
    .prepare("SELECT COUNT(*) as cnt FROM deliveries WHERE user_id = ? AND status = 'DELIVERED'")
    .get(userId) as { cnt: number };
  return deliveredRow.cnt === 0;
}

export interface RechargeOfferPreview {
  offer: OfferRow | null;
  bonusPaise: number;
  totalCreditPaise: number;
  message: string | null;
}

export function previewRechargeOffer(
  db: Database.Database,
  userId: string,
  amountPaise: number,
  now: Date = new Date()
): RechargeOfferPreview {
  const todayStr = getISTParts(now).dateStr;
  const offers = getActiveOffersOnDate(db, todayStr).filter((o) => o.type === 'RECHARGE_BONUS');

  let bestOffer: OfferRow | null = null;
  let bestBonus = 0;

  for (const offer of offers) {
    if (amountPaise < offer.min_amount_paise) continue;
    const usedCount = getUserOfferUsageCount(db, offer.id, userId);
    if (usedCount >= offer.usage_limit_per_customer) continue;
    if (offer.eligibility === 'NEW_SUBSCRIBER' && !isUserNewSubscriber(db, userId)) continue;

    if (offer.value > bestBonus) {
      bestBonus = offer.value;
      bestOffer = offer;
    }
  }

  return {
    offer: bestOffer,
    bonusPaise: bestBonus,
    totalCreditPaise: amountPaise + bestBonus,
    message: bestOffer
      ? `${bestOffer.title}: +₹${(bestBonus / 100).toFixed(0)} bonus credit applied!`
      : null,
  };
}

export interface ItemPriceResult {
  effectiveUnitPricePaise: number;
  discountPaise: number;
  lineTotalPaise: number;
  offerId: string | null;
  offerTitle: string | null;
}

/**
 * Computes server-side pricing for a subscription item on a given delivery date,
 * applying eligible FIRST_N_DAYS_PRICE or PERCENT_DISCOUNT offers without exceeding usage limits.
 */
export function computeSubscriptionItemPricing(
  db: Database.Database,
  userId: string,
  sub: SubscriptionRow,
  product: ProductRow,
  targetDate: string
): ItemPriceResult {
  const baseTotal = product.price_paise * sub.quantity;
  const offers = getActiveOffersOnDate(db, targetDate);

  let bestDiscount = 0;
  let bestOffer: OfferRow | null = null;
  let effectiveUnitPrice = product.price_paise;

  // Check FIRST_N_DAYS_PRICE for milk subscriptions
  for (const offer of offers) {
    const usedCount = getUserOfferUsageCount(db, offer.id, userId);
    if (usedCount >= offer.usage_limit_per_customer) continue;

    if (offer.type === 'FIRST_N_DAYS_PRICE') {
      if (product.category !== 'MILK') continue;
      if (offer.eligibility === 'NEW_SUBSCRIBER') {
        // Allow during the first N days window if the user hasn't had non-offer delivered history
        const nonOfferDelivered = db
          .prepare(
            `SELECT COUNT(*) as cnt FROM deliveries d
             WHERE d.user_id = ? AND d.status = 'DELIVERED'
               AND NOT EXISTS (SELECT 1 FROM offer_redemptions r WHERE r.reference_id = d.id AND r.offer_id = ?)`
          )
          .get(userId, offer.id) as { cnt: number };
        if (nonOfferDelivered.cnt > 0 && usedCount === 0) continue;
      }

      const daysSinceStart = diffDays(sub.start_date, targetDate);
      if (daysSinceStart < 0 || daysSinceStart >= offer.first_n_days) continue;

      // Apply ₹1 (offer.value) to 1 unit per day so a user can't order 100 units at ₹1
      const perUnitSavings = Math.max(0, product.price_paise - offer.value);
      if (perUnitSavings > bestDiscount) {
        bestDiscount = perUnitSavings;
        bestOffer = offer;
        effectiveUnitPrice = sub.quantity === 1 ? offer.value : product.price_paise;
      }
    } else if (offer.type === 'PERCENT_DISCOUNT') {
      if (offer.eligibility === 'NEW_SUBSCRIBER' && !isUserNewSubscriber(db, userId)) continue;
      if (baseTotal < offer.min_amount_paise) continue;
      const discount = Math.round((baseTotal * offer.value) / 100);
      if (discount > bestDiscount) {
        bestDiscount = discount;
        bestOffer = offer;
        effectiveUnitPrice = Math.round((baseTotal - discount) / sub.quantity);
      }
    }
  }

  return {
    effectiveUnitPricePaise: effectiveUnitPrice,
    discountPaise: bestDiscount,
    lineTotalPaise: Math.max(0, baseTotal - bestDiscount),
    offerId: bestOffer?.id ?? null,
    offerTitle: bestOffer?.title ?? null,
  };
}

export function recordOfferRedemption(
  db: Database.Database,
  offerId: string,
  userId: string,
  discountPaise: number,
  referenceId: string,
  nowIso: string
): boolean {
  const offer = db.prepare('SELECT * FROM offers WHERE id = ?').get(offerId) as OfferRow | undefined;
  if (!offer) return false;

  const existingRef = db
    .prepare('SELECT id FROM offer_redemptions WHERE offer_id = ? AND user_id = ? AND reference_id = ?')
    .get(offerId, userId, referenceId);
  if (existingRef) return false;

  const usedCount = getUserOfferUsageCount(db, offerId, userId);
  if (usedCount >= offer.usage_limit_per_customer) return false;

  db.prepare(
    `INSERT INTO offer_redemptions (id, offer_id, user_id, discount_paise, reference_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(uuidv4(), offerId, userId, discountPaise, referenceId, nowIso);
  return true;
}

export function listOffersWithStats(db: Database.Database) {
  return db
    .prepare(
      `SELECT o.*,
              COALESCE((SELECT COUNT(DISTINCT user_id) FROM offer_redemptions r WHERE r.offer_id = o.id), 0) as unique_customers,
              COALESCE((SELECT COUNT(*) FROM offer_redemptions r WHERE r.offer_id = o.id), 0) as total_uses,
              COALESCE((SELECT SUM(discount_paise) FROM offer_redemptions r WHERE r.offer_id = o.id), 0) as total_discount_paise
       FROM offers o
       ORDER BY o.created_at DESC`
    )
    .all();
}
