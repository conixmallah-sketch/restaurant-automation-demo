import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { collection, onSnapshot } from 'firebase/firestore';
import {
  Check,
  Copy,
  Download,
  Printer,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { db, handleFirestoreError, isFirebaseConfigured, OperationType } from '../../firebase';
import { buildTableQrUrl, clampNumberOfTables, MAX_TABLES } from '../../lib/qrParams';
import { ensureMissingTableCodes, regenerateTableCode } from '../../lib/tableCodes';
import { getInitials, isValidImageSrc } from '../../lib/utils';
import type { RestaurantSettings, TableMappingRecord } from '../../types';
import { BrandLogo, useToast } from '../ui/Common';
import { APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

export function AdminTablesQRTab({ settings }: { settings: RestaurantSettings }) {
  const { showToast } = useToast();

  const [mappingsByTable, setMappingsByTable] = useState<Record<string, TableMappingRecord>>({});
  const [mappingsLoaded, setMappingsLoaded] = useState(!isFirebaseConfigured);
  const [qrDataUrls, setQrDataUrls] = useState<Record<string, string>>({});
  const [ensuring, setEnsuring] = useState(false);
  const [listenerError, setListenerError] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [busyTableIds, setBusyTableIds] = useState<Set<string>>(() => new Set());
  const [copiedTableId, setCopiedTableId] = useState<string | null>(null);
  const [confirmTableId, setConfirmTableId] = useState<string | null>(null);

  const syncingRef = useRef(false);
  const autoSyncedSignatureRef = useRef<string>('');

  const tableCount = clampNumberOfTables(settings.numberOfTables);
  const tableIds = useMemo(
    () => Array.from({ length: tableCount }, (_, i) => String(i + 1)),
    [tableCount]
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  // Subscribe to persistent tableMappings/{tableId} (max 50 tables)
  useEffect(() => {
    if (!isFirebaseConfigured || !db) {
      setMappingsLoaded(true);
      return;
    }

    const unsub = onSnapshot(
      collection(db, 'tableMappings'),
      (snap) => {
        const next: Record<string, TableMappingRecord> = {};
        snap.docs.forEach((d) => {
          const data = d.data();
          const tid = String(data.tableId || d.id);
          const code = String(data.code || '').toLowerCase();
          if (tid && code) {
            next[tid] = {
              tableId: tid,
              tableNumber: Number(data.tableNumber || tid),
              code,
              createdAt: data.createdAt ?? null,
              updatedAt: data.updatedAt ?? null,
            };
          }
        });
        setMappingsByTable(next);
        setListenerError(false);
        setSyncError(null);
        setMappingsLoaded(true);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'tableMappings');
        } catch {
          // Structured error logged in dev; surface clear sync error in UI
        }
        setListenerError(true);
        setMappingsLoaded(true);
        setSyncError(
          err.message.includes('permission')
            ? 'Only authenticated owner accounts can view and manage table QR codes.'
            : 'Could not load saved table code mappings.'
        );
      }
    );

    return () => unsub();
  }, []);

  const missingTableIds = useMemo(
    () => tableIds.filter((id) => !mappingsByTable[id]?.code),
    [tableIds, mappingsByTable]
  );

  const runEnsureCodes = useCallback(
    async (silent = false) => {
      if (!isFirebaseConfigured || syncingRef.current) return;
      syncingRef.current = true;
      setEnsuring(true);
      try {
        const res = await ensureMissingTableCodes(tableCount);
        setListenerError(false);
        setSyncError(null);
        if (!silent && res.createdTableIds.length > 0) {
          showToast(
            `Generated unique codes for ${res.createdTableIds.length} table(s).`
          );
        } else if (!silent) {
          showToast('All configured tables already have unique persistent codes.');
        }
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.WRITE, 'tableMappings');
        } catch {
          // Structured error logged in dev
        }
        const msg = err instanceof Error ? err.message : 'Could not generate table codes.';
        setSyncError(msg);
        if (!silent) {
          showToast('Could not save table codes. Please try again.');
        }
      } finally {
        syncingRef.current = false;
        setEnsuring(false);
      }
    },
    [tableCount, showToast]
  );

  // Only generate codes for configured tables (1..min(50, numberOfTables)) that lack one; never overwrite on reload
  useEffect(() => {
    if (!isFirebaseConfigured || !mappingsLoaded || listenerError) return;
    if (missingTableIds.length === 0) return;

    const sig = `${tableCount}:${missingTableIds.join(',')}`;
    if (autoSyncedSignatureRef.current === sig) return;
    autoSyncedSignatureRef.current = sig;
    void runEnsureCodes(true);
  }, [mappingsLoaded, listenerError, missingTableIds, tableCount, runEnsureCodes]);

  // Render QR codes encoding /?table=<randomCode>
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<string, string> = {};
      for (const id of tableIds) {
        const mapping = mappingsByTable[id];
        if (!mapping?.code) continue;
        const url = buildTableQrUrl(origin, mapping.code);
        next[id] = await QRCode.toDataURL(url, {
          width: 480,
          margin: 2,
          color: {
            dark: '#000000',
            light: '#FFFFFF',
          },
          errorCorrectionLevel: 'M',
        });
      }
      if (!cancelled) {
        setQrDataUrls(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tableIds, mappingsByTable, origin]);

  const handleRegenerate = async (tableId: string) => {
    if (busyTableIds.has(tableId)) return;
    setBusyTableIds((prev) => new Set(prev).add(tableId));
    try {
      const nextCode = await regenerateTableCode(Number(tableId));
      setListenerError(false);
      setSyncError(null);
      showToast(`Table ${tableId} updated to code ${nextCode}. Previous QR code is now invalid.`);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, `tableMappings/${tableId}`);
      } catch {
        // Structured error logged in dev
      }
      showToast(`Could not regenerate code for Table ${tableId}.`);
    } finally {
      setBusyTableIds((prev) => {
        const next = new Set(prev);
        next.delete(tableId);
        return next;
      });
    }
  };

  const handleCopyUrl = (tableId: string, code: string) => {
    const url = buildTableQrUrl(origin, code);
    const clip = navigator.clipboard;
    if (!clip?.writeText) {
      showToast('Copy unavailable in this browser.');
      return;
    }
    void clip
      .writeText(url)
      .then(() => {
        setCopiedTableId(tableId);
        showToast(`Copied Table ${tableId} link (${code})`);
        setTimeout(() => {
          setCopiedTableId((prev) => (prev === tableId ? null : prev));
        }, 1800);
      })
      .catch(() => {
        showToast('Could not copy table link.');
      });
  };

  const handleDownloadPng = async (tableId: string, code: string) => {
    const qrSrc = qrDataUrls[tableId];
    if (!qrSrc) return;

    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 840;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#E5E5E5';
    ctx.lineWidth = 4;
    ctx.strokeRect(20, 20, canvas.width - 40, canvas.height - 40);

    const centerX = canvas.width / 2;
    if (settings.logoDataUrl && isValidImageSrc(settings.logoDataUrl)) {
      try {
        const logoImg = await new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = settings.logoDataUrl;
        });
        ctx.save();
        ctx.beginPath();
        ctx.arc(centerX, 95, 38, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(logoImg, centerX - 38, 57, 76, 76);
        ctx.restore();
      } catch {
        ctx.fillStyle = '#000000';
        ctx.beginPath();
        ctx.arc(centerX, 95, 38, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 26px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(getInitials(settings.name), centerX, 95);
      }
    } else {
      ctx.fillStyle = '#000000';
      ctx.beginPath();
      ctx.arc(centerX, 95, 38, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 26px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(getInitials(settings.name), centerX, 95);
    }

    ctx.fillStyle = '#000000';
    ctx.font = '600 28px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(settings.name.slice(0, 28), centerX, 170);

    const qrImg = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = qrSrc;
    });
    ctx.drawImage(qrImg, 110, 210, 420, 420);

    ctx.fillStyle = '#000000';
    ctx.font = '700 44px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(`Table ${tableId}`, centerX, 688);

    ctx.fillStyle = '#525252';
    ctx.font = '600 20px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`Code: ${code}`, centerX, 728);

    ctx.fillStyle = '#737373';
    ctx.font = '500 18px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('Scan to view menu & order', centerX, 766);

    const link = document.createElement('a');
    link.download = `table-${tableId}-qr.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Tables & QR codes</h2>
          <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
            {tableIds.length} of {MAX_TABLES} max tables · Persistent random codes ({origin}/?table=&lt;code&gt;)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={ensuring}
            onClick={() => void runEnsureCodes(false)}
            className="spring-transition min-h-[42px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-2 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${ensuring ? 'animate-spin' : ''}`} />
            <span>{ensuring ? 'Generating codes...' : 'Generate missing codes'}</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="spring-transition min-h-[42px] px-5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium inline-flex items-center gap-2 active:scale-[0.98]"
          >
            <Printer className="h-4 w-4" />
            <span>Print all (6 per page)</span>
          </button>
        </div>
      </div>

      {syncError && (
        <div className="no-print rounded-[20px] border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <p className="font-bold">Could not sync table codes</p>
            <p className="font-normal text-neutral-600 dark:text-neutral-400">{syncError}</p>
          </div>
          <button
            type="button"
            disabled={ensuring}
            onClick={() => void runEnsureCodes(false)}
            className="spring-transition min-h-[36px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium"
          >
            Retry
          </button>
        </div>
      )}

      {/* Screen Grid + 6-per-page Print Layout */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 print:grid-cols-2 print:gap-6">
        {tableIds.map((id, idx) => {
          const mapping = mappingsByTable[id];
          const code = mapping?.code || '';
          const isReady = Boolean(code && qrDataUrls[id]);
          const isBusy = busyTableIds.has(id);
          const isCopied = copiedTableId === id;

          return (
            <div
              key={id}
              style={{ '--stagger-delay': `${Math.min(idx, 8) * 28}ms` } as React.CSSProperties}
              className={`card-stagger-enter card-hover rounded-[24px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-6 flex flex-col items-center text-center gap-4 print:rounded-[16px] print:border-neutral-300 print:bg-white print:text-black print:break-inside-avoid ${
                idx > 0 && idx % 6 === 0 ? 'print:break-before-page' : ''
              }`}
            >
              <div className="w-full flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="sm" />
                  <span className="text-sm font-bold tracking-tight truncate">
                    {settings.name}
                  </span>
                </div>

                {code && (
                  <span className="no-print px-2.5 py-0.5 rounded-full bg-black text-white dark:bg-white dark:text-black text-[10px] font-mono font-bold tracking-wider shrink-0">
                    {code}
                  </span>
                )}
              </div>

              <div className="p-3 rounded-[18px] bg-white border border-neutral-200">
                {isReady ? (
                  <img
                    src={qrDataUrls[id]}
                    alt={`QR code for Table ${id} (${code})`}
                    className="fade-enter h-44 w-44 print:h-36 print:w-36"
                  />
                ) : (
                  <div className="skeleton-shimmer h-44 w-44 print:h-36 print:w-36 bg-neutral-100 rounded-lg" />
                )}
              </div>

              <div>
                <h3 className="text-xl font-bold tracking-tight">Table {id}</h3>
                <p className="text-xs font-mono font-normal text-neutral-600 dark:text-neutral-300 mt-0.5 tabular-nums">
                  {code ? `/?table=${code}` : 'Assigning random code...'}
                </p>
                <p className="text-[11px] font-normal text-neutral-500 mt-0.5">Scan to view menu & order</p>
              </div>

              <div className="no-print w-full space-y-2">
                <button
                  type="button"
                  disabled={!isReady || isBusy}
                  onClick={() => void handleDownloadPng(id, code)}
                  className="spring-transition w-full min-h-[42px] rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center justify-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98] disabled:opacity-45"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download PNG</span>
                </button>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!code || isBusy}
                    onClick={() => handleCopyUrl(id, code)}
                    className="spring-transition min-h-[38px] px-3 rounded-full border border-neutral-200 dark:border-neutral-800 text-[11px] font-medium inline-flex items-center justify-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.97] disabled:opacity-45"
                  >
                    {isCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    <span>{isCopied ? 'Copied' : 'Copy link'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      if (code) {
                        setConfirmTableId(id);
                      } else {
                        void runEnsureCodes(false);
                      }
                    }}
                    className="spring-transition min-h-[38px] px-3 rounded-full border border-neutral-200 dark:border-neutral-800 text-[11px] font-medium inline-flex items-center justify-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.97] disabled:opacity-45"
                  >
                    <RotateCcw className={`h-3 w-3 ${isBusy ? 'animate-spin' : ''}`} />
                    <span>{code ? 'Regenerate' : 'Generate'}</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Confirmation modal for Regenerating a table code */}
      <AnimatePresence>
        {confirmTableId && (
          <motion.div
            key="qr-confirm-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: APPLE_EASE }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4 no-print"
            onClick={() => setConfirmTableId(null)}
          >
            <motion.div
              key="qr-confirm-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={`Regenerate Table ${confirmTableId} code`}
              initial={{ opacity: 0, y: 24, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 18, scale: 0.97 }}
              transition={APPLE_SHEET_SPRING}
              className="w-full sm:max-w-sm rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl space-y-4 pb-safe"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold tracking-tight">
                  Regenerate Table {confirmTableId} code?
                </h3>
                <button
                  type="button"
                  onClick={() => setConfirmTableId(null)}
                  aria-label="Close confirmation"
                  className="h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <p className="text-sm font-normal text-neutral-600 dark:text-neutral-400 leading-relaxed">
                Generating a new random code will replace <strong className="font-bold text-black dark:text-white">Table {confirmTableId}</strong>&apos;s current code (
                <span className="font-mono">{mappingsByTable[confirmTableId]?.code}</span>). Old printed QR codes for this table will stop working immediately.
              </p>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setConfirmTableId(null)}
                  className="flex-1 min-h-[44px] rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const tid = confirmTableId;
                    setConfirmTableId(null);
                    void handleRegenerate(tid);
                  }}
                  className="flex-1 min-h-[44px] rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium"
                >
                  Regenerate code
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
