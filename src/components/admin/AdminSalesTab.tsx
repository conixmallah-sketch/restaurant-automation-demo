import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import { motion } from 'motion/react';
import { handleFirestoreError, isFirebaseConfigured, OperationType } from '../../firebase';
import {
  addDaysToDateKey,
  fetchDailyStatsRange,
  toLocalDateKey,
} from '../../lib/dailyStats';
import type { PaymentDueTable } from '../../lib/paymentDue';
import {
  computeOrderTotal,
  formatINR,
  formatTimeShort,
  isSameDay,
  toDate,
} from '../../lib/utils';
import type { DailyStats, MenuItem, Order, RestaurantSettings } from '../../types';
import { BrandLogo, useToast } from '../ui/Common';
import { AnimatedNumber, APPLE_EASE, APPLE_SPRING } from '../ui/MotionPrimitives';

type SalesPeriodMode = '7d' | 'month' | 'custom';

function buildDateKeysBetween(fromKey: string, toKey: string, maxDays = 62): string[] {
  if (!fromKey || !toKey || fromKey > toKey) return [];
  const [fy, fm, fd] = fromKey.split('-').map(Number);
  const [ty, tm, td] = toKey.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return [];
  const cursor = new Date(fy, fm - 1, fd);
  const end = new Date(ty, tm - 1, td);
  const keys: string[] = [];
  while (cursor <= end && keys.length < maxDays) {
    keys.push(toLocalDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return keys;
}

function formatDayShortLabel(dateKey: string, mode: SalesPeriodMode): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d);
  if (mode === '7d') {
    return dt.toLocaleDateString('en-IN', { weekday: 'short' });
  }
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function AdminSalesTab({
  menuMap,
  settings,
  activeOrders,
  todayPaidOrders,
  statsRevision,
  paymentDueMap,
  onOpenPaymentConfirm,
}: {
  menuMap: Map<string, MenuItem>;
  settings: RestaurantSettings;
  activeOrders: Order[];
  todayPaidOrders: Order[];
  statsRevision: number;
  paymentDueMap: Map<string, PaymentDueTable>;
  onOpenPaymentConfirm: (table: PaymentDueTable) => void;
}) {
  const { showToast } = useToast();
  const todayKey = toLocalDateKey(new Date());
  const firstOfMonthKey = `${todayKey.slice(0, 8)}01`;

  const [periodMode, setPeriodMode] = useState<SalesPeriodMode>('7d');
  const [customFrom, setCustomFrom] = useState<string>(firstOfMonthKey);
  const [customTo, setCustomTo] = useState<string>(todayKey);
  const [statsDocs, setStatsDocs] = useState<DailyStats[]>([]);
  const [loading, setLoading] = useState(true);

  const { rangeFromKey, rangeToKey, periodTitle } = useMemo(() => {
    const now = new Date();
    const today = toLocalDateKey(now);
    if (periodMode === '7d') {
      return {
        rangeFromKey: addDaysToDateKey(now, -6),
        rangeToKey: today,
        periodTitle: 'Last 7 days',
      };
    }
    if (periodMode === 'month') {
      return {
        rangeFromKey: addDaysToDateKey(now, -29),
        rangeToKey: today,
        periodTitle: 'Last 30 days (Month)',
      };
    }
    const safeFrom = customFrom && customFrom <= (customTo || today) ? customFrom : customTo || today;
    const safeTo = customTo && customTo >= safeFrom ? customTo : safeFrom;
    return {
      rangeFromKey: safeFrom,
      rangeToKey: safeTo,
      periodTitle: `${safeFrom} to ${safeTo}`,
    };
  }, [periodMode, customFrom, customTo]);

  const loadDailyStats = useCallback(async () => {
    if (!isFirebaseConfigured) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const rows = await fetchDailyStatsRange(rangeFromKey, rangeToKey);
      setStatsDocs(rows);
    } catch (err) {
      showToast('Could not load sales summaries.');
      try {
        handleFirestoreError(err, OperationType.LIST, 'dailyStats');
      } catch {
        // Logged
      }
    } finally {
      setLoading(false);
    }
  }, [rangeFromKey, rangeToKey, showToast]);

  useEffect(() => {
    void loadDailyStats();
  }, [loadDailyStats, statsRevision]);

  // Today's live KPIs from today's paid orders
  const todayMetrics = useMemo(() => {
    let todaySales = 0;
    todayPaidOrders.forEach((order) => {
      todaySales += computeOrderTotal(order.items, menuMap).total;
    });
    const todayCount = todayPaidOrders.length;
    return {
      todaySales,
      todayCount,
      todayAvg: todayCount ? todaySales / todayCount : 0,
    };
  }, [todayPaidOrders, menuMap]);

  // Period analytics from permanent dailyStats summaries
  const summaryAnalytics = useMemo(() => {
    const statsByDate = new Map<string, DailyStats>();
    let totalSales = 0;
    let totalOrders = 0;
    let cashTotal = 0;
    let counterTotal = 0;
    const itemTotals = new Map<string, number>();

    statsDocs.forEach((docItem) => {
      statsByDate.set(docItem.date, docItem);
      totalSales += docItem.totalSales;
      totalOrders += docItem.ordersCount;
      cashTotal += docItem.cashTotal;
      counterTotal += docItem.counterTotal;
      Object.entries(docItem.itemCounts).forEach(([name, qty]) => {
        itemTotals.set(name, (itemTotals.get(name) || 0) + qty);
      });
    });

    const chartKeys = buildDateKeysBetween(rangeFromKey, rangeToKey, 62);
    const chartDays = chartKeys.map((key) => {
      const docItem = statsByDate.get(key);
      return {
        key,
        label: formatDayShortLabel(key, periodMode),
        total: docItem?.totalSales || 0,
        count: docItem?.ordersCount || 0,
      };
    });

    const maxDayTotal = Math.max(1, ...chartDays.map((d) => d.total));
    const totalSplit = cashTotal + counterTotal;
    const counterPct = totalSplit ? Math.round((counterTotal / totalSplit) * 100) : 0;
    const cashPct = totalSplit ? 100 - counterPct : 0;

    const topItems = Array.from(itemTotals.entries())
      .map(([name, qty]) => ({ name, qty }))
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);

    return {
      totalSales,
      totalOrders,
      cashTotal,
      counterTotal,
      cashPct,
      counterPct,
      chartDays,
      maxDayTotal,
      topItems,
    };
  }, [statsDocs, rangeFromKey, rangeToKey, periodMode]);

  const unpaidServedToday = useMemo(() => {
    const today = new Date();
    return activeOrders
      .filter((o) => {
        if (o.status !== 'served') return false;
        const d = toDate(o.createdAt);
        return !d || isSameDay(d, today);
      })
      .sort((a, b) => {
        const na = Number(a.tableId);
        const nb = Number(b.tableId);
        if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
        return a.tableId.localeCompare(b.tableId);
      });
  }, [activeOrders]);

  const unpaidServedTodayTotal = useMemo(
    () =>
      unpaidServedToday.reduce(
        (sum, o) => sum + computeOrderTotal(o.items, menuMap).total,
        0
      ),
    [unpaidServedToday, menuMap]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Sales & daily report</h2>
          <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
            Today&apos;s numbers update live; historical totals are read from permanent daily summaries.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDailyStats()}
            className="min-h-[42px] px-4 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="spring-transition min-h-[42px] px-5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium inline-flex items-center gap-2 active:scale-[0.98]"
          >
            <Printer className="h-4 w-4" />
            <span>Print / Save PDF report</span>
          </button>
        </div>
      </div>

      {/* Print-only Branded Daily Report Header */}
      <div className="hidden print:flex items-center justify-between border-b border-neutral-300 pb-4 mb-6">
        <div className="flex items-center gap-3">
          <BrandLogo logoDataUrl={settings.logoDataUrl} name={settings.name} size="md" />
          <div>
            <h1 className="text-xl font-semibold">{settings.name} — Daily Sales Report</h1>
            <p className="text-xs text-neutral-600">
              {periodTitle} · Generated {new Date().toLocaleString('en-IN')}
            </p>
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-5">
          <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">Today&apos;s revenue</span>
          <p className="mt-2 text-2xl font-bold tracking-tight tabular-nums">
            <AnimatedNumber
              value={todayMetrics.todaySales}
              formatter={(n) => formatINR(Math.round(n))}
            />
          </p>
          <p className="mt-1 text-xs font-normal text-neutral-500 tabular-nums">
            {todayMetrics.todayCount} paid {todayMetrics.todayCount === 1 ? 'order' : 'orders'}
          </p>
        </div>

        <div className="card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-5">
          <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">Average order value</span>
          <p className="mt-2 text-2xl font-bold tracking-tight tabular-nums">
            <AnimatedNumber
              value={todayMetrics.todayAvg}
              formatter={(n) => formatINR(Math.round(n))}
            />
          </p>
          <p className="mt-1 text-xs font-normal text-neutral-500">Today</p>
        </div>

        <div className="card-hover rounded-[20px] border border-neutral-200 dark:border-neutral-800 p-5">
          <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">{periodTitle}</span>
          <p className="mt-2 text-2xl font-bold tracking-tight tabular-nums">
            <AnimatedNumber
              value={summaryAnalytics.totalSales}
              formatter={(n) => formatINR(Math.round(n))}
            />
          </p>
          <p className="mt-1 text-xs font-normal text-neutral-500 tabular-nums">
            {summaryAnalytics.totalOrders}{' '}
            {summaryAnalytics.totalOrders === 1 ? 'paid order' : 'paid orders'} (daily summaries)
          </p>
        </div>
      </div>

      {/* Period Switcher & Custom Date Range */}
      <div className="rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 no-print">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: '7d', label: '7 days' },
              { id: 'month', label: 'Month (30 days)' },
              { id: 'custom', label: 'Date range' },
            ] as const
          ).map((mode) => {
            const active = periodMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => setPeriodMode(mode.id)}
                className={`relative spring-transition active:scale-[0.97] min-h-[38px] px-4 rounded-full border text-xs font-medium ${
                  active
                    ? 'border-transparent text-white dark:text-black'
                    : 'border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400 hover:text-black dark:hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="sales-period-pill"
                    transition={APPLE_SPRING}
                    className="absolute inset-0 rounded-full bg-black dark:bg-white"
                  />
                )}
                <span className="relative z-10">{mode.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="text-neutral-500 dark:text-neutral-400">From</label>
          <input
            type="date"
            aria-label="Summary from date"
            value={customFrom}
            max={todayKey}
            onChange={(e) => {
              setCustomFrom(e.target.value);
              setPeriodMode('custom');
            }}
            className="min-h-[38px] px-3 rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-base tabular-nums"
          />
          <label className="text-neutral-500 dark:text-neutral-400">To</label>
          <input
            type="date"
            aria-label="Summary to date"
            value={customTo}
            max={todayKey}
            onChange={(e) => {
              setCustomTo(e.target.value);
              setPeriodMode('custom');
            }}
            className="min-h-[38px] px-3 rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-base tabular-nums"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Bar Chart from dailyStats */}
        <div className="lg:col-span-2 rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-6 space-y-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold">{periodTitle}</h3>
            <span className="text-xs font-normal text-neutral-500 tabular-nums">
              {formatINR(summaryAnalytics.totalSales)}
            </span>
          </div>

          {summaryAnalytics.chartDays.length === 0 ? (
            <p className="text-xs text-neutral-500 py-8 text-center">
              Select a valid date range to view daily summaries.
            </p>
          ) : (
            <div className="h-48 flex items-end justify-between gap-1 sm:gap-2 pt-4 overflow-x-auto no-scrollbar">
              {summaryAnalytics.chartDays.map((day, idx) => {
                const heightPct = Math.max(
                  4,
                  Math.round((day.total / summaryAnalytics.maxDayTotal) * 100)
                );
                const showDenseLabels =
                  summaryAnalytics.chartDays.length <= 10 ||
                  idx === 0 ||
                  idx === summaryAnalytics.chartDays.length - 1 ||
                  idx % 5 === 0;
                return (
                  <div
                    key={day.key}
                    title={`${day.key}: ${formatINR(day.total)} (${day.count} orders)`}
                    className="flex-1 min-w-[10px] flex flex-col items-center gap-2 h-full justify-end"
                  >
                    {summaryAnalytics.chartDays.length <= 10 && (
                      <span className="text-[10px] text-neutral-500 tabular-nums whitespace-nowrap">
                        {day.total > 0 ? formatINR(day.total) : '₹0'}
                      </span>
                    )}
                    <div className="w-full max-w-[36px] flex-1 flex items-end">
                      <motion.div
                        key={`${day.key}-${statsRevision}-${periodMode}-${rangeFromKey}-${rangeToKey}`}
                        initial={{ scaleY: 0 }}
                        animate={{ scaleY: 1 }}
                        transition={{
                          duration: 0.42,
                          delay: Math.min(idx, 12) * 0.018,
                          ease: APPLE_EASE,
                        }}
                        style={{ height: `${heightPct}%`, transformOrigin: 'bottom' }}
                        className="w-full rounded-t-[8px] bg-black dark:bg-white"
                      />
                    </div>
                    <span className="text-[10px] sm:text-xs font-medium text-neutral-600 dark:text-neutral-400 whitespace-nowrap min-h-[16px]">
                      {showDenseLabels ? day.label : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Payment Split from dailyStats */}
        <div className="rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-6 space-y-5">
          <h3 className="text-sm font-bold">Payment method split</h3>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="font-medium">Pay at counter</span>
                <span className="tabular-nums text-neutral-500">
                  {summaryAnalytics.counterPct}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-neutral-100 dark:bg-neutral-900 overflow-hidden">
                <motion.div
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: summaryAnalytics.counterPct / 100 }}
                  transition={{ duration: 0.48, ease: APPLE_EASE }}
                  style={{ transformOrigin: 'left' }}
                  className="h-full w-full bg-black dark:bg-white rounded-full"
                />
              </div>
              <p className="text-xs font-semibold tabular-nums">
                {formatINR(summaryAnalytics.counterTotal)}
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="font-medium">Cash at table</span>
                <span className="tabular-nums text-neutral-500">
                  {summaryAnalytics.cashPct}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-neutral-100 dark:bg-neutral-900 overflow-hidden">
                <motion.div
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: summaryAnalytics.cashPct / 100 }}
                  transition={{ duration: 0.48, ease: APPLE_EASE }}
                  style={{ transformOrigin: 'left' }}
                  className="h-full w-full bg-neutral-500 dark:bg-neutral-400 rounded-full"
                />
              </div>
              <p className="text-xs font-semibold tabular-nums">
                {formatINR(summaryAnalytics.cashTotal)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Top 5 Items from dailyStats */}
      <div className="rounded-[22px] border border-neutral-200 dark:border-neutral-800 p-6 space-y-4">
        <h3 className="text-sm font-bold">Top 5 dishes ({periodTitle})</h3>
        {summaryAnalytics.topItems.length === 0 ? (
          <p className="text-xs text-neutral-500">No paid summaries recorded for this period yet.</p>
        ) : (
          <div className="divide-y divide-neutral-100 dark:divide-neutral-900">
            {summaryAnalytics.topItems.map((item, idx) => (
              <div key={item.name} className="py-3 flex items-center justify-between gap-3 text-sm">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-xs font-semibold text-neutral-400 tabular-nums w-5">
                    0{idx + 1}
                  </span>
                  <span className="font-medium truncate">{item.name}</span>
                </div>
                <span className="text-xs sm:text-sm text-neutral-500 tabular-nums shrink-0">
                  {item.qty} sold
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Safety Net: Unpaid Served Orders Today */}
      <div
        className={`rounded-[22px] border p-6 space-y-4 ${
          unpaidServedToday.length > 0
            ? 'border-black dark:border-white'
            : 'border-neutral-200 dark:border-neutral-800'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">Unpaid orders today</h3>
            <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
              Served orders awaiting payment so nothing is missed at closing time.
            </p>
          </div>
          <span className="text-sm font-bold tabular-nums">
            {unpaidServedToday.length} · {formatINR(unpaidServedTodayTotal)}
          </span>
        </div>

        {unpaidServedToday.length === 0 ? (
          <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
            No unpaid served orders today.
          </p>
        ) : (
          <div className="divide-y divide-neutral-100 dark:divide-neutral-900">
            {unpaidServedToday.map((order) => {
              const { lines, total } = computeOrderTotal(order.items, menuMap);
              const dueInfo = paymentDueMap.get(order.tableId);
              return (
                <div
                  key={order.id}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-bold">Table {order.tableId}</span>
                      <span className="text-xs font-normal text-neutral-500 tabular-nums">
                        #{order.id.slice(-5).toUpperCase()}
                      </span>
                      <span className="text-xs font-normal text-neutral-500 tabular-nums">
                        · {formatTimeShort(order.createdAt)}
                      </span>
                      {dueInfo ? (
                        <span
                          className={`text-xs ${
                            dueInfo.isOverdue
                              ? 'font-bold text-black dark:text-white'
                              : 'font-medium text-neutral-700 dark:text-neutral-300'
                          }`}
                        >
                          · {dueInfo.isOverdue ? 'Overdue' : 'Payment due'} ({dueInfo.waitingMmSs})
                        </span>
                      ) : (
                        <span className="text-xs font-normal text-neutral-500">· Other items cooking</span>
                      )}
                    </div>
                    <p className="text-xs font-normal text-neutral-500 dark:text-neutral-400 truncate">
                      {order.payMethod
                        ? `${
                            order.payMethod === 'counter' ? 'Pay at counter' : 'Cash at table'
                          } · `
                        : ''}
                      {lines.map((l) => `${l.qty}× ${l.name}`).join(', ')}
                    </p>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                    <span className="text-sm font-bold tabular-nums">{formatINR(total)}</span>
                    {dueInfo && (
                      <button
                        type="button"
                        onClick={() => onOpenPaymentConfirm(dueInfo)}
                        className="no-print min-h-[38px] px-3.5 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium whitespace-nowrap"
                      >
                        Payment received
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
