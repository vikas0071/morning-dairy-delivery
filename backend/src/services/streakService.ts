import Database from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import { getISTParts } from '../utils/ist';
import { applyWalletTransaction } from './walletService';

export interface MilestoneDefinition {
  days: number;
  badgeName: string;
  rewardType: 'WALLET_CREDIT' | 'FREE_ADDON';
  rewardValuePaise: number;
  description: string;
}

export const MILESTONES: MilestoneDefinition[] = [
  {
    days: 7,
    badgeName: 'Early Bird (7-Day Streak)',
    rewardType: 'WALLET_CREDIT',
    rewardValuePaise: 2500,
    description: '₹25 wallet credit for 7 consecutive deliveries',
  },
  {
    days: 30,
    badgeName: 'Dairy Champion (30-Day Streak)',
    rewardType: 'FREE_ADDON',
    rewardValuePaise: 4500,
    description: 'Free Fresh Curd (₹45 wallet credit) for 30-day streak',
  },
  {
    days: 90,
    badgeName: 'Gold Patron (90-Day Streak)',
    rewardType: 'WALLET_CREDIT',
    rewardValuePaise: 15000,
    description: '₹150 wallet credit for 90-day streak',
  },
];

function computeTier(longestStreak: number): 'BRONZE' | 'SILVER' | 'GOLD' {
  if (longestStreak >= 45) return 'GOLD';
  if (longestStreak >= 15) return 'SILVER';
  return 'BRONZE';
}

export function onDeliverySucceeded(
  db: Database.Database,
  userId: string,
  deliveryDate: string,
  now: Date = new Date()
) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  if (!user) return { streakCount: 0, newMilestones: [] };

  const nowIso = getISTParts(now).fullIsoIst;
  let newStreak = user.streak_count;

  if (user.last_streak_date !== deliveryDate) {
    newStreak = user.streak_count + 1;
    const longest = Math.max(user.longest_streak, newStreak);
    const tier = computeTier(longest);

    db.prepare(
      `UPDATE users
       SET streak_count = ?, longest_streak = ?, last_streak_date = ?, tier = ?
       WHERE id = ?`
    ).run(newStreak, longest, deliveryDate, tier, userId);
  }

  const newMilestones: MilestoneDefinition[] = [];
  for (const m of MILESTONES) {
    if (newStreak >= m.days) {
      const existing = db
        .prepare('SELECT id FROM milestone_awards WHERE user_id = ? AND milestone_days = ?')
        .get(userId, m.days);
      if (!existing) {
        db.prepare(
          `INSERT INTO milestone_awards (id, user_id, milestone_days, badge_name, reward_type, reward_value_paise, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(uuidv4(), userId, m.days, m.badgeName, m.rewardType, m.rewardValuePaise, nowIso);

        applyWalletTransaction(db, {
          userId,
          type: 'OFFER',
          amountPaise: m.rewardValuePaise,
          title: `Milestone Reward: ${m.badgeName}`,
          description: m.description,
          referenceId: `milestone_${m.days}`,
          idempotencyKey: `milestone_${userId}_${m.days}`,
          now,
        });

        db.prepare(
          `INSERT INTO notifications (id, user_id, title, body, type, created_at)
           VALUES (?, ?, ?, ?, 'MILESTONE', ?)`
        ).run(
          uuidv4(),
          userId,
          `Unlocked ${m.badgeName}!`,
          `Congrats on your ${m.days}-day streak! ₹${(m.rewardValuePaise / 100).toFixed(0)} has been credited to your wallet.`,
          nowIso
        );

        newMilestones.push(m);
      }
    }
  }

  // Referral reward on first paid delivery
  if (user.referred_by_user_id && user.referral_rewarded === 0) {
    db.prepare('UPDATE users SET referral_rewarded = 1 WHERE id = ?').run(userId);
    const refBonus = 5000; // ₹50 each
    applyWalletTransaction(db, {
      userId,
      type: 'OFFER',
      amountPaise: refBonus,
      title: 'Referral Welcome Bonus',
      description: 'Bonus after your first paid morning delivery',
      referenceId: user.referred_by_user_id,
      idempotencyKey: `referral_friend_${userId}`,
      now,
    });
    applyWalletTransaction(db, {
      userId: user.referred_by_user_id,
      type: 'OFFER',
      amountPaise: refBonus,
      title: `Referral Bonus (${user.name})`,
      description: `${user.name} completed their first paid delivery`,
      referenceId: userId,
      idempotencyKey: `referral_referrer_${userId}`,
      now,
    });
  }

  return { streakCount: newStreak, newMilestones };
}

export function onPaymentFailedResetStreak(db: Database.Database, userId: string) {
  db.prepare('UPDATE users SET streak_count = 0 WHERE id = ?').run(userId);
}

export function getUserGamification(db: Database.Database, userId: string) {
  const user = db
    .prepare('SELECT streak_count, longest_streak, last_streak_date, tier, referral_code FROM users WHERE id = ?')
    .get(userId) as any;
  const earned = db
    .prepare('SELECT * FROM milestone_awards WHERE user_id = ? ORDER BY milestone_days ASC')
    .all(userId) as any[];

  const earnedSet = new Set(earned.map((e) => e.milestone_days));
  const milestones = MILESTONES.map((m) => ({
    ...m,
    earned: earnedSet.has(m.days),
    earnedAt: earned.find((e) => e.milestone_days === m.days)?.created_at ?? null,
  }));

  const nextMilestone = milestones.find((m) => !m.earned) ?? null;

  return {
    streakCount: user?.streak_count ?? 0,
    longestStreak: user?.longest_streak ?? 0,
    lastStreakDate: user?.last_streak_date ?? null,
    tier: user?.tier ?? 'BRONZE',
    referralCode: user?.referral_code ?? null,
    vacationRule: 'Planned vacation pauses & pre-cutoff skips freeze your streak without resetting it.',
    milestones,
    nextMilestone,
  };
}
