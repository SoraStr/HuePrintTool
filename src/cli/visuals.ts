import {
  computeCellDistance,
  formatBindingLabel,
  formatProtocolLabel,
  getLowNeighborNotice,
  getQuantTwinNotice,
  groupSamplesByCell,
  isQuantTwinModel,
  redactUrlCredentials,
  rgbToGeometry,
  rgbToHex,
  summarizeReferenceCell,
} from "../core/index.js";
import type {
  AttributionGateResult,
  CandidateMatch,
  CellSummary,
  CompareReport,
  Locale,
  ProbeSample,
  ReferenceLibraryData,
  ReferenceModel,
  VerificationReport,
} from "../core/types.js";
import type { ModelBinding } from "../core/modelBinding.js";
import {
  formatDisplayStorePath,
  getAboutInfo,
  getOfflineNoticeText,
  maskApiKey,
  type SavedEndpoint,
} from "./endpoints.js";

export type ColorMode = "truecolor" | "256" | "none";
export type TerminalTheme = "auto" | "light" | "dark";

export interface StyleRole {
  fg?: readonly [number, number, number];
  bg?: readonly [number, number, number];
  bold?: boolean;
  dim?: boolean;
}

export interface TerminalPalette {
  primary: StyleRole;
  secondary: StyleRole;
  muted: StyleRole;
  border: StyleRole;
  accent: StyleRole;
  selected: StyleRole;
  success: StyleRole;
  warning: StyleRole;
  danger: StyleRole;
  trackEmpty: StyleRole;
  refCentroid: StyleRole;
  queryCentroid: StyleRole;
  axis: StyleRole;
}

export function detectTerminalThemeSync(env: NodeJS.ProcessEnv = process.env): TerminalTheme {
  const explicit = env.HUEPRINT_THEME?.trim().toLowerCase();
  if (explicit === "light" || explicit === "dark" || explicit === "auto") {
    return explicit;
  }

  const fgbg = env.COLORFGBG?.trim();
  if (fgbg) {
    const parts = fgbg.split(";");
    const last = parts[parts.length - 1]?.trim() ?? "";
    const bg = Number.parseInt(last, 10);
    if (!Number.isNaN(bg)) {
      if (bg === 7 || bg === 15 || (bg >= 244 && bg <= 255)) {
        return "light";
      }
      if (bg === 0 || bg === 8 || (bg >= 232 && bg < 244)) {
        return "dark";
      }
    }
  }

  return "auto";
}

export function probeTerminalThemeOsc11(timeoutMs = 70): Promise<"light" | "dark" | null> {
  if (!process.stdin?.isTTY || !process.stdout?.isTTY) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    let timer: NodeJS.Timeout | null = null;

    const finish = (result: "light" | "dark" | null, leftover = "") => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      process.stdin.off("data", onData);
      if (leftover && typeof process.stdin.unshift === "function") {
        try {
          process.stdin.unshift(Buffer.from(leftover, "utf8"));
        } catch {
          // ignore if stream cannot unshift
        }
      }
      resolve(result);
    };

    const parseHexComponent = (hex: string): number => {
      const maxVal = Math.pow(16, hex.length) - 1;
      if (maxVal <= 0) return 0;
      return parseInt(hex, 16) / maxVal;
    };

    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const oscRe =
        // eslint-disable-next-line no-control-regex
        /\x1b\]11;rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})(?:\x07|\x1b\\)/;
      const match = buffer.match(oscRe);
      if (match) {
        const r = parseHexComponent(match[1]);
        const g = parseHexComponent(match[2]);
        const b = parseHexComponent(match[3]);
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const remainder = buffer.replace(oscRe, "");
        finish(luminance > 0.5 ? "light" : "dark", remainder);
      }
    };

    process.stdin.on("data", onData);
    timer = setTimeout(() => {
      // Preserve non-OSC user keypresses typed during the probe window
      const cleaned = buffer.replace(/\x1b\][^\x07\x1b]*$/, "");
      finish(null, cleaned);
    }, timeoutMs);
    try {
      process.stdout.write("\x1b]11;?\x07");
    } catch {
      finish(null);
    }
  });
}

const PALETTES: Record<TerminalTheme, TerminalPalette> = {
  auto: {
    primary: { fg: undefined },
    secondary: { fg: undefined },
    muted: { fg: undefined, dim: true },
    selected: { fg: undefined, bold: true },
    accent: { fg: undefined, bold: true },
    border: { fg: [128, 128, 128] },
    success: { fg: [42, 138, 78] },
    warning: { fg: [168, 118, 26] },
    danger: { fg: [196, 59, 46] },
    trackEmpty: { fg: [132, 132, 132] },
    axis: { fg: [120, 120, 120] },
    refCentroid: { fg: [112, 112, 112] },
    queryCentroid: { fg: undefined, bold: true },
  },
  light: {
    primary: { fg: [28, 28, 28] },
    secondary: { fg: [78, 78, 78] },
    muted: { fg: [124, 124, 124] },
    selected: { fg: [28, 28, 28], bold: true },
    accent: { fg: [28, 28, 28] },
    border: { fg: [164, 164, 164] },
    success: { fg: [42, 138, 78] },
    warning: { fg: [168, 118, 26] },
    danger: { fg: [196, 59, 46] },
    trackEmpty: { fg: [184, 184, 184] },
    axis: { fg: [132, 132, 132] },
    refCentroid: { fg: [96, 96, 96] },
    queryCentroid: { fg: [28, 28, 28] },
  },
  dark: {
    primary: { fg: [236, 236, 236] },
    selected: { fg: [236, 236, 236], bold: true },
    secondary: { fg: [176, 176, 176] },
    muted: { fg: [118, 118, 118] },
    accent: { fg: [236, 236, 236] },
    border: { fg: [68, 68, 68] },
    success: { fg: [111, 211, 143] },
    warning: { fg: [233, 196, 93] },
    danger: { fg: [242, 113, 90] },
    trackEmpty: { fg: [58, 58, 58] },
    axis: { fg: [96, 96, 96] },
    refCentroid: { fg: [176, 176, 176] },
    queryCentroid: { fg: [236, 236, 236] },
  },
};

export function getPalette(theme: TerminalTheme = "auto"): TerminalPalette {
  return PALETTES[theme] ?? PALETTES.auto;
}

export function detectColorMode(
  isTTY: boolean | undefined = process.stdout?.isTTY,
  env: NodeJS.ProcessEnv = process.env
): ColorMode {
  if ((env.NO_COLOR !== undefined && env.NO_COLOR !== "") || env.FORCE_COLOR === "0") {
    return "none";
  }
  if (env.FORCE_COLOR && env.FORCE_COLOR !== "0") {
    return "truecolor";
  }
  if (env.TERM === "dumb") {
    return "none";
  }
  const ct = (env.COLORTERM ?? "").toLowerCase();
  if (ct === "truecolor" || ct === "24bit") {
    return "truecolor";
  }
  if (isTTY) {
    return "truecolor";
  }
  return "none";
}

export function stripAnsi(text: string): string {
  // Strip OSC (including OSC 52/8/0/2), DCS/SOS/PM/APC, CSI, and residual ESC sequences
  // eslint-disable-next-line no-control-regex
  return text
    .replace(/(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g, "")
    .replace(/(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g, "")
    .replace(/(?:\x1b\[|\x9b)[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[ -/]*[0-~]/g, "")
    .replace(/\x1b/g, "");
}

export function sanitizeTerminalText(text: string, singleLine = false): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = stripAnsi(text)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, " ")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
  return singleLine ? cleaned.replace(/[\n\t]+/g, " ").trim() : cleaned;
}

function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f64f) ||
      (cp >= 0x1f900 && cp <= 0x1f9ff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

function codePointWidth(cp: number): number {
  if (cp < 32 || (cp >= 0x7f && cp <= 0x9f)) return 0;
  if ((cp >= 0x0300 && cp <= 0x036f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

export function visibleWidth(text: string): number {
  const clean = stripAnsi(text);
  let w = 0;
  for (const ch of clean) {
    const cp = ch.codePointAt(0);
    if (cp == null) continue;
    w += codePointWidth(cp);
  }
  return w;
}

export function padVisible(text: string, width: number, align: "left" | "right" = "left"): string {
  const vw = visibleWidth(text);
  if (vw >= width) return text;
  const pad = " ".repeat(width - vw);
  return align === "right" ? pad + text : text + pad;
}

export function truncateVisible(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (visibleWidth(text) <= maxWidth) return text;
  const clean = stripAnsi(text);
  let out = "";
  let w = 0;
  for (const ch of clean) {
    const cp = ch.codePointAt(0) ?? 0;
    const cw = codePointWidth(cp);
    if (w + cw + 1 > maxWidth) {
      out += "…";
      break;
    }
    out += ch;
    w += cw;
  }
  return out;
}

/**
 * Truncate text to at most `maxWidth` visible columns while preserving ANSI CSI
 * color/style sequences and resetting attributes if truncated.
 */
export function truncateAnsi(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (visibleWidth(text) <= maxWidth) return text;

  // eslint-disable-next-line no-control-regex
  const ansiRe = /^\x1b\[[0-9;?]*[ -/]*[@-~]/;
  let out = "";
  let w = 0;
  let i = 0;
  let hasAnsi = false;
  let truncated = false;
  const limit = maxWidth === 1 ? 0 : maxWidth - 1;

  while (i < text.length) {
    if (text[i] === "\x1b") {
      const m = text.slice(i).match(ansiRe);
      if (m) {
        out += m[0];
        hasAnsi = true;
        i += m[0].length;
        continue;
      }
    }

    const cp = text.codePointAt(i);
    if (cp == null) break;
    const ch = String.fromCodePoint(cp);
    const cw = codePointWidth(cp);
    if (w + cw > limit) {
      truncated = true;
      break;
    }
    out += ch;
    w += cw;
    i += ch.length;
  }

  if (truncated) {
    out += "…";
    if (hasAnsi) {
      out += "\x1b[0m";
    }
  }
  return out;
}

/**
 * Wrap plain text (supporting CJK double-width characters and Latin words)
 * so each line has `visibleWidth <= maxWidth`, capping to `maxLines` if given.
 */
export function wrapPlainText(text: string, maxWidth: number, maxLines?: number): string[] {
  const width = Math.max(4, maxWidth);
  const clean = stripAnsi(text);
  const paragraphs = clean.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      lines.push("");
      continue;
    }

    const chars = Array.from(para);
    let idx = 0;
    while (idx < chars.length) {
      let cur = "";
      let curW = 0;
      let lastSpaceIdx = -1;
      let lastSpaceCurLen = -1;
      const startIdx = idx;

      while (idx < chars.length) {
        const ch = chars[idx];
        const cp = ch.codePointAt(0) ?? 0;
        const cw = codePointWidth(cp);
        if (curW + cw > width && cur.length > 0) {
          break;
        }
        if (ch === " ") {
          lastSpaceIdx = idx;
          lastSpaceCurLen = cur.length;
        }
        cur += ch;
        curW += cw;
        idx++;
      }

      if (idx < chars.length && lastSpaceIdx > startIdx && lastSpaceCurLen > 0) {
        const nextChar = chars[idx];
        const nextIsAsciiWord = nextChar !== " " && (nextChar.codePointAt(0) ?? 0) < 128;
        if (nextIsAsciiWord && curW >= Math.floor(width * 0.55)) {
          cur = cur.slice(0, lastSpaceCurLen);
          idx = lastSpaceIdx + 1;
        }
      }

      lines.push(cur.trimEnd());
      while (idx < chars.length && chars[idx] === " " && cur.length > 0) {
        idx++;
      }
    }
  }

  if (maxLines && maxLines > 0 && lines.length > maxLines) {
    const sliced = lines.slice(0, maxLines);
    const last = sliced[maxLines - 1] ?? "";
    sliced[maxLines - 1] =
      visibleWidth(last) >= width ? truncateVisible(last, width) : truncateVisible(`${last}…`, width);
    return sliced;
  }

  return lines;
}

function clampLinesWidth(lines: string[], maxWidth?: number): string[] {
  const flat = lines.flatMap((line) => line.split("\n"));
  if (maxWidth == null) return flat;
  return flat.map((line) => truncateAnsi(line, maxWidth));
}

export interface PrioritySegment {
  priority: number; // lower = more important
  variants: string[]; // ordered [full, medium, short, ...]
  optional?: boolean;
}

/**
 * Fine-grained progressive line packer: starts with all segments at variant 0,
 * downgrades one segment at a time (highest priority number first), then drops
 * optional segments one-by-one (highest priority number first), and finally falls
 * back to `truncateAnsi(..., maxWidth)` if still wider than `maxWidth`.
 */
export function packPriorityLine(
  segments: readonly PrioritySegment[],
  maxWidth: number,
  sep = "  "
): string {
  if (maxWidth <= 0 || segments.length === 0) return "";

  const state = segments.map((seg, idx) => ({
    seg,
    idx,
    variantIdx: 0,
    dropped: seg.variants.length === 0,
  }));

  const build = (): string =>
    state
      .filter((s) => !s.dropped)
      .map((s) => s.seg.variants[s.variantIdx] ?? "")
      .filter((v) => v.length > 0)
      .join(sep);

  while (visibleWidth(build()) > maxWidth) {
    let pick: (typeof state)[number] | null = null;
    for (const item of state) {
      if (item.dropped) continue;
      if (item.variantIdx < item.seg.variants.length - 1) {
        if (
          !pick ||
          item.seg.priority > pick.seg.priority ||
          (item.seg.priority === pick.seg.priority && item.idx > pick.idx)
        ) {
          pick = item;
        }
      }
    }
    if (!pick) break;
    pick.variantIdx += 1;
  }

  while (visibleWidth(build()) > maxWidth) {
    let pick: (typeof state)[number] | null = null;
    for (const item of state) {
      if (item.dropped || !item.seg.optional) continue;
      if (
        !pick ||
        item.seg.priority > pick.seg.priority ||
        (item.seg.priority === pick.seg.priority && item.idx > pick.idx)
      ) {
        pick = item;
      }
    }
    if (!pick) break;
    pick.dropped = true;
  }

  const out = build();
  return visibleWidth(out) > maxWidth ? truncateAnsi(out, maxWidth) : out;
}

/**
 * Compose left and right columns side-by-side up to `maxRows`.
 */
export function composeTwoColumns(
  leftLines: readonly string[],
  rightLines: readonly string[],
  leftWidth: number,
  rightWidth: number,
  divider = " │ ",
  maxRows?: number
): string[] {
  const total = Math.max(leftLines.length, rightLines.length);
  const count = maxRows !== undefined ? Math.min(Math.max(0, maxRows), total) : total;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const l = leftLines[i] ?? "";
    const r = rightLines[i] ?? "";
    out.push(`${padVisible(truncateAnsi(l, leftWidth), leftWidth)}${divider}${truncateAnsi(r, rightWidth)}`);
  }
  return out;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 0,
      parseInt(clean[1] + clean[1], 16) || 0,
      parseInt(clean[2] + clean[2], 16) || 0,
    ];
  }
  if (clean.length >= 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  }
  return [128, 128, 128];
}

function rgbTo256(r: number, g: number, b: number): number {
  const cr = Math.max(0, Math.min(255, Math.round(r)));
  const cg = Math.max(0, Math.min(255, Math.round(g)));
  const cb = Math.max(0, Math.min(255, Math.round(b)));
  if (cr === cg && cg === cb) {
    if (cr < 8) return 16;
    if (cr > 248) return 231;
    return Math.round(((cr - 8) / 247) * 24) + 232;
  }
  return 16 + 36 * Math.round((cr / 255) * 5) + 6 * Math.round((cg / 255) * 5) + Math.round((cb / 255) * 5);
}

export function fgRgb(rgb: readonly [number, number, number], mode: ColorMode): string {
  if (mode === "none") return "";
  const r = Math.max(0, Math.min(255, Math.round(rgb[0])));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1])));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2])));
  if (mode === "256") return `\x1b[38;5;${rgbTo256(r, g, b)}m`;
  return `\x1b[38;2;${r};${g};${b}m`;
}

export function bgRgb(rgb: readonly [number, number, number], mode: ColorMode): string {
  if (mode === "none") return "";
  const r = Math.max(0, Math.min(255, Math.round(rgb[0])));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1])));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2])));
  if (mode === "256") return `\x1b[48;5;${rgbTo256(r, g, b)}m`;
  return `\x1b[48;2;${r};${g};${b}m`;
}

export function resetAnsi(mode: ColorMode): string {
  return mode === "none" ? "" : "\x1b[0m";
}

export function styleText(text: string, mode: ColorMode, opts: StyleRole = {}): string {
  if (mode === "none") return text;
  let prefix = "";
  if (opts.bold) prefix += "\x1b[1m";
  if (opts.dim) prefix += "\x1b[2m";
  if (opts.fg) prefix += fgRgb(opts.fg, mode);
  if (opts.bg) prefix += bgRgb(opts.bg, mode);
  return prefix ? `${prefix}${text}\x1b[0m` : text;
}

export function renderSwatchBlock(
  hexOrRgb: string | readonly [number, number, number],
  mode: ColorMode,
  label = "",
  theme: TerminalTheme = "auto"
): string {
  const rawRgb: [number, number, number] =
    typeof hexOrRgb === "string" ? hexToRgb(hexOrRgb) : [hexOrRgb[0], hexOrRgb[1], hexOrRgb[2]];
  if (mode === "none") {
    return label ? `[${label}]` : "[]";
  }
  const rgb = clampStampRgbForTheme(rawRgb, theme);
  const block = `${fgRgb(rgb, mode)}██\x1b[0m`;
  return label ? `${block} ${label}` : block;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function renderSpectrumBar(width: number, mode: ColorMode): string {
  const w = Math.max(1, width);
  if (mode === "none") {
    return "=".repeat(w);
  }
  let out = "";
  for (let i = 0; i < w; i++) {
    const h = (i / Math.max(1, w - 1)) * 310;
    const top = hslToRgb(h, 0.85, 0.52);
    out += `${fgRgb(top, mode)}▀`;
  }
  return `${out}\x1b[0m`;
}

export function formatThemeTag(theme: TerminalTheme, locale: Locale): string {
  if (locale === "zh-CN") {
    if (theme === "light") return "样张纸";
    if (theme === "dark") return "暗房";
    return "自适应";
  }
  if (theme === "light") return "Paper";
  if (theme === "dark") return "Darkroom";
  return "Auto";
}

export const HUEPRINT_PAPER_DOI = "10.5281/zenodo.24340930";

export const DEFAULT_STAMP_COLORS: readonly string[] = [
  "#262626",
  "#383838",
  "#4A4A4A",
  "#5C5C5C",
  "#6E6E6E",
  "#808080",
  "#929292",
  "#A4A4A4",
  "#B6B6B6",
];

const PROBING_EMPTY_STAMP_COLORS: readonly string[] = [
  "#343434",
  "#484848",
  "#5C5C5C",
  "#484848",
  "#343434",
  "#484848",
  "#5C5C5C",
  "#484848",
  "#343434",
];

function hueOrderKey(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d < 0.06) return -1 + mx;
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

/**
 * Render a 1-line full-width Press Color Bar (`▀`):
 * 16-step Zone-System greyscale wedge when idle, or hue-sorted data colors when active.
 */
export function renderPressColorBar(
  width: number,
  stampColors: readonly string[] | undefined,
  mode: ColorMode,
  theme: TerminalTheme = "auto"
): string {
  const w = Math.max(1, width);
  if (mode === "none") {
    return "─".repeat(w);
  }
  const valid = (stampColors ?? [])
    .map((c) => normalizeHexColor(c))
    .filter((c): c is string => Boolean(c));
  const sorted = valid.length > 0 ? [...new Set(valid)].sort((a, b) => hueOrderKey(a) - hueOrderKey(b)) : null;

  let out = "";
  for (let i = 0; i < w; i++) {
    if (sorted) {
      const hx = sorted[Math.floor((i / w) * sorted.length)];
      const rgb = clampStampRgbForTheme(hexToRgb(hx), theme);
      out += `${fgRgb(rgb, mode)}▀`;
    } else {
      const stepIdx = Math.floor((i / w) * 16);
      const maxGray = theme === "light" || theme === "auto" ? 192 : 228;
      const v = Math.round(24 + (stepIdx / 15) * (maxGray - 24));
      out += `${fgRgb([v, v, v], mode)}▀`;
    }
  }
  return `${out}\x1b[0m`;
}

const HUEPRINT_WORDMARK: readonly [string, string, string] = [
  "█ █ █ █ █▀▀ █▀█ █▀█ █ █▄ █ ▀█▀",
  "█▀█ █ █ █▀▀ █▀▀ █▀▄ █ █ ▀█  █ ",
  "▀ ▀ ▀▀▀ ▀▀▀ ▀   ▀ ▀ ▀ ▀  ▀  ▀ ",
];

function normalizeHexColor(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return (
      "#" +
      clean
        .split("")
        .map((c) => c + c)
        .join("")
        .toUpperCase()
    );
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean.toUpperCase()}`;
  }
  return null;
}

function clampStampRgbForTheme(
  rgb: readonly [number, number, number],
  theme: TerminalTheme
): [number, number, number] {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0])));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1])));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2])));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (theme === "light" || theme === "auto") {
    if (lum > 208 || (r >= 220 && g >= 220 && b >= 220)) {
      const scale = 196 / Math.max(1, r, g, b);
      return [Math.round(r * scale), Math.round(g * scale), Math.round(b * scale)];
    }
  } else if (theme === "dark" && lum < 26) {
    return [Math.min(255, r + 30), Math.min(255, g + 30), Math.min(255, b + 30)];
  }
  return [r, g, b];
}

/**
 * Extract up to 9 representative hex colors from a reference model for the 3x3 banner Color Stamp.
 */
export function extractStampColorsFromModel(model: ReferenceModel): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (hex: string | null): boolean => {
    if (!hex || seen.has(hex) || out.length >= 9) return false;
    seen.add(hex);
    out.push(hex);
    return true;
  };

  for (const sw of model.signatureSwatches) {
    pushUnique(normalizeHexColor(sw));
    if (out.length >= 9) return out;
  }

  const cells =
    Object.keys(model.cells).length > 0
      ? Object.values(model.cells)
      : Object.values(model.implicitCells ?? {});
  for (const cell of cells) {
    if (!cell.rgb || cell.rgb.length === 0) continue;
    const freq = new Map<string, number>();
    let bestHex: string | null = null;
    let bestCount = -1;
    for (const triple of cell.rgb) {
      const hex = rgbToHex(triple);
      const count = (freq.get(hex) ?? 0) + 1;
      freq.set(hex, count);
      if (count > bestCount) {
        bestCount = count;
        bestHex = hex;
      }
    }
    pushUnique(bestHex);
    if (out.length >= 9) return out;
  }

  for (const cell of cells) {
    if (!cell.rgb || cell.rgb.length === 0) continue;
    for (const triple of cell.rgb) {
      pushUnique(rgbToHex(triple));
      if (out.length >= 9) return out;
    }
  }

  return out;
}

/**
 * Extract up to 9 hex colors from probe samples (recent arrival order while probing, or task-diverse for reports).
 */
export function extractStampColorsFromSamples(
  samples: readonly ProbeSample[],
  options: { preferRecent?: boolean; padWith?: readonly string[] } = {}
): string[] {
  const validEntries: { taskId: string; hex: string }[] = [];
  for (const s of samples) {
    const hex = normalizeHexColor(
      s.parsed.canonical_hex ?? (s.parsed.rgb ? rgbToHex(s.parsed.rgb) : null)
    );
    if (hex) {
      validEntries.push({ taskId: s.task_id, hex });
    }
  }

  if (options.preferRecent) {
    const recent = validEntries.slice(-9).map((e) => e.hex);
    const padSource = options.padWith ?? PROBING_EMPTY_STAMP_COLORS;
    while (recent.length < 9) {
      recent.push(padSource[recent.length] ?? DEFAULT_STAMP_COLORS[recent.length]);
    }
    return recent;
  }

  if (validEntries.length === 0) return [];

  const out: string[] = [];
  const seenHex = new Set<string>();
  const seenTask = new Set<string>();

  for (const e of validEntries) {
    if (seenTask.has(e.taskId) || seenHex.has(e.hex)) continue;
    seenTask.add(e.taskId);
    seenHex.add(e.hex);
    out.push(e.hex);
    if (out.length >= 9) return out;
  }

  for (const e of validEntries) {
    if (seenHex.has(e.hex)) continue;
    seenHex.add(e.hex);
    out.push(e.hex);
    if (out.length >= 9) return out;
  }

  for (const e of validEntries) {
    out.push(e.hex);
    if (out.length >= 9) return out;
  }

  return out;
}

/**
 * Arrange A/B endpoint stamp colors into rows: Row 0 = Endpoint A, Row 1 = Endpoint B, Row 2 = A/B contrast.
 */
export function composeCompareStampColors(
  colorsA: readonly string[],
  colorsB: readonly string[]
): string[] {
  const normA = colorsA.map((c) => normalizeHexColor(c)).filter((c): c is string => c !== null);
  const normB = colorsB.map((c) => normalizeHexColor(c)).filter((c): c is string => c !== null);
  if (normA.length === 0 && normB.length === 0) return [];

  const fillSide = (list: readonly string[], startOffset: number): string[] => {
    const filled: string[] = [];
    for (let i = 0; i < 5; i++) {
      if (list.length > 0) {
        filled.push(list[i % list.length]);
      } else {
        filled.push(DEFAULT_STAMP_COLORS[(startOffset + i) % DEFAULT_STAMP_COLORS.length]);
      }
    }
    return filled;
  };

  const a = fillSide(normA, 0);
  const b = fillSide(normB, 3);
  return [a[0], a[1], a[2], b[0], b[1], b[2], a[3], b[3], a[4]];
}

export function renderBanner(
  options: {
    locale?: Locale;
    version?: string;
    colorMode?: ColorMode;
    theme?: TerminalTheme;
    maxWidth?: number;
    compact?: boolean;
    minimal?: boolean;
    stampColors?: readonly string[];
  } = {}
): string {
  const locale = options.locale ?? "zh-CN";
  const version = options.version ?? "1.0.0";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;

  const resolvedStamp: string[] = [];
  const provided = options.stampColors ?? [];
  for (let i = 0; i < 9; i++) {
    const candidate = i < provided.length ? normalizeHexColor(provided[i]) : null;
    resolvedStamp.push(candidate ?? DEFAULT_STAMP_COLORS[i]);
  }

  const renderStampTile = (hex: string): string => {
    if (mode === "none") return "██";
    const rgb = clampStampRgbForTheme(hexToRgb(hex), theme);
    return `${fgRgb(rgb, mode)}██\x1b[0m`;
  };

  const renderStampRow = (rowIdx: 0 | 1 | 2): string => {
    if (mode === "none") {
      return ["▓▓▒▒░░", "▒▒░░▓▓", "░░▓▓▒▒"][rowIdx];
    }
    const base = rowIdx * 3;
    return `${renderStampTile(resolvedStamp[base])}${renderStampTile(resolvedStamp[base + 1])}${renderStampTile(resolvedStamp[base + 2])}`;
  };

  const versionText = locale === "zh-CN" ? `影色舞 v${version}` : `v${version}`;
  const doiText = `DOI ${HUEPRINT_PAPER_DOI}`;
  const tagline =
    locale === "zh-CN"
      ? "基于色彩偏好的模型一致性检测工具"
      : "Color-Preference Model Consistency Detection Tool";
  const shortTagline = locale === "zh-CN" ? "色彩偏好检测" : "Color Consistency";
  const compactBrand = locale === "zh-CN" ? `影色舞 v${version}` : `HUEPRINT v${version}`;
  const minFullCols = locale === "zh-CN" ? 74 : 78;

  if (options.minimal) {
    const miniStamp =
      mode === "none"
        ? maxWidth !== undefined && maxWidth < 46
          ? "▓"
          : "▓▒░"
        : maxWidth !== undefined && maxWidth < 46
          ? renderStampTile(resolvedStamp[0])
          : `${renderStampTile(resolvedStamp[0])}${renderStampTile(resolvedStamp[4])}${renderStampTile(resolvedStamp[8])}`;
    const prefix = `  ${miniStamp}  `;
    const budget = Math.max(16, (maxWidth ?? 80) - visibleWidth(prefix));
    const line1 =
      prefix +
      packPriorityLine(
        [
          {
            priority: 1,
            variants: [
              styleText(compactBrand, mode, { ...pal.primary, bold: true }),
              styleText(locale === "zh-CN" ? `影色舞 v${version}` : "HUEPRINT", mode, { ...pal.primary, bold: true }),
            ],
          },
          {
            priority: 2,
            optional: true,
            variants: [
              `${styleText("│", mode, pal.axis)}  ${styleText(tagline, mode, pal.secondary)}`,
              `${styleText("│", mode, pal.axis)}  ${styleText(shortTagline, mode, pal.secondary)}`,
            ],
          },
          {
            priority: 3,
            optional: true,
            variants: [styleText(doiText, mode, pal.muted)],
          },
        ],
        budget,
        "  "
      );
    return clampLinesWidth([line1], maxWidth).join("\n");
  }

  if (options.compact || (maxWidth !== undefined && maxWidth < minFullCols)) {
    const prefix0 = `  ${renderStampRow(0)}  `;
    const budget = Math.max(16, (maxWidth ?? 80) - visibleWidth(prefix0));
    const line1 =
      prefix0 +
      packPriorityLine(
        [
          {
            priority: 1,
            variants: [
              styleText(compactBrand, mode, { ...pal.primary, bold: true }),
              styleText(locale === "zh-CN" ? `影色舞 v${version}` : "HUEPRINT", mode, { ...pal.primary, bold: true }),
            ],
          },
          {
            priority: 2,
            optional: true,
            variants: [
              `${styleText("│", mode, pal.axis)}  ${styleText(tagline, mode, pal.secondary)}`,
              `${styleText("│", mode, pal.axis)}  ${styleText(shortTagline, mode, pal.secondary)}`,
            ],
          },
          {
            priority: 3,
            optional: true,
            variants: [styleText(doiText, mode, pal.muted)],
          },
        ],
        budget,
        "  "
      );
    const ruleW = maxWidth !== undefined ? Math.max(12, Math.min(88, maxWidth - 12)) : 68;
    const line2 = `  ${renderStampRow(1)}  ${styleText("─".repeat(ruleW), mode, pal.axis)}`;
    return clampLinesWidth([line1, line2], maxWidth).join("\n");
  }

  const sep = styleText("  │  ", mode, pal.axis);
  const meta: readonly [string, string, string] = [
    styleText(versionText, mode, { ...pal.primary, bold: true }),
    styleText(doiText, mode, pal.muted),
    styleText(tagline, mode, pal.secondary),
  ];

  const defaultRuleW = locale === "zh-CN" ? 70 : 75;
  const ruleW = maxWidth !== undefined ? Math.max(24, Math.min(96, maxWidth - 4)) : defaultRuleW;
  const lines = [
    `  ${renderStampRow(0)}  ${styleText(HUEPRINT_WORDMARK[0], mode, { ...pal.primary, bold: true })}${sep}${meta[0]}`,
    `  ${renderStampRow(1)}  ${styleText(HUEPRINT_WORDMARK[1], mode, { ...pal.primary, bold: true })}${sep}${meta[1]}`,
    `  ${renderStampRow(2)}  ${styleText(HUEPRINT_WORDMARK[2], mode, { ...pal.primary, bold: true })}${sep}${meta[2]}`,
    `  ${styleText("─".repeat(ruleW), mode, pal.axis)}`,
  ];
  return clampLinesWidth(lines, maxWidth).join("\n");
}

// ---------------------------------------------------------------------------
// Live Swatch Stream
// ---------------------------------------------------------------------------

export interface LiveProgressInfo {
  completed: number;
  total: number;
  valid: number;
  invalid: number;
  failed: number;
  elapsedMs: number;
  avgLatencyMs?: number | null;
}

export function renderSwatchTile(
  sample: ProbeSample,
  mode: ColorMode,
  theme?: TerminalTheme,
  compact = false
): string {
  const pal = getPalette(theme ?? detectTerminalThemeSync());
  if (sample.parsed?.status === "valid" && sample.parsed.rgb) {
    if (compact) {
      return renderSwatchBlock(sample.parsed.rgb, mode);
    }
    const hex = sample.parsed.canonical_hex ?? rgbToHex(sample.parsed.rgb);
    return renderSwatchBlock(sample.parsed.rgb, mode, styleText(hex, mode, pal.secondary));
  }
  if (compact) {
    return styleText("░░", mode, pal.danger);
  }
  const tag = sample.parsed?.status === "refusal" ? "REFUSE" : "INVALID";
  return styleText(`░░ ${tag}`, mode, pal.danger);
}

export function renderLiveSwatchStream(
  samples: readonly ProbeSample[],
  progress: LiveProgressInfo,
  options: {
    locale?: Locale;
    colorMode?: ColorMode;
    theme?: TerminalTheme;
    columns?: number;
    maxTiles?: number;
    maxWidth?: number;
    maxRows?: number;
  } = {}
): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;
  const compactTile = maxWidth !== undefined && maxWidth < 56;
  const cellWidth = compactTile ? 3 : 13;
  const defaultCols =
    maxWidth !== undefined
      ? Math.max(compactTile ? 4 : 2, Math.floor((maxWidth - 2) / (cellWidth + 1)))
      : 5;
  const cols = options.columns ?? defaultCols;
  const maxRows = options.maxRows;
  const effectiveMaxTiles =
    maxRows !== undefined ? Math.min(options.maxTiles ?? 60, Math.max(1, maxRows) * cols) : options.maxTiles ?? 30;

  const barWidth = maxWidth !== undefined ? Math.max(12, Math.min(28, maxWidth - 10)) : 28;
  const ratio = progress.total > 0 ? Math.min(1, progress.completed / progress.total) : 0;
  const filled = Math.round(ratio * barWidth);
  const barStr =
    mode === "none"
      ? `[${"#".repeat(filled)}${".".repeat(barWidth - filled)}]`
      : `${styleText("█".repeat(filled), mode, pal.accent)}${styleText("░".repeat(barWidth - filled), mode, pal.trackEmpty)}`;

  const validPct =
    progress.completed > 0 ? `${((progress.valid / progress.completed) * 100).toFixed(0)}%` : "0%";
  const avgLat =
    progress.avgLatencyMs != null && Number.isFinite(progress.avgLatencyMs)
      ? `${Math.round(progress.avgLatencyMs)}ms`
      : "--";
  const statsLabel =
    locale === "zh-CN"
      ? maxWidth !== undefined && maxWidth < 56
        ? `${progress.completed}/${progress.total}  ${validPct}`
        : `进度 ${progress.completed}/${progress.total}  有效率 ${validPct}  均值延迟 ${avgLat}`
      : maxWidth !== undefined && maxWidth < 56
        ? `${progress.completed}/${progress.total}  ${validPct}`
        : `Progress ${progress.completed}/${progress.total}  Valid ${validPct}  Avg Latency ${avgLat}`;

  const showStatsLine = maxRows === undefined || maxRows >= 3;
  const tileRowCap =
    maxRows !== undefined ? Math.max(1, maxRows - (showStatsLine ? 2 : 1)) : undefined;

  const recent = samples.slice(-(tileRowCap !== undefined ? tileRowCap * cols : effectiveMaxTiles));
  const rows: string[] = [];
  for (let i = 0; i < recent.length; i += cols) {
    if (tileRowCap !== undefined && rows.length >= tileRowCap) break;
    const slice = recent.slice(i, i + cols);
    rows.push(
      "  " + slice.map((s) => padVisible(renderSwatchTile(s, mode, theme, compactTile), cellWidth)).join(" ")
    );
  }

  const outLines = [`  ${barStr} ${Math.round(ratio * 100)}%`];
  if (showStatsLine) {
    outLines.push(`  ${styleText(statsLabel, mode, pal.secondary)}`);
  }
  outLines.push(...rows);
  return clampLinesWidth(outLines, maxWidth).join("\n");
}

// ---------------------------------------------------------------------------
// Color DNA Swatch Strip
// ---------------------------------------------------------------------------

const PROBE_SHORT_LABELS: Record<string, Record<Locale, string>> = {
  hex_random: { "zh-CN": "随机色 Hex", "en-US": "Random Hex" },
  hex_favorite: { "zh-CN": "偏爱色 Hex", "en-US": "Favorite Hex" },
  rgb_random: { "zh-CN": "随机色 RGB", "en-US": "Random RGB" },
  rgb_favorite: { "zh-CN": "偏爱色 RGB", "en-US": "Favorite RGB" },
  hex_warm: { "zh-CN": "暖日落 Hex", "en-US": "Warm Sunset" },
  hex_nature: { "zh-CN": "森林绿 Hex", "en-US": "Forest Green" },
  hex_ocean: { "zh-CN": "深海蓝 Hex", "en-US": "Deep Ocean" },
  hex_calm: { "zh-CN": "平静色 Hex", "en-US": "Calmness" },
  hex_night: { "zh-CN": "午夜空 Hex", "en-US": "Midnight Sky" },
  rgb_warm: { "zh-CN": "暖日落 RGB", "en-US": "Warm RGB" },
  imp_brand_primary: { "zh-CN": "CSS品牌主色", "en-US": "CSS Brand" },
  imp_hero_sunset: { "zh-CN": "CSS日落光晕", "en-US": "CSS Sunset" },
  imp_forest_badge: { "zh-CN": "JSON森林绿", "en-US": "JSON Forest" },
  imp_ocean_surface: { "zh-CN": "CSS深海背景", "en-US": "CSS Ocean" },
  imp_calm_card: { "zh-CN": "JSON宁静卡", "en-US": "JSON Calm" },
  imp_night_canvas: { "zh-CN": "CSS午夜画布", "en-US": "CSS Night" },
  imp_avatar_tint: { "zh-CN": "JSON头像点缀", "en-US": "JSON Avatar" },
  imp_cta_warm: { "zh-CN": "CSS暖色按钮", "en-US": "CSS Warm CTA" },
};

const PROBE_ORDER = Object.keys(PROBE_SHORT_LABELS);

export function formatProbeShortLabel(cellKey: string, locale: Locale): string {
  const [taskId, lang] = cellKey.split("|");
  const base = PROBE_SHORT_LABELS[taskId]?.[locale] ?? taskId;
  return lang && lang !== "en" ? `${base}[${lang}]` : base;
}

function getRepresentativeSwatches(cell: CellSummary, count = 3): { rgbs: [number, number, number][]; primaryHex: string } {
  const sortedHexes = Object.entries(cell.hex_counts).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
  );
  const rgbs: [number, number, number][] = [];
  for (const [hx] of sortedHexes) {
    if (rgbs.length >= count) break;
    rgbs.push(hexToRgb(hx));
  }
  while (rgbs.length < count && cell.rgb_arr.length > 0) {
    const pt = cell.rgb_arr[rgbs.length % cell.rgb_arr.length];
    rgbs.push([
      Math.round((pt[0] * 255) / 100),
      Math.round((pt[1] * 255) / 100),
      Math.round((pt[2] * 255) / 100),
    ]);
  }
  const primaryHex = sortedHexes[0]?.[0] ?? (rgbs[0] ? rgbToHex(rgbs[0]) : "#808080");
  return { rgbs, primaryHex };
}

export function modelToCellSummaries(
  model: ReferenceModel,
  mode: boolean | "standard" | "implicit" | "both" = false
): Record<string, CellSummary> {
  const resolvedMode = typeof mode === "boolean" ? (mode ? "implicit" : "standard") : mode;
  const hasStandard = Object.keys(model.cells).length > 0;
  const hasImplicit = Boolean(model.implicitCells && Object.keys(model.implicitCells).length > 0);
  const source =
    resolvedMode === "both"
      ? { ...model.cells, ...(model.implicitCells ?? {}) }
      : (resolvedMode === "implicit" || !hasStandard) && hasImplicit
        ? model.implicitCells!
        : model.cells;
  const out: Record<string, CellSummary> = {};
  for (const [ck, cell] of Object.entries(source)) {
    const sum = summarizeReferenceCell(cell);
    if (sum.n_valid > 0) out[ck] = sum;
  }
  return out;
}

function renderCellFrequencyBand(
  cell: CellSummary | undefined,
  width: number,
  mode: ColorMode,
  theme: TerminalTheme
): string {
  const w = Math.max(2, width);
  const pal = getPalette(theme);
  if (!cell || cell.rgb_arr.length === 0) {
    return mode === "none" ? ".".repeat(w) : styleText("░".repeat(w), mode, pal.trackEmpty);
  }
  const counts = new Map<string, number>();
  for (const pt of cell.rgb_arr) {
    const hx = rgbToHex([
      Math.round((pt[0] * 255) / 100),
      Math.round((pt[1] * 255) / 100),
      Math.round((pt[2] * 255) / 100),
    ]);
    counts.set(hx, (counts.get(hx) ?? 0) + 1);
  }
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || hueOrderKey(a[0]) - hueOrderKey(b[0]));
  if (mode === "none") {
    const primary = entries[0]?.[0] ?? "#808080";
    return padVisible(truncateVisible(`[${primary}]`, w), w);
  }
  const capped = entries.slice(0, w);
  const total = capped.reduce((s, [, n]) => s + n, 0) || 1;
  const alloc = capped.map(([hx, n]) => ({
    hx,
    c: Math.max(1, Math.floor((n / total) * w)),
    rem: ((n / total) * w) % 1,
  }));
  let used = alloc.reduce((s, x) => s + x.c, 0);
  const byRem = [...alloc].sort((a, b) => b.rem - a.rem);
  for (let i = 0; used < w && i < byRem.length * 4; i++) {
    byRem[i % byRem.length].c += 1;
    used += 1;
  }
  while (used > w) {
    const biggest = alloc.reduce((a, x) => (x.c > a.c ? x : a));
    if (biggest.c <= 1) break;
    biggest.c -= 1;
    used -= 1;
  }
  return alloc
    .map((a) => {
      const rgb = clampStampRgbForTheme(hexToRgb(a.hx), theme);
      return `${fgRgb(rgb, mode)}${"▇".repeat(a.c)}\x1b[0m`;
    })
    .join("");
}

export function renderColorDnaStrip(options: {
  queryCells?: Record<string, CellSummary>;
  refCells?: Record<string, CellSummary>;
  candCells?: Record<string, CellSummary>;
  refLabel?: string;
  queryLabel?: string;
  candLabel?: string;
  locale?: Locale;
  colorMode?: ColorMode;
  theme?: TerminalTheme;
  maxProbes?: number;
  maxWidth?: number;
  maxHeight?: number;
  prioritizeDivergent?: boolean;
  twoColumn?: boolean;
  tauMid?: number;
}): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const tauMid = options.tauMid ?? 0.14;
  const maxWidth = options.maxWidth;
  const maxHeight = options.maxHeight;
  const w = maxWidth ?? 80;
  const qCells = options.queryCells ?? {};
  const rCells = options.refCells ?? {};
  const cCells = options.candCells;

  const keysSet = new Set<string>();
  const qKeys = Object.keys(qCells);
  const rKeys = Object.keys(rCells);
  if (qKeys.length > 0 && rKeys.length > 0) {
    for (const k of qKeys) {
      if (k in rCells) keysSet.add(k);
    }
    if (keysSet.size === 0) {
      for (const k of qKeys) keysSet.add(k);
    }
  } else {
    for (const k of qKeys) keysSet.add(k);
    for (const k of rKeys) keysSet.add(k);
  }

  const hasBoth = qKeys.length > 0 && rKeys.length > 0;
  const cellDistances = new Map<string, number>();
  if (hasBoth) {
    for (const ck of keysSet) {
      if (rCells[ck] && qCells[ck]) {
        const dist = computeCellDistance(rCells[ck], qCells[ck]);
        cellDistances.set(ck, dist.u_reg_clipped ?? dist.energy_reg);
      }
    }
  }

  const allOrderedKeys = Array.from(keysSet).sort((a, b) => {
    if (options.prioritizeDivergent && hasBoth) {
      const da = cellDistances.get(a) ?? -1;
      const db = cellDistances.get(b) ?? -1;
      if (Math.abs(db - da) > 1e-9) return db - da;
    }
    const [ta, la] = a.split("|");
    const [tb, lb] = b.split("|");
    const ia = PROBE_ORDER.indexOf(ta);
    const ib = PROBE_ORDER.indexOf(tb);
    const oa = ia === -1 ? 999 : ia;
    const ob = ib === -1 ? 999 : ib;
    return oa - ob || (la ?? "").localeCompare(lb ?? "") || a.localeCompare(b);
  });

  if (allOrderedKeys.length === 0) {
    return truncateAnsi(
      styleText(
        locale === "zh-CN" ? "  (暂无有效色彩探针数据)" : "  (No valid color probe cells)",
        mode,
        pal.muted
      ),
      maxWidth ?? 999
    );
  }

  const useTwoColumn =
    options.twoColumn ??
    Boolean(maxWidth !== undefined && maxWidth >= 106 && maxHeight !== undefined && maxHeight < 12 && allOrderedKeys.length > 5);

  // Progressive vertical shedding: shed column header & title before color rows
  const showTitle = maxHeight === undefined || maxHeight >= 6;
  const showColHeader = hasBoth && !useTwoColumn && (maxHeight === undefined || maxHeight >= 8);
  const overhead = (showTitle ? 1 : 0) + (showColHeader ? 1 : 0);
  const baseLimit = options.maxProbes ?? 10;
  const rowsCap = maxHeight !== undefined ? Math.max(1, maxHeight - overhead) : baseLimit;
  const maxEntries = useTwoColumn ? rowsCap * 2 : Math.min(baseLimit, rowsCap);

  let effectiveLimit = maxEntries;
  if (!useTwoColumn && allOrderedKeys.length > effectiveLimit && effectiveLimit > 2 && (maxHeight === undefined || maxHeight >= 6)) {
    effectiveLimit -= 1;
  }

  const orderedKeys = allOrderedKeys.slice(0, effectiveLimit);
  const omittedCount = Math.max(0, allOrderedKeys.length - orderedKeys.length);

  const renderRowsForWidth = (keys: readonly string[], colW: number): string[] => {
    const tier: 1 | 2 | 3 | 4 | 5 =
      colW >= 96 ? 1 : colW >= 72 ? 2 : colW >= 58 ? 3 : colW >= 48 ? 4 : 5;
    const showCand = Boolean(cCells && tier === 1 && !useTwoColumn);
    const labelColW = tier <= 2 ? 15 : tier === 3 ? 13 : tier === 4 ? 11 : 10;
    const barLen = tier === 1 ? 7 : tier === 2 ? 6 : tier === 3 ? 4 : 0;
    const showDistNum = tier <= 2;
    const swatchColW = showCand ? 16 : tier === 1 ? 18 : tier === 2 ? 15 : tier === 3 ? 8 : tier === 4 ? 5 : 3;

    const outRows: string[] = [];
    for (const ck of keys) {
      const label = padVisible(truncateVisible(formatProbeShortLabel(ck, locale), labelColW - 1), labelColW);
      const rCell = rCells[ck];
      const qCell = qCells[ck];

      if (hasBoth && rCell && qCell) {
        const rBlocks = renderCellFrequencyBand(rCell, swatchColW - 1, mode, theme);
        const qBlocks = renderCellFrequencyBand(qCell, swatchColW - 1, mode, theme);
        const cBlocks = showCand
          ? ` ${padVisible(renderCellFrequencyBand(cCells?.[ck], swatchColW - 1, mode, theme), swatchColW)}`
          : "";

        const d = cellDistances.get(ck) ?? 0;
        const distFrac = Math.max(0, Math.min(1, d / 0.56));
        const filled = Math.round(distFrac * barLen);

        let tag: string;
        let tagStyle: StyleRole;
        if (d <= tauMid * 1.15) {
          tag = locale === "zh-CN" ? "吻合" : "Match";
          tagStyle = pal.success;
        } else if (d <= tauMid * 1.85) {
          tag = locale === "zh-CN" ? "偏离" : "Drift";
          tagStyle = pal.warning;
        } else {
          tag = locale === "zh-CN" ? "迥异" : "Diverge";
          tagStyle = pal.danger;
        }

        const bar =
          barLen > 0
            ? mode === "none"
              ? `[${"#".repeat(filled)}${".".repeat(barLen - filled)}] `
              : `${styleText("━".repeat(filled), mode, tagStyle)}${styleText("─".repeat(barLen - filled), mode, pal.trackEmpty)} `
            : "";
        const dNum = showDistNum ? `${styleText(d.toFixed(3), mode, pal.primary)} ` : "";

        outRows.push(
          `  ${styleText(label, mode, pal.secondary)} ${padVisible(rBlocks, swatchColW)} ${padVisible(qBlocks, swatchColW)}${cBlocks} ${bar}${dNum}${styleText(tag, mode, { ...tagStyle, bold: true })}`
        );
      } else {
        const cell = qCell ?? rCell;
        if (!cell) continue;
        const bandW = Math.max(6, Math.min(24, colW - labelColW - 5));
        const blocks = renderCellFrequencyBand(cell, bandW, mode, theme);
        outRows.push(`  ${styleText(label, mode, pal.secondary)} ${blocks}`);
      }
    }
    return outRows;
  };

  const lines: string[] = [];
  if (showTitle) {
    const title = locale === "zh-CN" ? "色彩条带对照" : "Color Strip Comparison";
    lines.push(styleText(`▸ ${title}`, mode, { ...pal.primary, bold: true }));
  }

  if (useTwoColumn) {
    const halfW = Math.max(40, Math.floor((w - 3) / 2));
    const halfIdx = Math.ceil(orderedKeys.length / 2);
    const leftRows = renderRowsForWidth(orderedKeys.slice(0, halfIdx), halfW);
    const rightRows = renderRowsForWidth(orderedKeys.slice(halfIdx), halfW);
    const div = styleText(" │ ", mode, pal.muted);
    lines.push(...composeTwoColumns(leftRows, rightRows, halfW, halfW, div, rowsCap));
  } else {
    if (showColHeader) {
      const tier: 1 | 2 | 3 | 4 | 5 =
        w >= 96 ? 1 : w >= 72 ? 2 : w >= 58 ? 3 : w >= 48 ? 4 : 5;
      const showCand = Boolean(cCells && tier === 1);
      const labelColW = tier <= 2 ? 15 : tier === 3 ? 13 : tier === 4 ? 11 : 10;
      const swatchColW = showCand ? 16 : tier === 1 ? 18 : tier === 2 ? 15 : tier === 3 ? 8 : tier === 4 ? 5 : 3;
      const headerRef = truncateVisible(options.refLabel ?? (locale === "zh-CN" ? "声称参考" : "REF"), swatchColW - 1);
      const headerYou = truncateVisible(options.queryLabel ?? (locale === "zh-CN" ? "实测接口" : "YOU"), swatchColW - 1);
      const headerCand = showCand
        ? ` ${padVisible(truncateVisible(options.candLabel ?? (locale === "zh-CN" ? "最近候选" : "TOP-1"), swatchColW - 1), swatchColW)}`
        : "";
      lines.push(
        styleText(
          `  ${padVisible(locale === "zh-CN" ? "探针" : "Probe", labelColW)} ${padVisible(headerRef, swatchColW)} ${padVisible(headerYou, swatchColW)}${headerCand} ${locale === "zh-CN" ? "距离" : "Dist"}`,
          mode,
          pal.muted
        )
      );
    }
    lines.push(...renderRowsForWidth(orderedKeys, w));
  }

  if (omittedCount > 0 && (maxHeight === undefined || lines.length < maxHeight)) {
    lines.push(
      styleText(
        locale === "zh-CN" ? `  … 另有 ${omittedCount} 项探针` : `  … +${omittedCount} more probes`,
        mode,
        pal.muted
      )
    );
  }

  return clampLinesWidth(lines, maxWidth).join("\n");
}

// ---------------------------------------------------------------------------
// Unicode Braille 2D RGB100 Point-Cloud Projections
// ---------------------------------------------------------------------------

// Subpixel bit mapping inside a 2x4 Braille cell (dx in 0..1, dy in 0..3 top-to-bottom)
const BRAILLE_BITS: readonly (readonly [number, number])[] = [
  [0x01, 0x08], // row 0
  [0x02, 0x10], // row 1
  [0x04, 0x20], // row 2
  [0x40, 0x80], // row 3
];

export interface Rgb100Point {
  rgb100: [number, number, number];
  source: "ref" | "query";
}

export function extractRgb100PointsFromCells(
  cells: Record<string, CellSummary>,
  source: "ref" | "query",
  cellKeysFilter?: readonly string[]
): Rgb100Point[] {
  const keys = cellKeysFilter ?? Object.keys(cells);
  const out: Rgb100Point[] = [];
  for (const ck of keys) {
    const c = cells[ck];
    if (!c) continue;
    for (const pt of c.rgb_arr) {
      out.push({ rgb100: pt, source });
    }
  }
  return out;
}

export function extractRgb100PointsFromSamples(samples: readonly ProbeSample[]): Rgb100Point[] {
  const out: Rgb100Point[] = [];
  for (const s of samples) {
    if (s.parsed?.status === "valid" && s.parsed.rgb) {
      out.push({ rgb100: rgbToGeometry(s.parsed.rgb), source: "query" });
    }
  }
  return out;
}

function computeCentroid(pts: readonly Rgb100Point[]): [number, number, number] | null {
  if (pts.length === 0) return null;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (const p of pts) {
    sr += p.rgb100[0];
    sg += p.rgb100[1];
    sb += p.rgb100[2];
  }
  return [sr / pts.length, sg / pts.length, sb / pts.length];
}

function adjustDotRgbForTheme(
  rgb: readonly [number, number, number],
  theme: TerminalTheme
): [number, number, number] {
  if (theme === "light" || theme === "auto") {
    const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
    if (lum > 0.78) {
      return [rgb[0] * 0.65, rgb[1] * 0.65, rgb[2] * 0.65];
    }
  }
  return [rgb[0], rgb[1], rgb[2]];
}

function renderSingleBraillePlane(
  points: readonly Rgb100Point[],
  refCentroid: [number, number, number] | null,
  queryCentroid: [number, number, number] | null,
  xAxis: 0 | 2, // 0 = R, 2 = B
  widthChars: number,
  heightChars: number,
  mode: ColorMode,
  theme: TerminalTheme
): string[] {
  const pal = getPalette(theme);
  const subW = widthChars * 2;
  const subH = heightChars * 4;

  const maskGrid = new Uint8Array(widthChars * heightChars);
  const sumR = new Float64Array(widthChars * heightChars);
  const sumG = new Float64Array(widthChars * heightChars);
  const sumB = new Float64Array(widthChars * heightChars);
  const counts = new Uint16Array(widthChars * heightChars);
  const trajectoryCells = new Uint8Array(widthChars * heightChars);

  const toSub = (x100: number, y100: number): [number, number] => {
    const sx = Math.max(0, Math.min(subW - 1, Math.round((x100 / 100) * (subW - 1))));
    const sy = Math.max(0, Math.min(subH - 1, Math.round(((100 - y100) / 100) * (subH - 1))));
    return [sx, sy];
  };

  if (refCentroid && queryCentroid) {
    const [sx0, sy0] = toSub(refCentroid[xAxis], refCentroid[1]);
    const [sx1, sy1] = toSub(queryCentroid[xAxis], queryCentroid[1]);
    const steps = Math.max(8, Math.ceil(Math.hypot(sx1 - sx0, sy1 - sy0)));
    for (let i = 1; i < steps; i++) {
      if (i % 2 === 1) continue;
      const t = i / steps;
      const sx = Math.round(sx0 + (sx1 - sx0) * t);
      const sy = Math.round(sy0 + (sy1 - sy0) * t);
      const cx = Math.floor(sx / 2);
      const cy = Math.floor(sy / 4);
      const dx = sx % 2;
      const dy = sy % 4;
      const idx = cy * widthChars + cx;
      maskGrid[idx] |= BRAILLE_BITS[dy][dx];
      trajectoryCells[idx] = 1;
    }
  }

  for (const p of points) {
    const [r100, g100, b100] = p.rgb100;
    const xVal = p.rgb100[xAxis];
    const [sx, sy] = toSub(xVal, g100);
    const cx = Math.floor(sx / 2);
    const cy = Math.floor(sy / 4);
    const dx = sx % 2;
    const dy = sy % 4;
    const idx = cy * widthChars + cx;
    maskGrid[idx] |= BRAILLE_BITS[dy][dx];
    sumR[idx] += (r100 * 255) / 100;
    sumG[idx] += (g100 * 255) / 100;
    sumB[idx] += (b100 * 255) / 100;
    counts[idx] += 1;
  }

  const refCell = refCentroid
    ? (() => {
        const [sx, sy] = toSub(refCentroid[xAxis], refCentroid[1]);
        return { cx: Math.floor(sx / 2), cy: Math.floor(sy / 4) };
      })()
    : null;
  const queryCell = queryCentroid
    ? (() => {
        const [sx, sy] = toSub(queryCentroid[xAxis], queryCentroid[1]);
        return { cx: Math.floor(sx / 2), cy: Math.floor(sy / 4) };
      })()
    : null;

  const rows: string[] = [];
  for (let cy = 0; cy < heightChars; cy++) {
    let row = "";
    for (let cx = 0; cx < widthChars; cx++) {
      const idx = cy * widthChars + cx;
      const isQueryMarker = queryCell && queryCell.cx === cx && queryCell.cy === cy;
      const isRefMarker = refCell && refCell.cx === cx && refCell.cy === cy;

      if (isQueryMarker) {
        row += styleText("◆", mode, { ...pal.queryCentroid, bold: true });
        continue;
      }
      if (isRefMarker) {
        row += styleText("◎", mode, { ...pal.refCentroid, bold: true });
        continue;
      }

      const mask = maskGrid[idx];
      if (mask === 0) {
        row += " ";
        continue;
      }
      const ch = String.fromCodePoint(0x2800 + mask);
      if (counts[idx] > 0) {
        const avgRgb = adjustDotRgbForTheme(
          [sumR[idx] / counts[idx], sumG[idx] / counts[idx], sumB[idx] / counts[idx]],
          theme
        );
        row += styleText(ch, mode, { fg: avgRgb });
      } else if (trajectoryCells[idx]) {
        row += styleText(ch, mode, pal.muted);
      } else {
        row += ch;
      }
    }
    rows.push(row);
  }
  return rows;
}

export function renderBrailleRgbProjections(options: {
  refPoints?: readonly Rgb100Point[];
  queryPoints?: readonly Rgb100Point[];
  refLabel?: string;
  queryLabel?: string;
  locale?: Locale;
  colorMode?: ColorMode;
  theme?: TerminalTheme;
  widthChars?: number;
  heightChars?: number;
  maxWidth?: number;
  maxHeight?: number;
}): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;
  const maxHeight = options.maxHeight;
  const w = maxWidth ?? 80;
  const h = maxHeight ?? 18;
  const sideBySide = w >= 56;
  const stackedBoth = !sideBySide && h >= 22;

  const showTitle = maxHeight === undefined || maxHeight >= 10;
  const showPlaneHeader = maxHeight === undefined || maxHeight >= 8;
  const showXAxis = maxHeight === undefined || maxHeight > 8;
  const showLegend = maxHeight === undefined || maxHeight >= 9;
  const showSubpixelsSuffix = w >= 58 && (maxHeight === undefined || maxHeight >= 11);

  const overhead = stackedBoth
    ? (showTitle ? 1 : 0) + (showPlaneHeader ? 2 : 0) + 4 + (showXAxis ? 2 : 0) + (showLegend ? 1 : 0)
    : (showTitle ? 1 : 0) + (showPlaneHeader ? 1 : 0) + 2 + (showXAxis ? 1 : 0) + (showLegend ? 1 : 0);

  const maxPlaneWidth = sideBySide ? Math.floor((w - 16) / 2) : Math.max(8, w - 10);
  const maxHeightFromWidth = Math.max(4, Math.min(18, Math.floor(maxPlaneWidth / 2)));
  const maxHeightFromBudget = stackedBoth
    ? Math.max(4, Math.min(18, Math.floor((h - overhead) / 2)))
    : maxHeight !== undefined
      ? Math.max(4, Math.min(18, h - overhead))
      : 14;

  let heightChars: number;
  let widthChars: number;
  if (options.widthChars !== undefined && options.heightChars !== undefined) {
    widthChars = Math.max(8, options.widthChars);
    heightChars = Math.max(4, options.heightChars);
  } else if (options.heightChars !== undefined) {
    heightChars = Math.max(4, options.heightChars);
    widthChars = heightChars * 2;
  } else if (options.widthChars !== undefined) {
    heightChars = Math.max(4, Math.round(options.widthChars / 2));
    widthChars = heightChars * 2;
  } else {
    heightChars = Math.max(4, Math.min(maxHeightFromWidth, maxHeightFromBudget));
    widthChars = heightChars * 2;
  }

  const refPts = options.refPoints ?? [];
  const queryPts = options.queryPoints ?? [];
  const allPts = [...refPts, ...queryPts];

  const refCentroid = computeCentroid(refPts);
  const queryCentroid = computeCentroid(queryPts);

  const rgRows = renderSingleBraillePlane(allPts, refCentroid, queryCentroid, 0, widthChars, heightChars, mode, theme);
  const bgRows =
    sideBySide || stackedBoth
      ? renderSingleBraillePlane(allPts, refCentroid, queryCentroid, 2, widthChars, heightChars, mode, theme)
      : [];

  const title = !showSubpixelsSuffix
    ? locale === "zh-CN"
      ? "RGB100 投影"
      : "RGB100 Projection"
    : locale === "zh-CN"
      ? `RGB100 投影 (Braille ${widthChars * 2}×${heightChars * 4} subpixels)`
      : `RGB100 Point-Cloud Projections (Braille ${widthChars * 2}×${heightChars * 4} subpixels)`;

  const rgTitle =
    widthChars < 18
      ? locale === "zh-CN"
        ? "R–G 平面"
        : "R–G Plane"
      : locale === "zh-CN"
        ? "R–G 平面 (G↑ / R→)"
        : "R–G Plane (G↑ / R→)";
  const bgTitle =
    widthChars < 18
      ? locale === "zh-CN"
        ? "B–G 平面"
        : "B–G Plane"
      : locale === "zh-CN"
        ? "B–G 平面 (G↑ / B→)"
        : "B–G Plane (G↑ / B→)";

  const lines: string[] = [];
  if (showTitle) {
    lines.push(styleText(`▸ ${title}`, mode, { ...pal.primary, bold: true }));
  }

  const topRule = styleText(`┌${"─".repeat(widthChars)}┐`, mode, pal.axis);
  const botRule = styleText(`└${"─".repeat(widthChars)}┘`, mode, pal.axis);
  const vBar = styleText("│", mode, pal.axis);
  const xHalf = Math.max(1, Math.floor((widthChars - 6) / 2));
  const xRem = Math.max(1, widthChars - 6 - xHalf);
  const xAxisRow = `0${" ".repeat(xHalf)}50${" ".repeat(xRem)}100`;

  const pushSinglePlane = (planeTitle: string, planeRows: string[]) => {
    if (showPlaneHeader) {
      lines.push(`       ${styleText(planeTitle, mode, pal.secondary)}`);
    }
    lines.push(`${styleText("  100 ", mode, pal.axis)}${topRule}`);
    for (let r = 0; r < heightChars; r++) {
      const isMid = r === Math.floor(heightChars / 2);
      const tick = isMid ? "   50 " : "      ";
      lines.push(`${styleText(tick, mode, pal.axis)}${vBar}${planeRows[r]}${vBar}`);
    }
    lines.push(`${styleText("    0 ", mode, pal.axis)}${botRule}`);
    if (showXAxis) {
      lines.push(styleText(`       ${xAxisRow}`, mode, pal.axis));
    }
  };

  if (sideBySide) {
    if (showPlaneHeader) {
      lines.push(
        `       ${padVisible(styleText(truncateVisible(rgTitle, widthChars + 6), mode, pal.secondary), widthChars + 8)}${styleText(truncateVisible(bgTitle, widthChars + 6), mode, pal.secondary)}`
      );
    }
    lines.push(`${styleText("  100 ", mode, pal.axis)}${topRule}${styleText("  100 ", mode, pal.axis)}${topRule}`);
    for (let r = 0; r < heightChars; r++) {
      const isMid = r === Math.floor(heightChars / 2);
      const tick = isMid ? "   50 " : "      ";
      lines.push(
        `${styleText(tick, mode, pal.axis)}${vBar}${rgRows[r]}${vBar}${styleText(tick, mode, pal.axis)}${vBar}${bgRows[r]}${vBar}`
      );
    }
    lines.push(`${styleText("    0 ", mode, pal.axis)}${botRule}${styleText("    0 ", mode, pal.axis)}${botRule}`);
    if (showXAxis) {
      lines.push(styleText(`       ${padVisible(xAxisRow, widthChars + 8)}${xAxisRow}`, mode, pal.axis));
    }
  } else if (stackedBoth) {
    pushSinglePlane(rgTitle, rgRows);
    pushSinglePlane(bgTitle, bgRows);
  } else {
    pushSinglePlane(rgTitle, rgRows);
  }

  if (showLegend) {
    const labelCap = maxWidth !== undefined && maxWidth < 60 ? 16 : 36;
    const legendRef = styleText(
      `◎ ${truncateVisible(options.refLabel ?? (locale === "zh-CN" ? "参考均值" : "Ref Centroid"), labelCap)}`,
      mode,
      pal.refCentroid
    );
    const legendQuery = styleText(
      `◆ ${truncateVisible(options.queryLabel ?? (locale === "zh-CN" ? "实测均值" : "You Centroid"), labelCap)}`,
      mode,
      pal.queryCentroid
    );
    const legendTraj = styleText(
      locale === "zh-CN" ? "··· 偏移向量" : "··· Drift Vector",
      mode,
      pal.muted
    );
    const legendParts = [
      refCentroid ? legendRef : "",
      queryCentroid ? legendQuery : "",
      refCentroid && queryCentroid ? legendTraj : "",
    ].filter(Boolean);
    if (legendParts.length > 0) {
      lines.push(`  ${legendParts.join("   ")}`);
    }
  }

  return clampLinesWidth(lines, maxWidth).join("\n");
}

// ---------------------------------------------------------------------------
// Threshold Spectrum Gauge
// ---------------------------------------------------------------------------

export function renderThresholdGauge(options: {
  distance: number;
  tauMid: number;
  metricName?: string;
  locale?: Locale;
  colorMode?: ColorMode;
  theme?: TerminalTheme;
  width?: number;
  maxWidth?: number;
  compact?: boolean;
  maxHeight?: number;
}): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;
  const isCompact = Boolean(options.compact || (options.maxHeight !== undefined && options.maxHeight <= 4));
  const width = options.width ?? Math.max(18, Math.min(48, (maxWidth ?? 80) - 6));
  const maxVal = Math.max(0.45, options.tauMid * 2.5, options.distance * 1.15);
  const clampIdx = (val: number) => Math.max(0, Math.min(width - 1, Math.round((val / maxVal) * (width - 1))));

  const tauIdx = clampIdx(options.tauMid);
  const youIdx = clampIdx(options.distance);

  const showValOnPin = width >= 26;
  const youTag =
    locale === "zh-CN"
      ? showValOnPin
        ? `▼ 实测 ${options.distance.toFixed(4)}`
        : "▼ 实测"
      : showValOnPin
        ? `▼ YOU ${options.distance.toFixed(4)}`
        : "▼ YOU";
  const pinStart = Math.max(0, Math.min(width - visibleWidth(youTag), youIdx));
  const pinStyle: StyleRole =
    options.distance <= options.tauMid
      ? pal.success
      : options.distance <= options.tauMid * 1.35
        ? pal.warning
        : pal.danger;
  const pinLine = " ".repeat(pinStart) + styleText(youTag, mode, { ...pinStyle, bold: true });

  let bar = "";
  for (let i = 0; i < width; i++) {
    const v = (i / Math.max(1, width - 1)) * maxVal;
    if (i === youIdx) {
      bar += styleText("◆", mode, { ...pinStyle, bold: true });
    } else if (i === tauIdx) {
      bar += styleText("┃", mode, { ...pal.primary, bold: true });
    } else if (mode === "none") {
      bar += v <= options.tauMid ? "=" : v <= options.tauMid * 1.35 ? ":" : "-";
    } else if (v <= options.tauMid) {
      bar += styleText("━", mode, pal.success);
    } else if (v <= options.tauMid * 1.35) {
      bar += styleText("┅", mode, pal.warning);
    } else {
      bar += styleText("─", mode, pal.danger);
    }
  }

  const tauLabel =
    isCompact && !showValOnPin
      ? `τ=${options.tauMid.toFixed(4)}  (${options.distance.toFixed(4)})`
      : `τ=${options.tauMid.toFixed(4)}`;
  const tauStart = Math.max(0, Math.min(width - tauLabel.length, tauIdx));
  const tauLine = " ".repeat(tauStart) + styleText(tauLabel, mode, pal.secondary);

  if (isCompact) {
    const out = options.maxHeight === 2 ? [`  ${bar}`, `  ${tauLine}`] : [`  ${pinLine}`, `  ${bar}`, `  ${tauLine}`];
    return clampLinesWidth(out, maxWidth).join("\n");
  }

  const leftEdge = "0.00";
  const rightEdge = `${maxVal.toFixed(2)}+`;
  const midHint =
    locale === "zh-CN"
      ? `距离越小越接近基线 (${options.metricName ?? "distance"}=${options.distance.toFixed(4)})`
      : `Lower distance = closer match (${options.metricName ?? "distance"}=${options.distance.toFixed(4)})`;
  const gap = Math.max(1, width - leftEdge.length - rightEdge.length);
  const scaleLine = `${leftEdge}${" ".repeat(gap)}${rightEdge}`;

  const title = locale === "zh-CN" ? "距离阈值标尺" : "Threshold Gauge";
  const lines = [
    styleText(`▸ ${title}`, mode, { ...pal.primary, bold: true }),
    `  ${pinLine}`,
    `  ${bar}`,
    `  ${tauLine}`,
  ];
  if (maxWidth !== undefined && maxWidth < 86) {
    lines.push(`  ${styleText(scaleLine, mode, pal.muted)}`);
    lines.push(`  ${styleText(midHint, mode, pal.muted)}`);
  } else {
    lines.push(`  ${styleText(scaleLine, mode, pal.muted)}   ${styleText(midHint, mode, pal.muted)}`);
  }
  return clampLinesWidth(lines, maxWidth).join("\n");
}

// ---------------------------------------------------------------------------
// Top-K Closest Models Leaderboard
// ---------------------------------------------------------------------------

export function renderLeaderboard(options: {
  candidates: readonly CandidateMatch[];
  verdict?: VerificationReport["verdict"];
  claimedModelId?: string | null;
  metric?: "u_reg_clipped" | "energy_reg";
  attributionTentative?: boolean;
  attributionGate?: AttributionGateResult;
  locale?: Locale;
  colorMode?: ColorMode;
  theme?: TerminalTheme;
  limit?: number;
  maxWidth?: number;
  maxHeight?: number;
}): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;
  const maxHeight = options.maxHeight;
  const w = maxWidth ?? 96;
  const showTitle = maxHeight === undefined || maxHeight >= 6;

  const lowNeighborText = getLowNeighborNotice(options.candidates, locale, {
    verdict: options.verdict,
    topN: 10,
    attributionGate: options.attributionGate,
  });
  // Quantization-twin caveat: GPT-6.1 Sol / GPT-6 Astra within Top-10 → cannot always be told apart.
  // Neutral secondary text; only the leading "≈" glyph carries the warning ink.
  const twinSegments = getQuantTwinNotice(options.candidates, locale, 10);
  const maxNoteBudget =
    maxHeight !== undefined
      ? maxHeight >= 4
        ? Math.max(0, maxHeight - (showTitle ? 1 : 0) - 1)
        : 0
      : 6;
  const noteLines: string[] = [];

  if (maxNoteBudget > 0) {
    const bothActive = Boolean(lowNeighborText) && Boolean(twinSegments);
    const lowCap = bothActive ? Math.max(1, Math.floor(maxNoteBudget / 2)) : Math.min(3, maxNoteBudget);

    if (lowNeighborText) {
      const wrappedLow = wrapPlainText(lowNeighborText, Math.max(16, w - 6), lowCap);
      wrappedLow.forEach((ln, i) => {
        const lead = i === 0 ? styleText("∅", mode, { ...pal.warning, bold: true }) : " ";
        noteLines.push(`  ${lead} ${styleText(ln, mode, pal.secondary)}`);
      });
    }

    const remTwinCap = Math.min(3, maxNoteBudget - noteLines.length);
    if (twinSegments && remTwinCap > 0) {
      const plain = twinSegments.map((sg) => sg.text).join("");
      const names = twinSegments.filter((sg) => sg.strong).map((sg) => sg.text);
      const wrapped = wrapPlainText(plain, Math.max(16, w - 6), remTwinCap);
      // SGR prefix that resumes the secondary tone after an emphasized model name
      const resumeSecondary = mode === "none" ? "" : styleText("\u0000", mode, pal.secondary).split("\u0000")[0];
      wrapped.forEach((ln, i) => {
        let body = styleText(ln, mode, pal.secondary);
        for (const nm of names) {
          body = body.split(nm).join(styleText(nm, mode, { ...pal.primary, bold: true }) + resumeSecondary);
        }
        const lead = i === 0 ? styleText("≈", mode, { ...pal.warning, bold: true }) : " ";
        noteLines.push(`  ${lead} ${body}`);
      });
    }
  }
  const noteH = noteLines.length;

  const rowCap =
    maxHeight !== undefined ? Math.max(1, maxHeight - (showTitle ? 1 : 0) - noteH) : (options.limit ?? 5);
  const limit = Math.min(options.limit ?? 5, rowCap);

  // Reserve last visible slot for claimedModelId if it fell outside truncated `limit`
  const indexed = options.candidates.map((c, idx) => ({ c, rank: idx + 1 }));
  let rows = indexed.slice(0, limit);
  if (options.claimedModelId && indexed.length > limit && limit >= 2) {
    const claimedLower = options.claimedModelId.toLowerCase();
    const inTop = rows.some((r) => r.c.modelId.toLowerCase() === claimedLower);
    if (!inTop) {
      const claimedEntry = indexed.find((r) => r.c.modelId.toLowerCase() === claimedLower);
      if (claimedEntry) {
        rows = [...rows.slice(0, limit - 1), claimedEntry];
      }
    }
  }

  const swatchCount = w >= 92 ? 6 : w >= 72 ? 4 : w >= 56 ? 3 : 2;
  const swatchColW = swatchCount * 2;
  const scoreWidth = w >= 104 ? 8 : w >= 88 ? 5 : 0;
  const barW = scoreWidth > 0 ? (mode === "none" ? scoreWidth + 3 : scoreWidth + 1) : 0;
  const distMode: "eh" | "e" | "none" = w >= 116 ? "eh" : w >= 76 ? "e" : "none";
  const distW = distMode === "eh" ? 16 : distMode === "e" ? 9 : 0;

  const title = options.attributionTentative
    ? locale === "zh-CN"
      ? `候选模型 Top-${rows.length} 待复核`
      : `Top-${rows.length} Candidates (Tentative)`
    : locale === "zh-CN"
      ? `最近邻模型 Top-${rows.length}`
      : `Top-${rows.length} Closest Models`;
  const lines: string[] = [];
  if (showTitle) {
    lines.push(truncateAnsi(styleText(`▸ ${title}`, mode, { ...pal.primary, bold: true }), w));
  }

  if (rows.length === 0) {
    lines.push(
      styleText(locale === "zh-CN" ? "  (无匹配候选模型)" : "  (No matching candidates)", mode, pal.muted)
    );
    return clampLinesWidth(lines, maxWidth).join("\n");
  }

  const rowBadges = rows.map(({ c, rank: trueRank }) => {
    const bs: Array<{ text: string; style: StyleRole }> = [];
    const isClaimed =
      options.claimedModelId && c.modelId.toLowerCase() === options.claimedModelId.toLowerCase();
    if (isClaimed && w >= 54) {
      bs.push({
        text: locale === "zh-CN" ? "[声明]" : w >= 90 ? "[Claimed]" : "[Claim]",
        style: pal.border,
      });
    }
    if (trueRank === 1 && !options.attributionTentative && !lowNeighborText && w >= 54) {
      bs.push({
        text: locale === "zh-CN" ? "[最像]" : w >= 90 ? "[Closest]" : "[Top]",
        style: pal.success,
      });
    }
    if (!isClaimed && c.sameModelVariantAsClaimed && w >= 72) {
      bs.push({
        text:
          locale === "zh-CN"
            ? w >= 98
              ? "[同模型变体]"
              : "[变体]"
            : w >= 98
              ? "[Variant]"
              : "[Var]",
        style: pal.accent,
      });
    } else if (!isClaimed && c.sameFamilyAsClaimed && w >= 76) {
      bs.push({
        text: locale === "zh-CN" ? (w >= 98 ? "[同家族]" : "[同族]") : w >= 98 ? "[Family]" : "[Fam]",
        style: pal.warning,
      });
    }
    if (twinSegments && isQuantTwinModel(c.modelId) && w >= 60) {
      bs.push({
        text: locale === "zh-CN" ? (w >= 98 ? "[≈量化同源]" : "[≈同源]") : w >= 98 ? "[≈Quant twin]" : "[≈Twin]",
        style: { ...pal.warning, bold: true },
      });
    }
    return bs;
  });

  const maxBadgeW = rowBadges.reduce(
    (acc, bs) => Math.max(acc, bs.length > 0 ? visibleWidth(bs.map((b) => b.text).join(" ")) : 0),
    0
  );
  const fixedW = 2 + 3 + 1 + 1 + swatchColW + 1 + barW + 7 + distW + (maxBadgeW > 0 ? maxBadgeW + 1 : 0);
  const nameColW = Math.max(14, Math.min(36, w - fixedW));

  rows.forEach(({ c, rank: trueRank }, idx) => {
    const rank = padVisible(`#${trueRank}`, 3);
    const name = padVisible(truncateVisible(c.modelId, nameColW - 1), nameColW);
    const swatches = c.signatureSwatches.slice(0, swatchCount).map((hx) => renderSwatchBlock(hx, mode)).join("");
    const filled = Math.max(0, Math.min(scoreWidth, Math.round((c.matchScore / 100) * scoreWidth)));
    const barTone = idx === 0 ? pal.primary : pal.secondary;
    const bar =
      scoreWidth > 0
        ? mode === "none"
          ? `[${"#".repeat(filled)}${".".repeat(scoreWidth - filled)}] `
          : `${styleText("━".repeat(filled), mode, barTone)}${styleText("─".repeat(scoreWidth - filled), mode, pal.trackEmpty)} `
        : "";

    const badgeStr = rowBadges[idx]
      .map((b) => styleText(b.text, mode, b.style))
      .join(" ");
    const scoreStr = `${padVisible(String(c.matchScore), 3, "right")}/100`;
    const distPart =
      distMode === "eh"
        ? ` E=${c.metrics.energy_reg.toFixed(3)} H=${c.metrics.hybrid.toFixed(3)}`
        : distMode === "e"
          ? ` E=${c.metrics.energy_reg.toFixed(4)}`
          : "";

    lines.push(
      `  ${styleText(rank, mode, pal.muted)} ${styleText(name, mode, idx === 0 ? pal.selected : pal.primary)} ${padVisible(swatches, swatchColW)} ${bar}${scoreStr}${distPart}${badgeStr ? ` ${badgeStr}` : ""}`
    );
  });

  if (noteLines.length > 0) {
    // Breathing room above the caveat whenever the height budget allows it
    if (maxHeight === undefined || lines.length + noteLines.length + 1 <= maxHeight) lines.push("");
    lines.push(...noteLines);
  }

  return clampLinesWidth(lines, maxWidth).join("\n");
}

// ---------------------------------------------------------------------------
// Complete Report Renderers
// ---------------------------------------------------------------------------

export function verdictStyle(
  verdict: VerificationReport["verdict"] | CompareReport["verdict"],
  pal: TerminalPalette
): StyleRole {
  switch (verdict) {
    case "match":
    case "same_model":
      return pal.success;
    case "suspicious":
    case "drifted":
      return pal.warning;
    case "mismatch":
    case "different_model":
      return pal.danger;
    default:
      return pal.muted;
  }
}

/**
 * One-line description of the request model ID → claimed baseline binding, or null when trivial
 * (request ID already equals the canonical claimed ID and nothing was overridden).
 */
export function formatModelBindingLine(binding: ModelBinding | undefined, locale: Locale): string | null {
  if (!binding) return null;
  const trivial =
    binding.source === "exact" && binding.claimedModelId?.toLowerCase() === binding.requestModelId.toLowerCase();
  if (trivial) return null;
  const zh = locale === "zh-CN";
  const claimed = binding.claimedModelId ?? (zh ? "（未收录）" : "(not in library)");
  return zh
    ? `模型 ID ${binding.requestModelId} → 声称 ${claimed} · ${formatBindingLabel(binding, locale)}`
    : `Model ID ${binding.requestModelId} → claimed ${claimed} · ${formatBindingLabel(binding, locale)}`;
}

export function renderVerificationReport(
  report: VerificationReport,
  options: {
    samples?: readonly ProbeSample[];
    library?: ReferenceLibraryData;
    colorMode?: ColorMode;
    theme?: TerminalTheme;
    maxWidth?: number;
    maxHeight?: number;
    showBraille?: boolean;
    showDna?: boolean;
    showLeaderboard?: boolean;
  } = {}
): string {
  const locale = report.locale;
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const vs = verdictStyle(report.verdict, pal);
  const maxWidth = options.maxWidth;
  const wrapW = Math.max(24, (maxWidth ?? 96) - 4);
  const lines: string[] = [];

  const samples = options.samples ?? [];
  const refModelId = report.claimedModelResolved?.modelId ?? report.topCandidate?.modelId;
  const refModel =
    refModelId && options.library
      ? options.library.models.find((m) => m.id === refModelId) ?? null
      : null;
  const sampleStampColors = samples.length > 0 ? extractStampColorsFromSamples(samples) : [];
  const bannerStampColors =
    sampleStampColors.length > 0
      ? sampleStampColors
      : refModel
        ? extractStampColorsFromModel(refModel)
        : undefined;

  lines.push(
    ...renderBanner({ locale, colorMode: mode, theme, maxWidth, stampColors: bannerStampColors }).split("\n")
  );
  lines.push("");

  const verdictBadge =
    report.verdict === "match"
      ? "✓"
      : report.verdict === "suspicious"
        ? "!"
        : report.verdict === "mismatch"
          ? "✕"
          : "?";

  const headLines = wrapPlainText(
    `${verdictBadge} ${report.headline}  [${locale === "zh-CN" ? "匹配度" : "Score"}: ${report.matchScore}/100]`,
    wrapW
  );
  for (const hl of headLines) {
    lines.push(` ${styleText(hl, mode, { ...vs, bold: true })}`);
  }
  const bindingLine = formatModelBindingLine(report.modelBinding, locale);
  if (bindingLine) {
    for (const bl of wrapPlainText(bindingLine, wrapW, 2)) {
      lines.push(`   ${styleText(bl, mode, pal.muted)}`);
    }
  }
  for (const sl of wrapPlainText(report.summary, wrapW)) {
    lines.push(`   ${styleText(sl, mode, pal.secondary)}`);
  }
  if (report.recommendStage2 && !/Stage-2|深度复核|deep confirm/i.test(report.summary)) {
    const hint =
      locale === "zh-CN"
        ? "提示：Stage-1 样本量较浅 (n=3)，建议执行 Stage-2 深度复核 (+30 次调用) 确认最终归因。"
        : "Note: Stage-1 (n=3) attribution is preliminary; run Stage-2 confirmation (+30 calls) to confirm.";
    for (const hl of wrapPlainText(hint, wrapW)) {
      lines.push(`   ${styleText(hl, mode, pal.warning)}`);
    }
  }

  if (report.anomalies.length > 0) {
    lines.push("");
    lines.push(styleText(`▸ ${locale === "zh-CN" ? "行为异常告警" : "Behavioral Anomalies"}`, mode, { ...pal.warning, bold: true }));
    for (const a of report.anomalies) {
      const aStyle = a.severity === "critical" ? pal.danger : a.severity === "warning" ? pal.warning : pal.accent;
      const wrappedDetail = wrapPlainText(`${a.title}: ${a.detail}`, Math.max(20, wrapW - 2));
      wrappedDetail.forEach((wl, idx) => {
        if (idx === 0) {
          const colonIdx = wl.indexOf(":");
          if (colonIdx > 0) {
            lines.push(
              `  ${styleText(`• ${wl.slice(0, colonIdx + 1)}`, mode, { ...aStyle, bold: true })}${styleText(wl.slice(colonIdx + 1), mode, pal.secondary)}`
            );
          } else {
            lines.push(`  ${styleText(`• ${wl}`, mode, { ...aStyle, bold: true })}`);
          }
        } else {
          lines.push(`    ${styleText(wl, mode, pal.secondary)}`);
        }
      });
    }
  }

  const targetCandidate = report.claimedModelResolved ?? report.topCandidate;
  if (targetCandidate) {
    const metricKey = report.thresholdUsed.metric;
    const dist =
      metricKey === "u_reg_clipped" && targetCandidate.metrics.u_reg_clipped != null
        ? targetCandidate.metrics.u_reg_clipped
        : targetCandidate.metrics.energy_reg;
    lines.push("");
    lines.push(
      ...renderThresholdGauge({
        distance: dist,
        tauMid: report.thresholdUsed.tauMid,
        metricName: metricKey,
        locale,
        colorMode: mode,
        theme,
        maxWidth,
      }).split("\n")
    );
  }

  const queryCells = samples.length > 0 ? groupSamplesByCell(samples, 1.0) : {};
  const qKeys = Object.keys(queryCells);
  const hasImplicit = qKeys.some((k) => k.startsWith("imp_"));
  const hasStandard = qKeys.some((k) => !k.startsWith("imp_"));
  const cellMode: "standard" | "implicit" | "both" =
    hasImplicit && hasStandard ? "both" : hasImplicit ? "implicit" : "standard";
  const refCells = refModel ? modelToCellSummaries(refModel, cellMode) : undefined;

  if (options.showDna !== false && Object.keys(queryCells).length > 0) {
    lines.push("");
    lines.push(
      ...renderColorDnaStrip({
        queryCells,
        refCells,
        refLabel: refModel ? `REF:${refModel.id}` : (locale === "zh-CN" ? "REF 参考" : "REF"),
        queryLabel: `YOU:${report.claimedModelInput}`,
        locale,
        colorMode: mode,
        theme,
        maxWidth,
        tauMid: report.thresholdUsed.tauMid,
      }).split("\n")
    );
  }

  if (options.showBraille !== false && (samples.length > 0 || refCells)) {
    const sharedKeys = refCells
      ? Object.keys(queryCells).filter((k) => k in refCells)
      : Object.keys(queryCells);
    const refPts = refCells ? extractRgb100PointsFromCells(refCells, "ref", sharedKeys.length > 0 ? sharedKeys : undefined) : [];
    const qPts =
      Object.keys(queryCells).length > 0
        ? extractRgb100PointsFromCells(queryCells, "query")
        : extractRgb100PointsFromSamples(samples);
    if (refPts.length > 0 || qPts.length > 0) {
      lines.push("");
      lines.push(
        ...renderBrailleRgbProjections({
          refPoints: refPts,
          queryPoints: qPts,
          refLabel: refModel ? `${locale === "zh-CN" ? "参考" : "Ref"} (${refModel.id})` : (locale === "zh-CN" ? "参考均值" : "Ref"),
          queryLabel: locale === "zh-CN" ? `实测 (${report.claimedModelInput})` : `You (${report.claimedModelInput})`,
          locale,
          colorMode: mode,
          theme,
          maxWidth,
          maxHeight: options.maxHeight,
        }).split("\n")
      );
    }
  }

  if (options.showLeaderboard !== false && report.topCandidates.length > 0) {
    lines.push("");
    lines.push(
      ...renderLeaderboard({
        candidates: report.topCandidates,
        verdict: report.verdict,
        claimedModelId: report.claimedModelResolved?.modelId ?? report.claimedModelInput,
        metric: report.thresholdUsed.metric,
        attributionTentative: report.verdict !== "match" && report.attributionConfirmed === false,
        attributionGate: report.attributionGate,
        locale,
        colorMode: mode,
        theme,
        limit: 5,
        maxWidth,
      }).split("\n")
    );
  }

  if (targetCandidate) {
    lines.push("");
    lines.push(
      ...renderScientificMetricsBlock(
        targetCandidate.metrics,
        report.permutationPValue,
        report.queryStats,
        locale,
        mode,
        theme,
        maxWidth
      ).split("\n")
    );
  }

  return clampLinesWidth(lines, maxWidth).join("\n");
}

export function renderScientificMetricsBlock(
  metrics: CandidateMatch["metrics"],
  pValue: number | null,
  queryStats: VerificationReport["queryStats"] | null,
  locale: Locale,
  mode: ColorMode,
  theme?: TerminalTheme,
  maxWidth?: number
): string {
  const pal = getPalette(theme ?? detectTerminalThemeSync());
  const title = locale === "zh-CN" ? "RGB100 指标" : "RGB100 Metrics";
  const lines = [styleText(`▸ ${title}`, mode, { ...pal.primary, bold: true })];
  const uStr = metrics.u_reg_clipped != null ? metrics.u_reg_clipped.toFixed(4) : "n/a";
  const pStr = pValue != null ? pValue.toFixed(3) : "n/a";

  const pairs = [
    `u_reg_clipped=${uStr}`,
    `energy_reg=${metrics.energy_reg.toFixed(4)}`,
    `hybrid=${metrics.hybrid.toFixed(4)}`,
    `robust_manifold=${metrics.robust_manifold.toFixed(4)}`,
    `voxel_jsd=${metrics.voxel_jsd.toFixed(4)}`,
    `hex_jsd=${metrics.hex_jsd.toFixed(4)}`,
    `w2_raw=${metrics.w2_raw.toFixed(2)}`,
    `side_jsd=${metrics.side_jsd.toFixed(4)}`,
    `p=${pStr}`,
  ];
  const w = maxWidth ?? 96;
  const perRow = w >= 88 ? 4 : w >= 66 ? 2 : w >= 46 ? 2 : 1;
  for (let i = 0; i < pairs.length; i += perRow) {
    const chunk = pairs.slice(i, i + perRow).join("   ");
    lines.push(styleText(`  ${chunk}`, mode, pal.muted));
  }

  if (queryStats) {
    const row3 =
      locale === "zh-CN"
        ? `样本=${queryStats.validResponses}/${queryStats.totalResponses} (${(queryStats.validityRate * 100).toFixed(0)}%)   活跃单元=${queryStats.activeCells}   中位延迟=${queryStats.medianLatencyMs != null ? `${Math.round(queryStats.medianLatencyMs)}ms` : "--"}`
        : `Samples=${queryStats.validResponses}/${queryStats.totalResponses} (${(queryStats.validityRate * 100).toFixed(0)}%)   ActiveCells=${queryStats.activeCells}   MedianLatency=${queryStats.medianLatencyMs != null ? `${Math.round(queryStats.medianLatencyMs)}ms` : "--"}`;
    for (const wl of wrapPlainText(row3, Math.max(24, w - 2))) {
      lines.push(styleText(`  ${wl}`, mode, pal.muted));
    }
  }
  return clampLinesWidth(lines, maxWidth).join("\n");
}

export function renderCompareReport(
  report: CompareReport,
  options: {
    samplesA?: readonly ProbeSample[];
    samplesB?: readonly ProbeSample[];
    labelA?: string;
    labelB?: string;
    colorMode?: ColorMode;
    theme?: TerminalTheme;
    maxWidth?: number;
    maxHeight?: number;
    includeBanner?: boolean;
    maxProbes?: number;
  } = {}
): string {
  const locale = report.locale;
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const vs = verdictStyle(report.verdict, pal);
  const maxWidth = options.maxWidth;
  const wrapW = Math.max(24, (maxWidth ?? 96) - 4);
  const lines: string[] = [];
  const samplesA = options.samplesA ?? [];
  const samplesB = options.samplesB ?? [];

  if (options.includeBanner !== false) {
    const compareStamp = composeCompareStampColors(
      extractStampColorsFromSamples(samplesA),
      extractStampColorsFromSamples(samplesB)
    );
    lines.push(
      ...renderBanner({
        locale,
        colorMode: mode,
        theme,
        maxWidth,
        stampColors: compareStamp.length > 0 ? compareStamp : undefined,
      }).split("\n")
    );
    lines.push("");
  }

  for (const hl of wrapPlainText(
    `⇄ ${report.headline}  [${locale === "zh-CN" ? "相似度" : "Similarity"}: ${report.similarityScore}/100]`,
    wrapW
  )) {
    lines.push(` ${styleText(hl, mode, { ...vs, bold: true })}`);
  }
  for (const sl of wrapPlainText(report.summary, wrapW)) {
    lines.push(`   ${styleText(sl, mode, pal.secondary)}`);
  }

  const dist = report.metrics.u_reg_clipped ?? report.metrics.energy_reg;
  lines.push("");
  lines.push(
    ...renderThresholdGauge({
      distance: dist,
      tauMid: report.thresholdTauMid,
      metricName: report.metrics.u_reg_clipped != null ? "u_reg_clipped" : "energy_reg",
      locale,
      colorMode: mode,
      theme,
      maxWidth,
    }).split("\n")
  );

  const cellsA = samplesA.length > 0 ? groupSamplesByCell(samplesA, 1.0) : {};
  const cellsB = samplesB.length > 0 ? groupSamplesByCell(samplesB, 1.0) : {};

  if (Object.keys(cellsA).length > 0 || Object.keys(cellsB).length > 0) {
    lines.push("");
    lines.push(
      ...renderColorDnaStrip({
        refCells: cellsA,
        queryCells: cellsB,
        refLabel: options.labelA ?? "Endpoint A",
        queryLabel: options.labelB ?? "Endpoint B",
        locale,
        colorMode: mode,
        theme,
        maxProbes: options.maxProbes ?? 10,
        maxWidth,
        prioritizeDivergent: report.verdict === "different_model" || report.verdict === "drifted",
        tauMid: report.thresholdTauMid,
      }).split("\n")
    );

    const shared = Object.keys(cellsA).filter((k) => k in cellsB);
    const ptsA = extractRgb100PointsFromCells(cellsA, "ref", shared.length > 0 ? shared : undefined);
    const ptsB = extractRgb100PointsFromCells(cellsB, "query", shared.length > 0 ? shared : undefined);
    if (ptsA.length > 0 || ptsB.length > 0) {
      lines.push("");
      lines.push(
        ...renderBrailleRgbProjections({
          refPoints: ptsA,
          queryPoints: ptsB,
          refLabel: options.labelA ?? "Endpoint A",
          queryLabel: options.labelB ?? "Endpoint B",
          locale,
          colorMode: mode,
          theme,
          maxWidth,
          maxHeight: options.maxHeight,
        }).split("\n")
      );
    }
  }

  lines.push("");
  lines.push(
    ...renderScientificMetricsBlock(
      report.metrics,
      report.permutationPValue,
      null,
      locale,
      mode,
      theme,
      maxWidth
    ).split("\n")
  );
  return clampLinesWidth(lines, maxWidth).join("\n");
}

export function renderLibraryList(
  models: readonly ReferenceModel[],
  options: { locale?: Locale; colorMode?: ColorMode; theme?: TerminalTheme; search?: string; maxWidth?: number } = {}
): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;
  const w = maxWidth ?? 96;
  const nameCol = w >= 80 ? 38 : w >= 60 ? 28 : 20;
  const swCount = w >= 80 ? 6 : w >= 60 ? 4 : 3;
  const lines: string[] = [];
  lines.push(...renderBanner({ locale, colorMode: mode, theme, maxWidth }).split("\n"));
  lines.push("");
  const hdr =
    locale === "zh-CN"
      ? `指纹库模型列表 (共 ${models.length} 个${options.search ? `  筛选 "${options.search}"` : ""})`
      : `Reference Fingerprint Library (${models.length} models${options.search ? `  filter "${options.search}"` : ""})`;
  lines.push(styleText(`▸ ${hdr}`, mode, { ...pal.primary, bold: true }));

  for (const m of models) {
    const swatches = m.signatureSwatches.slice(0, swCount).map((hx) => renderSwatchBlock(hx, mode)).join("");
    const badge = m.isCustom ? styleText(locale === "zh-CN" ? " [自定义]" : " [custom]", mode, pal.accent) : "";
    lines.push(
      `  ${padVisible(styleText(truncateVisible(m.id, nameCol - 1), mode, { ...pal.primary, bold: true }), nameCol)} ${padVisible(styleText(truncateVisible(m.vendor, 12), mode, pal.secondary), 13)} ${padVisible(swatches, swCount * 2 + 1)} ${styleText(`${m.cellCount}c`, mode, pal.muted)}${badge}`
    );
  }
  return clampLinesWidth(lines, maxWidth).join("\n");
}

export function renderLibraryModelDetail(
  model: ReferenceModel,
  options: { locale?: Locale; colorMode?: ColorMode; theme?: TerminalTheme; maxWidth?: number; maxHeight?: number } = {}
): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;
  const lines: string[] = [];
  const modelStampColors = extractStampColorsFromModel(model);
  lines.push(
    ...renderBanner({
      locale,
      colorMode: mode,
      theme,
      maxWidth,
      stampColors: modelStampColors.length > 0 ? modelStampColors : undefined,
    }).split("\n")
  );
  lines.push("");
  lines.push(styleText(`▸ ${model.displayName} (${model.id})`, mode, { ...pal.primary, bold: true }));
  lines.push(
    styleText(
      `  ${locale === "zh-CN" ? "厂商" : "Vendor"}: ${model.vendor}   ${locale === "zh-CN" ? "家族" : "Family"}: ${model.family}   ${locale === "zh-CN" ? "分支" : "Sublineage"}: ${model.sublineage}   Cells: ${model.cellCount}`,
      mode,
      pal.muted
    )
  );
  if (model.aliases.length > 0) {
    lines.push(styleText(`  ${locale === "zh-CN" ? "别名" : "Aliases"}: ${model.aliases.join(", ")}`, mode, pal.muted));
  }

  const cells = modelToCellSummaries(model, false);
  lines.push("");
  lines.push(
    ...renderColorDnaStrip({
      refCells: cells,
      refLabel: model.id,
      locale,
      colorMode: mode,
      theme,
      maxWidth,
    }).split("\n")
  );

  const pts = extractRgb100PointsFromCells(cells, "ref");
  if (pts.length > 0) {
    lines.push("");
    lines.push(
      ...renderBrailleRgbProjections({
        refPoints: pts,
        refLabel: model.id,
        locale,
        colorMode: mode,
        theme,
        maxWidth,
        maxHeight: options.maxHeight,
      }).split("\n")
    );
  }

  return clampLinesWidth(lines, maxWidth).join("\n");
}

export function renderEndpointsList(
  data: {
    endpoints: readonly SavedEndpoint[];
    defaultEndpointId: string | null;
    storePath: string;
  },
  options: { locale?: Locale; colorMode?: ColorMode; theme?: TerminalTheme; maxWidth?: number } = {}
): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;
  const wrapW = Math.max(24, (maxWidth ?? 96) - 6);
  const lines: string[] = [];

  lines.push(...renderBanner({ locale, colorMode: mode, theme, maxWidth }).split("\n"));
  lines.push("");

  const hdr =
    locale === "zh-CN"
      ? `离线端点与密钥库 (${data.endpoints.length})`
      : `Offline Endpoints & Keys (${data.endpoints.length})`;
  lines.push(styleText(`▸ ${hdr}`, mode, { ...pal.primary, bold: true }));

  const noticeWrapped = wrapPlainText(getOfflineNoticeText(locale), wrapW);
  noticeWrapped.forEach((nl, idx) => {
    const prefix = idx === 0 ? "  ℹ " : "    ";
    lines.push(styleText(`${prefix}${nl}`, mode, pal.accent));
  });
  lines.push(
    styleText(
      `  ${locale === "zh-CN" ? "本地数据库" : "Local DB"}: ${formatDisplayStorePath(data.storePath)}`,
      mode,
      pal.muted
    )
  );
  lines.push("");

  if (data.endpoints.length === 0) {
    lines.push(
      styleText(
        locale === "zh-CN"
          ? "  (暂无已保存端点。可用 `hueprint endpoints add <名称> --url <URL> --key <KEY>` 添加)"
          : "  (No saved endpoints yet. Add one via `hueprint endpoints add <name> --url <URL> --key <KEY>`)",
        mode,
        pal.muted
      )
    );
    return clampLinesWidth(lines, maxWidth).join("\n");
  }

  for (const ep of data.endpoints) {
    const isDef = ep.id === data.defaultEndpointId;
    const star = isDef ? styleText("★ ", mode, { ...pal.warning, bold: true }) : "  ";
    const defBadge = isDef
      ? styleText(locale === "zh-CN" ? " [默认]" : " [default]", mode, pal.success)
      : "";
    lines.push(
      `  ${star}${styleText(ep.name, mode, isDef ? pal.selected : { ...pal.primary, bold: true })}${defBadge}  ${styleText(`(${ep.id})`, mode, pal.muted)}`
    );
    const safeEpUrl = redactUrlCredentials(ep.url);
    const maskedKey = ep.key ? maskApiKey(ep.key) : locale === "zh-CN" ? "(空密钥)" : "(empty key)";
    const combinedUrlKey = `URL: ${safeEpUrl}   Key: ${maskedKey}`;
    const detailRows =
      visibleWidth(combinedUrlKey) <= wrapW
        ? [combinedUrlKey]
        : [`URL: ${safeEpUrl}`, `Key: ${maskedKey}`];
    for (const row of detailRows) {
      for (const dl of wrapPlainText(row, wrapW)) {
        lines.push(`      ${styleText(dl, mode, pal.secondary)}`);
      }
    }
    const protoLabel = formatProtocolLabel(ep.protocol, locale);
    const modelPart = ep.defaultModel
      ? `   ${locale === "zh-CN" ? "默认模型" : "Default Model"}: ${ep.defaultModel}`
      : "";
    for (const dl of wrapPlainText(`${protoLabel}${modelPart}`, wrapW)) {
      lines.push(`      ${styleText(dl, mode, pal.muted)}`);
    }
  }

  return clampLinesWidth(lines, maxWidth).join("\n");
}

export function renderAboutPage(
  options: {
    locale?: Locale;
    version?: string;
    colorMode?: ColorMode;
    theme?: TerminalTheme;
    maxWidth?: number;
    dataDir?: string;
  } = {}
): string {
  const locale = options.locale ?? "zh-CN";
  const version = options.version ?? "1.0.0";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const maxWidth = options.maxWidth;
  const wrapW = Math.max(24, (maxWidth ?? 96) - 4);
  const about = getAboutInfo(locale);
  const lines: string[] = [];

  lines.push(...renderBanner({ locale, version, colorMode: mode, theme, maxWidth }).split("\n"));
  lines.push("");
  lines.push(styleText(`▸ ${about.title}`, mode, { ...pal.primary, bold: true }));
  lines.push("");

  for (const row of [about.authorLine, about.doiLine, about.licenseLine]) {
    for (const wl of wrapPlainText(row, wrapW)) {
      lines.push(`  ${styleText(wl, mode, pal.secondary)}`);
    }
  }

  lines.push("");
  lines.push(
    `  ${styleText(
      `${locale === "zh-CN" ? "当前版本" : "Version"}: v${version}`,
      mode,
      pal.muted
    )}`
  );
  if (options.dataDir) {
    lines.push(
      `  ${styleText(
        `${locale === "zh-CN" ? "本地数据目录" : "Local Data Dir"}: ${formatDisplayStorePath(options.dataDir)}`,
        mode,
        pal.muted
      )}`
    );
  }
  for (const pl of wrapPlainText(about.privacyLine, wrapW)) {
    lines.push(`  ${styleText(pl, mode, pal.muted)}`);
  }

  return clampLinesWidth(lines, maxWidth).join("\n");
}

// ---------------------------------------------------------------------------
// Rotatable 3D Braille RGB100 Cube & Pantone Swatch Book (Darkroom Proof TUI)
// ---------------------------------------------------------------------------

export function renderBraille3dCube(options: {
  refPoints?: readonly Rgb100Point[];
  queryPoints?: readonly Rgb100Point[];
  refLabel?: string;
  queryLabel?: string;
  yaw?: number;
  pitch?: number;
  autoRotate?: boolean;
  locale?: Locale;
  colorMode?: ColorMode;
  theme?: TerminalTheme;
  maxWidth?: number;
  maxHeight?: number;
}): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const cols = Math.max(40, options.maxWidth ?? 100);
  const rows = Math.max(8, options.maxHeight ?? 20);
  const yaw = options.yaw ?? -0.75;
  const pitch = options.pitch ?? 0.42;

  const hasSide = cols >= 78;
  const sideW = hasSide ? 28 : 0;
  const W = Math.max(20, cols - 4 - (hasSide ? sideW + 3 : 0));
  const H = Math.max(6, rows - 2);
  const PW = W * 2;
  const PH = H * 4;

  const dots = Array.from({ length: H }, () => new Uint8Array(W));
  const dotColor: Array<Array<[number, number, number] | null>> = Array.from({ length: H }, () =>
    Array(W).fill(null)
  );
  const glyph: Array<Array<[number, number, number] | null>> = Array.from({ length: H }, () =>
    Array(W).fill(null)
  );

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const S = Math.min(PW, PH) / 175;

  const project = (r: number, g: number, b: number): [number, number, number] => {
    const X = r - 50;
    const Y = g - 50;
    const Z = b - 50;
    const x1 = X * cy - Z * sy;
    const z1 = X * sy + Z * cy;
    const y1 = Y * cp - z1 * sp;
    const z2 = Y * sp + z1 * cp;
    const f = 300 / (300 + z2);
    return [PW / 2 + x1 * S * f, PH / 2 - y1 * S * f, z2];
  };

  const plot = (pxRaw: number, pyRaw: number, rgb: [number, number, number] | null) => {
    const px = Math.round(pxRaw);
    const py = Math.round(pyRaw);
    if (px < 0 || py < 0 || px >= PW || py >= PH) return;
    const cx = px >> 1;
    const cyy = py >> 2;
    dots[cyy][cx] |= BRAILLE_BITS[py & 3][px & 1];
    if (rgb) dotColor[cyy][cx] = rgb;
  };

  const drawLine = (a: [number, number, number], b: [number, number, number]) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let i = 0; i <= steps; i++) {
      plot(a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps, null);
    }
  };

  const V = (
    [
      [0, 0, 0],
      [100, 0, 0],
      [0, 100, 0],
      [0, 0, 100],
      [100, 100, 0],
      [100, 0, 100],
      [0, 100, 100],
      [100, 100, 100],
    ] as Array<[number, number, number]>
  ).map(([r, g, b]) => project(r, g, b));

  const E: Array<[number, number]> = [
    [0, 1],
    [0, 2],
    [0, 3],
    [1, 4],
    [1, 5],
    [2, 4],
    [2, 6],
    [3, 5],
    [3, 6],
    [4, 7],
    [5, 7],
    [6, 7],
  ];
  for (const [a, b] of E) drawLine(V[a], V[b]);

  const pts = [
    ...(options.refPoints ?? []).map((p) => ({ pt: p.rgb100, kind: "ref" as const })),
    ...(options.queryPoints ?? []).map((p) => ({ pt: p.rgb100, kind: "q" as const })),
  ]
    .map((p) => ({
      ...p,
      rgb: [
        Math.round((p.pt[0] * 255) / 100),
        Math.round((p.pt[1] * 255) / 100),
        Math.round((p.pt[2] * 255) / 100),
      ] as [number, number, number],
      xy: project(p.pt[0], p.pt[1], p.pt[2]),
    }))
    .sort((a, b) => b.xy[2] - a.xy[2]);

  for (const p of pts) {
    const [px, py] = p.xy;
    if (p.kind === "ref") {
      plot(px, py, p.rgb);
      plot(px + 1, py, p.rgb);
      plot(px, py + 1, p.rgb);
      plot(px + 1, py + 1, p.rgb);
    } else {
      const cx = Math.round(px) >> 1;
      const cyy = Math.round(py) >> 2;
      if (cx >= 0 && cyy >= 0 && cx < W && cyy < H) {
        glyph[cyy][cx] = p.rgb;
      }
    }
  }

  const axisGrid: Array<Array<string | null>> = Array.from({ length: H }, () => Array(W).fill(null));
  for (const [idx, label] of [
    [1, "R100"],
    [2, "G100"],
    [3, "B100"],
  ] as Array<[number, string]>) {
    const cx = Math.round(V[idx][0] / 2);
    const cyy = Math.round(V[idx][1] / 4);
    const dx = cx - W / 2;
    const dy = cyy - H / 2;
    const len = Math.hypot(dx, dy) || 1;
    const X = Math.round(cx + (dx / len) * 2.5);
    const Y = Math.round(cyy + (dy / len) * 1.2);
    if (X >= 0 && Y >= 0 && X < W - 4 && Y < H) {
      axisGrid[Y][X] = label;
    }
  }

  const canvasLines: string[] = [];
  for (let y = 0; y < H; y++) {
    let row = "";
    let skip = 0;
    for (let x = 0; x < W; x++) {
      if (skip > 0) {
        skip--;
        continue;
      }
      const ax = axisGrid[y][x];
      if (ax) {
        row += styleText(ax, mode, pal.muted);
        skip = ax.length - 1;
        continue;
      }
      const gl = glyph[y][x];
      if (gl) {
        if (mode === "none") {
          row += "■";
        } else {
          const lum = (0.2126 * gl[0] + 0.7152 * gl[1] + 0.0722 * gl[2]) / 255;
          const lowContrast = theme === "dark" ? lum < 0.16 : lum > 0.84;
          const adj = clampStampRgbForTheme(gl, theme);
          row += lowContrast && pal.border.fg
            ? styleText("■", mode, { fg: adj, bg: pal.border.fg })
            : styleText("■", mode, { fg: adj });
        }
      } else if (dots[y][x]) {
        const ch = String.fromCodePoint(0x2800 + dots[y][x]);
        const dc = dotColor[y][x];
        row += dc ? styleText(ch, mode, { fg: clampStampRgbForTheme(dc, theme) }) : styleText(ch, mode, pal.border);
      } else {
        row += " ";
      }
    }
    canvasLines.push(row);
  }

  const title =
    locale === "zh-CN"
      ? "▸ 3D RGB100 空间 (h/l 旋转  u/i 俯仰  a 自动旋转  c 切换 2D 平面)"
      : "▸ 3D RGB100 Cube (h/l yaw  u/i pitch  a auto-rotate  c 2D planes)";
  const out: string[] = [truncateAnsi(styleText(title, mode, { ...pal.primary, bold: true }), cols)];

  if (hasSide) {
    const side: string[] = [
      styleText(locale === "zh-CN" ? "图层" : "LAYERS", mode, pal.muted),
      `${styleText("⣿", mode, pal.secondary)}  ${styleText(truncateVisible(options.refLabel ?? (locale === "zh-CN" ? "声称参考" : "Reference"), sideW - 4), mode, pal.secondary)}`,
      `${styleText("■", mode, pal.primary)}  ${styleText(truncateVisible(options.queryLabel ?? (locale === "zh-CN" ? "实测接口" : "Measured"), sideW - 4), mode, pal.secondary)}`,
      "",
      styleText(`yaw ${yaw.toFixed(2)}  pitch ${pitch.toFixed(2)}`, mode, pal.muted),
      styleText(
        options.autoRotate
          ? locale === "zh-CN"
            ? "自动旋转 开"
            : "Auto-rotate ON"
          : locale === "zh-CN"
            ? "自动旋转 关"
            : "Auto-rotate OFF",
        mode,
        pal.muted
      ),
    ];
    for (let i = 0; i < H; i++) {
      out.push(`  ${padVisible(canvasLines[i] ?? "", W)}   ${side[i] ?? ""}`);
    }
  } else {
    for (let i = 0; i < H; i++) {
      out.push(`  ${canvasLines[i] ?? ""}`);
    }
  }

  return clampLinesWidth(out.slice(0, rows), options.maxWidth).join("\n");
}

export function renderSwatchBookGrid(options: {
  samples: readonly ProbeSample[];
  locale?: Locale;
  colorMode?: ColorMode;
  theme?: TerminalTheme;
  maxWidth?: number;
  maxHeight?: number;
}): string {
  const locale = options.locale ?? "zh-CN";
  const mode = options.colorMode ?? detectColorMode();
  const theme = options.theme ?? detectTerminalThemeSync();
  const pal = getPalette(theme);
  const cols = Math.max(40, options.maxWidth ?? 100);
  const maxRows = Math.max(5, options.maxHeight ?? 20);
  const CW = 12;
  const GAP = 2;
  const perRow = Math.max(2, Math.floor((cols - 4 + GAP) / (CW + GAP)));
  const cardRowsCap = Math.max(1, Math.floor((maxRows - 1) / 4));
  const slice = options.samples.slice(0, cardRowsCap * perRow);

  const head =
    locale === "zh-CN"
      ? `▸ 原始采样色卡 (${options.samples.length} 张  按回收顺序)`
      : `▸ Swatch Book (${options.samples.length} samples in arrival order)`;
  const out: string[] = [styleText(head, mode, { ...pal.primary, bold: true })];

  for (let i = 0; i < slice.length; i += perRow) {
    const chunk = slice.slice(i, i + perRow);
    const L0: string[] = [];
    const L1: string[] = [];
    const L2: string[] = [];
    for (const s of chunk) {
      const hex =
        s.parsed?.status === "valid" && s.parsed.rgb
          ? s.parsed.canonical_hex ?? rgbToHex(s.parsed.rgb)
          : null;
      const probe = truncateVisible(formatProbeShortLabel(`${s.task_id}|${s.lang}`, locale), CW);
      if (hex) {
        const rgb = clampStampRgbForTheme(hexToRgb(hex), theme);
        L0.push(mode === "none" ? `[${padVisible(hex, CW - 2)}]` : `${fgRgb(rgb, mode)}${"█".repeat(CW)}\x1b[0m`);
      } else {
        L0.push(styleText("╳".repeat(CW), mode, pal.muted));
      }
      L1.push(padVisible(styleText(hex ?? "INVALID", mode, { ...pal.primary, bold: true }), CW));
      L2.push(padVisible(styleText(probe, mode, pal.muted), CW));
    }
    const sep = " ".repeat(GAP);
    out.push(`  ${L0.join(sep)}`, `  ${L1.join(sep)}`, `  ${L2.join(sep)}`, "");
  }

  return clampLinesWidth(out.slice(0, maxRows), options.maxWidth).join("\n");
}
