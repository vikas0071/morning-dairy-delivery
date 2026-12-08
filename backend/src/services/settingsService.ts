import Database from 'better-sqlite3';
import { AppSettings } from '../types';
import { parseHHMM } from '../utils/ist';

export function getSettings(db: Database.Database): AppSettings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    orderCutoffTime: map.get('order_cutoff_time') ?? '20:00',
    riderLockoutTime: map.get('rider_lockout_time') ?? '07:00',
    offlineSyncGraceMinutes: Number(map.get('offline_sync_grace_minutes') ?? '15'),
    lowBalanceDaysThreshold: Number(map.get('low_balance_days_threshold') ?? '2'),
  };
}

export function updateSettings(
  db: Database.Database,
  updates: Partial<{
    orderCutoffTime: string;
    riderLockoutTime: string;
    offlineSyncGraceMinutes: number;
    lowBalanceDaysThreshold: number;
  }>
): AppSettings {
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );

  if (updates.orderCutoffTime !== undefined) {
    parseHHMM(updates.orderCutoffTime);
    upsert.run('order_cutoff_time', updates.orderCutoffTime.trim());
  }
  if (updates.riderLockoutTime !== undefined) {
    parseHHMM(updates.riderLockoutTime);
    upsert.run('rider_lockout_time', updates.riderLockoutTime.trim());
  }
  if (updates.offlineSyncGraceMinutes !== undefined) {
    const val = Math.max(0, Math.min(180, Math.round(updates.offlineSyncGraceMinutes)));
    upsert.run('offline_sync_grace_minutes', String(val));
  }
  if (updates.lowBalanceDaysThreshold !== undefined) {
    const val = Math.max(1, Math.min(14, Math.round(updates.lowBalanceDaysThreshold)));
    upsert.run('low_balance_days_threshold', String(val));
  }

  return getSettings(db);
}
