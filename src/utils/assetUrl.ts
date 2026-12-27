/// <reference types="vite/client" />

/**
 * Resolve a static data/asset path relative to Vite's configured BASE_URL
 * so builds work cleanly both at domain root and on GitHub Pages subpaths.
 */
export function resolveDataUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const clean = relPath.replace(/^\/+/, '');
  return `${normalizedBase}${clean}`;
}

/**
 * Detect touch-first mobile/tablet browsers (including iPadOS Safari,
 * which reports itself as MacIntel with multi-touch support).
 */
export function isTouchMobileDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isMobileUa = /iPad|iPhone|iPod|Android|Mobile/i.test(ua);
  const isIpadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  const coarseTouch =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    Math.min(window.screen.width, window.screen.height) <= 1024;
  return isMobileUa || isIpadOs || coarseTouch;
}
