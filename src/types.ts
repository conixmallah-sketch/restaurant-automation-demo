import type { Timestamp } from 'firebase/firestore';

export type StaffRole = 'owner' | 'kitchen';

export type SpiceLevel = 'none' | 'mild' | 'medium' | 'hot';

export interface MenuItem {
  id: string;
  name: string;
  category: string;
  price: number;
  description: string;
  isVeg: boolean;
  spice: SpiceLevel;
  bestseller: boolean;
  prepTime: number;
  imageUrl: string;
  imageData?: string;
  available: boolean;
}

export interface OrderItem {
  id: string;
  qty: number;
}

export type OrderStatus = 'new' | 'preparing' | 'ready' | 'served' | 'paid';

export type PayMethod = '' | 'cash' | 'counter';

export interface Order {
  id: string;
  tableId: string;
  uid: string;
  sessionId?: string;
  items: OrderItem[];
  note: string;
  status: OrderStatus;
  payMethod: PayMethod;
  billRequested: boolean;
  couponCode: string;
  createdAt: Timestamp | null;
  paidAt: Timestamp | null;
  hasPendingWrites?: boolean;
}

export interface WaiterCall {
  id: string;
  tableId: string;
  uid: string;
  sessionId?: string;
  done: boolean;
  createdAt: Timestamp | null;
}

export interface Review {
  id: string;
  orderId: string;
  uid?: string;
  tableId: string;
  rating: number;
  tags: string[];
  comment: string;
  couponCode?: string;
  hidden: boolean;
  createdAt: Timestamp | null;
}

export interface ReviewReward {
  id: string;
  orderId: string;
  uid: string;
  tableId: string;
  couponCode: string;
  createdAt: Timestamp | null;
}

export interface KitchenOrder {
  id: string;
  orderId: string;
  tableId: string;
  items: OrderItem[];
  note: string;
  status: OrderStatus;
  createdAt: Timestamp | null;
}

export interface DailyStats {
  date: string;
  ordersCount: number;
  totalSales: number;
  cashTotal: number;
  counterTotal: number;
  itemCounts: Record<string, number>;
  updatedAt: Timestamp | null;
}

export interface PublicSettings {
  name: string;
  tagline: string;
  logoDataUrl: string;
  mapsLink: string;
  reviewLink: string;
  phone: string;
  numberOfTables: number;
  prepTime: number;
  offerText: string;
}

export interface GuestWifiSettings {
  wifiName: string;
  wifiPass: string;
}

export interface OpsSettings {
  retentionDays: number;
}

export interface RestaurantSettings extends PublicSettings, GuestWifiSettings, OpsSettings {}

export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  name: 'TableOrder Kitchen',
  tagline: 'Modern Indian dining, served fresh from the tandoor.',
  logoDataUrl: '',
  mapsLink: '',
  reviewLink: '',
  phone: '',
  numberOfTables: 12,
  prepTime: 15,
  offerText: 'Enjoy a complimentary masala chai or gulab jamun on your next visit.',
};

export const DEFAULT_GUEST_WIFI_SETTINGS: GuestWifiSettings = {
  wifiName: '',
  wifiPass: '',
};

export const DEFAULT_OPS_SETTINGS: OpsSettings = {
  retentionDays: 7,
};

export const DEFAULT_SETTINGS: RestaurantSettings = {
  ...DEFAULT_PUBLIC_SETTINGS,
  ...DEFAULT_GUEST_WIFI_SETTINGS,
  ...DEFAULT_OPS_SETTINGS,
};

export interface CartEntry {
  itemId: string;
  qty: number;
  itemNote?: string;
}

export interface TableMappingRecord {
  tableId: string;
  tableNumber: number;
  code: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface TableCodeRecord {
  code: string;
  tableNumber: number;
  tableId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type TableSessionStatus = 'active' | 'closed';

export interface TableStateRecord {
  tableId: string;
  tableNumber: number;
  epoch: number;
  updatedAt: Timestamp | null;
}

export interface TableSessionRecord {
  sessionId: string;
  tableId: string;
  tableCode: string;
  uid: string;
  epoch: number;
  status: TableSessionStatus;
  createdAt: Timestamp | null;
  closedAt: Timestamp | null;
  lastPaidAt?: Timestamp | null;
}

