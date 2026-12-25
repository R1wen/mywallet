"use client";

import { useEffect } from "react";

/**
 * Icon badge of the installed app (ADR-048): the number of occurrences to validate, refreshed
 * at each page load. Browsers without the Badging API simply ignore it.
 */
export function AppBadge({ count }: { count: number }) {
  useEffect(() => {
    if (!("setAppBadge" in navigator)) return;
    const p = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge();
    p.catch(() => undefined);
  }, [count]);
  return null;
}
