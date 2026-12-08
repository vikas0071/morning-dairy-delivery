import Database from 'better-sqlite3';
import cors from 'cors';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { requireAuth, requireRole, signToken } from './middleware/auth';
import { getRiderRoute, LockoutError, markDeliveryStop } from './services/deliveryService';
import { listOffersWithStats, previewRechargeOffer } from './services/offerService';
import {
  computeUserItemsForDate,
  enforceRiderLockoutSweep,
  getConsumerCalendar,
  getDemandSheetForDate,
  syncDeliveriesForDate,
} from './services/scheduleService';
import { getSettings, updateSettings } from './services/settingsService';
import { getUserGamification } from './services/streakService';
import {
  applyWalletTransaction,
  createRechargeOrder,
  getMonthlyStatement,
  getWalletCoverageInfo,
  verifyAndCreditRecharge,
} from './services/walletService';
import { addDaysToDateStr, getCutoffInfo, getISTParts, getLockoutInfo } from './utils/ist';

export function createApp(db: Database.Database) {
  const app = express();
  app.use(cors());
  app.use(
    express.json({
      limit: '10mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  const uploadsDir = path.resolve(process.cwd(), 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  app.use('/uploads', express.static(uploadsDir));

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || '.jpg';
      cb(null, `${Date.now()}_${uuidv4().slice(0, 8)}${ext}`);
    },
  });
  const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

  const adminPublicDir = path.resolve(process.cwd(), 'public', 'admin');
  if (fs.existsSync(adminPublicDir)) {
    app.use('/admin', express.static(adminPublicDir));
  }

  // Health & IST status
  app.get('/api/health', (_req, res) => {
    const settings = getSettings(db);
    res.json({
      ok: true,
      service: 'morning-dairy-backend',
      ist: getISTParts(),
      cutoff: getCutoffInfo(settings.orderCutoffTime),
      lockout: getLockoutInfo(settings.riderLockoutTime),
      settings,
    });
  });

  // ==================== AUTH ====================
  app.post('/api/auth/request-otp', (req, res) => {
    const phone = String(req.body?.phone ?? '').trim();
    if (!phone) {
      res.status(400).json({ error: 'Phone number is required' });
      return;
    }
    const mockOtp = process.env.MOCK_OTP || '123456';
    const user = db.prepare('SELECT id, role, name FROM users WHERE phone = ?').get(phone) as any;
    res.json({
      ok: true,
      phone,
      existingUser: Boolean(user),
      role: user?.role ?? 'CONSUMER',
      hintOtp: mockOtp,
      message: `OTP sent to ${phone} (demo OTP: ${mockOtp})`,
    });
  });

  app.post('/api/auth/verify-otp', (req, res) => {
    const phone = String(req.body?.phone ?? '').trim();
    const otp = String(req.body?.otp ?? '').trim();
    const name = String(req.body?.name ?? '').trim();
    const address = String(req.body?.address ?? '').trim();
    const referralCodeInput = String(req.body?.referralCode ?? '').trim().toUpperCase();
    const mockOtp = process.env.MOCK_OTP || '123456';

    if (!phone || otp !== mockOtp) {
      res.status(401).json({ error: `Invalid phone or OTP (use ${mockOtp})` });
      return;
    }

    let user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone) as any;
    if (!user) {
      // Self-register as new CONSUMER
      const newId = uuidv4();
      const nowIso = getISTParts().fullIsoIst;
      const defaultRider = db
        .prepare("SELECT id FROM users WHERE role = 'RIDER' AND is_active = 1 ORDER BY created_at ASC LIMIT 1")
        .get() as { id: string } | undefined;

      let referrerId: string | null = null;
      if (referralCodeInput) {
        const refUser = db
          .prepare("SELECT id FROM users WHERE referral_code = ? AND role = 'CONSUMER'")
          .get(referralCodeInput) as { id: string } | undefined;
        referrerId = refUser?.id ?? null;
      }

      const refCode = `DAIRY${phone.slice(-4)}${Math.floor(10 + Math.random() * 89)}`;
      db.prepare(
        `INSERT INTO users
          (id, role, name, phone, address, lat, lng, delivery_instructions, assigned_rider_id, route_order,
           wallet_balance_paise, referral_code, referred_by_user_id, created_at)
         VALUES (?, 'CONSUMER', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      ).run(
        newId,
        name || `Customer ${phone.slice(-4)}`,
        phone,
        address || 'HSR Layout Sector 2, Bengaluru',
        12.9121,
        77.6446,
        'Leave at door',
        defaultRider?.id ?? null,
        99,
        refCode,
        referrerId,
        nowIso
      );
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(newId);
    }

    const token = signToken({
      userId: user.id,
      role: user.role,
      phone: user.phone,
      name: user.name,
    });

    res.json({
      token,
      user: sanitizeUser(user),
    });
  });

  app.post('/api/auth/admin-login', (req, res) => {
    const identifier = String(req.body?.email || req.body?.phone || '').trim();
    const password = String(req.body?.password || '').trim();
    if (!identifier || !password) {
      res.status(400).json({ error: 'Email/phone and password are required' });
      return;
    }

    const passwordHash = crypto.createHash('sha256').update(password).digest('hex');
    const user = db
      .prepare("SELECT * FROM users WHERE role = 'ADMIN' AND (email = ? OR phone = ?) AND password_hash = ?")
      .get(identifier, identifier, passwordHash) as any;

    if (!user) {
      res.status(401).json({ error: 'Invalid admin credentials' });
      return;
    }

    const token = signToken({
      userId: user.id,
      role: user.role,
      phone: user.phone,
      name: user.name,
    });
    res.json({ token, user: sanitizeUser(user) });
  });

  app.get('/api/me', requireAuth, (req, res) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.auth!.userId) as any;
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const settings = getSettings(db);
    res.json({
      user: sanitizeUser(user),
      cutoff: getCutoffInfo(settings.orderCutoffTime),
      lockout: getLockoutInfo(settings.riderLockoutTime),
      settings,
    });
  });

  app.patch('/api/me/instructions', requireAuth, (req, res) => {
    const instructions = String(req.body?.deliveryInstructions ?? '').trim();
    if (!instructions) {
      res.status(400).json({ error: 'Delivery instructions are required' });
      return;
    }
    db.prepare('UPDATE users SET delivery_instructions = ? WHERE id = ?').run(instructions, req.auth!.userId);
    db.prepare("UPDATE subscriptions SET delivery_instructions = ? WHERE user_id = ? AND status = 'ACTIVE'").run(
      instructions,
      req.auth!.userId
    );
    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    syncDeliveriesForDate(db, cutoff.tomorrowStr);
    res.json({ ok: true, deliveryInstructions: instructions });
  });

  // ==================== UPLOADS ====================
  app.post('/api/upload', requireAuth, upload.single('file'), (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'No file uploaded' });
      return;
    }
    res.json({ url: `/uploads/${req.file.filename}` });
  });

  // ==================== PRODUCTS ====================
  app.get('/api/products', (_req, res) => {
    const includeInactive = _req.query.all === 'true';
    const rows = includeInactive
      ? db.prepare('SELECT * FROM products ORDER BY category ASC, name ASC').all()
      : db.prepare('SELECT * FROM products WHERE is_active = 1 ORDER BY category ASC, name ASC').all();
    res.json({ products: rows });
  });

  // ==================== CONSUMER: SUBSCRIPTIONS & ADDONS ====================
  app.get('/api/consumer/home', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const userId = req.auth!.userId;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);

    syncDeliveriesForDate(db, cutoff.todayStr);
    syncDeliveriesForDate(db, cutoff.tomorrowStr);
    enforceRiderLockoutSweep(db);

    const subscriptions = db
      .prepare(
        `SELECT s.*, p.name as product_name, p.unit as product_unit, p.price_paise, p.emoji
         FROM subscriptions s
         JOIN products p ON p.id = s.product_id
         WHERE s.user_id = ? AND s.status = 'ACTIVE'
         ORDER BY s.created_at DESC`
      )
      .all(userId);

    const tomorrowItems = computeUserItemsForDate(db, userId, cutoff.tomorrowStr);
    const todayDelivery = db
      .prepare('SELECT * FROM deliveries WHERE user_id = ? AND delivery_date = ?')
      .get(userId, cutoff.todayStr) as any;

    const tomorrowSkips = db
      .prepare('SELECT subscription_id FROM subscription_skips WHERE user_id = ? AND skip_date = ?')
      .all(userId, cutoff.tomorrowStr) as Array<{ subscription_id: string }>;

    const addons = db
      .prepare(
        `SELECT a.*, p.name as product_name, p.unit as product_unit, p.price_paise, p.emoji
         FROM one_time_addons a
         JOIN products p ON p.id = a.product_id
         WHERE a.user_id = ? AND a.delivery_date >= ? AND a.status != 'CANCELLED'
         ORDER BY a.delivery_date ASC`
      )
      .all(userId, cutoff.todayStr);

    const walletCoverage = getWalletCoverageInfo(db, userId);
    const gamification = getUserGamification(db, userId);
    const offers = db
      .prepare('SELECT * FROM offers WHERE is_active = 1 AND start_date <= ? AND end_date >= ?')
      .all(cutoff.todayStr, cutoff.todayStr);
    const notifications = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 15')
      .all(userId);

    res.json({
      user: sanitizeUser(user),
      cutoff,
      walletCoverage,
      gamification,
      subscriptions,
      tomorrowSkips: tomorrowSkips.map((s) => s.subscription_id),
      tomorrowItems,
      todayDelivery: todayDelivery ? { ...todayDelivery, items: JSON.parse(todayDelivery.items_json) } : null,
      addons,
      offers,
      notifications,
    });
  });

  app.post('/api/subscriptions', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const userId = req.auth!.userId;
    const { productId, quantity, frequency, weekdays, startDate, deliveryInstructions } = req.body ?? {};
    if (!productId || !quantity || !frequency) {
      res.status(400).json({ error: 'productId, quantity, and frequency are required' });
      return;
    }

    const product = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(productId) as any;
    if (!product) {
      res.status(404).json({ error: 'Active product not found' });
      return;
    }

    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    const requestedStart = String(startDate || cutoff.earliestEditableDate);
    let effectiveStart = requestedStart;
    let adjustedForCutoff = false;

    if (requestedStart <= cutoff.tomorrowStr && cutoff.isTomorrowLocked) {
      effectiveStart = cutoff.dayAfterTomorrowStr;
      adjustedForCutoff = true;
    } else if (requestedStart <= cutoff.todayStr) {
      effectiveStart = cutoff.earliestEditableDate;
    }

    const subId = uuidv4();
    const nowIso = getISTParts().fullIsoIst;
    const weekdaysJson = frequency === 'WEEKDAYS' ? JSON.stringify(weekdays || [1, 2, 3, 4, 5]) : null;

    db.prepare(
      `INSERT INTO subscriptions
        (id, user_id, product_id, quantity, frequency, weekdays_json, start_date, delivery_instructions, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
    ).run(
      subId,
      userId,
      productId,
      Math.max(1, Number(quantity)),
      frequency,
      weekdaysJson,
      effectiveStart,
      deliveryInstructions || null,
      nowIso,
      nowIso
    );

    if (deliveryInstructions) {
      db.prepare('UPDATE users SET delivery_instructions = ? WHERE id = ?').run(deliveryInstructions, userId);
    }

    syncDeliveriesForDate(db, cutoff.tomorrowStr);
    syncDeliveriesForDate(db, cutoff.dayAfterTomorrowStr);

    const sub = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(subId);
    res.status(201).json({
      subscription: sub,
      adjustedForCutoff,
      cutoff,
      message: adjustedForCutoff
        ? `Orders for tomorrow locked at ${settings.orderCutoffTime} IST. Your subscription starts on ${effectiveStart}.`
        : `Subscription created starting ${effectiveStart}.`,
    });
  });

  app.post('/api/subscriptions/:id/skip-tomorrow', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const userId = req.auth!.userId;
    const sub = db.prepare('SELECT * FROM subscriptions WHERE id = ? AND user_id = ?').get(req.params.id, userId) as any;
    if (!sub) {
      res.status(404).json({ error: 'Subscription not found' });
      return;
    }

    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    const targetDate = cutoff.isTomorrowLocked ? cutoff.dayAfterTomorrowStr : cutoff.tomorrowStr;
    const nowIso = cutoff.nowIst;

    db.prepare(
      `INSERT OR IGNORE INTO subscription_skips (id, subscription_id, user_id, skip_date, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(uuidv4(), sub.id, userId, targetDate, nowIso);

    syncDeliveriesForDate(db, cutoff.tomorrowStr);
    syncDeliveriesForDate(db, cutoff.dayAfterTomorrowStr);

    res.json({
      ok: true,
      appliedToDate: targetDate,
      isAfterCutoff: cutoff.isTomorrowLocked,
      cutoff,
      message: cutoff.isTomorrowLocked
        ? `Tomorrow's orders locked at ${settings.orderCutoffTime} IST. Skip applied to day after tomorrow (${targetDate}).`
        : `Tomorrow's delivery (${targetDate}) has been skipped and removed from tomorrow's route & demand sheet.`,
    });
  });

  app.delete('/api/subscriptions/:id/skip', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const userId = req.auth!.userId;
    const date = String(req.query.date || '');
    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    if (date <= cutoff.tomorrowStr && cutoff.isTomorrowLocked) {
      res.status(400).json({ error: `Cannot unskip ${date} after ${settings.orderCutoffTime} IST cutoff.` });
      return;
    }
    db.prepare('DELETE FROM subscription_skips WHERE subscription_id = ? AND user_id = ? AND skip_date = ?').run(
      req.params.id,
      userId,
      date
    );
    syncDeliveriesForDate(db, date);
    res.json({ ok: true });
  });

  app.patch('/api/subscriptions/:id', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const userId = req.auth!.userId;
    const sub = db.prepare('SELECT * FROM subscriptions WHERE id = ? AND user_id = ?').get(req.params.id, userId) as any;
    if (!sub) {
      res.status(404).json({ error: 'Subscription not found' });
      return;
    }

    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    const nowIso = cutoff.nowIst;

    const { quantity, pauseStart, pauseEnd, clearPause, deliveryInstructions, status } = req.body ?? {};
    let effectivePauseStart = pauseStart !== undefined ? pauseStart : sub.pause_start;
    let effectivePauseEnd = pauseEnd !== undefined ? pauseEnd : sub.pause_end;
    let adjustedForCutoff = false;

    if (clearPause) {
      effectivePauseStart = null;
      effectivePauseEnd = null;
    } else if (pauseStart && pauseStart <= cutoff.tomorrowStr && cutoff.isTomorrowLocked) {
      effectivePauseStart = cutoff.dayAfterTomorrowStr;
      adjustedForCutoff = true;
      if (effectivePauseEnd && effectivePauseEnd < effectivePauseStart) {
        effectivePauseEnd = effectivePauseStart;
      }
    }

    if (quantity !== undefined && cutoff.isTomorrowLocked) {
      adjustedForCutoff = true;
    }

    const nextQuantity = quantity !== undefined ? Math.max(1, Number(quantity)) : sub.quantity;
    const nextStatus = status === 'CANCELLED' ? 'CANCELLED' : sub.status;
    const nextInstructions = deliveryInstructions !== undefined ? deliveryInstructions : sub.delivery_instructions;

    db.prepare(
      `UPDATE subscriptions
       SET quantity = ?, pause_start = ?, pause_end = ?, delivery_instructions = ?, status = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextQuantity, effectivePauseStart, effectivePauseEnd, nextInstructions, nextStatus, nowIso, sub.id);

    // Note: if past cutoff, do NOT alter tomorrow's locked deliveries for quantity/cancel changes
    if (!cutoff.isTomorrowLocked) {
      syncDeliveriesForDate(db, cutoff.tomorrowStr);
    }
    syncDeliveriesForDate(db, cutoff.dayAfterTomorrowStr);

    const updated = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(sub.id);
    res.json({
      subscription: updated,
      adjustedForCutoff,
      cutoff,
      message: adjustedForCutoff
        ? `Cutoff (${settings.orderCutoffTime} IST) has passed for tomorrow. Changes apply from ${cutoff.dayAfterTomorrowStr}.`
        : `Subscription updated for ${cutoff.tomorrowStr} onwards.`,
    });
  });

  app.post('/api/addons', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const userId = req.auth!.userId;
    const { productId, quantity, deliveryDate } = req.body ?? {};
    if (!productId || !quantity) {
      res.status(400).json({ error: 'productId and quantity are required' });
      return;
    }
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND is_active = 1').get(productId) as any;
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    let targetDate = String(deliveryDate || cutoff.earliestEditableDate);
    let adjustedForCutoff = false;
    if (targetDate <= cutoff.tomorrowStr && cutoff.isTomorrowLocked) {
      targetDate = cutoff.dayAfterTomorrowStr;
      adjustedForCutoff = true;
    } else if (targetDate <= cutoff.todayStr) {
      targetDate = cutoff.earliestEditableDate;
    }

    const id = uuidv4();
    const nowIso = cutoff.nowIst;
    db.prepare(
      `INSERT INTO one_time_addons (id, user_id, product_id, quantity, delivery_date, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'SCHEDULED', ?)`
    ).run(id, userId, productId, Math.max(1, Number(quantity)), targetDate, nowIso);

    syncDeliveriesForDate(db, targetDate);

    res.status(201).json({
      addon: db.prepare('SELECT * FROM one_time_addons WHERE id = ?').get(id),
      adjustedForCutoff,
      targetDate,
      message: adjustedForCutoff
        ? `Tomorrow's orders locked at ${settings.orderCutoffTime} IST. Add-on scheduled for ${targetDate}.`
        : `Add-on scheduled for ${targetDate}!`,
    });
  });

  app.get('/api/consumer/calendar', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const todayStr = getISTParts().dateStr;
    const month = String(req.query.month || todayStr.slice(0, 7));
    res.json(getConsumerCalendar(db, req.auth!.userId, month));
  });

  // ==================== CONSUMER: WALLET & RAZORPAY ====================
  app.get('/api/wallet', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const userId = req.auth!.userId;
    const coverage = getWalletCoverageInfo(db, userId);
    const transactions = db
      .prepare('SELECT * FROM wallet_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 60')
      .all(userId);
    const month = String(req.query.month || getISTParts().dateStr.slice(0, 7));
    const statement = getMonthlyStatement(db, userId, month);
    res.json({ coverage, transactions, statement });
  });

  app.get('/api/wallet/recharge/preview', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const amountPaise = Number(req.query.amountPaise || 0);
    res.json(previewRechargeOffer(db, req.auth!.userId, amountPaise));
  });

  app.post('/api/wallet/recharge/create-order', requireAuth, requireRole('CONSUMER'), async (req, res) => {
    try {
      const amountPaise = Number(req.body?.amountPaise || 0);
      const method = req.body?.method === 'CARD' ? 'CARD' : 'UPI';
      const order = await createRechargeOrder(db, req.auth!.userId, amountPaise, method);
      res.json(order);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/wallet/recharge/verify', requireAuth, requireRole('CONSUMER'), (req, res) => {
    try {
      const { razorpayOrderId, razorpayPaymentId, razorpaySignature, method } = req.body ?? {};
      if (!razorpayOrderId || !razorpayPaymentId) {
        res.status(400).json({ error: 'razorpayOrderId and razorpayPaymentId are required' });
        return;
      }
      const result = verifyAndCreditRecharge(db, {
        userId: req.auth!.userId,
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
        method,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/webhooks/razorpay', (req: any, res) => {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || '';
    const sigHeader = String(req.headers['x-razorpay-signature'] || '');
    if (webhookSecret) {
      const expected = crypto.createHmac('sha256', webhookSecret).update(req.rawBody || '').digest('hex');
      if (sigHeader !== expected) {
        res.status(401).json({ error: 'Invalid webhook signature' });
        return;
      }
    }

    const paymentEntity = req.body?.payload?.payment?.entity;
    if (req.body?.event === 'payment.captured' && paymentEntity) {
      try {
        const result = verifyAndCreditRecharge(db, {
          razorpayOrderId: paymentEntity.order_id,
          razorpayPaymentId: paymentEntity.id,
          method: paymentEntity.method?.toUpperCase() === 'CARD' ? 'CARD' : 'UPI',
          skipSignatureForWebhook: true,
        });
        res.json({ ok: true, result });
        return;
      } catch (err: any) {
        res.status(400).json({ error: err.message });
        return;
      }
    }
    res.json({ ok: true, ignored: true });
  });

  // ==================== CONSUMER: COMPLAINTS & NOTIFICATIONS ====================
  app.get('/api/complaints', requireAuth, (req, res) => {
    if (req.auth!.role === 'ADMIN') {
      const rows = db
        .prepare(
          `SELECT c.*, u.name as customer_name, u.phone as customer_phone
           FROM complaints c
           JOIN users u ON u.id = c.user_id
           ORDER BY c.created_at DESC`
        )
        .all();
      res.json({ complaints: rows });
      return;
    }
    const rows = db
      .prepare('SELECT * FROM complaints WHERE user_id = ? ORDER BY created_at DESC')
      .all(req.auth!.userId);
    res.json({ complaints: rows });
  });

  app.post('/api/complaints', requireAuth, requireRole('CONSUMER'), (req, res) => {
    const { deliveryId, category, description, photoUrl } = req.body ?? {};
    if (!category || !description) {
      res.status(400).json({ error: 'category and description are required' });
      return;
    }
    const id = uuidv4();
    const nowIso = getISTParts().fullIsoIst;
    db.prepare(
      `INSERT INTO complaints (id, user_id, delivery_id, category, description, photo_url, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?)`
    ).run(id, req.auth!.userId, deliveryId || null, category, description, photoUrl || null, nowIso);
    res.status(201).json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(id) });
  });

  app.post('/api/notifications/mark-read', requireAuth, (req, res) => {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.auth!.userId);
    res.json({ ok: true });
  });

  // ==================== RIDER ====================
  app.get('/api/rider/route', requireAuth, requireRole('RIDER'), (req, res) => {
    const route = getRiderRoute(db, req.auth!.userId);
    // Rider leaderboard (good-to-have)
    const leaderboard = db
      .prepare(
        `SELECT r.id, r.name,
                COUNT(CASE WHEN d.status = 'DELIVERED' THEN 1 END) as delivered_count,
                COUNT(d.id) as total_count,
                MAX(d.delivered_at) as last_delivery_at
         FROM users r
         LEFT JOIN deliveries d ON d.rider_id = r.id AND d.delivery_date = ?
         WHERE r.role = 'RIDER' AND r.is_active = 1
         GROUP BY r.id`
      )
      .all(route.routeDate);
    res.json({ ...route, leaderboard });
  });

  app.post('/api/rider/route/reorder', requireAuth, requireRole('RIDER'), (req, res) => {
    const orderedIds: string[] = Array.isArray(req.body?.orderedDeliveryIds) ? req.body.orderedDeliveryIds : [];
    const updateDelivery = db.prepare('UPDATE deliveries SET route_order = ? WHERE id = ? AND rider_id = ?');
    const updateUser = db.prepare(
      'UPDATE users SET route_order = ? WHERE id = (SELECT user_id FROM deliveries WHERE id = ?)'
    );
    const tx = db.transaction(() => {
      orderedIds.forEach((id, index) => {
        updateDelivery.run(index + 1, id, req.auth!.userId);
        updateUser.run(index + 1, id);
      });
    });
    tx();
    res.json({ ok: true });
  });

  app.post('/api/rider/deliveries/:id/mark', requireAuth, requireRole('RIDER'), (req, res) => {
    try {
      const result = markDeliveryStop(db, {
        deliveryId: String(req.params.id),
        riderId: req.auth!.userId,
        action: req.body?.action,
        notDeliveredReason: req.body?.notDeliveredReason,
        proofPhotoUrl: req.body?.proofPhotoUrl,
        proofLat: req.body?.proofLat,
        proofLng: req.body?.proofLng,
        proofCapturedAt: req.body?.proofCapturedAt,
        bottlesCollected: req.body?.bottlesCollected,
        codCollectedPaise: req.body?.codCollectedPaise,
        idempotencyKey: req.body?.idempotencyKey,
        offlineSync: req.body?.offlineSync,
      });
      res.json(result);
    } catch (err: any) {
      if (err instanceof LockoutError) {
        res.status(403).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/rider/sync-batch', requireAuth, requireRole('RIDER'), (req, res) => {
    const actions: any[] = Array.isArray(req.body?.actions) ? req.body.actions : [];
    const results = actions.map((item) => {
      try {
        const resItem = markDeliveryStop(db, {
          deliveryId: item.deliveryId,
          riderId: req.auth!.userId,
          action: item.action,
          notDeliveredReason: item.notDeliveredReason,
          proofPhotoUrl: item.proofPhotoUrl,
          proofLat: item.proofLat,
          proofLng: item.proofLng,
          proofCapturedAt: item.proofCapturedAt,
          bottlesCollected: item.bottlesCollected,
          codCollectedPaise: item.codCollectedPaise,
          idempotencyKey: item.idempotencyKey,
          offlineSync: item.offlineSync,
        });
        return { idempotencyKey: item.idempotencyKey, deliveryId: item.deliveryId, ok: true, ...resItem };
      } catch (err: any) {
        return {
          idempotencyKey: item.idempotencyKey,
          deliveryId: item.deliveryId,
          ok: false,
          code: err instanceof LockoutError ? err.code : 'ERROR',
          error: err.message,
        };
      }
    });
    res.json({ results });
  });

  // ==================== ADMIN ====================
  app.get('/api/admin/dashboard', requireAuth, requireRole('ADMIN'), (_req, res) => {
    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    const lockout = getLockoutInfo(settings.riderLockoutTime);

    syncDeliveriesForDate(db, cutoff.todayStr);
    syncDeliveriesForDate(db, cutoff.tomorrowStr);
    enforceRiderLockoutSweep(db);

    const routeStats = db
      .prepare(
        `SELECT r.id as rider_id, r.name as rider_name, r.phone as rider_phone,
                COUNT(d.id) as total_stops,
                COUNT(CASE WHEN d.status = 'DELIVERED' THEN 1 END) as delivered_count,
                COUNT(CASE WHEN d.status = 'PENDING' THEN 1 END) as pending_count,
                COUNT(CASE WHEN d.status = 'NOT_DELIVERED' THEN 1 END) as not_delivered_count,
                COALESCE(SUM(CASE WHEN d.status = 'DELIVERED' THEN d.total_amount_paise ELSE 0 END), 0) as revenue_paise
         FROM users r
         LEFT JOIN deliveries d ON d.rider_id = r.id AND d.delivery_date = ?
         WHERE r.role = 'RIDER'
         GROUP BY r.id
         ORDER BY r.name ASC`
      )
      .all(cutoff.todayStr) as any[];

    const todayTotals = routeStats.reduce(
      (acc, r) => ({
        total: acc.total + r.total_stops,
        delivered: acc.delivered + r.delivered_count,
        pending: acc.pending + r.pending_count,
        notDelivered: acc.notDelivered + r.not_delivered_count,
        revenuePaise: acc.revenuePaise + r.revenue_paise,
      }),
      { total: 0, delivered: 0, pending: 0, notDelivered: 0, revenuePaise: 0 }
    );

    const fulfillmentRatePct =
      todayTotals.total > 0 ? Number(((todayTotals.delivered / todayTotals.total) * 100).toFixed(1)) : 100;

    // 7-day report
    const sevenDaysAgo = addDaysToDateStr(cutoff.todayStr, -6);
    const dailyReports = db
      .prepare(
        `SELECT delivery_date,
                COUNT(*) as total_stops,
                COUNT(CASE WHEN status = 'DELIVERED' THEN 1 END) as delivered_count,
                COUNT(CASE WHEN status = 'NOT_DELIVERED' THEN 1 END) as not_delivered_count,
                COALESCE(SUM(CASE WHEN status = 'DELIVERED' THEN total_amount_paise ELSE 0 END), 0) as revenue_paise
         FROM deliveries
         WHERE delivery_date >= ? AND delivery_date <= ?
         GROUP BY delivery_date
         ORDER BY delivery_date ASC`
      )
      .all(sevenDaysAgo, cutoff.todayStr);

    const openComplaintsCount = (
      db.prepare("SELECT COUNT(*) as cnt FROM complaints WHERE status = 'OPEN'").get() as { cnt: number }
    ).cnt;

    const tomorrowDemand = getDemandSheetForDate(db, cutoff.tomorrowStr);

    res.json({
      cutoff,
      lockout,
      settings,
      todayTotals: { ...todayTotals, fulfillmentRatePct },
      routeStats,
      tomorrowDemand,
      dailyReports,
      openComplaintsCount,
    });
  });

  app.get('/api/admin/demand', requireAuth, requireRole('ADMIN'), (req, res) => {
    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    const targetDate = String(req.query.date || cutoff.tomorrowStr);
    const demand = getDemandSheetForDate(db, targetDate);
    res.json({
      ...demand,
      isLocked: targetDate <= cutoff.tomorrowStr ? cutoff.isTomorrowLocked : false,
      cutoff,
    });
  });

  app.get('/api/admin/demand/csv', requireAuth, requireRole('ADMIN'), (req, res) => {
    const settings = getSettings(db);
    const cutoff = getCutoffInfo(settings.orderCutoffTime);
    const targetDate = String(req.query.date || cutoff.tomorrowStr);
    const demand = getDemandSheetForDate(db, targetDate);

    const lines = ['Product,Unit,Subscription Units,Add-on Units,Total Quantity,Estimated Value (INR)'];
    for (const p of demand.products) {
      lines.push(
        `"${p.name.replace(/"/g, '""')}","${p.unit}",${p.subscriptionUnits},${p.addonUnits},${p.totalQuantity},${(
          p.totalValuePaise / 100
        ).toFixed(2)}`
      );
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="demand-sheet-${targetDate}.csv"`);
    res.send(lines.join('\n'));
  });

  app.post('/api/admin/products', requireAuth, requireRole('ADMIN'), (req, res) => {
    const { name, unit, category, pricePaise, isReturnableBottle, emoji, description } = req.body ?? {};
    if (!name || !unit || !pricePaise) {
      res.status(400).json({ error: 'name, unit, and pricePaise are required' });
      return;
    }
    const id = uuidv4();
    const nowIso = getISTParts().fullIsoIst;
    db.prepare(
      `INSERT INTO products (id, name, unit, category, price_paise, is_returnable_bottle, is_active, emoji, description, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    ).run(
      id,
      name,
      unit,
      category || 'MILK',
      Math.round(Number(pricePaise)),
      isReturnableBottle ? 1 : 0,
      emoji || '🥛',
      description || '',
      nowIso
    );
    res.status(201).json({ product: db.prepare('SELECT * FROM products WHERE id = ?').get(id) });
  });

  app.patch('/api/admin/products/:id', requireAuth, requireRole('ADMIN'), (req, res) => {
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    const { name, unit, category, pricePaise, isActive, isReturnableBottle, emoji, description } = req.body ?? {};
    db.prepare(
      `UPDATE products
       SET name = ?, unit = ?, category = ?, price_paise = ?, is_active = ?, is_returnable_bottle = ?, emoji = ?, description = ?
       WHERE id = ?`
    ).run(
      name ?? existing.name,
      unit ?? existing.unit,
      category ?? existing.category,
      pricePaise !== undefined ? Math.round(Number(pricePaise)) : existing.price_paise,
      isActive !== undefined ? (isActive ? 1 : 0) : existing.is_active,
      isReturnableBottle !== undefined ? (isReturnableBottle ? 1 : 0) : existing.is_returnable_bottle,
      emoji ?? existing.emoji,
      description ?? existing.description,
      existing.id
    );
    res.json({ product: db.prepare('SELECT * FROM products WHERE id = ?').get(existing.id) });
  });

  app.get('/api/admin/customers', requireAuth, requireRole('ADMIN'), (_req, res) => {
    const customers = db
      .prepare(
        `SELECT u.*, r.name as rider_name
         FROM users u
         LEFT JOIN users r ON r.id = u.assigned_rider_id
         WHERE u.role = 'CONSUMER'
         ORDER BY u.name ASC`
      )
      .all() as any[];

    const subs = db
      .prepare(
        `SELECT s.*, p.name as product_name, p.unit as product_unit, p.price_paise
         FROM subscriptions s
         JOIN products p ON p.id = s.product_id
         WHERE s.status = 'ACTIVE'`
      )
      .all() as any[];

    const subsByUser = new Map<string, any[]>();
    for (const s of subs) {
      const arr = subsByUser.get(s.user_id) ?? [];
      arr.push(s);
      subsByUser.set(s.user_id, arr);
    }

    res.json({
      customers: customers.map((c) => ({
        ...sanitizeUser(c),
        rider_name: c.rider_name,
        subscriptions: subsByUser.get(c.id) ?? [],
      })),
    });
  });

  app.post('/api/admin/customers/:id/wallet', requireAuth, requireRole('ADMIN'), (req, res) => {
    const { type, amountPaise, reason } = req.body ?? {};
    if (!reason || !String(reason).trim()) {
      res.status(400).json({ error: 'Reason is required for manual wallet adjustment' });
      return;
    }
    if (!['CREDIT', 'DEBIT'].includes(type) || !amountPaise || Number(amountPaise) <= 0) {
      res.status(400).json({ error: 'Valid type (CREDIT|DEBIT) and positive amountPaise are required' });
      return;
    }
    try {
      const result = applyWalletTransaction(db, {
        userId: String(req.params.id),
        type: type === 'CREDIT' ? 'ADMIN_CREDIT' : 'ADMIN_DEBIT',
        amountPaise: Math.round(Number(amountPaise)),
        title: `Admin ${type === 'CREDIT' ? 'Credit' : 'Debit'}`,
        description: String(reason).trim(),
        allowNegative: false,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/admin/riders', requireAuth, requireRole('ADMIN'), (_req, res) => {
    const todayStr = getISTParts().dateStr;
    const riders = db.prepare("SELECT * FROM users WHERE role = 'RIDER' ORDER BY name ASC").all() as any[];
    const customers = db
      .prepare("SELECT id, name, phone, address, assigned_rider_id, route_order FROM users WHERE role = 'CONSUMER'")
      .all() as any[];

    const stops = db
      .prepare('SELECT rider_id, status FROM deliveries WHERE delivery_date = ?')
      .all(todayStr) as Array<{ rider_id: string; status: string }>;

    res.json({
      riders: riders.map((r) => {
        const assignedCustomers = customers.filter((c) => c.assigned_rider_id === r.id);
        const rStops = stops.filter((s) => s.rider_id === r.id);
        return {
          ...sanitizeUser(r),
          assignedCustomersCount: assignedCustomers.length,
          assignedCustomers,
          todayStats: {
            total: rStops.length,
            delivered: rStops.filter((s) => s.status === 'DELIVERED').length,
            pending: rStops.filter((s) => s.status === 'PENDING').length,
            notDelivered: rStops.filter((s) => s.status === 'NOT_DELIVERED').length,
          },
        };
      }),
    });
  });

  app.post('/api/admin/riders', requireAuth, requireRole('ADMIN'), (req, res) => {
    const { name, phone } = req.body ?? {};
    if (!name || !phone) {
      res.status(400).json({ error: 'name and phone are required' });
      return;
    }
    const existing = db.prepare('SELECT id FROM users WHERE phone = ?').get(String(phone).trim());
    if (existing) {
      res.status(409).json({ error: 'Phone number already registered' });
      return;
    }
    const id = uuidv4();
    const nowIso = getISTParts().fullIsoIst;
    db.prepare(
      `INSERT INTO users (id, role, name, phone, created_at) VALUES (?, 'RIDER', ?, ?, ?)`
    ).run(id, String(name).trim(), String(phone).trim(), nowIso);
    res.status(201).json({ rider: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
  });

  app.post('/api/admin/riders/:riderId/assign-customers', requireAuth, requireRole('ADMIN'), (req, res) => {
    const customerIds: string[] = Array.isArray(req.body?.customerIds) ? req.body.customerIds : [];
    const rider = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'RIDER'").get(req.params.riderId);
    if (!rider) {
      res.status(404).json({ error: 'Rider not found' });
      return;
    }
    const stmt = db.prepare('UPDATE users SET assigned_rider_id = ?, route_order = ? WHERE id = ? AND role = \'CONSUMER\'');
    const tx = db.transaction(() => {
      customerIds.forEach((cid, idx) => stmt.run(req.params.riderId, idx + 1, cid));
    });
    tx();
    const todayStr = getISTParts().dateStr;
    const tomorrowStr = addDaysToDateStr(todayStr, 1);
    syncDeliveriesForDate(db, todayStr);
    syncDeliveriesForDate(db, tomorrowStr);
    res.json({ ok: true, assignedCount: customerIds.length });
  });

  app.get('/api/admin/offers', requireAuth, requireRole('ADMIN'), (_req, res) => {
    res.json({ offers: listOffersWithStats(db) });
  });

  app.post('/api/admin/offers', requireAuth, requireRole('ADMIN'), (req, res) => {
    const { title, description, type, value, minAmountPaise, firstNDays, eligibility, startDate, endDate, usageLimitPerCustomer } =
      req.body ?? {};
    if (!title || !type || value === undefined || !startDate || !endDate) {
      res.status(400).json({ error: 'title, type, value, startDate, and endDate are required' });
      return;
    }
    const id = uuidv4();
    const nowIso = getISTParts().fullIsoIst;
    db.prepare(
      `INSERT INTO offers
        (id, title, description, type, value, min_amount_paise, first_n_days, eligibility, start_date, end_date, usage_limit_per_customer, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      title,
      description || title,
      type,
      Math.round(Number(value)),
      Math.round(Number(minAmountPaise || 0)),
      Math.round(Number(firstNDays || 0)),
      eligibility || 'ALL',
      startDate,
      endDate,
      Math.max(1, Number(usageLimitPerCustomer || 1)),
      nowIso
    );
    res.status(201).json({ offer: db.prepare('SELECT * FROM offers WHERE id = ?').get(id) });
  });

  app.patch('/api/admin/offers/:id', requireAuth, requireRole('ADMIN'), (req, res) => {
    const existing = db.prepare('SELECT * FROM offers WHERE id = ?').get(req.params.id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Offer not found' });
      return;
    }
    const { title, description, value, minAmountPaise, firstNDays, eligibility, startDate, endDate, usageLimitPerCustomer, isActive } =
      req.body ?? {};
    db.prepare(
      `UPDATE offers
       SET title = ?, description = ?, value = ?, min_amount_paise = ?, first_n_days = ?, eligibility = ?,
           start_date = ?, end_date = ?, usage_limit_per_customer = ?, is_active = ?
       WHERE id = ?`
    ).run(
      title ?? existing.title,
      description ?? existing.description,
      value !== undefined ? Math.round(Number(value)) : existing.value,
      minAmountPaise !== undefined ? Math.round(Number(minAmountPaise)) : existing.min_amount_paise,
      firstNDays !== undefined ? Math.round(Number(firstNDays)) : existing.first_n_days,
      eligibility ?? existing.eligibility,
      startDate ?? existing.start_date,
      endDate ?? existing.end_date,
      usageLimitPerCustomer !== undefined ? Math.max(1, Number(usageLimitPerCustomer)) : existing.usage_limit_per_customer,
      isActive !== undefined ? (isActive ? 1 : 0) : existing.is_active,
      existing.id
    );
    res.json({ offer: db.prepare('SELECT * FROM offers WHERE id = ?').get(existing.id) });
  });

  app.post('/api/admin/complaints/:id/resolve', requireAuth, requireRole('ADMIN'), (req, res) => {
    const complaint = db.prepare('SELECT * FROM complaints WHERE id = ?').get(req.params.id) as any;
    if (!complaint) {
      res.status(404).json({ error: 'Complaint not found' });
      return;
    }
    if (complaint.status !== 'OPEN') {
      res.status(400).json({ error: 'Complaint already resolved' });
      return;
    }
    const refundPaise = Math.max(0, Math.round(Number(req.body?.refundPaise || 0)));
    const adminNote = String(req.body?.adminNote || 'Resolved by operations team');
    const nowIso = getISTParts().fullIsoIst;

    const tx = db.transaction(() => {
      const nextStatus = refundPaise > 0 ? 'REFUNDED' : 'RESOLVED';
      db.prepare(
        `UPDATE complaints SET status = ?, refund_paise = ?, admin_note = ?, resolved_at = ? WHERE id = ?`
      ).run(nextStatus, refundPaise, adminNote, nowIso, complaint.id);

      if (refundPaise > 0) {
        applyWalletTransaction(db, {
          userId: complaint.user_id,
          type: 'REFUND',
          amountPaise: refundPaise,
          title: `Refund for ${complaint.category.replace(/_/g, ' ')}`,
          description: adminNote,
          referenceId: complaint.id,
          idempotencyKey: `complaint_refund_${complaint.id}`,
        });
      }

      db.prepare(
        `INSERT INTO notifications (id, user_id, title, body, type, created_at)
         VALUES (?, ?, ?, ?, 'OFFER', ?)`
      ).run(
        uuidv4(),
        complaint.user_id,
        'Complaint Update',
        refundPaise > 0
          ? `Your complaint was resolved with a ₹${(refundPaise / 100).toFixed(0)} wallet refund.`
          : `Your complaint was resolved: ${adminNote}`,
        nowIso
      );
    });
    tx();
    res.json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaint.id) });
  });

  app.get('/api/admin/settings', requireAuth, requireRole('ADMIN'), (_req, res) => {
    res.json({ settings: getSettings(db) });
  });

  app.patch('/api/admin/settings', requireAuth, requireRole('ADMIN'), (req, res) => {
    try {
      const updated = updateSettings(db, req.body ?? {});
      res.json({ settings: updated });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  return app;
}

function sanitizeUser(user: any) {
  if (!user) return null;
  const { password_hash, ...rest } = user;
  return rest;
}
