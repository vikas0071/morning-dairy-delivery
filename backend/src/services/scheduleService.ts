import Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { DeliveryLineItem, ProductRow, SubscriptionRow, UserRow } from '../types';
import { addDaysToDateStr, diffDays, getDayOfWeek, getISTParts, getLockoutInfo } from '../utils/ist';
import { computeSubscriptionItemPricing } from './offerService';
import { getSettings } from './settingsService';

/**
 * Checks whether a single subscription is scheduled to deliver on `targetDate` (YYYY-MM-DD IST),
 * accounting for start_date, frequency, vacation pause range, and explicit skips.
 */
export function isSubscriptionScheduledOnDate(
  db: Database.Database,
  sub: SubscriptionRow,
  targetDate: string
): { scheduled: boolean; reason: 'ACTIVE' | 'SKIPPED' | 'PAUSED' | 'NOT_STARTED' | 'FREQUENCY' } {
  if (sub.status !== 'ACTIVE') {
    return { scheduled: false, reason: 'FREQUENCY' };
  }
  if (targetDate < sub.start_date) {
    return { scheduled: false, reason: 'NOT_STARTED' };
  }

  if (sub.pause_start && sub.pause_end && targetDate >= sub.pause_start && targetDate <= sub.pause_end) {
    return { scheduled: false, reason: 'PAUSED' };
  }

  const skip = db
    .prepare('SELECT id FROM subscription_skips WHERE subscription_id = ? AND skip_date = ?')
    .get(sub.id, targetDate);
  if (skip) {
    return { scheduled: false, reason: 'SKIPPED' };
  }

  if (sub.frequency === 'DAILY') {
    return { scheduled: true, reason: 'ACTIVE' };
  }
  if (sub.frequency === 'ALTERNATE_DAYS') {
    const delta = diffDays(sub.start_date, targetDate);
    return delta >= 0 && delta % 2 === 0
      ? { scheduled: true, reason: 'ACTIVE' }
      : { scheduled: false, reason: 'FREQUENCY' };
  }
  if (sub.frequency === 'WEEKDAYS') {
    const days: number[] = sub.weekdays_json ? JSON.parse(sub.weekdays_json) : [];
    const dow = getDayOfWeek(targetDate);
    return days.includes(dow)
      ? { scheduled: true, reason: 'ACTIVE' }
      : { scheduled: false, reason: 'FREQUENCY' };
  }

  return { scheduled: false, reason: 'FREQUENCY' };
}

/**
 * Computes the expected delivery line items for a user on a given date from subscriptions + one-time add-ons.
 */
export function computeUserItemsForDate(
  db: Database.Database,
  userId: string,
  targetDate: string
): DeliveryLineItem[] {
  const subs = db
    .prepare("SELECT * FROM subscriptions WHERE user_id = ? AND status = 'ACTIVE'")
    .all(userId) as SubscriptionRow[];

  const productStmt = db.prepare('SELECT * FROM products WHERE id = ?');
  const items: DeliveryLineItem[] = [];

  for (const sub of subs) {
    const check = isSubscriptionScheduledOnDate(db, sub, targetDate);
    if (!check.scheduled) continue;

    const product = productStmt.get(sub.product_id) as ProductRow | undefined;
    if (!product || !product.is_active) continue;

    const pricing = computeSubscriptionItemPricing(db, userId, sub, product, targetDate);
    items.push({
      productId: product.id,
      name: product.name,
      unit: product.unit,
      emoji: product.emoji,
      quantity: sub.quantity,
      unitPricePaise: product.price_paise,
      effectiveUnitPricePaise: pricing.effectiveUnitPricePaise,
      discountPaise: pricing.discountPaise,
      lineTotalPaise: pricing.lineTotalPaise,
      isReturnableBottle: product.is_returnable_bottle === 1,
      offerId: pricing.offerId,
      offerTitle: pricing.offerTitle,
      source: 'SUBSCRIPTION',
      sourceId: sub.id,
    });
  }

  const addons = db
    .prepare(
      `SELECT a.*, p.name, p.unit, p.emoji, p.price_paise, p.is_returnable_bottle, p.is_active
       FROM one_time_addons a
       JOIN products p ON p.id = a.product_id
       WHERE a.user_id = ? AND a.delivery_date = ? AND a.status != 'CANCELLED'`
    )
    .all(userId, targetDate) as any[];

  for (const addon of addons) {
    if (!addon.is_active) continue;
    const total = addon.price_paise * addon.quantity;
    items.push({
      productId: addon.product_id,
      name: addon.name,
      unit: addon.unit,
      emoji: addon.emoji,
      quantity: addon.quantity,
      unitPricePaise: addon.price_paise,
      effectiveUnitPricePaise: addon.price_paise,
      discountPaise: 0,
      lineTotalPaise: total,
      isReturnableBottle: addon.is_returnable_bottle === 1,
      offerId: null,
      offerTitle: null,
      source: 'ADDON',
      sourceId: addon.id,
    });
  }

  return items;
}

/**
 * Synchronizes PENDING delivery stops for a target date (e.g. today or tomorrow) from the single source of truth.
 * Completed (DELIVERED / NOT_DELIVERED) stops are never overwritten.
 * If a consumer skipped tomorrow before cutoff, their PENDING stop is removed immediately.
 */
export function syncDeliveriesForDate(
  db: Database.Database,
  targetDate: string,
  now: Date = new Date()
): void {
  const nowIso = getISTParts(now).fullIsoIst;
  const consumers = db
    .prepare("SELECT * FROM users WHERE role = 'CONSUMER' AND is_active = 1")
    .all() as UserRow[];

  const syncTx = db.transaction(() => {
    for (const consumer of consumers) {
      const existing = db
        .prepare('SELECT * FROM deliveries WHERE delivery_date = ? AND user_id = ?')
        .get(targetDate, consumer.id) as any;

      if (existing && existing.status !== 'PENDING') {
        continue; // Already finalized
      }

      const items = computeUserItemsForDate(db, consumer.id, targetDate);

      if (items.length === 0) {
        if (existing && existing.status === 'PENDING') {
          db.prepare('DELETE FROM deliveries WHERE id = ?').run(existing.id);
        }
        continue;
      }

      const totalAmountPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);
      const itemsJson = JSON.stringify(items);

      // Prefer custom instructions from first active subscription if present
      const firstSub = db
        .prepare(
          "SELECT delivery_instructions FROM subscriptions WHERE user_id = ? AND status = 'ACTIVE' AND delivery_instructions IS NOT NULL LIMIT 1"
        )
        .get(consumer.id) as { delivery_instructions: string | null } | undefined;
      const instructions = firstSub?.delivery_instructions || consumer.delivery_instructions || 'Leave at door';

      if (existing) {
        db.prepare(
          `UPDATE deliveries
           SET items_json = ?, total_amount_paise = ?, rider_id = ?, route_order = ?, delivery_instructions = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          itemsJson,
          totalAmountPaise,
          consumer.assigned_rider_id,
          consumer.route_order,
          instructions,
          nowIso,
          existing.id
        );
      } else {
        db.prepare(
          `INSERT INTO deliveries
            (id, delivery_date, user_id, rider_id, route_order, items_json, total_amount_paise, status, delivery_instructions, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`
        ).run(
          uuidv4(),
          targetDate,
          consumer.id,
          consumer.assigned_rider_id,
          consumer.route_order,
          itemsJson,
          totalAmountPaise,
          instructions,
          nowIso,
          nowIso
        );
      }
    }
  });

  syncTx();
}

/**
 * Enforces the 7:00 AM IST Rider Lockout sweep for today's date:
 * Every open PENDING stop becomes NOT_DELIVERED with reason "missed_delivery_window" and ₹0 charge.
 */
export function enforceRiderLockoutSweep(db: Database.Database, now: Date = new Date()): number {
  const settings = getSettings(db);
  const lockout = getLockoutInfo(settings.riderLockoutTime, now);
  if (!lockout.isLockedOut) return 0;

  const nowIso = lockout.nowIst;
  const openStops = db
    .prepare("SELECT id, user_id FROM deliveries WHERE delivery_date = ? AND status = 'PENDING'")
    .all(lockout.todayStr) as Array<{ id: string; user_id: string }>;

  if (openStops.length === 0) return 0;

  const sweepTx = db.transaction(() => {
    const updateStop = db.prepare(
      `UPDATE deliveries
       SET status = 'NOT_DELIVERED', not_delivered_reason = 'missed_delivery_window', updated_at = ?
       WHERE id = ? AND status = 'PENDING'`
    );
    const insertNotif = db.prepare(
      `INSERT INTO notifications (id, user_id, title, body, type, created_at)
       VALUES (?, ?, ?, ?, 'NOT_DELIVERED', ?)`
    );

    for (const stop of openStops) {
      updateStop.run(nowIso, stop.id);
      insertNotif.run(
        uuidv4(),
        stop.user_id,
        'Delivery Missed (Window Closed)',
        'Your morning delivery could not be completed before the 7:00 AM window. You have not been charged.',
        nowIso
      );
    }
  });

  sweepTx();
  return openStops.length;
}

/**
 * Computes tomorrow's procurement & packing demand sheet (single source of truth).
 */
export function getDemandSheetForDate(db: Database.Database, targetDate: string) {
  syncDeliveriesForDate(db, targetDate);

  const stops = db
    .prepare(
      `SELECT d.*, u.name as customer_name, r.name as rider_name
       FROM deliveries d
       JOIN users u ON u.id = d.user_id
       LEFT JOIN users r ON r.id = d.rider_id
       WHERE d.delivery_date = ?`
    )
    .all(targetDate) as any[];

  const productTotals = new Map<
    string,
    {
      productId: string;
      name: string;
      unit: string;
      emoji: string;
      totalQuantity: number;
      totalValuePaise: number;
      subscriptionUnits: number;
      addonUnits: number;
    }
  >();

  const byRider = new Map<string, { riderId: string; riderName: string; stops: number; units: number }>();

  for (const stop of stops) {
    const items: DeliveryLineItem[] = JSON.parse(stop.items_json);
    const rKey = stop.rider_id ?? 'UNASSIGNED';
    if (!byRider.has(rKey)) {
      byRider.set(rKey, {
        riderId: rKey,
        riderName: stop.rider_name ?? 'Unassigned',
        stops: 0,
        units: 0,
      });
    }
    const rEntry = byRider.get(rKey)!;
    rEntry.stops += 1;

    for (const item of items) {
      rEntry.units += item.quantity;
      const existing = productTotals.get(item.productId) ?? {
        productId: item.productId,
        name: item.name,
        unit: item.unit,
        emoji: item.emoji,
        totalQuantity: 0,
        totalValuePaise: 0,
        subscriptionUnits: 0,
        addonUnits: 0,
      };
      existing.totalQuantity += item.quantity;
      existing.totalValuePaise += item.lineTotalPaise;
      if (item.source === 'SUBSCRIPTION') existing.subscriptionUnits += item.quantity;
      else existing.addonUnits += item.quantity;
      productTotals.set(item.productId, existing);
    }
  }

  const products = Array.from(productTotals.values()).sort((a, b) => b.totalQuantity - a.totalQuantity);
  const totalUnits = products.reduce((s, p) => s + p.totalQuantity, 0);
  const totalValuePaise = products.reduce((s, p) => s + p.totalValuePaise, 0);

  return {
    date: targetDate,
    totalStops: stops.length,
    totalUnits,
    totalValuePaise,
    products,
    byRider: Array.from(byRider.values()),
  };
}

/**
 * Generates a consumer's delivery calendar for a month (YYYY-MM) combining historical deliveries
 * with future scheduled/skipped/paused dates.
 */
export function getConsumerCalendar(
  db: Database.Database,
  userId: string,
  yearMonth: string,
  now: Date = new Date()
) {
  const todayStr = getISTParts(now).dateStr;
  const [y, m] = yearMonth.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();

  const deliveries = db
    .prepare('SELECT * FROM deliveries WHERE user_id = ? AND substr(delivery_date, 1, 7) = ?')
    .all(userId, yearMonth) as any[];
  const deliveryByDate = new Map(deliveries.map((d) => [d.delivery_date, d]));

  const subs = db
    .prepare("SELECT * FROM subscriptions WHERE user_id = ? AND status = 'ACTIVE'")
    .all(userId) as SubscriptionRow[];

  const result: Array<{
    date: string;
    status: 'DELIVERED' | 'NOT_DELIVERED' | 'SKIPPED' | 'PAUSED' | 'SCHEDULED' | 'NONE';
    reason?: string | null;
    items: DeliveryLineItem[];
    totalAmountPaise: number;
  }> = [];

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${yearMonth}-${String(day).padStart(2, '0')}`;
    const existing = deliveryByDate.get(dateStr);

    if (existing && existing.status !== 'PENDING') {
      result.push({
        date: dateStr,
        status: existing.status,
        reason: existing.not_delivered_reason,
        items: JSON.parse(existing.items_json),
        totalAmountPaise: existing.total_amount_paise,
      });
      continue;
    }

    const items = computeUserItemsForDate(db, userId, dateStr);
    if (items.length > 0) {
      result.push({
        date: dateStr,
        status: 'SCHEDULED',
        items,
        totalAmountPaise: items.reduce((s, i) => s + i.lineTotalPaise, 0),
      });
      continue;
    }

    // Check if skipped or paused on this day
    let dayState: 'SKIPPED' | 'PAUSED' | 'NONE' = 'NONE';
    for (const sub of subs) {
      const check = isSubscriptionScheduledOnDate(db, sub, dateStr);
      if (check.reason === 'SKIPPED') {
        dayState = 'SKIPPED';
        break;
      }
      if (check.reason === 'PAUSED') {
        dayState = 'PAUSED';
      }
    }

    result.push({
      date: dateStr,
      status: dayState,
      items: [],
      totalAmountPaise: 0,
    });
  }

  return {
    month: yearMonth,
    todayStr,
    days: result,
  };
}
