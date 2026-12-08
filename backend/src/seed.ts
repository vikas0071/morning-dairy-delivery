import Database from 'better-sqlite3';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { createDatabase } from './db';
import { syncDeliveriesForDate } from './services/scheduleService';
import { addDaysToDateStr, getISTParts } from './utils/ist';

export function seedDatabase(db: Database.Database, options: { reset?: boolean } = {}) {
  const existingUsers = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt;
  if (existingUsers > 0 && !options.reset) {
    return { seeded: false };
  }

  if (options.reset) {
    db.exec(`
      DELETE FROM notifications;
      DELETE FROM complaints;
      DELETE FROM milestone_awards;
      DELETE FROM offer_redemptions;
      DELETE FROM offers;
      DELETE FROM payment_orders;
      DELETE FROM wallet_transactions;
      DELETE FROM deliveries;
      DELETE FROM one_time_addons;
      DELETE FROM subscription_skips;
      DELETE FROM subscriptions;
      DELETE FROM products;
      DELETE FROM users;
    `);
  }

  const now = new Date();
  const ist = getISTParts(now);
  const todayStr = ist.dateStr;
  const nowIso = ist.fullIsoIst;

  // 1. Admin & Riders
  const adminId = 'usr_admin_1';
  const adminPwdHash = crypto.createHash('sha256').update('Admin@123').digest('hex');
  db.prepare(
    `INSERT INTO users (id, role, name, phone, email, password_hash, created_at)
     VALUES (?, 'ADMIN', 'Operations Admin', '9880099999', 'admin@morningdairy.in', ?, ?)`
  ).run(adminId, adminPwdHash, nowIso);

  const rider1Id = 'usr_rider_1';
  const rider2Id = 'usr_rider_2';
  db.prepare(
    `INSERT INTO users (id, role, name, phone, address, created_at)
     VALUES (?, 'RIDER', 'Ramesh Kumar (Koramangala)', '9880010001', 'Koramangala Hub, Bengaluru', ?)`
  ).run(rider1Id, nowIso);
  db.prepare(
    `INSERT INTO users (id, role, name, phone, address, created_at)
     VALUES (?, 'RIDER', 'Suresh Babu (Indiranagar)', '9880010002', 'Indiranagar Hub, Bengaluru', ?)`
  ).run(rider2Id, nowIso);

  // 2. Products (8 products)
  const products = [
    {
      id: 'prod_cow_milk',
      name: 'Cow Milk',
      unit: '500 ml',
      category: 'MILK',
      pricePaise: 6000,
      bottle: 1,
      emoji: '🥛',
      desc: 'Farm-fresh A1/A2 farm cow milk in returnable chilled glass bottle.',
    },
    {
      id: 'prod_buffalo_milk',
      name: 'Buffalo Milk',
      unit: '500 ml',
      category: 'MILK',
      pricePaise: 7000,
      bottle: 1,
      emoji: '🍼',
      desc: 'Rich, creamy full-fat buffalo milk ideal for tea, coffee & homemade curd.',
    },
    {
      id: 'prod_a2_milk',
      name: 'A2 Desi Cow Milk',
      unit: '500 ml',
      category: 'MILK',
      pricePaise: 8500,
      bottle: 1,
      emoji: '🐄',
      desc: 'Single-origin Gir cow A2 milk delivered within 4 hours of milking.',
    },
    {
      id: 'prod_curd',
      name: 'Fresh Curd',
      unit: '400 g',
      category: 'CURD',
      pricePaise: 4500,
      bottle: 0,
      emoji: '🥣',
      desc: 'Thick, probiotic pot-set dahi with zero preservatives.',
    },
    {
      id: 'prod_paneer',
      name: 'Malai Paneer',
      unit: '200 g',
      category: 'PANEER',
      pricePaise: 9500,
      bottle: 0,
      emoji: '🧀',
      desc: 'Soft, fresh cottage cheese pressed overnight for morning delivery.',
    },
    {
      id: 'prod_ghee',
      name: 'Pure Cow Ghee',
      unit: '500 ml',
      category: 'GHEE',
      pricePaise: 48000,
      bottle: 0,
      emoji: '🍯',
      desc: 'Traditional bilona-churned aromatic cow ghee.',
    },
    {
      id: 'prod_butter',
      name: 'White Farm Butter',
      unit: '200 g',
      category: 'BUTTER',
      pricePaise: 14000,
      bottle: 0,
      emoji: '🧈',
      desc: 'Freshly churned unsalted white makhan.',
    },
    {
      id: 'prod_buttermilk',
      name: 'Classic Buttermilk',
      unit: '250 ml',
      category: 'OTHER',
      pricePaise: 2500,
      bottle: 0,
      emoji: '🥤',
      desc: 'Lightly spiced jeera chaas.',
    },
  ];

  const insertProd = db.prepare(
    `INSERT INTO products (id, name, unit, category, price_paise, is_returnable_bottle, is_active, emoji, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
  );
  for (const p of products) {
    insertProd.run(p.id, p.name, p.unit, p.category, p.pricePaise, p.bottle, p.emoji, p.desc, nowIso);
  }

  // 3. Offers
  const offerStart = addDaysToDateStr(todayStr, -15);
  const offerEnd = addDaysToDateStr(todayStr, 90);
  const insertOffer = db.prepare(
    `INSERT INTO offers (id, title, description, type, value, min_amount_paise, first_n_days, eligibility, start_date, end_date, usage_limit_per_customer, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  );
  insertOffer.run(
    'offer_first7_rs1',
    'First 7 Days Milk at ₹1',
    'New subscribers get 1 unit of Milk/day at ₹1 for their first 7 days!',
    'FIRST_N_DAYS_PRICE',
    100,
    0,
    7,
    'NEW_SUBSCRIBER',
    offerStart,
    offerEnd,
    7,
    nowIso
  );
  insertOffer.run(
    'offer_recharge_100',
    '₹100 Bonus on ₹2,000 Recharge',
    'Get instant ₹100 bonus wallet credit when you recharge ₹2,000 or more.',
    'RECHARGE_BONUS',
    10000,
    200000,
    0,
    'ALL',
    offerStart,
    offerEnd,
    3,
    nowIso
  );
  insertOffer.run(
    'offer_combo_15',
    '15% Off Morning Combos',
    'Save 15% on subscriptions totalling ₹150+ per morning delivery.',
    'PERCENT_DISCOUNT',
    15,
    15000,
    0,
    'ALL',
    offerStart,
    offerEnd,
    5,
    nowIso
  );

  // 4. 20 Customers across Bengaluru
  const customerTemplates = [
    { name: 'Aarav Sharma', addr: '42, 4th Block Koramangala, Bengaluru', lat: 12.9352, lng: 77.6245, instr: 'Hang bag on gate', bal: 82000, streak: 7, bottles: 2 },
    { name: 'Meera Iyer', addr: '18, 6th Block Koramangala, Bengaluru', lat: 12.9389, lng: 77.6281, instr: 'Leave at door', bal: 145000, streak: 14, bottles: 1 },
    { name: 'Rohan Deshmukh', addr: '77, 1st Main Koramangala, Bengaluru', lat: 12.9298, lng: 77.6212, instr: 'Ring the bell once', bal: 9500, streak: 3, bottles: 2 }, // Low balance!
    { name: 'Ananya Kulkarni', addr: '103, Jakkasandra, Koramangala, Bengaluru', lat: 12.9234, lng: 77.6321, instr: 'Leave at security desk', bal: 210000, streak: 31, bottles: 0 },
    { name: 'Vikram Patel', addr: '9, ST Bed Layout, Koramangala, Bengaluru', lat: 12.9315, lng: 77.6311, instr: 'Hang bag on gate', bal: 68000, streak: 6, bottles: 1 },
    { name: 'Sneha Reddy', addr: '204, Ejipura Main Rd, Bengaluru', lat: 12.9412, lng: 77.6305, instr: 'Leave at door', bal: 54000, streak: 5, bottles: 1 },
    { name: 'Karthik Rao', addr: '14, 8th Block Koramangala, Bengaluru', lat: 12.9401, lng: 77.6198, instr: 'Do not ring bell, leave on shoe rack', bal: 112000, streak: 9, bottles: 2 },
    { name: 'Divya Menon', addr: '55, BTM 1st Stage, Bengaluru', lat: 12.9188, lng: 77.6102, instr: 'Leave at door', bal: 49000, streak: 4, bottles: 1 },
    { name: 'Siddharth Joshi', addr: '88, HSR Sector 1, Bengaluru', lat: 12.9141, lng: 77.6412, instr: 'Hang bag on gate', bal: 7500, streak: 2, bottles: 1 }, // Low balance!
    { name: 'Pooja Bhatia', addr: '31, HSR Sector 2, Bengaluru', lat: 12.9098, lng: 77.6455, instr: 'Leave at door', bal: 164000, streak: 18, bottles: 2 },
    { name: 'Arjun Verma', addr: '12, 100 Feet Rd, Indiranagar, Bengaluru', lat: 12.9784, lng: 77.6408, instr: 'Leave in milk box', bal: 93000, streak: 11, bottles: 1 },
    { name: 'Neha Kapoor', addr: '64, 12th Main, Indiranagar, Bengaluru', lat: 12.9719, lng: 77.6412, instr: 'Ring the bell', bal: 185000, streak: 22, bottles: 2 },
    { name: 'Aditya Hegde', addr: '27, HAL 2nd Stage, Indiranagar, Bengaluru', lat: 12.9682, lng: 77.6471, instr: 'Hang bag on gate', bal: 61000, streak: 6, bottles: 1 },
    { name: 'Kavya Krishnan', addr: '91, CMH Road, Indiranagar, Bengaluru', lat: 12.9795, lng: 77.6381, instr: 'Leave at door', bal: 129000, streak: 8, bottles: 0 },
    { name: 'Nikhil Gupta', addr: '45, Defence Colony, Indiranagar, Bengaluru', lat: 12.9733, lng: 77.6452, instr: 'Leave with watchman', bal: 87000, streak: 7, bottles: 1 },
    { name: 'Shreya Das', addr: '33, Domlur Layout, Bengaluru', lat: 12.9609, lng: 77.6387, instr: 'Leave at door', bal: 52000, streak: 5, bottles: 1 },
    { name: 'Pranav Shetty', addr: '19, New Tippasandra, Bengaluru', lat: 12.9708, lng: 77.6542, instr: 'Hang bag on gate', bal: 141000, streak: 12, bottles: 2 },
    { name: 'Ishita Bose', addr: '72, Jeevan Bima Nagar, Bengaluru', lat: 12.9642, lng: 77.6579, instr: 'Leave at door', bal: 74000, streak: 4, bottles: 1 },
    { name: 'Manish Tiwari', addr: '8, Ulsoor Lake Rd, Bengaluru', lat: 12.9817, lng: 77.6285, instr: 'Ring bell twice', bal: 99000, streak: 10, bottles: 1 },
    { name: 'Priya Nair', addr: '50, 3rd Block Koramangala, Bengaluru', lat: 12.9279, lng: 77.6271, instr: 'Leave at door', bal: 0, streak: 0, bottles: 0 }, // New account with NO subscription!
  ];

  const insertUser = db.prepare(
    `INSERT INTO users
      (id, role, name, phone, address, lat, lng, delivery_instructions, assigned_rider_id, route_order,
       wallet_balance_paise, bottles_due, streak_count, longest_streak, last_streak_date, tier, referral_code, created_at)
     VALUES (?, 'CONSUMER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insertSub = db.prepare(
    `INSERT INTO subscriptions (id, user_id, product_id, quantity, frequency, weekdays_json, start_date, delivery_instructions, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
  );

  const insertWallet = db.prepare(
    `INSERT INTO wallet_transactions (id, user_id, type, amount_paise, balance_after_paise, title, description, reference_id, idempotency_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insertDelivery = db.prepare(
    `INSERT INTO deliveries (id, delivery_date, user_id, rider_id, route_order, items_json, total_amount_paise, status, not_delivered_reason, proof_lat, proof_lng, proof_captured_at, delivered_at, delivery_instructions, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const yesterdayStr = addDaysToDateStr(todayStr, -1);
  const subStartHist = addDaysToDateStr(todayStr, -10);

  customerTemplates.forEach((c, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    const userId = `usr_cust_${num}`;
    const phone = `98800000${num}`;
    const riderId = idx < 10 ? rider1Id : rider2Id;
    const routeOrder = (idx % 10) + 1;
    const tier = c.streak >= 45 ? 'GOLD' : c.streak >= 15 ? 'SILVER' : 'BRONZE';
    const refCode = `DAIRY${num}BLR`;

    insertUser.run(
      userId,
      c.name,
      phone,
      c.addr,
      c.lat,
      c.lng,
      c.instr,
      riderId,
      routeOrder,
      c.bal,
      c.bottles,
      c.streak,
      c.streak,
      c.streak > 0 ? yesterdayStr : null,
      tier,
      refCode,
      nowIso
    );

    // Customer 20 is the new account with NO subscription
    if (idx === 19) return;

    // Seed milestone award for customers with >= 7 day streak
    if (c.streak >= 7) {
      db.prepare(
        `INSERT INTO milestone_awards (id, user_id, milestone_days, badge_name, reward_type, reward_value_paise, created_at)
         VALUES (?, ?, 7, 'Early Bird (7-Day Streak)', 'WALLET_CREDIT', 2500, ?)`
      ).run(uuidv4(), userId, nowIso);
    }
    if (c.streak >= 30) {
      db.prepare(
        `INSERT INTO milestone_awards (id, user_id, milestone_days, badge_name, reward_type, reward_value_paise, created_at)
         VALUES (?, ?, 30, 'Dairy Champion (30-Day Streak)', 'FREE_ADDON', 4500, ?)`
      ).run(uuidv4(), userId, nowIso);
    }

    // Create subscriptions
    const primaryProduct = idx % 3 === 0 ? products[0] : idx % 3 === 1 ? products[1] : products[2];
    const freq = idx % 5 === 4 ? 'ALTERNATE_DAYS' : 'DAILY';
    const qty = idx % 4 === 0 ? 2 : 1;

    insertSub.run(uuidv4(), userId, primaryProduct.id, qty, freq, null, subStartHist, c.instr, nowIso, nowIso);

    if (idx === 0 || idx === 3 || idx === 11) {
      insertSub.run(uuidv4(), userId, products[3].id, 1, 'DAILY', null, subStartHist, c.instr, nowIso, nowIso);
    }

    // Initial recharge transaction
    const startBal = c.bal + 7 * primaryProduct.pricePaise;
    insertWallet.run(
      uuidv4(),
      userId,
      'CREDIT',
      startBal,
      startBal,
      'Wallet Recharge (UPI)',
      'Razorpay Test Mode Initial Recharge',
      `pay_seed_${num}`,
      `seed_recharge_${userId}`,
      `${subStartHist}T18:10:00+05:30`
    );

    // Seed 7 days of historical deliveries (-7 .. -1)
    let runningBal = startBal;
    for (let d = -7; d <= -1; d++) {
      const histDate = addDaysToDateStr(todayStr, d);
      const histItems = [
        {
          productId: primaryProduct.id,
          name: primaryProduct.name,
          unit: primaryProduct.unit,
          emoji: primaryProduct.emoji,
          quantity: qty,
          unitPricePaise: primaryProduct.pricePaise,
          effectiveUnitPricePaise: primaryProduct.pricePaise,
          discountPaise: 0,
          lineTotalPaise: primaryProduct.pricePaise * qty,
          isReturnableBottle: primaryProduct.bottle === 1,
          offerId: null,
          offerTitle: null,
          source: 'SUBSCRIPTION',
          sourceId: 'seed',
        },
      ];
      const totalAmt = primaryProduct.pricePaise * qty;
      const isMissed = (idx === 2 && d === -4) || (idx === 8 && d === -3);

      if (isMissed) {
        insertDelivery.run(
          uuidv4(),
          histDate,
          userId,
          riderId,
          routeOrder,
          JSON.stringify(histItems),
          totalAmt,
          'NOT_DELIVERED',
          'gate_locked',
          c.lat,
          c.lng,
          `${histDate}T06:22:00+05:30`,
          null,
          c.instr,
          nowIso,
          nowIso
        );
      } else {
        runningBal = Math.max(0, runningBal - totalAmt);
        const delId = uuidv4();
        insertDelivery.run(
          delId,
          histDate,
          userId,
          riderId,
          routeOrder,
          JSON.stringify(histItems),
          totalAmt,
          'DELIVERED',
          null,
          c.lat,
          c.lng,
          `${histDate}T06:15:00+05:30`,
          `${histDate}T06:15:00+05:30`,
          c.instr,
          nowIso,
          nowIso
        );
        insertWallet.run(
          uuidv4(),
          userId,
          'DEBIT',
          totalAmt,
          runningBal,
          `Morning Dairy Delivery (${histDate})`,
          `${qty}x ${primaryProduct.name}`,
          delId,
          `seed_debit_${delId}`,
          `${histDate}T06:15:00+05:30`
        );
      }
    }

    // Ensure user's final wallet balance matches template
    db.prepare('UPDATE users SET wallet_balance_paise = ? WHERE id = ?').run(c.bal, userId);
  });

  // 5. Materialize today & tomorrow stops from active subscriptions
  const tomorrowStr = addDaysToDateStr(todayStr, 1);
  syncDeliveriesForDate(db, todayStr, now);
  syncDeliveriesForDate(db, tomorrowStr, now);

  // 6. Seed sample notifications & complaints for Customer 1
  db.prepare(
    `INSERT INTO notifications (id, user_id, title, body, type, created_at)
     VALUES (?, 'usr_cust_01', '7-Day Streak Unlocked!', 'Congrats! You earned the Early Bird badge and ₹25 wallet credit.', 'MILESTONE', ?)`
  ).run(uuidv4(), nowIso);

  db.prepare(
    `INSERT INTO complaints (id, user_id, category, description, status, created_at)
     VALUES (?, 'usr_cust_03', 'LEAKED', 'Milk pouch seal had a slight leak near the corner.', 'OPEN', ?)`
  ).run(uuidv4(), nowIso);

  db.prepare(
    `INSERT INTO complaints (id, user_id, category, description, status, refund_paise, admin_note, created_at, resolved_at)
     VALUES (?, 'usr_cust_02', 'SPOILT', 'Curd tasted sour on arrival.', 'REFUNDED', 4500, 'Full ₹45 refunded to wallet', ?, ?)`
  ).run(uuidv4(), `${yesterdayStr}T09:00:00+05:30`, `${yesterdayStr}T10:30:00+05:30`);

  return { seeded: true };
}

if (require.main === module) {
  const dbPath = process.env.DB_PATH || './data/dairy.db';
  const db = createDatabase(dbPath);
  const res = seedDatabase(db, { reset: true });
  console.log('Database seeded:', res);
  db.close();
}
