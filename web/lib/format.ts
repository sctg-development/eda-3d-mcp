/** Small formatting helpers shared by the components. */

/**
 * Joins class names, skipping falsy values.
 *
 * @param parts Class names, `false`, `null` or `undefined`.
 */
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/**
 * Formats a byte count for humans.
 *
 * @param bytes Size in bytes, or `null` when unknown.
 * @returns For example `"21 KB"` or `"1.4 MB"`; an empty string when unknown.
 */
export function formatSize(bytes: number | null | undefined): string {
  if (typeof bytes !== "number") return "";
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Formats a duration in milliseconds as seconds or milliseconds.
 *
 * @param ms Duration in milliseconds.
 */
export function formatDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

/** Converts 0..1 RGB to a CSS `rgb()` string. */
export function cssRgb(color: readonly [number, number, number]): string {
  const channel = (value: number): number => Math.round(Math.min(Math.max(value, 0), 1) * 255);
  return `rgb(${channel(color[0])} ${channel(color[1])} ${channel(color[2])})`;
}
