import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export function createDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  initSchema(db);
  return db;
}

export function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK(role IN ('CONSUMER', 'RIDER', 'ADMIN')),
      name TEXT NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      email TEXT,
      password_hash TEXT,
      address TEXT,
      lat REAL,
      lng REAL,
      delivery_instructions TEXT NOT NULL DEFAULT 'Leave at door',
      assigned_rider_id TEXT REFERENCES users(id),
      route_order INTEGER NOT NULL DEFAULT 0,
      wallet_balance_paise INTEGER NOT NULL DEFAULT 0,
      bottles_due INTEGER NOT NULL DEFAULT 0,
      streak_count INTEGER NOT NULL DEFAULT 0,
      longest_streak INTEGER NOT NULL DEFAULT 0,
      last_streak_date TEXT,
      tier TEXT NOT NULL DEFAULT 'BRONZE',
      referral_code TEXT UNIQUE,
      referred_by_user_id TEXT,
      referral_rewarded INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      unit TEXT NOT NULL,
      category TEXT NOT NULL,
      price_paise INTEGER NOT NULL,
      is_returnable_bottle INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      emoji TEXT NOT NULL DEFAULT '🥛',
      description TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK(quantity >= 1),
      frequency TEXT NOT NULL CHECK(frequency IN ('DAILY', 'ALTERNATE_DAYS', 'WEEKDAYS')),
      weekdays_json TEXT,
      start_date TEXT NOT NULL,
      delivery_instructions TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'CANCELLED')),
      pause_start TEXT,
      pause_end TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscription_skips (
      id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      skip_date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(subscription_id, skip_date)
    );

    CREATE TABLE IF NOT EXISTS one_time_addons (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK(quantity >= 1),
      delivery_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK(status IN ('SCHEDULED', 'CANCELLED', 'DELIVERED', 'NOT_DELIVERED')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deliveries (
      id TEXT PRIMARY KEY,
      delivery_date TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id),
      rider_id TEXT REFERENCES users(id),
      route_order INTEGER NOT NULL DEFAULT 0,
      items_json TEXT NOT NULL,
      total_amount_paise INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'DELIVERED', 'NOT_DELIVERED')),
      not_delivered_reason TEXT,
      proof_photo_url TEXT,
      proof_lat REAL,
      proof_lng REAL,
      proof_captured_at TEXT,
      delivered_at TEXT,
      bottles_collected INTEGER NOT NULL DEFAULT 0,
      cod_collected_paise INTEGER NOT NULL DEFAULT 0,
      delivery_instructions TEXT,
      idempotency_key TEXT UNIQUE,
      synced_from_offline INTEGER NOT NULL DEFAULT 0,
      reconciliation_flag TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(delivery_date, user_id)
    );

    CREATE TABLE IF NOT EXISTS wallet_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      type TEXT NOT NULL CHECK(type IN ('CREDIT', 'DEBIT', 'OFFER', 'REFUND', 'ADMIN_CREDIT', 'ADMIN_DEBIT')),
      amount_paise INTEGER NOT NULL,
      balance_after_paise INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      reference_id TEXT,
      idempotency_key TEXT UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      razorpay_order_id TEXT UNIQUE NOT NULL,
      razorpay_payment_id TEXT UNIQUE,
      amount_paise INTEGER NOT NULL,
      bonus_paise INTEGER NOT NULL DEFAULT 0,
      offer_id TEXT,
      method TEXT,
      status TEXT NOT NULL DEFAULT 'CREATED' CHECK(status IN ('CREATED', 'PAID', 'FAILED')),
      mode TEXT NOT NULL DEFAULT 'SIMULATED',
      created_at TEXT NOT NULL,
      paid_at TEXT
    );

    CREATE TABLE IF NOT EXISTS offers (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('FIRST_N_DAYS_PRICE', 'RECHARGE_BONUS', 'PERCENT_DISCOUNT')),
      value INTEGER NOT NULL,
      min_amount_paise INTEGER NOT NULL DEFAULT 0,
      first_n_days INTEGER NOT NULL DEFAULT 0,
      eligibility TEXT NOT NULL DEFAULT 'ALL' CHECK(eligibility IN ('ALL', 'NEW_SUBSCRIBER')),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      usage_limit_per_customer INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS offer_redemptions (
      id TEXT PRIMARY KEY,
      offer_id TEXT NOT NULL REFERENCES offers(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      discount_paise INTEGER NOT NULL,
      reference_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS milestone_awards (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      milestone_days INTEGER NOT NULL,
      badge_name TEXT NOT NULL,
      reward_type TEXT NOT NULL,
      reward_value_paise INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, milestone_days)
    );

    CREATE TABLE IF NOT EXISTS complaints (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      delivery_id TEXT REFERENCES deliveries(id),
      category TEXT NOT NULL CHECK(category IN ('SPOILT', 'LEAKED', 'MISSED_DELIVERY', 'OTHER')),
      description TEXT NOT NULL,
      photo_url TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'RESOLVED', 'REFUNDED')),
      refund_paise INTEGER NOT NULL DEFAULT 0,
      admin_note TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      type TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_deliveries_date_rider ON deliveries(delivery_date, rider_id);
    CREATE INDEX IF NOT EXISTS idx_deliveries_user_date ON deliveries(user_id, delivery_date);
    CREATE INDEX IF NOT EXISTS idx_wallet_user_created ON wallet_transactions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_subs_user ON subscriptions(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_skips_sub_date ON subscription_skips(subscription_id, skip_date);
    CREATE INDEX IF NOT EXISTS idx_addons_user_date ON one_time_addons(user_id, delivery_date);
  `);

  // Seed default settings if missing
  const defaultSettings: Array<[string, string]> = [
    ['order_cutoff_time', '20:00'],
    ['rider_lockout_time', '07:00'],
    ['offline_sync_grace_minutes', '15'],
    ['low_balance_days_threshold', '2'],
  ];
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of defaultSettings) {
    insertSetting.run(k, v);
  }
}
