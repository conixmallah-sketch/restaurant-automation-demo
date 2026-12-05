import type { Timestamp } from 'firebase/firestore';
import type { MenuItem, OrderItem } from '../types';

/**
 * Strip ASCII control characters and trim to max length.
 */
export function sanitizeText(value: string, maxLength: number): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Safe browser localStorage wrappers that never throw in restricted WebViews or private mode.
 */
export function safeStorageGet(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeStorageSet(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or security restrictions
  }
}

export function safeStorageRemove(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage security restrictions
  }
}

/**
 * Strictly validates an https Google Maps URL.
 */
export function isValidGoogleMapsUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'maps.app.goo.gl' || host === 'g.page' || host === 'maps.google.com') {
      return true;
    }
    if (host === 'goo.gl' && parsed.pathname.startsWith('/maps')) {
      return true;
    }
    if ((host === 'www.google.com' || host === 'google.com' || host.startsWith('www.google.')) && parsed.pathname.startsWith('/maps')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Strictly validates an https Google Review link.
 */
export function isValidGoogleReviewUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'g.page' ||
      host === 'search.google.com' ||
      host === 'maps.app.goo.gl' ||
      host === 'goo.gl' ||
      host === 'maps.google.com' ||
      host === 'www.google.com' ||
      host === 'google.com' ||
      host.endsWith('.google.com')
    );
  } catch {
    return false;
  }
}

/**
 * Validates menu/logo image URLs (allows https, local /src/assets/, or safe raster data URLs).
 */
export function isValidImageSrc(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/src/assets/')) return true;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Formats currency in Indian Rupees cleanly.
 */
export function formatINR(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return `₹${rounded.toLocaleString('en-IN', {
    minimumFractionDigits: rounded % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Clamps an order item quantity to a safe non-negative integer within the schema bound [0..20].
 */
export function clampOrderQuantity(rawQty: unknown): number {
  if (typeof rawQty !== 'number' || !Number.isFinite(rawQty)) return 0;
  return Math.max(0, Math.min(20, Math.round(rawQty)));
}

/**
 * Inspects every entry in order.items (compensating for Firestore CEL inability to iterate arbitrary arrays)
 * to flag crafted quantities, malformed IDs, or unknown menu items.
 */
export function inspectOrderItems(
  items: OrderItem[],
  menuMap?: ReadonlyMap<string, unknown>
): {
  suspicious: boolean;
  reasons: string[];
  missingItemCount: number;
} {
  const reasons = new Set<string>();
  let missingItemCount = 0;

  if (!Array.isArray(items) || items.length === 0 || items.length > 30) {
    reasons.add('Unusual number of line items');
  } else {
    for (const entry of items) {
      if (!entry || typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 128) {
        reasons.add('Malformed item entry');
        continue;
      }
      if (
        typeof entry.qty !== 'number' ||
        !Number.isInteger(entry.qty) ||
        entry.qty < 1 ||
        entry.qty > 20
      ) {
        reasons.add('Unusual item quantity');
      }
      if (menuMap && menuMap.size > 0 && !menuMap.has(entry.id)) {
        missingItemCount += 1;
        reasons.add('Contains unknown or removed menu item');
      }
    }
  }

  return {
    suspicious: reasons.size > 0,
    reasons: Array.from(reasons),
    missingItemCount,
  };
}

/**
 * Computes itemized breakdown and total dynamically from live menu prices.
 */
export function computeOrderTotal(
  items: OrderItem[],
  menuMap: Map<string, MenuItem>
): {
  lines: { id: string; name: string; qty: number; unitPrice: number; subtotal: number; missing: boolean }[];
  total: number;
  estimatedPrep: number;
} {
  let total = 0;
  let maxPrep = 0;
  const safeItems = Array.isArray(items) ? items.slice(0, 30) : [];
  const lines = safeItems.map((entry) => {
    const safeQty = clampOrderQuantity(entry?.qty);
    const safeId = typeof entry?.id === 'string' ? entry.id : '';
    const menu = safeId ? menuMap.get(safeId) : undefined;
    if (!menu) {
      return {
        id: safeId || 'unknown',
        name: 'Item unavailable',
        qty: safeQty,
        unitPrice: 0,
        subtotal: 0,
        missing: true,
      };
    }
    const unitPrice = Number.isFinite(menu.price) && menu.price >= 0 ? menu.price : 0;
    const subtotal = unitPrice * safeQty;
    total += subtotal;
    if (Number.isFinite(menu.prepTime) && menu.prepTime > maxPrep) {
      maxPrep = menu.prepTime;
    }
    return {
      id: safeId,
      name: menu.name,
      qty: safeQty,
      unitPrice,
      subtotal,
      missing: false,
    };
  });
  return { lines, total, estimatedPrep: maxPrep || 15 };
}

/**
 * Extracts 1-2 uppercase initials from a restaurant name for fallback avatars.
 */
export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TO';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

/**
 * Generates a short readable one-time coupon code (e.g., TO-7K4M2P).
 */
export function generateCouponCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'TO-';
  for (let i = 0; i < 6; i += 1) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

/**
 * Converts Firestore Timestamp or null into JS Date.
 */
export function toDate(ts: Timestamp | null | undefined): Date | null {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate();
  return null;
}

/**
 * Formats elapsed minutes/seconds since a timestamp.
 */
export function formatElapsedMinutes(ts: Timestamp | null | undefined, nowMs: number): number {
  const date = toDate(ts);
  if (!date) return 0;
  return Math.max(0, Math.floor((nowMs - date.getTime()) / 60000));
}

export function formatTimeShort(ts: Timestamp | null | undefined): string {
  const date = toDate(ts);
  if (!date) return 'Just now';
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateTimeShort(ts: Timestamp | null | undefined): string {
  const date = toDate(ts);
  if (!date) return 'Just now';
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Formats non-negative whole seconds as mm:ss (floored).
 */
export function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const DONE_TIMESTAMPS_KEY = 'tableorder_done_at_v1';
let doneTimestampsCache: Record<string, number> | null = null;

function readDoneTimestamps(): Record<string, number> {
  if (doneTimestampsCache) return doneTimestampsCache;
  if (typeof window === 'undefined') {
    doneTimestampsCache = {};
    return doneTimestampsCache;
  }
  try {
    const raw = window.localStorage.getItem(DONE_TIMESTAMPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, number>;
      if (parsed && typeof parsed === 'object') {
        doneTimestampsCache = parsed;
        return doneTimestampsCache;
      }
    }
  } catch {
    // Ignore storage errors
  }
  doneTimestampsCache = {};
  return doneTimestampsCache;
}

/**
 * Records the exact moment an order transitions to ready/served/paid
 * so the timer stays frozen on "Done in mm:ss" across renders and refreshes.
 */
export function recordOrderDoneTime(orderId: string, doneAtMs: number): void {
  if (!orderId || !Number.isFinite(doneAtMs)) return;
  const map = readDoneTimestamps();
  if (typeof map[orderId] === 'number') return;
  map[orderId] = doneAtMs;
  // Prune if table grows unusually large
  const keys = Object.keys(map);
  if (keys.length > 200) {
    keys
      .sort((a, b) => map[a] - map[b])
      .slice(0, keys.length - 150)
      .forEach((k) => {
        delete map[k];
      });
  }
  try {
    window.localStorage.setItem(DONE_TIMESTAMPS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export interface CountdownDisplay {
  state: 'normal' | 'urgent' | 'late' | 'done';
  mmss: string;
  label: string;
  customerLabel: string;
  urgent: boolean;
  late: boolean;
  isLive: boolean;
}

/**
 * Computes per-second floored countdown from createdAt + prepMinutes * 60 - nowMs.
 * Switches to "LATE +mm:ss" after zero, and freezes on "Done in mm:ss" (or "Ready")
 * once status is ready, served, or paid.
 */
export function computeOrderCountdown(
  order: { id: string; status: string; createdAt: Timestamp | null | undefined },
  prepMinutes: number,
  nowMs: number
): CountdownDisplay {
  const createdMs = toDate(order.createdAt)?.getTime() ?? nowMs;
  const isCompleted =
    order.status === 'ready' || order.status === 'served' || order.status === 'paid';

  if (isCompleted) {
    const doneMap = readDoneTimestamps();
    const recordedDoneMs = doneMap[order.id];
    if (typeof recordedDoneMs === 'number') {
      const doneSec = Math.max(0, Math.floor((recordedDoneMs - createdMs) / 1000));
      const mmss = formatMmSs(doneSec);
      return {
        state: 'done',
        mmss,
        label: `Done in ${mmss}`,
        customerLabel: `Done in ${mmss}`,
        urgent: false,
        late: false,
        isLive: false,
      };
    }
    const fallbackLabel =
      order.status === 'served' ? 'Served' : order.status === 'paid' ? 'Paid' : 'Ready';
    return {
      state: 'done',
      mmss: '00:00',
      label: fallbackLabel,
      customerLabel: fallbackLabel,
      urgent: false,
      late: false,
      isLive: false,
    };
  }

  const safePrepMin = Math.max(1, Math.min(180, Math.round(prepMinutes || 15)));
  const targetMs = createdMs + safePrepMin * 60 * 1000;
  const remainingSec = Math.floor((targetMs - nowMs) / 1000);

  if (remainingSec < 0) {
    const lateSec = Math.max(0, Math.floor((nowMs - targetMs) / 1000));
    const mmss = formatMmSs(lateSec);
    const label = `LATE +${mmss}`;
    return {
      state: 'late',
      mmss,
      label,
      customerLabel: label,
      urgent: true,
      late: true,
      isLive: true,
    };
  }

  const mmss = formatMmSs(remainingSec);
  const urgent = remainingSec <= 180;
  return {
    state: urgent ? 'urgent' : 'normal',
    mmss,
    label: mmss,
    customerLabel: `Ready in about ${mmss}`,
    urgent,
    late: false,
    isLive: true,
  };
}

/**
 * Resolves the display image source for a menu item (imageData first, then imageUrl).
 */
export function getMenuPhotoSrc(item: Pick<MenuItem, 'imageData' | 'imageUrl'>): string {
  const data = item.imageData?.trim() || '';
  if (data && isValidImageSrc(data)) return data;
  const url = item.imageUrl?.trim() || '';
  if (url && isValidImageSrc(url)) return url;
  return '';
}

/**
 * Center-crops a menu photo to 4:3, resizes to max 640x480, encodes as WebP (fallback JPEG),
 * and steps quality down until the resulting payload is under 80 KB.
 */
export async function compressMenuPhotoFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('Please choose a valid raster image file (JPG, PNG, or WebP).');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Could not read the selected image.'));
      image.src = objectUrl;
    });

    const targetAspect = 4 / 3;
    const srcAspect = img.width / img.height;
    let sx = 0;
    let sy = 0;
    let sw = img.width;
    let sh = img.height;

    if (srcAspect > targetAspect) {
      sw = Math.round(img.height * targetAspect);
      sx = Math.round((img.width - sw) / 2);
    } else if (srcAspect < targetAspect) {
      sh = Math.round(img.width / targetAspect);
      sy = Math.round((img.height - sh) / 2);
    }

    const outW = Math.min(640, sw);
    const outH = Math.round(outW / targetAspect);

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Image processing is unavailable in this browser.');
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);

    const mimeCandidates = ['image/webp', 'image/jpeg'] as const;
    for (const mime of mimeCandidates) {
      for (let quality = 0.88; quality >= 0.30; quality -= 0.08) {
        const dataUrl = canvas.toDataURL(mime, Number(quality.toFixed(2)));
        if (!dataUrl.startsWith(`data:${mime};base64,`)) {
          break;
        }
        const base64Len = dataUrl.split(',')[1]?.length || 0;
        const approxBytes = Math.ceil((base64Len * 3) / 4);
        if (approxBytes <= 80 * 1024 && dataUrl.length <= 120000) {
          return dataUrl;
        }
      }
    }
    throw new Error('Photo could not be compressed under 80 KB. Please choose another image.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Resizes and compresses a logo image file on the client (max 256x256, WebP/JPEG, under 100 KB).
 */
export async function compressLogoFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('Please choose a PNG, JPEG, or WebP image file.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Could not read the selected image.'));
      image.src = objectUrl;
    });

    const maxDim = 256;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas compression is unavailable in this browser.');
    }
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const mimeCandidates = ['image/webp', 'image/jpeg'];
    for (const mime of mimeCandidates) {
      let quality = 0.88;
      while (quality >= 0.35) {
        const dataUrl = canvas.toDataURL(mime, quality);
        if (dataUrl.startsWith(`data:${mime}`) && dataUrl.length < 130000) {
          return dataUrl;
        }
        quality -= 0.12;
      }
    }
    throw new Error('Image is still over 100 KB after compression. Try a simpler logo.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

let sharedAudioCtx: AudioContext | null = null;
let audioUnlockedInSession = false;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

export function isAudioAlertsUnlocked(): boolean {
  return audioUnlockedInSession;
}

/**
 * Unlocks Web Audio playback on an explicit user tap and plays a soft confirmation tick.
 */
export async function unlockAudioAlerts(): Promise<boolean> {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(740, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.06, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
    audioUnlockedInSession = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * Plays a gentle synthesized chime using the shared AudioContext (no external audio assets).
 */
export function playNotificationSound(
  kind: 'new-order' | 'ready' | 'payment-due' | 'waiter-call'
): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;

    if (kind === 'waiter-call') {
      // Crisp 2-tone service bell chime for instant Waiter Call popups
      const notes = [880, 1174.66];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.12);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.12 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.12 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.12);
        osc.stop(now + idx * 0.12 + 0.3);
      });
      return;
    }

    if (kind === 'payment-due') {
      // Distinct warm 3-note descending/ascending chime for Payment Due alerts
      const notes = [587.33, 440, 659.25];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.13, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.32);
      });
      return;
    }

    const notes = kind === 'new-order' ? [660, 880] : [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.26);
    });
  } catch {
    // Audio playback blocked by browser autoplay policy
  }
}
