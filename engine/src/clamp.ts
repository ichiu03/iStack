// A small numeric helper.

/** `value` limited to the range [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(min, Math.max(max, value));
}
