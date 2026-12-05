import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  writeBatch,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { Download, Search, Trash2, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { db, handleFirestoreError, OperationType } from '../../firebase';
import { logOwnerAction } from '../../lib/auditLog';
import { toLocalDateKey } from '../../lib/dailyStats';
import { computeOrderTotal, formatDateTimeShort, formatINR, toDate } from '../../lib/utils';
import type { MenuItem, Order, PayMethod } from '../../types';
import { useToast } from '../ui/Common';
import { APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

const PAGE_SIZE = 25;

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function AdminHistoryTab({
  menuMap,
  retentionDays,
}: {
  menuMap: Map<string, MenuItem>;
  retentionDays: number;
}) {
  const { showToast } = useToast();
  const [orders, setOrders] = useState<Order[]>([]);
  const [lastDoc, setLastDoc] = useState<QueryDocumentSnapshot | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [searchId, setSearchId] = useState('');
  const [tableFilter, setTableFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);

  const mapDoc = (d: QueryDocumentSnapshot): Order => {
    const data = d.data();
    return {
      id: d.id,
      tableId: String(data.tableId || ''),
      uid: String(data.uid || ''),
      items: Array.isArray(data.items) ? data.items : [],
      note: String(data.note || ''),
      status: (data.status as Order['status']) || 'new',
      payMethod: (data.payMethod as PayMethod) || '',
      billRequested: Boolean(data.billRequested),
      couponCode: String(data.couponCode || ''),
      createdAt: data.createdAt ?? null,
      paidAt: data.paidAt ?? null,
    };
  };

  const loadPage = useCallback(async (cursor: QueryDocumentSnapshot | null, reset: boolean) => {
    if (reset) setLoading(true);
    else setLoadingMore(true);

    try {
      let paidAccumulated: Order[] = [];
      let nextCursor = cursor;
      let exhausted = false;

      // Scan pages of newest orders to collect up to 25 paid orders without needing composite indexes
      for (let round = 0; round < 4; round += 1) {
        const q = nextCursor
          ? query(
              collection(db, 'orders'),
              orderBy('createdAt', 'desc'),
              startAfter(nextCursor),
              limit(PAGE_SIZE)
            )
          : query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(PAGE_SIZE));

        const snap = await getDocs(q);
        if (snap.empty) {
          exhausted = true;
          break;
        }
        nextCursor = snap.docs[snap.docs.length - 1];
        const batchPaid = snap.docs.map(mapDoc).filter((o) => o.status === 'paid');
        paidAccumulated = [...paidAccumulated, ...batchPaid];

        if (snap.docs.length < PAGE_SIZE) {
          exhausted = true;
          break;
        }
        if (paidAccumulated.length >= PAGE_SIZE) {
          break;
        }
      }

      setLastDoc(nextCursor);
      setHasMore(!exhausted);
      setOrders((prev) => (reset ? paidAccumulated : [...prev, ...paidAccumulated]));
    } catch (err) {
      showToast('Could not load order history.');
      try {
        handleFirestoreError(err, OperationType.LIST, 'orders');
      } catch {
        // Logged
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadPage(null, true);
  }, [loadPage]);

  const filtered = useMemo(() => {
    const q = searchId.trim().toLowerCase().replace(/^#/, '');
    const t = tableFilter.trim();
    const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
    const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;

    return orders.filter((o) => {
      if (q && !o.id.toLowerCase().includes(q)) return false;
      if (t && o.tableId !== t) return false;
      const d = toDate(o.paidAt) || toDate(o.createdAt);
      const ms = d ? d.getTime() : 0;
      if (fromMs !== null && ms < fromMs) return false;
      if (toMs !== null && ms > toMs) return false;
      return true;
    });
  }, [orders, searchId, tableFilter, dateFrom, dateTo]);

  const rangeTotal = useMemo(
    () =>
      filtered.reduce((sum, o) => sum + computeOrderTotal(o.items, menuMap).total, 0),
    [filtered, menuMap]
  );

  const handleDeleteOrder = async (orderId: string) => {
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'orders', orderId));
      batch.delete(doc(db, 'kitchenOrders', orderId));
      await batch.commit();
      void logOwnerAction('order_deleted', orderId, `Deleted historical order ${orderId}`);
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
      setSelectedOrder(null);
      showToast('Order removed from history.');
    } catch (err) {
      showToast('Could not delete order.');
      try {
        handleFirestoreError(err, OperationType.DELETE, `orders/${orderId}`);
      } catch {
        // Logged
      }
    }
  };

  const handleDownloadCsv = () => {
    if (filtered.length === 0) {
      showToast('No filtered history rows to export.');
      return;
    }
    const headers = ['Table', 'Items', 'Total', 'Payment method', 'Time'];
    const rows = filtered.map((order) => {
      const { lines, total } = computeOrderTotal(order.items, menuMap);
      const itemsText = lines.map((l) => `${l.qty}x ${l.name}`).join('; ');
      const payLabel = order.payMethod === 'counter' ? 'Pay at counter' : 'Cash at table';
      const timeLabel = formatDateTimeShort(order.paidAt || order.createdAt);
      return [
        escapeCsvCell(`Table ${order.tableId}`),
        escapeCsvCell(itemsText),
        escapeCsvCell(String(total)),
        escapeCsvCell(payLabel),
        escapeCsvCell(timeLabel),
      ].join(',');
    });
    const csv = [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tableorder-history-${toLocalDateKey(new Date())}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(`Exported ${filtered.length} ${filtered.length === 1 ? 'order' : 'orders'} to CSV.`);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Order history</h2>
          <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 tabular-nums">
            {filtered.length} paid orders · Total {formatINR(rangeTotal)} · History is kept for {retentionDays} days
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={filtered.length === 0}
            className="spring-transition min-h-[40px] px-4 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98] disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void loadPage(null, true)}
            className="spring-transition min-h-[40px] px-4 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative">
          <Search className="h-4 w-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchId}
            onChange={(e) => setSearchId(e.target.value)}
            placeholder="Order #..."
            className="w-full min-h-[42px] pl-10 pr-3 rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-base focus:outline-none focus:border-black dark:focus:border-white"
          />
        </div>
        <input
          type="text"
          value={tableFilter}
          onChange={(e) => setTableFilter(e.target.value)}
          placeholder="Table number (e.g. 5)"
          className="w-full min-h-[42px] px-3.5 rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-base focus:outline-none focus:border-black dark:focus:border-white"
        />
        <input
          type="date"
          aria-label="From date"
          value={dateFrom}
          onChange={(e) => setDateFrom(e.target.value)}
          className="w-full min-h-[42px] px-3.5 rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-base focus:outline-none focus:border-black dark:focus:border-white"
        />
        <input
          type="date"
          aria-label="To date"
          value={dateTo}
          onChange={(e) => setDateTo(e.target.value)}
          className="w-full min-h-[42px] px-3.5 rounded-[14px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-base focus:outline-none focus:border-black dark:focus:border-white"
        />
      </div>

      {/* Table / List */}
      {loading ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              style={{ '--stagger-delay': `${i * 45}ms` } as React.CSSProperties}
              className="card-stagger-enter skeleton-shimmer h-16 rounded-[18px] bg-neutral-100 dark:bg-neutral-900"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="fade-enter rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-10 text-center text-sm text-neutral-500">
          No paid orders match the current filters.
        </div>
      ) : (
        <div className="fade-enter rounded-[22px] border border-neutral-200 dark:border-neutral-800 overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-900">
          {filtered.map((order) => {
            const { lines, total } = computeOrderTotal(order.items, menuMap);
            return (
              <button
                key={order.id}
                type="button"
                onClick={() => setSelectedOrder(order)}
                className="spring-transition w-full text-left px-5 py-4 hover:bg-neutral-50 dark:hover:bg-neutral-950 active:bg-neutral-100/80 dark:active:bg-neutral-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2.5 text-sm">
                    <span className="font-bold tabular-nums">#{order.id.slice(-5).toUpperCase()}</span>
                    <span className="text-neutral-400">·</span>
                    <span className="font-bold">Table {order.tableId}</span>
                    <span className="text-neutral-400">·</span>
                    <span className="text-xs font-normal text-neutral-500">
                      {order.payMethod === 'counter' ? 'Pay at counter' : 'Cash at table'}
                    </span>
                  </div>
                  <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 truncate">
                    {lines.map((l) => `${l.qty}× ${l.name}`).join(', ')}
                  </p>
                </div>

                <div className="flex sm:flex-col items-center sm:items-end justify-between gap-1 shrink-0">
                  <span className="text-sm font-bold tabular-nums">
                    {formatINR(total)}
                  </span>
                  <span className="text-[11px] font-normal text-neutral-500 tabular-nums">
                    {formatDateTimeShort(order.paidAt || order.createdAt)}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {hasMore && !loading && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadPage(lastDoc, false)}
            className="spring-transition min-h-[44px] px-6 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
          >
            {loadingMore ? 'Loading...' : 'Load more'}
          </button>
        </div>
      )}

      {/* Order Detail Modal */}
      <AnimatePresence>
        {selectedOrder && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: APPLE_EASE }}
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-4"
            onClick={() => setSelectedOrder(null)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              initial={{ opacity: 0, y: 24, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.98 }}
              transition={APPLE_SHEET_SPRING}
              className="w-full sm:max-w-md rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl space-y-4 pb-safe"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold tracking-tight tabular-nums">
                    Order #{selectedOrder.id.slice(-5).toUpperCase()}
                  </h3>
                  <p className="text-xs font-normal text-neutral-500">
                    <strong className="font-bold text-black dark:text-white">Table {selectedOrder.tableId}</strong> ·{' '}
                    {formatDateTimeShort(selectedOrder.paidAt || selectedOrder.createdAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedOrder(null)}
                  aria-label="Close receipt"
                  className="spring-transition h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-95"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {(() => {
                const { lines, total } = computeOrderTotal(selectedOrder.items, menuMap);
                return (
                  <div className="space-y-3">
                    <ul className="divide-y divide-neutral-100 dark:divide-neutral-900 border-t border-b border-neutral-100 dark:border-neutral-900">
                      {lines.map((line) => (
                        <li key={line.id} className="py-2.5 flex justify-between text-sm">
                          <span>
                            {line.qty}× {line.name}
                          </span>
                          <span className="tabular-nums font-medium">
                            {formatINR(line.subtotal)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {selectedOrder.note && (
                      <p className="text-xs text-neutral-500">Note: {selectedOrder.note}</p>
                    )}
                    <div className="flex items-center justify-between text-base font-bold">
                      <span>Total paid</span>
                      <span className="tabular-nums">{formatINR(total)}</span>
                    </div>
                  </div>
                );
              })()}

              <div className="pt-2 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => void handleDeleteOrder(selectedOrder.id)}
                  className="spring-transition min-h-[44px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 active:scale-[0.98]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedOrder(null)}
                  className="spring-transition min-h-[44px] px-6 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium active:scale-[0.98]"
                >
                  Close
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
