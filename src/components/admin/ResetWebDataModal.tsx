import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  Lock,
  ShieldAlert,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useAuth } from '../../context/AuthContext';
import {
  canAuthorizeResetExecution,
  describeResetScope,
  executeOwnerWebDataReset,
  exportOperationalBackupJson,
  isExactResetConfirmation,
  reauthenticateOwnerWithPassword,
  RESET_CONFIRMATION_SENTENCE,
  verifyServerOwnerRole,
  type ResetExecutionResult,
  type ResetProgressUpdate,
  type ResetScopeOptions,
} from '../../lib/resetWebData';
import { useToast } from '../ui/Common';
import { APPLE_EASE, APPLE_SHEET_SPRING } from '../ui/MotionPrimitives';

const INITIAL_OPTIONS: ResetScopeOptions = {
  includeReviews: false,
  includeMenu: false,
  includeTableMappings: false,
};

export function ResetWebDataModal({
  open,
  onClose,
  onResetComplete,
}: {
  open: boolean;
  onClose: () => void;
  onResetComplete: (result: ResetExecutionResult) => void;
}) {
  const { user, staffRole } = useAuth();
  const { showToast } = useToast();

  const [options, setOptions] = useState<ResetScopeOptions>(INITIAL_OPTIONS);
  const [ownerVerified, setOwnerVerified] = useState<boolean | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [reauthenticating, setReauthenticating] = useState(false);
  const [reauthenticated, setReauthenticated] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);

  const [confirmationInput, setConfirmationInput] = useState('');
  const [exportingBackup, setExportingBackup] = useState(false);
  const [backupDoneName, setBackupDoneName] = useState<string | null>(null);

  const [executing, setExecuting] = useState(false);
  const [progress, setProgress] = useState<ResetProgressUpdate | null>(null);
  const [result, setResult] = useState<ResetExecutionResult | null>(null);

  const submitLockRef = useRef(false);

  // Verify owner role directly against Firestore whenever modal opens; clear sensitive inputs
  useEffect(() => {
    if (!open) {
      setPasswordInput('');
      setConfirmationInput('');
      setReauthenticated(false);
      setReauthError(null);
      setBackupDoneName(null);
      setProgress(null);
      setResult(null);
      setOptions(INITIAL_OPTIONS);
      return;
    }

    let cancelled = false;
    setOwnerVerified(null);
    void verifyServerOwnerRole(user).then((ok) => {
      if (!cancelled) {
        setOwnerVerified(ok);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, user]);

  // Hard guard: never render for anyone other than a non-anonymous owner
  if (staffRole !== 'owner' || !user || user.isAnonymous) {
    return null;
  }

  const scopeItems = describeResetScope(options);
  const canExecute = canAuthorizeResetExecution({
    isOwnerVerified: ownerVerified === true,
    reauthenticated,
    confirmationInput,
    isExecuting: executing,
  });

  const handleExportBackup = async () => {
    if (exportingBackup || executing) return;
    setExportingBackup(true);
    try {
      const exported = await exportOperationalBackupJson(options);
      setBackupDoneName(exported.filename);
      showToast(`Backup exported (${exported.recordCount} records).`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not export backup.');
    } finally {
      setExportingBackup(false);
    }
  };

  const handleVerifyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reauthenticating || executing || ownerVerified !== true) return;

    const candidate = passwordInput;
    // Clear password from React state immediately; keep credential verification in-memory only
    setPasswordInput('');
    setReauthError(null);
    setReauthenticating(true);

    try {
      await reauthenticateOwnerWithPassword(candidate);
      setReauthenticated(true);
      showToast('Owner password verified.');
    } catch (err) {
      setReauthenticated(false);
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: unknown }).code)
          : '';
      if (
        code === 'auth/wrong-password' ||
        code === 'auth/invalid-credential' ||
        code === 'auth/invalid-login-credentials'
      ) {
        setReauthError('Incorrect password. Please try again.');
      } else if (code === 'auth/too-many-requests') {
        setReauthError('Too many attempts. Wait a few minutes before trying again.');
      } else {
        setReauthError('Could not verify your Firebase password. Please try again.');
      }
    } finally {
      setReauthenticating(false);
    }
  };

  const handleExecuteReset = async () => {
    if (!canExecute || submitLockRef.current) return;
    submitLockRef.current = true;
    setExecuting(true);
    setResult(null);

    try {
      const execResult = await executeOwnerWebDataReset({
        options,
        confirmationInput,
        reauthenticated,
        onProgress: setProgress,
      });

      setResult(execResult);
      setConfirmationInput('');
      setReauthenticated(false);

      if (execResult.succeeded) {
        try {
          window.localStorage.removeItem('tableorder_payment_due_since_v1');
          window.localStorage.removeItem('tableorder_last_cleanup_date_v1');
        } catch {
          // Ignore browser storage cleanup issues
        }
        onResetComplete(execResult);
        showToast('Operational web data reset completed and audited.');
      } else {
        showToast(
          `Reset finished with ${execResult.failedSteps.length} error(s). Review details below.`
        );
      }
    } catch (err) {
      const fallbackResult: ResetExecutionResult = {
        succeeded: false,
        auditRecorded: false,
        deletedCounts: {},
        zeroedStatsCount: 0,
        failedSteps: [
          {
            target: 'reset',
            error: err instanceof Error ? err.message : 'Reset aborted.',
          },
        ],
        scopeSummary: '',
      };
      setResult(fallbackResult);
      showToast('Reset could not complete.');
    } finally {
      submitLockRef.current = false;
      setExecuting(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="reset-web-data-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: APPLE_EASE }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm sm:p-4"
          onClick={() => {
            if (!executing) onClose();
          }}
        >
          <motion.div
            key="reset-web-data-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Reset Web Data"
            initial={{ opacity: 0, y: 28, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.98 }}
            transition={APPLE_SHEET_SPRING}
            className="w-full sm:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-[24px] sm:rounded-[24px] bg-white dark:bg-neutral-950 border-t sm:border border-neutral-200 dark:border-neutral-800 p-6 shadow-2xl space-y-5 pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-full bg-black text-white dark:bg-white dark:text-black flex items-center justify-center shrink-0">
                  <ShieldAlert className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-lg font-semibold tracking-tight">Reset Web Data</h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Owner-only operational data reset with double verification
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={executing}
                onClick={onClose}
                aria-label="Close Reset Web Data"
                className="h-9 w-9 rounded-full border border-neutral-200 dark:border-neutral-800 flex items-center justify-center disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {ownerVerified === false && (
              <div className="rounded-[16px] border border-neutral-300 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900 p-4 text-xs text-neutral-700 dark:text-neutral-300">
                Server owner verification failed. Only the owner account registered in Firestore can execute a data reset.
              </div>
            )}

            {/* Irreversible Warning */}
            <div className="rounded-[18px] border border-black dark:border-white bg-neutral-50 dark:bg-neutral-900 p-4 flex items-start gap-3">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
              <div className="space-y-1 text-xs leading-relaxed">
                <p className="font-semibold">Irreversible action warning</p>
                <p className="text-neutral-600 dark:text-neutral-400">
                  Selected Firestore records will be permanently removed or reset to zero. Export a JSON backup first if you may need historical records later.
                </p>
              </div>
            </div>

            {/* Scope Preview & Optional Selections */}
            <div className="rounded-[18px] border border-neutral-200 dark:border-neutral-800 p-4 space-y-3">
              <div className="space-y-1.5">
                <p className="text-xs font-semibold">Collections included in this reset</p>
                <ul className="space-y-1 text-xs text-neutral-600 dark:text-neutral-400">
                  {scopeItems.map((item) => (
                    <li key={item.id} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-black dark:bg-white shrink-0" />
                      <span>
                        <span className="font-medium text-black dark:text-white">{item.label}</span>{' '}
                        <span className="font-mono text-[11px] text-neutral-500">
                          ({item.collectionNames.join(', ')})
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="border-t border-neutral-200 dark:border-neutral-800 pt-3 space-y-2">
                <p className="text-xs font-semibold">
                  Optional data (preserved unless checked below)
                </p>
                {(
                  [
                    {
                      key: 'includeReviews' as const,
                      label: 'Also delete guest reviews & reward coupons (reviews, reviewRewards)',
                    },
                    {
                      key: 'includeMenu' as const,
                      label: 'Also delete menu catalog items (menu)',
                    },
                    {
                      key: 'includeTableMappings' as const,
                      label: 'Also delete table QR code mappings (tableMappings, tableCodes)',
                    },
                  ]
                ).map((opt) => (
                  <label
                    key={opt.key}
                    className="flex items-center gap-2.5 text-xs text-neutral-700 dark:text-neutral-300 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      disabled={executing}
                      checked={options[opt.key]}
                      onChange={(e) =>
                        setOptions((prev) => ({ ...prev, [opt.key]: e.target.checked }))
                      }
                      className="h-4 w-4 accent-black dark:accent-white rounded"
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>

              <div className="border-t border-neutral-200 dark:border-neutral-800 pt-3 text-[11px] text-neutral-500 dark:text-neutral-400 space-y-1">
                <p className="font-semibold text-neutral-700 dark:text-neutral-300">
                  Never deleted (protected):
                </p>
                <p>
                  Owner & kitchen staff Firebase Auth accounts, staff roles, Firebase config, Firestore security rules, restaurant identity & settings (settings/*), and immutable auditLogs.
                </p>
              </div>
            </div>

            {/* Backup Export */}
            <div className="rounded-[18px] border border-neutral-200 dark:border-neutral-800 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 text-xs">
                <p className="font-semibold">Step 0 · Export backup before deletion</p>
                <p className="text-neutral-500 dark:text-neutral-400">
                  {backupDoneName
                    ? `Downloaded ${backupDoneName}`
                    : 'Download a JSON snapshot of all selected data first.'}
                </p>
              </div>
              <button
                type="button"
                disabled={exportingBackup || executing || ownerVerified !== true}
                onClick={() => void handleExportBackup()}
                className="spring-transition min-h-[40px] px-4 rounded-full border border-neutral-300 dark:border-neutral-700 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{exportingBackup ? 'Exporting...' : 'Export Backup (JSON)'}</span>
              </button>
            </div>

            {/* Step 1 & 2: Password Re-authentication */}
            <form
              onSubmit={(e) => void handleVerifyPassword(e)}
              className="rounded-[18px] border border-neutral-200 dark:border-neutral-800 p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5" />
                  <span>Step 1 · Re-authenticate with owner password</span>
                </p>
                {reauthenticated && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-black text-white dark:bg-white dark:text-black">
                    <Check className="h-3 w-3" />
                    <span>Verified</span>
                  </span>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  autoComplete="current-password"
                  disabled={reauthenticated || executing || ownerVerified !== true}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder={
                    reauthenticated
                      ? 'Password verified for this reset'
                      : `Enter Firebase password for ${user.email || 'owner'}`
                  }
                  className="flex-1 min-h-[42px] rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3.5 text-base disabled:opacity-55"
                />
                <button
                  type="submit"
                  disabled={
                    reauthenticating ||
                    reauthenticated ||
                    !passwordInput ||
                    executing ||
                    ownerVerified !== true
                  }
                  className="spring-transition min-h-[42px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium disabled:opacity-45 shrink-0"
                >
                  {reauthenticating
                    ? 'Verifying...'
                    : reauthenticated
                    ? 'Verified'
                    : 'Verify password'}
                </button>
              </div>
              {reauthError && (
                <p className="text-xs text-neutral-700 dark:text-neutral-300 font-medium">
                  {reauthError}
                </p>
              )}
            </form>

            {/* Step 3: Exact Confirmation Sentence */}
            <div className="rounded-[18px] border border-neutral-200 dark:border-neutral-800 p-4 space-y-2.5">
              <p className="text-xs font-semibold">
                Step 2 · Type exact confirmation sentence
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Type{' '}
                <code className="px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-900 font-mono text-black dark:text-white">
                  {RESET_CONFIRMATION_SENTENCE}
                </code>{' '}
                to unlock reset execution.
              </p>
              <input
                type="text"
                disabled={!reauthenticated || executing || ownerVerified !== true}
                value={confirmationInput}
                onChange={(e) => setConfirmationInput(e.target.value)}
                placeholder={RESET_CONFIRMATION_SENTENCE}
                className="w-full min-h-[42px] rounded-[12px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-3.5 font-mono text-base disabled:opacity-50"
              />
              {confirmationInput && !isExactResetConfirmation(confirmationInput) && (
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  Must match {RESET_CONFIRMATION_SENTENCE} exactly.
                </p>
              )}
            </div>

            {/* Live Progress */}
            {executing && progress && (
              <div className="rounded-[16px] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium">{progress.stepLabel}</span>
                  <span className="tabular-nums text-neutral-500">
                    {progress.completedTargets}/{progress.totalTargets}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-neutral-200 dark:bg-neutral-800 overflow-hidden">
                  <div
                    className="h-full bg-black dark:bg-white transition-all duration-200"
                    style={{
                      width: `${Math.round(
                        (progress.completedTargets / Math.max(1, progress.totalTargets)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Execution Outcome (Success OR Explicit Failure Details) */}
            {result && (
              <div
                className={`rounded-[18px] border p-4 space-y-2 text-xs ${
                  result.succeeded
                    ? 'border-black dark:border-white bg-neutral-50 dark:bg-neutral-900'
                    : 'border-neutral-400 dark:border-neutral-600 bg-neutral-100 dark:bg-neutral-900'
                }`}
              >
                <p className="font-semibold">
                  {result.succeeded
                    ? 'Reset completed and audited'
                    : `Reset incomplete (${result.failedSteps.length} failure${
                        result.failedSteps.length === 1 ? '' : 's'
                      })`}
                </p>
                <p className="text-neutral-600 dark:text-neutral-400 tabular-nums">
                  Deleted: {Object.entries(result.deletedCounts)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ') || 'none'}{' '}
                  · Daily stats zeroed: {result.zeroedStatsCount} · Audit logged:{' '}
                  {result.auditRecorded ? 'Yes' : 'No'}
                </p>
                {result.failedSteps.length > 0 && (
                  <ul className="space-y-1 pt-1 text-neutral-700 dark:text-neutral-300">
                    {result.failedSteps.map((f) => (
                      <li key={`${f.target}-${f.error}`} className="font-mono text-[11px]">
                        • {f.target}: {f.error}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Final Action Row */}
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                disabled={executing}
                onClick={onClose}
                className="flex-1 min-h-[46px] rounded-full border border-neutral-200 dark:border-neutral-800 text-sm font-medium disabled:opacity-45"
              >
                {result?.succeeded ? 'Close' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={!canExecute}
                onClick={() => void handleExecuteReset()}
                className="flex-1 min-h-[46px] rounded-full bg-black text-white dark:bg-white dark:text-black text-sm font-medium disabled:opacity-35"
              >
                {executing ? 'Resetting data...' : 'Reset Web Data'}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
