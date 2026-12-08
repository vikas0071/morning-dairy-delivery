import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { createDatabase } from '../src/db';
import { seedDatabase } from '../src/seed';
import { issueSyncAnchor, LockoutError, markDeliveryStop } from '../src/services/deliveryService';
import { computeSubscriptionItemPricing, previewRechargeOffer } from '../src/services/offerService';
import { enforceRiderLockoutSweep, getDemandSheetForDate, syncDeliveriesForDate } from '../src/services/scheduleService';
import { updateSettings } from '../src/services/settingsService';
import { onDeliverySucceeded } from '../src/services/streakService';
import {
  applyWalletTransaction,
  createRechargeOrder,
  verifyAndCreditRecharge,
  verifyRazorpaySignature,
} from '../src/services/walletService';
import { getCutoffInfo, getISTParts, getLockoutInfo } from '../src/utils/ist';

function setupSeededTestDb() {
  const db = createDatabase(':memory:');
  seedDatabase(db, { reset: true });
  return db;
}

test('IST Order Cutoff (8:00 PM IST): enforces cutoff regardless of UTC/host timezone', () => {
  // 2026-12-09 19:55:00 IST == 2026-12-09 14:25:00 UTC
  const beforeCutoff = new Date('2026-12-09T14:25:00Z');
  const infoBefore = getCutoffInfo('20:00', beforeCutoff);
  assert.equal(infoBefore.todayStr, '2026-12-09');
  assert.equal(infoBefore.tomorrowStr, '2026-12-10');
  assert.equal(infoBefore.isTomorrowLocked, false);
  assert.equal(infoBefore.earliestEditableDate, '2026-12-10');

  // 2026-12-09 20:05:00 IST == 2026-12-09 14:35:00 UTC
  const afterCutoff = new Date('2026-12-09T14:35:00Z');
  const infoAfter = getCutoffInfo('20:00', afterCutoff);
  assert.equal(infoAfter.isTomorrowLocked, true);
  assert.equal(infoAfter.earliestEditableDate, '2026-12-11');
});

test('Single Source of Truth: skipping tomorrow before cutoff removes stop and updates demand sheet', () => {
  const db = setupSeededTestDb();
  const todayStr = getISTParts().dateStr;
  const cutoff = getCutoffInfo('20:00');
  const tomorrowStr = cutoff.tomorrowStr;

  const beforeDemand = getDemandSheetForDate(db, tomorrowStr);
  const cust1StopBefore = db
    .prepare('SELECT * FROM deliveries WHERE user_id = ? AND delivery_date = ?')
    .get('usr_cust_01', tomorrowStr) as any;
  assert.ok(cust1StopBefore, 'Customer 1 should have a stop for tomorrow before skip');

  // Skip all active subscriptions for usr_cust_01 for tomorrow
  const subs = db
    .prepare("SELECT id FROM subscriptions WHERE user_id = 'usr_cust_01' AND status = 'ACTIVE'")
    .all() as Array<{ id: string }>;
  for (const s of subs) {
    db.prepare(
      'INSERT INTO subscription_skips (id, subscription_id, user_id, skip_date, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(`skip_${s.id}`, s.id, 'usr_cust_01', tomorrowStr, `${todayStr}T10:00:00+05:30`);
  }

  syncDeliveriesForDate(db, tomorrowStr);
  const cust1StopAfter = db
    .prepare('SELECT * FROM deliveries WHERE user_id = ? AND delivery_date = ?')
    .get('usr_cust_01', tomorrowStr);
  assert.equal(cust1StopAfter, undefined, 'Customer 1 stop should be removed after skipping');

  const afterDemand = getDemandSheetForDate(db, tomorrowStr);
  assert.ok(afterDemand.totalStops === beforeDemand.totalStops - 1);
  assert.ok(afterDemand.totalUnits < beforeDemand.totalUnits);
});

test('Rider Lockout (7:00 AM IST): rejects post-lockout delivery & sweeps open stops with ₹0 charge', () => {
  const db = setupSeededTestDb();
  const todayStr = getISTParts().dateStr;
  const beforeLockout = new Date(`${todayStr}T06:45:00+05:30`);
  const afterLockout = new Date(`${todayStr}T07:05:00+05:30`);

  assert.equal(getLockoutInfo('07:00', beforeLockout).isLockedOut, false);
  assert.equal(getLockoutInfo('07:00', afterLockout).isLockedOut, true);

  syncDeliveriesForDate(db, todayStr, beforeLockout);
  const stop1 = db
    .prepare("SELECT * FROM deliveries WHERE delivery_date = ? AND user_id = 'usr_cust_01'")
    .get(todayStr) as any;
  const stop2 = db
    .prepare("SELECT * FROM deliveries WHERE delivery_date = ? AND user_id = 'usr_cust_02'")
    .get(todayStr) as any;

  // Before 7:00 AM IST -> succeeds
  const res1 = markDeliveryStop(db, {
    deliveryId: stop1.id,
    riderId: stop1.rider_id,
    action: 'DELIVERED',
    proofLat: 12.9352,
    proofLng: 77.6245,
    idempotencyKey: 'key_stop1',
    now: beforeLockout,
  });
  assert.equal(res1.delivery.status, 'DELIVERED');
  assert.ok(res1.chargedPaise > 0);

  // After 7:00 AM IST -> tampered client timestamp without valid anchor MUST fail!
  const cust2BalBefore = (
    db.prepare('SELECT wallet_balance_paise FROM users WHERE id = ?').get('usr_cust_02') as any
  ).wallet_balance_paise;

  assert.throws(
    () =>
      markDeliveryStop(db, {
        deliveryId: stop2.id,
        riderId: stop2.rider_id,
        action: 'DELIVERED',
        idempotencyKey: 'key_stop2_tampered',
        offlineSync: {
          isOfflineAction: true,
          clientActionAt: `${todayStr}T06:55:00+05:30`,
        },
        now: afterLockout,
      }),
    LockoutError
  );

  // Open stop should now be swept to NOT_DELIVERED with missed_delivery_window and ₹0 charged
  const stop2After = db.prepare('SELECT * FROM deliveries WHERE id = ?').get(stop2.id) as any;
  assert.equal(stop2After.status, 'NOT_DELIVERED');
  assert.equal(stop2After.not_delivered_reason, 'missed_delivery_window');
  const cust2BalAfter = (
    db.prepare('SELECT wallet_balance_paise FROM users WHERE id = ?').get('usr_cust_02') as any
  ).wallet_balance_paise;
  assert.equal(cust2BalAfter, cust2BalBefore);
});

test('Offline Sync after 7:00 AM IST: signed anchor + monotonic elapsed accepted within grace, rejected past grace', () => {
  const db = setupSeededTestDb();
  updateSettings(db, { riderLockoutTime: '07:00', offlineSyncGraceMinutes: 15 });
  const todayStr = getISTParts().dateStr;
  const anchorIssuedAt = new Date(`${todayStr}T05:30:00+05:30`);
  const anchor = issueSyncAnchor('usr_rider_1', todayStr, anchorIssuedAt);

  syncDeliveriesForDate(db, todayStr, anchorIssuedAt);
  const stop3 = db
    .prepare("SELECT * FROM deliveries WHERE delivery_date = ? AND user_id = 'usr_cust_04'")
    .get(todayStr) as any;
  const stop4 = db
    .prepare("SELECT * FROM deliveries WHERE delivery_date = ? AND user_id = 'usr_cust_05'")
    .get(todayStr) as any;

  // Captured at 06:55 AM (85 minutes = 5,100,000 ms after 05:30 anchor), synced at 07:10 AM (within 15m grace) -> ACCEPTED
  const syncAt710 = new Date(`${todayStr}T07:10:00+05:30`);
  const okRes = markDeliveryStop(db, {
    deliveryId: stop3.id,
    riderId: 'usr_rider_1',
    action: 'DELIVERED',
    proofLat: 12.9234,
    proofLng: 77.6321,
    idempotencyKey: 'offline_grace_ok',
    offlineSync: {
      isOfflineAction: true,
      syncAnchor: anchor,
      monotonicElapsedMs: 85 * 60 * 1000,
    },
    now: syncAt710,
  });
  assert.equal(okRes.delivery.status, 'DELIVERED');
  assert.equal(okRes.delivery.reconciliation_flag, 'ACCEPTED_OFFLINE_GRACE');

  // Captured at 06:55 AM, synced at 07:20 AM (PAST 15m grace) -> REJECTED without charging
  const syncAt720 = new Date(`${todayStr}T07:20:00+05:30`);
  assert.throws(
    () =>
      markDeliveryStop(db, {
        deliveryId: stop4.id,
        riderId: 'usr_rider_1',
        action: 'DELIVERED',
        proofLat: 12.9315,
        proofLng: 77.6311,
        idempotencyKey: 'offline_past_grace',
        offlineSync: {
          isOfflineAction: true,
          syncAnchor: anchor,
          monotonicElapsedMs: 85 * 60 * 1000,
        },
        now: syncAt720,
      }),
    LockoutError
  );
  enforceRiderLockoutSweep(db, syncAt720);
});

test('Safe Wallet Deductions: idempotent delivery marking never double-charges', () => {
  const db = setupSeededTestDb();
  const todayStr = getISTParts().dateStr;
  const preLockout = new Date(`${todayStr}T06:15:00+05:30`);
  syncDeliveriesForDate(db, todayStr, preLockout);

  const stop = db
    .prepare("SELECT * FROM deliveries WHERE delivery_date = ? AND user_id = 'usr_cust_01'")
    .get(todayStr) as any;
  const balBefore = (
    db.prepare("SELECT wallet_balance_paise FROM users WHERE id = 'usr_cust_01'").get() as any
  ).wallet_balance_paise;

  const first = markDeliveryStop(db, {
    deliveryId: stop.id,
    riderId: stop.rider_id,
    action: 'DELIVERED',
    idempotencyKey: 'sync_key_1',
    now: preLockout,
  });
  assert.equal(first.alreadyProcessed, false);

  const balAfterFirst = (
    db.prepare("SELECT wallet_balance_paise FROM users WHERE id = 'usr_cust_01'").get() as any
  ).wallet_balance_paise;
  assert.equal(balAfterFirst, balBefore - stop.total_amount_paise);

  // Retry with SAME idempotency key AND with DIFFERENT idempotency key for same stop
  const dupSameKey = markDeliveryStop(db, {
    deliveryId: stop.id,
    riderId: stop.rider_id,
    action: 'DELIVERED',
    idempotencyKey: 'sync_key_1',
    now: preLockout,
  });
  assert.equal(dupSameKey.alreadyProcessed, true);

  const dupDiffKey = markDeliveryStop(db, {
    deliveryId: stop.id,
    riderId: stop.rider_id,
    action: 'DELIVERED',
    idempotencyKey: 'sync_key_2',
    now: preLockout,
  });
  assert.equal(dupDiffKey.alreadyProcessed, true);

  const balAfterDups = (
    db.prepare("SELECT wallet_balance_paise FROM users WHERE id = 'usr_cust_01'").get() as any
  ).wallet_balance_paise;
  assert.equal(balAfterDups, balAfterFirst, 'Wallet must NEVER be debited twice');
});

test('Razorpay Signature Verification & Idempotent Wallet Credit with Recharge Bonus Offer', async () => {
  const db = setupSeededTestDb();
  const userId = 'usr_cust_20'; // Brand new user with ₹0 balance

  // Preview ₹2,000 recharge -> qualifies for ₹100 bonus offer
  const preview = previewRechargeOffer(db, userId, 200000);
  assert.equal(preview.bonusPaise, 10000);
  assert.equal(preview.totalCreditPaise, 210000);

  const order = await createRechargeOrder(db, userId, 200000, 'UPI');
  assert.equal(order.bonusPaise, 10000);

  // Verify HMAC signature utility
  const secret = 'rzp_test_secret_123';
  const payId = 'pay_test_999';
  const validSig = crypto.createHmac('sha256', secret).update(`${order.orderId}|${payId}`).digest('hex');
  assert.equal(verifyRazorpaySignature(order.orderId, payId, validSig, secret), true);
  assert.equal(verifyRazorpaySignature(order.orderId, payId, 'tampered_sig', secret), false);

  // Credit wallet first time
  const res1 = verifyAndCreditRecharge(db, {
    userId,
    razorpayOrderId: order.orderId,
    razorpayPaymentId: payId,
    method: 'UPI',
  });
  assert.equal(res1.alreadyCredited, false);
  assert.equal(res1.newBalancePaise, 210000); // ₹2,000 + ₹100 bonus

  // Repeated webhook / callback must NOT credit twice
  const res2 = verifyAndCreditRecharge(db, {
    userId,
    razorpayOrderId: order.orderId,
    razorpayPaymentId: payId,
    skipSignatureForWebhook: true,
  });
  assert.equal(res2.alreadyCredited, true);
  assert.equal(res2.newBalancePaise, 210000);
});

test('Offers & Milestones: First 7 days ₹1 milk pricing and duplicate milestone protection', () => {
  const db = setupSeededTestDb();
  const todayStr = getISTParts().dateStr;
  const userId = 'usr_cust_20'; // New subscriber

  const cowMilk = db.prepare("SELECT * FROM products WHERE id = 'prod_cow_milk'").get() as any;
  const mockSub: any = {
    id: 'sub_new_1',
    user_id: userId,
    product_id: cowMilk.id,
    quantity: 1,
    frequency: 'DAILY',
    weekdays_json: null,
    start_date: todayStr,
    delivery_instructions: null,
    status: 'ACTIVE',
    pause_start: null,
    pause_end: null,
    created_at: '',
    updated_at: '',
  };

  // Day 0 -> ₹1 (100 paise), saving ₹59 (5900 paise)
  const day0Price = computeSubscriptionItemPricing(db, userId, mockSub, cowMilk, todayStr);
  assert.equal(day0Price.lineTotalPaise, 100);
  assert.equal(day0Price.discountPaise, 5900);
  assert.equal(day0Price.offerId, 'offer_first7_rs1');

  // Milestone: advancing usr_cust_05 from streak 6 -> 7 awards Early Bird once, never twice
  applyWalletTransaction(db, {
    userId: 'usr_cust_05',
    type: 'CREDIT',
    amountPaise: 1000,
    title: 'Test',
  });
  const balBefore = (
    db.prepare("SELECT wallet_balance_paise FROM users WHERE id = 'usr_cust_05'").get() as any
  ).wallet_balance_paise;
  const m1 = onDeliverySucceeded(db, 'usr_cust_05', todayStr);
  assert.equal(m1.streakCount, 7);
  assert.equal(m1.newMilestones.length, 1);

  const m2 = onDeliverySucceeded(db, 'usr_cust_05', todayStr);
  assert.equal(m2.newMilestones.length, 0);

  const balAfter = (
    db.prepare("SELECT wallet_balance_paise FROM users WHERE id = 'usr_cust_05'").get() as any
  ).wallet_balance_paise;
  assert.equal(balAfter, balBefore + 2500); // ₹25 milestone credit awarded strictly once
});
