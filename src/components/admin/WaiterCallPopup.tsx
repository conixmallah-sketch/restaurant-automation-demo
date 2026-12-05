import React from 'react';
import { Bell, Check, Clock, Volume2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { TableCombinedGroup } from '../../lib/tableGrouping';
import { formatINR, formatMmSs, formatTimeShort, toDate } from '../../lib/utils';
import type { WaiterCall } from '../../types';
import { APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

const WAITER_CALL_URGENT_MS = 3 * 60 * 1000;

export function WaiterCallPopupStack({
  calls,
  tableGroupsMap,
  pulsingCallIds,
  resolvingCallIds,
  nowMs,
  soundUnlocked,
  hasUndoSnackbar,
  onUnlockSound,
  onResolveCall,
}: {
  calls: WaiterCall[];
  tableGroupsMap: Map<string, TableCombinedGroup>;
  pulsingCallIds: Set<string>;
  resolvingCallIds: Set<string>;
  nowMs: number;
  soundUnlocked: boolean;
  hasUndoSnackbar: boolean;
  onUnlockSound: () => void;
  onResolveCall: (call: WaiterCall) => void;
}) {
  if (calls.length === 0) return null;

  return (
    <aside
      aria-label="Waiter call requests"
      className={`fixed inset-x-3 top-[68px] sm:left-auto sm:right-4 sm:w-[390px] md:top-auto md:right-5 md:w-[400px] z-[60] pointer-events-none no-print transition-all ${
        hasUndoSnackbar ? 'md:bottom-20' : 'md:bottom-6'
      }`}
    >
      <div className="max-h-[62vh] overflow-y-auto space-y-2.5">
        {/* Pending counter & sound prompt bar */}
        <motion.div
          initial={{ opacity: 0, y: 12, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={APPLE_SHEET_SPRING}
          className="pointer-events-auto rounded-[18px] border border-black dark:border-white bg-black text-white dark:bg-white dark:text-black px-4 py-2.5 flex items-center justify-between gap-2 shadow-2xl"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2 w-2 rounded-full live-dot shrink-0" />
            <Bell className="h-3.5 w-3.5 shrink-0" />
            <span className="text-xs font-semibold tracking-tight truncate tabular-nums">
              {calls.length === 1
                ? '1 pending waiter call'
                : `${calls.length} pending waiter calls`}
            </span>
          </div>
          {!soundUnlocked && (
            <button
              type="button"
              onClick={onUnlockSound}
              className="spring-transition active:scale-95 min-h-[30px] px-2.5 rounded-full bg-white text-black dark:bg-black dark:text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0"
            >
              <Volume2 className="h-3 w-3" />
              <span>Enable sound</span>
            </button>
          )}
        </motion.div>

        <AnimatePresence mode="popLayout" initial={false}>
          {calls.map((call) => {
            const createdMs = toDate(call.createdAt)?.getTime() ?? nowMs;
            const waitingMs = Math.max(0, nowMs - createdMs);
            const waitingMmSs = formatMmSs(Math.floor(waitingMs / 1000));
            const isUrgent = waitingMs >= WAITER_CALL_URGENT_MS;
            const isPulsing = pulsingCallIds.has(call.id);
            const isResolving = resolvingCallIds.has(call.id);
            const tableGroup = tableGroupsMap.get(call.tableId);

            const detailsLine = tableGroup
              ? `${tableGroup.orderCount} active ${
                  tableGroup.orderCount === 1 ? 'order' : 'orders'
                } · ${formatINR(tableGroup.tableTotal)}${
                  tableGroup.hasBillRequested
                    ? ` · Bill requested${
                        tableGroup.preferredPayMethod === 'counter'
                          ? ' (Pay at counter)'
                          : tableGroup.preferredPayMethod === 'cash'
                          ? ' (Cash at table)'
                          : ''
                      }`
                    : ''
                }`
              : `Guest assistance requested at Table ${call.tableId}`;

            return (
              <motion.div
                key={call.id}
                layout="position"
                initial={{ opacity: 0, y: 16, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.94, y: -8 }}
                transition={APPLE_SHEET_SPRING}
                role="alertdialog"
                aria-label={`Waiter call from Table ${call.tableId}`}
                className={`pointer-events-auto spring-transition rounded-[22px] border bg-white dark:bg-neutral-950 text-black dark:text-white p-4 sm:p-5 shadow-2xl space-y-3.5 ${
                  isPulsing
                    ? 'border-black dark:border-white ring-2 ring-black dark:ring-white scale-[1.01]'
                    : 'border-neutral-200 dark:border-neutral-800'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="h-7 w-7 rounded-full bg-black text-white dark:bg-white dark:text-black flex items-center justify-center shrink-0">
                        <Bell className="h-3.5 w-3.5" />
                      </span>
                      <h3 className="text-base font-bold tracking-tight">
                        Table {call.tableId} <span className="font-normal text-neutral-500 dark:text-neutral-400">· Waiter called</span>
                      </h3>
                      {isUrgent && (
                        <span className="px-2 py-0.5 rounded bg-black text-white dark:bg-white dark:text-black text-[10px] font-bold uppercase tracking-wide">
                          Waiting
                        </span>
                      )}
                    </div>

                    <p className="text-xs font-normal text-neutral-600 dark:text-neutral-400 leading-relaxed">
                      {detailsLine}
                    </p>
                  </div>

                  <div className="text-right shrink-0 space-y-0.5 tabular-nums">
                    <span
                      className={`inline-flex items-center gap-1 text-xs ${
                        isUrgent
                          ? 'font-bold text-black dark:text-white'
                          : 'font-normal text-neutral-500 dark:text-neutral-400'
                      }`}
                    >
                      <Clock className="h-3 w-3 shrink-0" />
                      <span>{waitingMmSs}</span>
                    </span>
                    <p className="text-[11px] font-normal text-neutral-400 dark:text-neutral-500">
                      {formatTimeShort(call.createdAt)}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isResolving}
                  onClick={() => onResolveCall(call)}
                  className="spring-transition active:scale-[0.98] w-full min-h-[42px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  <span>{isResolving ? 'Marking resolved...' : 'Attend / Mark as resolved'}</span>
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </aside>
  );
}
