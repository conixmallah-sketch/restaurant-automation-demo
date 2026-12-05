import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, HelpCircle, X } from 'lucide-react';
import {
  computeTooltipPosition,
  type CustomerTourStepConfig,
  type CustomerTourStepId,
  type RectBox,
} from '../../lib/customerTour';

interface WelcomeTourTooltipProps {
  visible: boolean;
  restaurantName: string;
  hasFloatingCartBar: boolean;
  onStart: () => void;
  onSkip: () => void;
}

export function WelcomeTourTooltip({
  visible,
  restaurantName,
  hasFloatingCartBar,
  onStart,
  onSkip,
}: WelcomeTourTooltipProps) {
  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-label="Ordering guide invitation"
      className={`fixed z-50 left-3 right-3 sm:left-auto sm:right-6 sm:w-[340px] transition-[bottom] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] pb-safe ${
        hasFloatingCartBar ? 'bottom-20' : 'bottom-4'
      }`}
    >
      <div className="rounded-[20px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-black dark:text-white p-4 shadow-xl space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-full border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 flex items-center justify-center shrink-0 mt-0.5">
              <HelpCircle className="h-4 w-4 text-neutral-700 dark:text-neutral-300" />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-semibold tracking-tight leading-snug">
                Quick guide to ordering
              </h2>
              <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                Welcome to {restaurantName || 'our restaurant'}. Take a quick walkthrough of the menu, cart, and bill options.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onSkip}
            aria-label="Dismiss guide"
            className="h-7 w-7 rounded-full text-neutral-400 hover:text-black dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-900 flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onSkip}
            className="min-h-[36px] px-3.5 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-900 transition-colors"
          >
            Skip
          </button>
          <button
            type="button"
            onClick={onStart}
            className="spring-transition active:scale-[0.97] min-h-[36px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium hover:opacity-90"
          >
            Start Guide
          </button>
        </div>
      </div>
    </div>
  );
}

interface CustomerOnboardingTourProps {
  active: boolean;
  steps: CustomerTourStepConfig[];
  currentStepId: CustomerTourStepId;
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
  onProtectedTap?: (message: string) => void;
}

const SPOTLIGHT_PAD = 6;

function isFixedPosition(el: Element): boolean {
  let node: Element | null = el;
  while (node && node !== document.body && node !== document.documentElement) {
    const pos = window.getComputedStyle(node).position;
    if (pos === 'fixed' || pos === 'sticky') return true;
    node = node.parentElement;
  }
  return false;
}

export function CustomerOnboardingTour({
  active,
  steps,
  currentStepId,
  onNext,
  onBack,
  onSkip,
  onProtectedTap,
}: CustomerOnboardingTourProps) {
  const stepIndex = Math.max(
    0,
    steps.findIndex((s) => s.id === currentStepId)
  );
  const step = steps[stepIndex] || null;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex >= steps.length - 1;

  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 375,
    height: typeof window !== 'undefined' ? window.innerHeight : 667,
  }));
  const [tooltipSize, setTooltipSize] = useState({ width: 320, height: 185 });
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledKeyRef = useRef<string>('');

  const measureTarget = useCallback(() => {
    if (!active || !step) return;
    setViewport({
      width: window.innerWidth,
      height: window.innerHeight,
    });
    if (!step.targetSelector) {
      setTargetRect(null);
      return;
    }
    const el = document.querySelector(step.targetSelector);
    if (!el) {
      setTargetRect(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      setTargetRect(null);
      return;
    }
    setTargetRect({
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    });
  }, [active, step]);

  // Auto-scroll target into view smoothly when step changes, then settle measurements
  useEffect(() => {
    if (!active || !step) {
      lastScrolledKeyRef.current = '';
      setTargetRect(null);
      return;
    }

    const scrollKey = `${step.id}:${step.targetSelector || ''}`;
    let cancelled = false;
    let scrollTimer: ReturnType<typeof setTimeout> | null = null;
    let rafId = 0;

    const tryScroll = () => {
      if (cancelled || !step.targetSelector) return;
      const el = document.querySelector(step.targetSelector);
      if (!el) return;
      if (lastScrolledKeyRef.current !== scrollKey) {
        lastScrolledKeyRef.current = scrollKey;
        if (!isFixedPosition(el)) {
          const rect = el.getBoundingClientRect();
          const outOfComfortZone =
            rect.top < 84 || rect.bottom > window.innerHeight - 96;
          if (outOfComfortZone) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
          }
        }
      }
      measureTarget();
    };

    tryScroll();
    scrollTimer = setTimeout(tryScroll, 140);

    // Keep tracking during spring animations / smooth scroll for 500ms
    const startedAt = performance.now();
    const tick = () => {
      if (cancelled) return;
      measureTarget();
      if (performance.now() - startedAt < 520) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (scrollTimer) clearTimeout(scrollTimer);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [active, step, measureTarget]);

  // Listen to scroll/resize and target mutations while tour is active
  useEffect(() => {
    if (!active || !step) return;

    const handleSync = () => measureTarget();
    window.addEventListener('resize', handleSync);
    window.addEventListener('scroll', handleSync, true);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(handleSync);
      ro.observe(document.body);
      if (step.targetSelector) {
        const el = document.querySelector(step.targetSelector);
        if (el) ro.observe(el);
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onSkip();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('resize', handleSync);
      window.removeEventListener('scroll', handleSync, true);
      window.removeEventListener('keydown', handleKeyDown);
      ro?.disconnect();
    };
  }, [active, step, measureTarget, onSkip]);

  // Measure rendered tooltip card dimensions for accurate viewport clamping
  useLayoutEffect(() => {
    if (!active || !tooltipRef.current) return;
    const node = tooltipRef.current;
    const updateSize = () => {
      const w = node.offsetWidth;
      const h = node.offsetHeight;
      if (w > 0 && h > 0) {
        setTooltipSize((prev) =>
          prev.width === w && prev.height === h ? prev : { width: w, height: h }
        );
      }
    };
    updateSize();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(node);
      return () => ro.disconnect();
    }
    return undefined;
  }, [active, step?.id, step?.description, step?.targetSelector]);

  if (!active || !step) return null;

  // Compute clamped cutout bounds
  const cutout = targetRect
    ? {
        top: Math.max(0, targetRect.top - SPOTLIGHT_PAD),
        left: Math.max(0, targetRect.left - SPOTLIGHT_PAD),
        right: Math.min(viewport.width, targetRect.left + targetRect.width + SPOTLIGHT_PAD),
        bottom: Math.min(viewport.height, targetRect.top + targetRect.height + SPOTLIGHT_PAD),
      }
    : null;

  const cutoutWidth = cutout ? Math.max(0, cutout.right - cutout.left) : 0;
  const cutoutHeight = cutout ? Math.max(0, cutout.bottom - cutout.top) : 0;

  const tooltipPos = computeTooltipPosition({
    targetRect,
    tooltipWidth: tooltipSize.width,
    tooltipHeight: tooltipSize.height,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    preferredPlacement: step.preferredPlacement,
    spotlightPadding: SPOTLIGHT_PAD,
  });

  const hintText = !step.allowTargetClick
    ? step.protectedActionHint
    : step.interactionHint;

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={`Guided tour step ${stepIndex + 1} of ${steps.length}: ${step.title}`}
      className="fixed inset-0 z-[60] pointer-events-none"
    >
      {/* Soft Dimming Panels (leaving the cutout hole clickable when allowTargetClick=true) */}
      {cutout && cutoutWidth > 0 && cutoutHeight > 0 ? (
        <>
          <div
            aria-hidden="true"
            className="fixed left-0 right-0 top-0 bg-black/45 pointer-events-auto transition-all duration-200 ease-out"
            style={{ height: cutout.top }}
          />
          <div
            aria-hidden="true"
            className="fixed left-0 right-0 bottom-0 bg-black/45 pointer-events-auto transition-all duration-200 ease-out"
            style={{ top: cutout.bottom }}
          />
          <div
            aria-hidden="true"
            className="fixed left-0 bg-black/45 pointer-events-auto transition-all duration-200 ease-out"
            style={{
              top: cutout.top,
              height: cutoutHeight,
              width: cutout.left,
            }}
          />
          <div
            aria-hidden="true"
            className="fixed right-0 bg-black/45 pointer-events-auto transition-all duration-200 ease-out"
            style={{
              top: cutout.top,
              height: cutoutHeight,
              left: cutout.right,
            }}
          />

          {/* Crisp neutral Apple-style spotlight border (no glow, no neon) */}
          <div
            aria-hidden="true"
            className="fixed rounded-[18px] border-2 border-white dark:border-white/90 pointer-events-none transition-all duration-200 ease-out"
            style={{
              top: cutout.top,
              left: cutout.left,
              width: cutoutWidth,
              height: cutoutHeight,
            }}
          />

          {/* Safety shield over Firestore-mutating controls (Checkout, Call waiter, Request bill) */}
          {!step.allowTargetClick && (
            <button
              type="button"
              aria-label="Preview paused during guided tour"
              onClick={() =>
                onProtectedTap?.(
                  step.protectedActionHint || 'This action is paused during the guide.'
                )
              }
              className="fixed bg-transparent pointer-events-auto cursor-default focus:outline-none"
              style={{
                top: cutout.top,
                left: cutout.left,
                width: cutoutWidth,
                height: cutoutHeight,
              }}
            />
          )}
        </>
      ) : (
        <div
          aria-hidden="true"
          className="fixed inset-0 bg-black/45 pointer-events-auto transition-opacity duration-200"
        />
      )}

      {/* Floating Tooltip Card */}
      <div
        ref={tooltipRef}
        style={{
          top: tooltipPos.top,
          left: tooltipPos.left,
        }}
        className="fixed z-[62] w-[min(328px,calc(100vw-24px))] pointer-events-auto rounded-[18px] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-black dark:text-white p-4 shadow-2xl space-y-3 transition-[top,left] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 tabular-nums">
            Step {stepIndex + 1} of {steps.length}
          </span>
          <button
            type="button"
            onClick={onSkip}
            className="text-xs font-medium text-neutral-500 dark:text-neutral-400 hover:text-black dark:hover:text-white transition-colors"
          >
            Skip
          </button>
        </div>

        <div className="space-y-1">
          <h3 className="text-sm font-semibold tracking-tight">{step.title}</h3>
          <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
            {step.description}
          </p>
          {hintText && (
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400 pt-0.5 leading-snug">
              {hintText}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            disabled={isFirst}
            onClick={onBack}
            className="spring-transition active:scale-[0.97] min-h-[34px] px-3 rounded-full border border-neutral-200 dark:border-neutral-800 text-xs font-medium text-neutral-700 dark:text-neutral-300 inline-flex items-center gap-1 hover:bg-neutral-100 dark:hover:bg-neutral-900 disabled:opacity-35 disabled:pointer-events-none"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>Back</span>
          </button>

          <button
            type="button"
            onClick={isLast ? onSkip : onNext}
            className="spring-transition active:scale-[0.97] min-h-[34px] px-4 rounded-full bg-black text-white dark:bg-white dark:text-black text-xs font-medium inline-flex items-center gap-1 hover:opacity-90"
          >
            <span>{isLast ? 'Done' : 'Next'}</span>
            {!isLast && <ChevronRight className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
}
