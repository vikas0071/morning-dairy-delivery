# Morning Dairy — Daily Milk Subscription & Delivery Platform

A full-stack, multi-role **Dairy Delivery App** built for a Bengaluru 5:00–7:00 AM morning milk & dairy subscription business, comprising:
1. **Flutter Mobile App (`mobile/`)** — unified app supporting **Consumer**, **Rider** (with offline queue & sync), and **Admin** roles.
2. **Hosted Node.js + TypeScript + SQLite Backend (`backend/`)** — single source of truth enforcing IST (`Asia/Kolkata`, UTC+5:30) cutoff & lockout rules, idempotent wallet transactions, server-side offers/streaks, and Razorpay Test Mode verification.
3. **Hosted Web Admin Panel (`backend/public/admin/`)** — served directly at `/admin` on the backend URL for daily operations, demand sheets, CSV export, rider assignment, offers, complaints, and IST cutoff/lockout settings.

---

## Test Login Accounts

| Role | Account State | Login (Phone or Email) | Password / OTP |
| :--- | :--- | :--- | :--- |
| **Consumer** | Active subscription, wallet balance, running 7-day streak, 7 days of history | `9880000001` | `123456` (Mock OTP) |
| **Consumer** | New account with no subscription (eligible for ₹1 milk offer) | `9880000020` | `123456` (Mock OTP) |
| **Rider** | Has Koramangala route assigned for today | `9880010001` | `123456` (Mock OTP) |
| **Admin** | Full access (Web Admin `/admin` & Mobile Admin) | `admin@morningdairy.in` (or `9880099999`) | `Admin@123` (or OTP `123456`) |

> **Demo Convenience:** The Flutter login screen also includes **1-Tap Reviewer Demo Account** buttons and a top-right gear icon to point the app to any hosted backend URL at runtime.

---

## Architecture Overview

- **One Source of Truth (`scheduleService.ts`)**: All deliveries and tomorrow's procurement sheet are derived from `subscriptions`, `subscription_skips`, `one_time_addons`, and `users.assigned_rider_id`. When a consumer skips tomorrow before the 8:00 PM IST cutoff, `syncDeliveriesForDate` immediately removes their `PENDING` stop from the rider's route and updates the admin demand sheet.
- **IST Timezone Isolation (`utils/ist.ts`)**: Every date calculation, 8:00 PM cutoff (`order_cutoff_time`), and 7:00 AM rider lockout (`rider_lockout_time`) runs in explicit UTC+5:30 IST math, independent of host or device timezone.
- **Idempotency & Safe Wallet Ledger (`walletService.ts`, `deliveryService.ts`)**: All monetary amounts are stored as integer paise (`wallet_balance_paise`). Every delivery debit (`delivery_debit_<stopId>`), offline sync action (`idempotencyKey`), and Razorpay credit (`rzp_credit_<orderId>`) is protected by database `UNIQUE` constraints inside SQLite transactions (`WAL` mode).
- **Razorpay Test Mode (`walletService.ts`)**: Orders are created server-side via Razorpay Orders API (`RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET`), verified via `crypto.timingSafeEqual` HMAC-SHA256 signature verification (plus `/api/webhooks/razorpay`), and never expose the key secret to the mobile app. When env keys are omitted, the backend runs a contract-identical simulated test-mode checkout so reviewers can test end-to-end without configuring private keys.
- **Vacation Pause & Streak Policy**: Pre-scheduled vacation pauses and skips made before the 8:00 PM IST cutoff **freeze and preserve** the customer's streak without incrementing it. Only a missed delivery caused by `insufficient_balance` (failed payment) resets the streak to `0`.

---

## Setup & Hosting

### 1. Run Backend & Web Admin Locally
```bash
cd backend
cp .env.example .env   # Optional: add RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET for live Razorpay Test Mode
npm install
npm run seed           # Seeds 8 products, 20 customers, 2 riders, 7 days history, 3 offers
npm run dev            # Runs API on http://localhost:4000 and Admin Web Panel at http://localhost:4000/admin
```

### 2. Host Backend (Render / Railway / Fly.io)
A production `backend/Dockerfile` is included:
- Deploy `backend/` as a Docker Web Service (exposes port `4000`).
- On startup, `server.ts` initializes SQLite and auto-seeds if empty.
- Your hosted Admin Panel will be live at `https://<your-host>/admin`.

### 3. Run or Build Flutter App
```bash
cd mobile
flutter pub get
flutter test
# Point to hosted backend (or configure via the gear icon on Login screen):
flutter run --dart-define=API_BASE_URL=https://<your-host>
# Build Release APK:
flutter build apk --release --dart-define=API_BASE_URL=https://<your-host>
```

### 4. Run Automated Tests
```bash
# Backend unit tests (IST cutoff, single source of truth, 7 AM lockout, offline sync anchor, wallet idempotency, Razorpay HMAC, offers & milestones)
cd backend && npm test

# Flutter static analysis & widget tests
cd mobile && flutter analyze && flutter test
```

---

## Scope Cuts & Trade-offs
To ship a rock-solid, end-to-end working core within 5 days:
- **Mock OTP (`123456`)** instead of paid SMS gateway (MSG91/Twilio).
- **SQLite (`better-sqlite3` in WAL mode)** instead of multi-node Postgres + Redis workers; easy to swap via single DB module, ideal for zero-config single-container hosting.
- **Lazy + Request-triggered Lockout Sweep**: Open stops are swept to `NOT_DELIVERED` (`missed_delivery_window`) on route/admin reads past 7:00 AM IST rather than requiring an external cron daemon.
- **Push Notifications**: Implemented via in-app notification center & live status polling rather than FCM device tokens.
- **Razorpay Test Fallback**: Real Razorpay Checkout SDK + HMAC verification runs when test keys are supplied in `.env`, with an interactive Test Checkout sheet fallback when env keys are blank.

---

## Business Questions (≤ 150 words each)

### 1. A customer taps "skip tomorrow" at 8:05 PM, 5 minutes after cutoff. What should the app do, and why?
The app should **accept the intent transparently for the day after tomorrow (`D+2`), not tomorrow (`D+1`)**, and explain clearly: *"Tomorrow's orders locked at 8:00 PM IST. Your skip has been applied starting day after tomorrow."* At 8:05 PM, the dairy has already finalized procurement, pasteurization, and crate packing per route. Allowing silent post-cutoff skips creates immediate perishable wastage (milk already packed with nowhere to go) and breaks rider load manifests. Rejecting the tap outright frustrates users who still want to skip upcoming travel, so automatically shifting the effective date to `D+2`—and enforcing it on the server regardless of device clock—protects procurement economics while respecting customer intent.

### 2. A rider marks a stop Not delivered. What should happen to the customer's wallet, the unsold milk, and the customer's notifications?
- **Wallet**: Zero deduction. If any pre-authorization existed, nothing is charged, and the customer's streak is *not* penalized for rider-side/access issues (only `insufficient_balance` resets streaks).
- **Unsold milk**: Marked as `hub_return_unsold` on the rider's end-of-shift reconciliation. Because fresh milk spoils within hours, hub staff immediately route unopened chilled returns into secondary dairy processing (paneer, curd, or ghee) or staff/discount same-day counter sales rather than carrying them to the next morning.
- **Customer notifications**: An instant notification states the exact reason (*Gate locked* / *Customer unavailable* / *Address not found*), confirms **₹0 was charged**, and nudges them to update delivery instructions (e.g., *Hang bag on gate*) so tomorrow succeeds.

### 3. A rider marks a stop Delivered while offline at 6:55 AM, and the phone syncs at 7:20 AM, after the lockout. How does your system decide whether to accept it, without trusting the phone's clock blindly?
When the rider loads their route while online, the server issues an **HMAC-signed Sync Anchor** containing `{riderId, routeDate, issuedAtEpochMs, signature}`. While offline, the app records both the device monotonic elapsed time since receiving the anchor (`monotonicElapsedMs`) and corroborating proof (GPS coordinates + photo/timestamp). At 7:20 AM sync, the server recomputes the true capture time as `anchor.issuedAtEpochMs + monotonicElapsedMs`—ignoring any user-manipulated wall clock. If that derived capture time is `< 07:00 IST`, proof is present, and sync arrives within a tight configurable grace window (e.g., 15 minutes), it can auto-accept. Past the grace window (7:20 AM > 7:15 AM) or if the stop was already swept to `missed_delivery_window`, the server **blocks automatic wallet deduction** and routes it to admin reconciliation so customers are never unexpectedly charged after lockout.

### 4. Beyond adding up subscriptions, how would you estimate tomorrow's demand more accurately? Think about new sign-ups, vacations and festivals.
Raw active subscriptions over- or under-predict real morning load. A production forecasting model adds four adjustments:
1. **New sign-up velocity**: Extrapolate same-day evening conversion (7–8 PM spike) using day-of-week trailing averages before cutoff.
2. **Last-minute skips & low-balance churn**: Predict pre-cutoff skip rates (typically higher on weekends/rainy mornings) and exclude customers whose wallet balance cannot cover tomorrow's basket without a top-up.
3. **Vacation & school-holiday calendars**: Apply seasonal multipliers during long weekends and school breaks when Bengaluru families travel out of town.
4. **Festival surges**: Track historical spikes for paneer, ghee, curd, and milk ahead of Diwali, Ugadi, Pongal, and Ganesha Chaturthi to pre-allocate buffer stock before the 8:00 PM lock.

### 5. Milk spoils within hours. Which feature in your app does most to reduce wastage?
The **server-enforced 8:00 PM IST Order Cutoff combined with Tomorrow's Live Demand Sheet** does the most to eliminate wastage. Because fresh milk has a shelf life measured in hours, procurement and bottling must match actual morning demand before night-shift packing begins. By freezing skips, vacation pauses, quantity edits, and add-ons at 8:00 PM IST—and computing one authoritative procurement sheet per product and rider—the dairy procures and packs exact quantities rather than guessing with a 15–20% buffer. Secondary support comes from the **Low-Balance (<2 days) Warning**, which prevents packing milk for wallets that would fail deduction at 5:30 AM.

### 6. Which single metric would you put at the top of the admin home screen, and why?
**Morning Fulfillment Rate (% of scheduled stops delivered before the 7:00 AM IST lockout)**—paired right beside pending/missed counts. In daily milk delivery, trust is binary: if milk isn't at the door by 7:00 AM, the family's morning tea/breakfast is disrupted and churn spikes immediately. Revenue alone hides operational failure (a ₹1,000 ghee order can mask 15 missed milk deliveries), whereas Fulfillment Rate before 7:00 AM directly captures route health, rider punctuality, hub packing accuracy, and customer retention in a single real-time number.

### 7. Which offer or game mechanic in your app will do most to keep customers subscribed, and how do you stop people abusing it, for example by creating many new accounts?
The **Delivery Streak paired with Milestone Rewards** (7-day credit, 30-day free curd, 90-day credit) drives the strongest retention because it creates positive habit momentum—customers recharge on time and pause rather than cancel so they don't break a 25-day streak. For acquisition, **"First 7 Days Milk at ₹1"** converts trials, which is also the highest abuse target via multi-accounting. To prevent abuse:
1. Enforce **server-side `usage_limit_per_customer`** and cap discounted quantity to **1 unit/day**.
2. Require **device fingerprint + unique delivery address/GPS geohash + unique UPI/card payment instrument hash** per promotional household—blocking repeat ₹1 claims at the same apartment door.
3. Gate referral credits until **after the friend's first full-price paid delivery**.

### 8. What did you cut, and what would you build next with one more week?
**What I cut:** Paid SMS OTP (used fixed mock OTP `123456`), live FCM push notifications (used in-app notification center), multi-region Postgres clustering (used single-node WAL SQLite), and automated 7:00 AM background cron workers (handled via atomic lazy sweep on route/admin reads).

**Next week's priorities:**
1. **FCM Push Notifications** for instant 6:15 AM *"Milk at your gate"* alerts and 7:30 PM *"Last 30 mins before cutoff"* nudges.
2. **Route Optimization & Live Rider Map** using OSRM/Google Directions to minimize fuel and beat the 7:00 AM window.
3. **Household/Device Fraud Signals** on new-subscriber ₹1 offers + **UPI AutoPay mandates** to eliminate manual wallet recharges.

---

## AI Tools Disclosure
AI coding assistance (Gemini) was used to accelerate TypeScript API boilerplate, SQLite schema/test scaffolding, Flutter UI screen layouts, and documentation drafting. All business rules (IST cutoff/lockout enforcement, HMAC offline sync anchor, idempotent wallet transactions, and offer caps) were reviewed, verified with automated unit tests, and compiled end-to-end.
