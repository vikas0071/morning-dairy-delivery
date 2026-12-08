export type UserRole = 'CONSUMER' | 'RIDER' | 'ADMIN';
export type SubscriptionFrequency = 'DAILY' | 'ALTERNATE_DAYS' | 'WEEKDAYS';
export type DeliveryStatus = 'PENDING' | 'DELIVERED' | 'NOT_DELIVERED';
export type WalletTxType = 'CREDIT' | 'DEBIT' | 'OFFER' | 'REFUND' | 'ADMIN_CREDIT' | 'ADMIN_DEBIT';
export type OfferType = 'FIRST_N_DAYS_PRICE' | 'RECHARGE_BONUS' | 'PERCENT_DISCOUNT';

export interface UserRow {
  id: string;
  role: UserRole;
  name: string;
  phone: string;
  email: string | null;
  password_hash: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  delivery_instructions: string;
  assigned_rider_id: string | null;
  route_order: number;
  wallet_balance_paise: number;
  bottles_due: number;
  streak_count: number;
  longest_streak: number;
  last_streak_date: string | null;
  tier: string;
  referral_code: string | null;
  referred_by_user_id: string | null;
  referral_rewarded: number;
  is_active: number;
  created_at: string;
}

export interface ProductRow {
  id: string;
  name: string;
  unit: string;
  category: string;
  price_paise: number;
  is_returnable_bottle: number;
  is_active: number;
  emoji: string;
  description: string | null;
  created_at: string;
}

export interface SubscriptionRow {
  id: string;
  user_id: string;
  product_id: string;
  quantity: number;
  frequency: SubscriptionFrequency;
  weekdays_json: string | null;
  start_date: string;
  delivery_instructions: string | null;
  status: 'ACTIVE' | 'CANCELLED';
  pause_start: string | null;
  pause_end: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeliveryLineItem {
  productId: string;
  name: string;
  unit: string;
  emoji: string;
  quantity: number;
  unitPricePaise: number;
  effectiveUnitPricePaise: number;
  discountPaise: number;
  lineTotalPaise: number;
  isReturnableBottle: boolean;
  offerId: string | null;
  offerTitle: string | null;
  source: 'SUBSCRIPTION' | 'ADDON';
  sourceId: string;
}

export interface DeliveryRow {
  id: string;
  delivery_date: string;
  user_id: string;
  rider_id: string | null;
  route_order: number;
  items_json: string;
  total_amount_paise: number;
  status: DeliveryStatus;
  not_delivered_reason: string | null;
  proof_photo_url: string | null;
  proof_lat: number | null;
  proof_lng: number | null;
  proof_captured_at: string | null;
  delivered_at: string | null;
  bottles_collected: number;
  cod_collected_paise: number;
  delivery_instructions: string | null;
  idempotency_key: string | null;
  synced_from_offline: number;
  reconciliation_flag: string | null;
  created_at: string;
  updated_at: string;
}

export interface OfferRow {
  id: string;
  title: string;
  description: string;
  type: OfferType;
  value: number;
  min_amount_paise: number;
  first_n_days: number;
  eligibility: 'ALL' | 'NEW_SUBSCRIBER';
  start_date: string;
  end_date: string;
  usage_limit_per_customer: number;
  is_active: number;
  created_at: string;
}

export interface AppSettings {
  orderCutoffTime: string;
  riderLockoutTime: string;
  offlineSyncGraceMinutes: number;
  lowBalanceDaysThreshold: number;
}
