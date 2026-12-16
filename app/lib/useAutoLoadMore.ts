"use client";

import { useEffect, useRef, type RefObject } from "react";
import {
  LOAD_MORE_ROOT_MARGIN,
  PRELOAD_VIEWPORTS_AHEAD,
  getCurrentTrackGridColumnCount,
  hasSentinelLayoutStalled,
  isSentinelWithinPreloadDistance,
  type SentinelLayoutSnapshot,
} from "./trackRows";

export type LoadMoreOutcome = "loaded" | "no_progress" | "ignored";

export interface UseAutoLoadMoreOptions {
  sentinelRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  isLoadingMore: boolean;
  trackCount: number;
  visibleTrackCount: number;
  feedKey?: string | null;
  onLoadMore: () => Promise<LoadMoreOutcome>;
  viewportsAhead?: number;
}

export function useAutoLoadMore({
  sentinelRef,
  enabled,
  isLoadingMore,
  trackCount,
  visibleTrackCount,
  feedKey = null,
  onLoadMore,
  viewportsAhead = PRELOAD_VIEWPORTS_AHEAD,
}: UseAutoLoadMoreOptions) {
  const onLoadMoreRef = useRef(onLoadMore);
  const inFlightTriggerRef = useRef(false);
  const triggerIdRef = useRef(0);
  const stalledRef = useRef(false);
  const lastLayoutSnapshotRef = useRef<SentinelLayoutSnapshot | null>(null);
  const visibleTrackCountRef = useRef(visibleTrackCount);
  const viewportsAheadRef = useRef(viewportsAhead);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
    visibleTrackCountRef.current = visibleTrackCount;
    viewportsAheadRef.current = viewportsAhead;
  });

  useEffect(() => {
    triggerIdRef.current += 1;
    stalledRef.current = false;
    lastLayoutSnapshotRef.current = null;
    inFlightTriggerRef.current = false;
  }, [enabled, feedKey]);

  const checkAndTriggerRef = useRef<() => void>(() => {});

  useEffect(() => {
    checkAndTriggerRef.current = () => {
      if (inFlightTriggerRef.current || stalledRef.current) {
        return;
      }

      const sentinel = sentinelRef.current;
      if (!sentinel) {
        return;
      }

      const rect = sentinel.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      if (
        !isSentinelWithinPreloadDistance({
          sentinelTop: rect.top,
          sentinelWidth: rect.width,
          sentinelHeight: rect.height,
          viewportHeight,
          viewportsAhead: viewportsAheadRef.current,
        })
      ) {
        lastLayoutSnapshotRef.current = null;
        return;
      }

      const currentSnapshot: SentinelLayoutSnapshot = {
        visibleTrackCount: visibleTrackCountRef.current,
        columns: getCurrentTrackGridColumnCount(),
        sentinelDocumentTop: rect.top + window.scrollY,
        viewportWidth: window.innerWidth,
        scrollY: window.scrollY,
      };

      if (hasSentinelLayoutStalled(lastLayoutSnapshotRef.current, currentSnapshot)) {
        stalledRef.current = true;
        return;
      }

      lastLayoutSnapshotRef.current = currentSnapshot;
      inFlightTriggerRef.current = true;
      const triggerId = ++triggerIdRef.current;

      void Promise.resolve(onLoadMoreRef.current())
        .then((outcome) => {
          if (triggerIdRef.current === triggerId && outcome === "no_progress") {
            stalledRef.current = true;
          }
        })
        .catch(() => {
          // Errors are handled inside onLoadMore
        })
        .finally(() => {
          if (triggerIdRef.current === triggerId) {
            inFlightTriggerRef.current = false;
          }
        });
    };
  });

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !enabled) return;

    const rootMargin =
      viewportsAhead === PRELOAD_VIEWPORTS_AHEAD
        ? LOAD_MORE_ROOT_MARGIN
        : `0px 0px ${Math.max(0, viewportsAhead) * 100}% 0px`;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          checkAndTriggerRef.current();
        }
      },
      {
        root: null,
        rootMargin,
        threshold: 0,
      }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [enabled, sentinelRef, viewportsAhead]);

  useEffect(() => {
    if (!enabled || isLoadingMore) return;

    const frameId = window.requestAnimationFrame(() => {
      checkAndTriggerRef.current();
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [enabled, isLoadingMore, trackCount, visibleTrackCount, feedKey]);
}
