import Database from 'better-sqlite3';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { DeliveryLineItem } from '../types';
import { getISTParts, getLockoutInfo, parseHHMM } from '../utils/ist';
import { recordOfferRedemption } from './offerService';
import { enforceRiderLockoutSweep, syncDeliveriesForDate } from './scheduleService';
import { getSettings } from './settingsService';
import { onDeliverySucceeded, onPaymentFailedResetStreak } from './streakService';
import { applyWalletTransaction, InsufficientBalanceError } from './walletService';

const SYNC_SECRET = process.env.SYNC_SECRET || 'dev-sync-anchor-secret-change-in-production';

export interface SyncAnchor {
  riderId: string;
  routeDate: string;
  issuedAtEpochMs: number;
  issuedAtIst: string;
  signature: string;
}

export function issueSyncAnchor(riderId: string, routeDate: string, now: Date = new Date()): SyncAnchor {
  const issuedAtEpochMs = now.getTime();
  const payload = `${riderId}|${routeDate}|${issuedAtEpochMs}`;
  const signature = crypto.createHmac('sha256', SYNC_SECRET).update(payload).digest('hex');
  return {
    riderId,
    routeDate,
    issuedAtEpochMs,
    issuedAtIst: getISTParts(now).fullIsoIst,
    signature,
  };
}

export function verifySyncAnchor(anchor: SyncAnchor): boolean {
  if (!anchor || !anchor.riderId || !anchor.routeDate || !anchor.issuedAtEpochMs || !anchor.signature) {
    return false;
  }
  const payload = `${anchor.riderId}|${anchor.routeDate}|${anchor.issuedAtEpochMs}`;
  const expected = crypto.createHmac('sha256', SYNC_SECRET).update(payload).digest('hex');
  const sigBuf = Buffer.from(anchor.signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

/**
 * Computes the IST lockout timestamp (epoch ms) for a given YYYY-MM-DD date and HH:mm time.
 */
export function getLockoutEpochMs(dateStr: string, lockoutHHMM: string): number {
  const mins = parseHHMM(lockoutHHMM);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  const isoIst = `${dateStr}T${String(hours).padStart(2, '0')}:${String(remMins).padStart(2, '0')}:00+05:30`;
  return new Date(isoIst).getTime();
}

export class LockoutError extends Error {
  code: string;
  constructor(message: string, code = 'LOCKOUT_ACTIVE') {
    super(message);
    this.name = 'LockoutError';
    this.code = code;
  }
}

export interface MarkDeliveryInput {
  deliveryId: string;
  riderId: string;
  action: 'DELIVERED' | 'NOT_DELIVERED';
  notDeliveredReason?: string;
  proofPhotoUrl?: string | null;
  proofLat?: number | null;
  proofLng?: number | null;
  proofCapturedAt?: string | null;
  bottlesCollected?: number;
  codCollectedPaise?: number;
  idempotencyKey?: string;
  offlineSync?: {
    isOfflineAction: boolean;
    syncAnchor?: SyncAnchor;
    monotonicElapsedMs?: number;
    clientActionAt?: string;
  };
  now?: Date;
}

export function markDeliveryStop(db: Database.Database, input: MarkDeliveryInput) {
  const now = input.now ?? new Date();
  const settings = getSettings(db);
  const lockout = getLockoutInfo(settings.riderLockoutTime, now);

  // Check if idempotencyKey already processed
  if (input.idempotencyKey) {
    const existingByKey = db
      .prepare('SELECT * FROM deliveries WHERE idempotency_key = ?')
      .get(input.idempotencyKey) as any;
    if (existingByKey) {
      return {
        alreadyProcessed: true,
        delivery: hydrateDelivery(existingByKey),
        chargedPaise: 0,
      };
    }
  }

  const stop = db.prepare('SELECT * FROM deliveries WHERE id = ?').get(input.deliveryId) as any;
  if (!stop) {
    throw new Error('Delivery stop not found');
  }
  if (stop.rider_id && stop.rider_id !== input.riderId) {
    throw new Error('This stop is assigned to another rider');
  }

  // If stop is already finalized (and wasn't swept after a legitimate pre-lockout offline capture), return idempotently
  if (stop.status !== 'PENDING') {
    return {
      alreadyProcessed: true,
      delivery: hydrateDelivery(stop),
      chargedPaise: 0,
    };
  }

  // Server-side 7:00 AM IST Lockout Enforcement for DELIVERED
  let syncedFromOffline = input.offlineSync?.isOfflineAction ? 1 : 0;
  let reconciliationFlag: string | null = null;

  if (input.action === 'DELIVERED' && lockout.isLockedOut && stop.delivery_date === lockout.todayStr) {
    const offline = input.offlineSync;
    const lockoutEpoch = getLockoutEpochMs(stop.delivery_date, settings.riderLockoutTime);
    const graceMs = settings.offlineSyncGraceMinutes * 60 * 1000;

    let allowOfflineGrace = false;
    if (
      offline?.isOfflineAction &&
      offline.syncAnchor &&
      verifySyncAnchor(offline.syncAnchor) &&
      offline.syncAnchor.riderId === input.riderId &&
      offline.syncAnchor.routeDate === stop.delivery_date &&
      typeof offline.monotonicElapsedMs === 'number' &&
      offline.monotonicElapsedMs >= 0
    ) {
      const serverDerivedActionEpoch = offline.syncAnchor.issuedAtEpochMs + offline.monotonicElapsedMs;
      const withinLockoutAtCapture = serverDerivedActionEpoch < lockoutEpoch;
      const withinSyncGraceWindow = now.getTime() <= lockoutEpoch + graceMs;
      const hasCorroboratingProof = Boolean(input.proofPhotoUrl || (input.proofLat != null && input.proofLng != null));

      if (withinLockoutAtCapture && withinSyncGraceWindow && hasCorroboratingProof) {
        allowOfflineGrace = true;
        reconciliationFlag = 'ACCEPTED_OFFLINE_GRACE';
      }
    }

    if (!allowOfflineGrace) {
      // Sweep open stops so status reflects missed delivery window cleanly
      enforceRiderLockoutSweep(db, now);
      throw new LockoutError(
        `Rider lockout active after ${settings.riderLockoutTime} IST. Cannot mark stop Delivered.`,
        'LOCKOUT_ACTIVE'
      );
    }
  }

  const nowIso = lockout.nowIst;
  const items: DeliveryLineItem[] = JSON.parse(stop.items_json);

  const tx = db.transaction(() => {
    const freshStop = db.prepare('SELECT * FROM deliveries WHERE id = ?').get(input.deliveryId) as any;
    if (freshStop.status !== 'PENDING') {
      return {
        alreadyProcessed: true,
        delivery: hydrateDelivery(freshStop),
        chargedPaise: 0,
      };
    }

    if (input.action === 'NOT_DELIVERED') {
      const reason = input.notDeliveredReason || 'customer_unavailable';
      db.prepare(
        `UPDATE deliveries
         SET status = 'NOT_DELIVERED',
             not_delivered_reason = ?,
             proof_lat = ?,
             proof_lng = ?,
             proof_captured_at = ?,
             idempotency_key = ?,
             synced_from_offline = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        reason,
        input.proofLat ?? null,
        input.proofLng ?? null,
        input.proofCapturedAt ?? nowIso,
        input.idempotencyKey ?? null,
        syncedFromOffline,
        nowIso,
        stop.id
      );

      db.prepare(
        `INSERT INTO notifications (id, user_id, title, body, type, created_at)
         VALUES (?, ?, ?, ?, 'NOT_DELIVERED', ?)`
      ).run(
        uuidv4(),
        stop.user_id,
        'Delivery Not Completed',
        `Today's delivery could not be completed (${reason.replace(/_/g, ' ')}). Your wallet was not charged.`,
        nowIso
      );

      const updated = db.prepare('SELECT * FROM deliveries WHERE id = ?').get(stop.id);
      return {
        alreadyProcessed: false,
        delivery: hydrateDelivery(updated),
        chargedPaise: 0,
      };
    }

    // Action === 'DELIVERED'
    const codPaise = Math.max(0, Math.round(input.codCollectedPaise ?? 0));
    let chargedPaise = 0;

    if (stop.total_amount_paise > 0 && codPaise < stop.total_amount_paise) {
      const walletDebitPaise = stop.total_amount_paise - codPaise;
      try {
        applyWalletTransaction(db, {
          userId: stop.user_id,
          type: 'DEBIT',
          amountPaise: walletDebitPaise,
          title: `Morning Dairy Delivery (${stop.delivery_date})`,
          description: items.map((i) => `${i.quantity}x ${i.name}`).join(', '),
          referenceId: stop.id,
          idempotencyKey: `delivery_debit_${stop.id}`,
          now,
        });
        chargedPaise = walletDebitPaise;
      } catch (err) {
        if (err instanceof InsufficientBalanceError) {
          db.prepare(
            `UPDATE deliveries
             SET status = 'NOT_DELIVERED',
                 not_delivered_reason = 'insufficient_balance',
                 idempotency_key = ?,
                 synced_from_offline = ?,
                 updated_at = ?
             WHERE id = ?`
          ).run(input.idempotencyKey ?? null, syncedFromOffline, nowIso, stop.id);

          onPaymentFailedResetStreak(db, stop.user_id);

          db.prepare(
            `INSERT INTO notifications (id, user_id, title, body, type, created_at)
             VALUES (?, ?, ?, ?, 'LOW_BALANCE', ?)`
          ).run(
            uuidv4(),
            stop.user_id,
            'Delivery Skipped: Insufficient Wallet Balance',
            `Please recharge your wallet (needed ₹${(walletDebitPaise / 100).toFixed(0)}) to resume uninterrupted morning deliveries.`,
            nowIso
          );

          const updated = db.prepare('SELECT * FROM deliveries WHERE id = ?').get(stop.id);
          return {
            alreadyProcessed: false,
            insufficientBalance: true,
            delivery: hydrateDelivery(updated),
            chargedPaise: 0,
          };
        }
        throw err;
      }
    }

    // Record offer redemptions for applied discounts
    for (const item of items) {
      if (item.offerId && item.discountPaise > 0) {
        recordOfferRedemption(db, item.offerId, stop.user_id, item.discountPaise, stop.id, nowIso);
      }
    }

    // Update returnable glass bottle balance
    const deliveredBottles = items
      .filter((i) => i.isReturnableBottle)
      .reduce((sum, i) => sum + i.quantity, 0);
    const collectedBottles = Math.max(0, Math.round(input.bottlesCollected ?? 0));
    if (deliveredBottles > 0 || collectedBottles > 0) {
      db.prepare(
        `UPDATE users
         SET bottles_due = MAX(0, bottles_due + ? - ?)
         WHERE id = ?`
      ).run(deliveredBottles, collectedBottles, stop.user_id);
    }

    db.prepare(
      `UPDATE deliveries
       SET status = 'DELIVERED',
           proof_photo_url = ?,
           proof_lat = ?,
           proof_lng = ?,
           proof_captured_at = ?,
           delivered_at = ?,
           bottles_collected = ?,
           cod_collected_paise = ?,
           idempotency_key = ?,
           synced_from_offline = ?,
           reconciliation_flag = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      input.proofPhotoUrl ?? null,
      input.proofLat ?? null,
      input.proofLng ?? null,
      input.proofCapturedAt ?? nowIso,
      nowIso,
      collectedBottles,
      codPaise,
      input.idempotencyKey ?? null,
      syncedFromOffline,
      reconciliationFlag,
      nowIso,
      stop.id
    );

    // Update addons status if any
    for (const item of items) {
      if (item.source === 'ADDON') {
        db.prepare("UPDATE one_time_addons SET status = 'DELIVERED' WHERE id = ?").run(item.sourceId);
      }
    }

    const streakResult = onDeliverySucceeded(db, stop.user_id, stop.delivery_date, now);

    db.prepare(
      `INSERT INTO notifications (id, user_id, title, body, type, created_at)
       VALUES (?, ?, ?, ?, 'DELIVERED', ?)`
    ).run(
      uuidv4(),
      stop.user_id,
      'Morning Order Delivered!',
      `${items.map((i) => `${i.quantity}x ${i.name}`).join(', ')} delivered. ₹${(stop.total_amount_paise / 100).toFixed(0)} ${codPaise > 0 ? 'collected (COD)' : 'debited from wallet'}. Streak: ${streakResult.streakCount} days!`,
      nowIso
    );

    const updated = db.prepare('SELECT * FROM deliveries WHERE id = ?').get(stop.id);
    return {
      alreadyProcessed: false,
      delivery: hydrateDelivery(updated),
      chargedPaise,
      streakCount: streakResult.streakCount,
      newMilestones: streakResult.newMilestones,
    };
  });

  return tx();
}

export function getRiderRoute(db: Database.Database, riderId: string, now: Date = new Date()) {
  const settings = getSettings(db);
  const lockout = getLockoutInfo(settings.riderLockoutTime, now);

  // Ensure today's stops are materialized and enforce lockout sweep if past 7:00 AM IST
  syncDeliveriesForDate(db, lockout.todayStr, now);
  enforceRiderLockoutSweep(db, now);

  const stops = db
    .prepare(
      `SELECT d.*, u.name as customer_name, u.phone as customer_phone, u.address as customer_address,
              u.lat as customer_lat, u.lng as customer_lng, u.bottles_due as customer_bottles_due,
              u.wallet_balance_paise as customer_wallet_paise
       FROM deliveries d
       JOIN users u ON u.id = d.user_id
       WHERE d.delivery_date = ? AND d.rider_id = ?
       ORDER BY d.route_order ASC, u.name ASC`
    )
    .all(lockout.todayStr, riderId) as any[];

  const hydratedStops = stops.map(hydrateDelivery);

  // Load summary: total units of each product to pick up from the hub
  const loadMap = new Map<string, { productId: string; name: string; unit: string; emoji: string; totalQuantity: number }>();
  for (const s of hydratedStops) {
    for (const item of s.items) {
      const cur = loadMap.get(item.productId) ?? {
        productId: item.productId,
        name: item.name,
        unit: item.unit,
        emoji: item.emoji,
        totalQuantity: 0,
      };
      cur.totalQuantity += item.quantity;
      loadMap.set(item.productId, cur);
    }
  }

  const counts = {
    total: hydratedStops.length,
    pending: hydratedStops.filter((s) => s.status === 'PENDING').length,
    delivered: hydratedStops.filter((s) => s.status === 'DELIVERED').length,
    notDelivered: hydratedStops.filter((s) => s.status === 'NOT_DELIVERED').length,
  };

  return {
    routeDate: lockout.todayStr,
    lockout,
    syncAnchor: issueSyncAnchor(riderId, lockout.todayStr, now),
    counts,
    loadSummary: Array.from(loadMap.values()),
    stops: hydratedStops,
  };
}

export function hydrateDelivery(row: any) {
  return {
    ...row,
    items: JSON.parse(row.items_json) as DeliveryLineItem[],
  };
}
