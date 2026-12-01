import React from "react";
import type { Locale, PromptsBatteryData } from "../../core/types.js";

const SAFE_HEX6_RE = /^#[0-9A-Fa-f]{6}$/;

/**
 * Ensure a hex string is strictly `#RRGGBB` before passing into inline CSS styles.
 */
export function safeCssHex(hex: string | null | undefined, fallback = "#808080"): string {
  if (typeof hex !== "string") return fallback;
  const trimmed = hex.trim();
  return SAFE_HEX6_RE.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

/**
 * Convert [0..255] RGB to CSS #RRGGBB.
 */
export function rgb255ToHex(rgb: readonly [number, number, number]): string {
  return (
    "#" +
    rgb
      .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0").toUpperCase())
      .join("")
  );
}

/**
 * Convert RGB100 [0..100] coordinates back to CSS #RRGGBB.
 */
export function rgb100ToHex(rgb100: readonly [number, number, number]): string {
  const scale = 255 / 100;
  return rgb255ToHex([rgb100[0] * scale, rgb100[1] * scale, rgb100[2] * scale]);
}

/**
 * Parse #RRGGBB into [0..255] tuple.
 */
export function hexToRgb255(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 0,
      parseInt(clean[1] + clean[1], 16) || 0,
      parseInt(clean[2] + clean[2], 16) || 0,
    ];
  }
  const n = parseInt(clean.slice(0, 6), 16);
  if (!Number.isFinite(n)) return [128, 128, 128];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Parse #RRGGBB into RGB100 [0..100] tuple.
 */
export function hexToRgb100(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb255(hex);
  return [r / 2.55, g / 2.55, b / 2.55];
}

/**
 * Sort key placing near-achromatic greys first (-1..0) followed by hue angle [0..360).
 */
export function hexHue(hex: string): number {
  const [r, g, b] = hexToRgb255(hex).map((v) => v / 255);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d < 0.06) return -1 + mx;
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

/**
 * Group hex strings by frequency descending, breaking ties by hue angle.
 */
export function countHexFrequencies(hexes: readonly string[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const raw of hexes) {
    if (!raw) continue;
    const h = raw.toUpperCase();
    counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || hexHue(a[0]) - hexHue(b[0]));
}

/**
 * Compute relative WCAG luminance of #RRGGBB and return "dark" or "light" text contrast hint.
 */
export function getSwatchContrast(hex: string): "dark" | "light" {
  const [r255, g255, b255] = hexToRgb255(hex);
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const y = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return y > 0.36 ? "dark" : "light";
}

export function computeCentroid100(
  points: readonly [number, number, number][]
): [number, number, number] | null {
  if (points.length === 0) return null;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (const p of points) {
    sx += p[0];
    sy += p[1];
    sz += p[2];
  }
  const n = points.length;
  return [sx / n, sy / n, sz / n];
}

export function euclidean3(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Format cellKey ("hex_warm|en") into a clean probe name, format badge ("HEX"/"RGB"), and language tag.
 */
export function formatCellLabel(
  cellKey: string,
  prompts: PromptsBatteryData | null,
  locale: Locale
): { title: string; cleanName: string; formatTag: string; lang: string; rawLang: string } {
  const [taskId, lang = "en"] = cellKey.split("|");
  const task = prompts?.standard.tasks[taskId] ?? prompts?.implicit_css.tasks[taskId];
  const rawTitle = task?.title[locale] ?? taskId;
  const match = /^(.*?)\s*(?:[（(](Hex|RGB)[）)])$/i.exec(rawTitle);
  const cleanName = match ? match[1].trim() : rawTitle;
  const formatTag = match
    ? match[2].toUpperCase()
    : task?.format === "rgb_triplet"
      ? "RGB"
      : "HEX";

  const langMap: Record<string, string> =
    locale === "zh-CN"
      ? { en: "英", zh: "中", ru: "俄", ar: "阿" }
      : { en: "EN", zh: "ZH", ru: "RU", ar: "AR" };

  return {
    title: rawTitle,
    cleanName,
    formatTag,
    lang: langMap[lang] ?? lang.toUpperCase(),
    rawLang: lang,
  };
}

/**
 * Wrap `vendor/model` identifiers inside prose strings with `<code className="mid">`.
 */
export function renderMidifiedText(text: string): React.ReactNode {
  if (!text) return null;
  const parts = text.split(/([a-z][\w.-]*\/[\w.:-]*\w)/gi);
  return parts.map((part, idx) =>
    idx % 2 === 1
      ? React.createElement("code", { key: idx, className: "mid" }, part)
      : React.createElement(React.Fragment, { key: idx }, part)
  );
}
