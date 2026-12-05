import React, { useCallback, useEffect, useRef, useState } from 'react';
import { collection, doc, getCountFromServer, writeBatch } from 'firebase/firestore';
import { Database, ExternalLink, ShieldAlert, Trash2, Upload } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { db, handleFirestoreError, isFirebaseConfigured, OperationType } from '../../firebase';
import { logOwnerAction } from '../../lib/auditLog';
import { normalizeRetentionDays } from '../../lib/cleanup';
import { clampNumberOfTables, MAX_TABLES } from '../../lib/qrParams';
import { splitRestaurantSettings } from '../../lib/settingsSplit';
import {
  compressLogoFile,
  isValidGoogleMapsUrl,
  isValidGoogleReviewUrl,
  isValidImageSrc,
  sanitizeText,
} from '../../lib/utils';
import type { RestaurantSettings } from '../../types';
import { BrandLogo, useToast } from '../ui/Common';
import { ResetWebDataModal } from './ResetWebDataModal';

export function AdminSettingsTab({
  settings,
  onResetComplete,
}: {
  settings: RestaurantSettings;
  onResetComplete?: () => void;
}) {
  const { staffRole } = useAuth();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [form, setForm] = useState<RestaurantSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [storedOrderCount, setStoredOrderCount] = useState<number | null>(null);
  const [resetModalOpen, setResetModalOpen] = useState(false);

  const isOwner = staffRole === 'owner';

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const refreshOrderCount = useCallback(async () => {
    if (!isFirebaseConfigured || !db) return;
    try {
      const snap = await getCountFromServer(collection(db, 'orders'));
      setStoredOrderCount(snap.data().count);
    } catch {
      // Non-blocking usage hint
    }
  }, []);

  useEffect(() => {
    void refreshOrderCount();
  }, [refreshOrderCount]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCompressing(true);
    try {
      const dataUrl = await compressLogoFile(file);
      setForm((prev) => ({ ...prev, logoDataUrl: dataUrl }));
      showToast('Logo compressed and ready. Tap Save changes.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Logo upload failed.');
    } finally {
      setCompressing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();

    const mapsTrimmed = form.mapsLink.trim();
    if (mapsTrimmed && !isValidGoogleMapsUrl(mapsTrimmed)) {
      showToast(
        'Google Maps link must be https:// using google.com/maps, maps.app.goo.gl, goo.gl/maps, or g.page.'
      );
      return;
    }

    const reviewTrimmed = form.reviewLink.trim();
    if (reviewTrimmed && !isValidGoogleReviewUrl(reviewTrimmed)) {
      showToast('Google review link must be a valid https:// Google URL.');
      return;
    }

    const logoTrimmed = form.logoDataUrl.trim();
    if (logoTrimmed && !isValidImageSrc(logoTrimmed)) {
      showToast('Logo must be an uploaded image or valid https:// image URL.');
      return;
    }

    const payload: RestaurantSettings = {
      name: sanitizeText(form.name, 100) || 'TableOrder Kitchen',
      tagline: sanitizeText(form.tagline, 160),
      logoDataUrl: logoTrimmed.slice(0, 150000),
      mapsLink: mapsTrimmed.slice(0, 500),
      reviewLink: reviewTrimmed.slice(0, 500),
      phone: sanitizeText(form.phone, 30),
      numberOfTables: clampNumberOfTables(form.numberOfTables),
      wifiName: sanitizeText(form.wifiName, 80),
      wifiPass: sanitizeText(form.wifiPass, 80),
      prepTime: Math.max(1, Math.min(180, Math.round(Number(form.prepTime) || 15))),
      offerText: sanitizeText(form.offerText, 240),
      retentionDays: normalizeRetentionDays(form.retentionDays),
    };

    setSaving(true);
    try {
      const { publicDoc, guestWifiDoc, opsDoc } = splitRestaurantSettings(payload);
      const batch = writeBatch(db);
      batch.set(doc(db, 'settings', 'public'), publicDoc);
      batch.set(doc(db, 'settings', 'guestWifi'), guestWifiDoc);
      batch.set(doc(db, 'settings', 'ops'), opsDoc);
      await batch.commit();
      void logOwnerAction(
        'settings_updated',
        'split_settings',
        `Updated settings (tables=${payload.numberOfTables}, prepTime=${payload.prepTime}m, retention=${payload.retentionDays}d)`
      );
      showToast('Settings saved.');
    } catch (err) {
      showToast('Could not save settings.');
      try {
        handleFirestoreError(err, OperationType.WRITE, 'settings');
      } catch {
        // Logged
      }
    } finally {
      setSaving(false);
    }
  };

  const mapsValid = isValidGoogleMapsUrl(form.mapsLink);
  const reviewValid = isValidGoogleReviewUrl(form.reviewLink);

  return (
    <div className="max-w-2xl space-y-10">
      <form onSubmit={(e) => void handleSave(e)} className="space-y-8">
      <div>
        <h2 className="text-xl font-bold tracking-tight">Restaurant settings</h2>
        <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
          Updates apply live across customer menus, kitchen boards, QR cards, and reports.
        </p>
      </div>

      {/* Branding & Logo */}
      <section
        style={{ '--stagger-delay': '0ms' } as React.CSSProperties}
        className="card-stagger-enter rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-6 space-y-5"
      >
        <h3 className="text-sm font-bold">Identity & logo</h3>

        <div className="flex flex-wrap items-center gap-4">
          <BrandLogo logoDataUrl={form.logoDataUrl} name={form.name} size="lg" />
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={compressing}
              onClick={() => fileInputRef.current?.click()}
              className="spring-transition min-h-[42px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{compressing ? 'Compressing...' : 'Upload logo'}</span>
            </button>

            {form.logoDataUrl && (
              <button
                type="button"
                onClick={() => setForm({ ...form, logoDataUrl: '' })}
                className="fade-enter spring-transition min-h-[42px] px-4 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Remove logo</span>
              </button>
            )}
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
            Or paste logo image URL (https://...)
          </label>
          <input
            type="text"
            value={form.logoDataUrl.startsWith('data:') ? '' : form.logoDataUrl}
            onChange={(e) => setForm({ ...form, logoDataUrl: e.target.value })}
            placeholder={
              form.logoDataUrl.startsWith('data:')
                ? 'Uploaded image stored directly (clear to paste URL)'
                : 'https://...'
            }
            className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
          />
          <p className="mt-1 text-[11px] font-normal text-neutral-500">
            Uploaded logos are automatically resized to max 256×256 and compressed under 100 KB.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
              Restaurant name
            </label>
            <input
              type="text"
              required
              maxLength={100}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
              Phone (optional, tap-to-call)
            </label>
            <input
              type="tel"
              maxLength={30}
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="+91 98765 43210"
              className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
            Tagline
          </label>
          <input
            type="text"
            maxLength={160}
            value={form.tagline}
            onChange={(e) => setForm({ ...form, tagline: e.target.value })}
            className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
          />
        </div>
      </section>

      {/* Google Links */}
      <section
        style={{ '--stagger-delay': '40ms' } as React.CSSProperties}
        className="card-stagger-enter rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-6 space-y-5"
      >
        <h3 className="text-sm font-bold">Google Maps & reviews</h3>

        <div>
          <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
            Google Maps link
          </label>
          <div className="flex items-center gap-2">
            <input
              type="url"
              maxLength={500}
              value={form.mapsLink}
              onChange={(e) => setForm({ ...form, mapsLink: e.target.value })}
              placeholder="https://maps.app.goo.gl/..."
              className="flex-1 min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
            />
            {mapsValid && (
              <a
                href={form.mapsLink}
                target="_blank"
                rel="noopener noreferrer"
                className="fade-enter spring-transition min-h-[44px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 shrink-0 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
              >
                <span>Test link</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
          {form.mapsLink.trim() && !mapsValid && (
            <p className="fade-enter mt-1 text-xs text-neutral-600 dark:text-neutral-400">
              Must be https:// on google.com/maps, maps.app.goo.gl, goo.gl/maps, or g.page.
            </p>
          )}
        </div>

        <div>
          <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
            Google review link
          </label>
          <div className="flex items-center gap-2">
            <input
              type="url"
              maxLength={500}
              value={form.reviewLink}
              onChange={(e) => setForm({ ...form, reviewLink: e.target.value })}
              placeholder="https://g.page/r/.../review"
              className="flex-1 min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
            />
            {reviewValid && (
              <a
                href={form.reviewLink}
                target="_blank"
                rel="noopener noreferrer"
                className="fade-enter spring-transition min-h-[44px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 shrink-0 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
              >
                <span>Test link</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>
      </section>

      {/* Operations & Guest WiFi */}
      <section
        style={{ '--stagger-delay': '80ms' } as React.CSSProperties}
        className="card-stagger-enter rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-6 space-y-5"
      >
        <h3 className="text-sm font-bold">Floor, WiFi & complimentary offer</h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
              Number of tables (max {MAX_TABLES})
            </label>
            <input
              type="number"
              min={1}
              max={MAX_TABLES}
              required
              value={form.numberOfTables}
              onChange={(e) => setForm({ ...form, numberOfTables: Number(e.target.value) })}
              className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
              Default prep time (minutes)
            </label>
            <input
              type="number"
              min={1}
              max={180}
              required
              value={form.prepTime}
              onChange={(e) => setForm({ ...form, prepTime: Number(e.target.value) })}
              className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
              WiFi network name
            </label>
            <input
              type="text"
              maxLength={80}
              value={form.wifiName}
              onChange={(e) => setForm({ ...form, wifiName: e.target.value })}
              className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
              WiFi password
            </label>
            <input
              type="text"
              maxLength={80}
              value={form.wifiPass}
              onChange={(e) => setForm({ ...form, wifiPass: e.target.value })}
              className="w-full min-h-[44px] rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 text-base"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
            Complimentary offer text (shown with coupon after feedback)
          </label>
          <textarea
            rows={2}
            maxLength={240}
            value={form.offerText}
            onChange={(e) => setForm({ ...form, offerText: e.target.value })}
            className="w-full rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 px-3.5 py-2.5 text-base"
          />
        </div>
      </section>

      {/* History Retention & Storage Usage */}
      <section
        style={{ '--stagger-delay': '120ms' } as React.CSSProperties}
        className="card-stagger-enter rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-6 space-y-5"
      >
        <div>
          <h3 className="text-sm font-bold">History retention</h3>
          <p className="mt-1 text-xs font-normal text-neutral-500 dark:text-neutral-400">
            History older than this is deleted automatically. Daily sales summaries are kept forever.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          {([7, 15, 30] as const).map((days) => {
            const active = normalizeRetentionDays(form.retentionDays) === days;
            return (
              <button
                key={days}
                type="button"
                onClick={() => setForm({ ...form, retentionDays: days })}
                className={`spring-transition min-h-[44px] px-4 rounded-full border text-xs font-medium active:scale-[0.98] ${
                  active
                    ? 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black'
                    : 'border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300'
                }`}
              >
                {days} days
              </button>
            );
          })}
        </div>

        <div className="rounded-[16px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 p-4 flex items-start gap-3">
          <Database className="h-4 w-4 mt-0.5 shrink-0 text-neutral-600 dark:text-neutral-400" />
          <div className="space-y-1 text-xs">
            <p className="font-semibold text-black dark:text-white">Usage</p>
            <p className="text-neutral-600 dark:text-neutral-400 tabular-nums">
              Orders currently stored:{' '}
              <span className="font-semibold text-black dark:text-white">
                {storedOrderCount !== null ? storedOrderCount : '—'}
              </span>{' '}
              · Retention: {normalizeRetentionDays(settings.retentionDays)} days
            </p>
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
              Check Firebase Console &gt; Usage for free-plan limits.
            </p>
          </div>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="spring-transition min-h-[48px] px-8 rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium active:scale-[0.98] disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save changes'}
        </button>
      </div>
    </form>

    {isOwner && (
      <>
        <section
          aria-label="Danger Zone"
          style={{ '--stagger-delay': '160ms' } as React.CSSProperties}
          className="card-stagger-enter rounded-[22px] border border-neutral-900 dark:border-neutral-200 bg-neutral-50/70 dark:bg-neutral-950 p-6 space-y-4"
        >
          <div className="flex items-start gap-3">
            <div className="h-9 w-9 rounded-full bg-black text-white dark:bg-white dark:text-black flex items-center justify-center shrink-0 mt-0.5">
              <ShieldAlert className="h-4 w-4" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold tracking-tight">Danger Zone</h3>
              <p className="text-xs font-normal text-neutral-600 dark:text-neutral-400 leading-relaxed">
                Owner-only operational reset. Permanently clears customer orders, kitchen tickets, waiter calls, temporary WiFi grants, and sales counters while keeping your staff accounts, restaurant identity, settings, and security rules intact.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-neutral-200 dark:border-neutral-800">
            <p className="text-[11px] font-normal text-neutral-500 dark:text-neutral-400">
              Requires password re-authentication and typed confirmation sentence.
            </p>
            <button
              type="button"
              onClick={() => setResetModalOpen(true)}
              className="spring-transition h-8 px-3 rounded-full bg-transparent border border-red-600 dark:border-red-500 text-red-600 dark:text-red-500 text-xs font-medium inline-flex items-center gap-1.5 shadow-none hover:bg-red-50 active:bg-red-100 dark:hover:bg-red-950/40 dark:active:bg-red-950/60 active:scale-[0.98]"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>Reset Web Data</span>
            </button>
          </div>
        </section>

        <ResetWebDataModal
          open={resetModalOpen}
          onClose={() => setResetModalOpen(false)}
          onResetComplete={() => {
            void refreshOrderCount();
            onResetComplete?.();
          }}
        />
      </>
    )}
    </div>
  );
}
