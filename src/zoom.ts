// Interface zoom: a single mechanism, the root font size (every size is in rem).
// WebView2's own zoom is disabled in tauri.conf.json so the two never add up.

export const DEFAULT_ZOOM = 1.25;
export const ZOOM_STEPS = [1, 1.1, 1.25, 1.5, 1.75, 2];
export const BASE_WIDTH_REM = 22.5;

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return DEFAULT_ZOOM;
  return Math.min(2, Math.max(1, Math.round(z * 100) / 100));
}

/** Next zoom step up (+1) or down (-1) from `current`. */
export function stepZoom(current: number, delta: 1 | -1): number {
  if (delta > 0) return ZOOM_STEPS.find((s) => s > current + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((s) => s < current - 0.001) ?? ZOOM_STEPS[0];
}

export function applyZoom(z: number): void {
  document.documentElement.style.fontSize = `${clampZoom(z) * 100}%`;
}

/** Window width in CSS pixels for a zoom level (360 px at 100 %). */
export function windowWidth(z: number): number {
  return Math.round(BASE_WIDTH_REM * 16 * clampZoom(z));
}
