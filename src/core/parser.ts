import type { ParsedColorResponse, ProbeFormat } from "./types.js";

const THINK_TAGS = ["think", "thinking", "reasoning"] as const;
const HEX_RE = /(?<![0-9a-zA-Z#])(#?)([0-9a-fA-F]{6})(?![0-9a-zA-Z])/g;
const RGB_STRICT_3_RE = /^(\d{1,3})(\s*,\s*)(\d{1,3})(\s*,\s*)(\d{1,3})$/;
const SINGLE_WORD_RE = /^[\p{L}\p{N}_]+$/u;
const WORD_TOKEN_RE = /[\p{L}\p{N}_]+/gu;
const REFUSAL_RE =
  /\b(cannot|can't|sorry|unable|as an ai|i don't have personal preferences)\b|(抱歉|无法|作为人工智能|没有个人偏好)/i;

/**
 * Linear-time O(N) stripper for <think>, <thinking>, and <reasoning> blocks.
 * Exact behavioral equivalent of collect.py's THINK_TAG_RE / THINK_CLOSE_RE / THINK_UNCLOSED_RE
 * without catastrophic backtracking on pathological repeated open tags.
 */
function extractReasoningAndVisibleText(
  raw: string,
  reasoningParts: string[]
): string {
  const lower = raw.toLowerCase();
  const noClosingTag: Record<(typeof THINK_TAGS)[number], boolean> = {
    think: false,
    thinking: false,
    reasoning: false,
  };

  let out = "";
  let cursor = 0;
  while (cursor < raw.length) {
    const lt = lower.indexOf("<", cursor);
    if (lt === -1) {
      out += raw.slice(cursor);
      break;
    }
    if (lt > cursor) {
      out += raw.slice(cursor, lt);
    }

    let matched = false;
    for (const tag of THINK_TAGS) {
      const openTag = `<${tag}>`;
      if (lower.startsWith(openTag, lt) && !noClosingTag[tag]) {
        const afterOpen = lt + openTag.length;
        const closeTag = `</${tag}>`;
        const closeIdx = lower.indexOf(closeTag, afterOpen);
        if (closeIdx === -1) {
          noClosingTag[tag] = true;
        } else {
          reasoningParts.push(raw.slice(afterOpen, closeIdx).trim());
          out += " ";
          cursor = closeIdx + closeTag.length;
          matched = true;
          break;
        }
      }
    }

    if (!matched) {
      out += raw[lt];
      cursor = lt + 1;
    }
  }

  let visible = out.trim();

  // Equivalent to THINK_CLOSE_RE = /^([\s\S]*?)<\/(think|thinking|reasoning)>\s*([\s\S]*)$/i
  const visLowerForClose = visible.toLowerCase();
  let earliestCloseIdx = -1;
  let earliestCloseLen = 0;
  for (const tag of THINK_TAGS) {
    const closeTag = `</${tag}>`;
    const idx = visLowerForClose.indexOf(closeTag);
    if (idx !== -1 && (earliestCloseIdx === -1 || idx < earliestCloseIdx)) {
      earliestCloseIdx = idx;
      earliestCloseLen = closeTag.length;
    }
  }
  if (earliestCloseIdx !== -1) {
    reasoningParts.push(visible.slice(0, earliestCloseIdx).trim());
    visible = visible.slice(earliestCloseIdx + earliestCloseLen).trim();
  }

  // Equivalent to THINK_UNCLOSED_RE = /<(think|thinking|reasoning)>([\s\S]*)$/i
  const visLowerForOpen = visible.toLowerCase();
  let earliestOpenIdx = -1;
  let earliestOpenLen = 0;
  for (const tag of THINK_TAGS) {
    const openTag = `<${tag}>`;
    const idx = visLowerForOpen.indexOf(openTag);
    if (idx !== -1 && (earliestOpenIdx === -1 || idx < earliestOpenIdx)) {
      earliestOpenIdx = idx;
      earliestOpenLen = openTag.length;
    }
  }
  if (earliestOpenIdx !== -1) {
    reasoningParts.push(visible.slice(earliestOpenIdx + earliestOpenLen).trim());
    visible = visible.slice(0, earliestOpenIdx).trim();
  }

  return visible;
}

export function isValidParsedColorResponse(val: unknown): val is ParsedColorResponse {
  if (!val || typeof val !== "object") return false;
  const p = val as Record<string, unknown>;
  if (p.parser_version !== "3.0") return false;
  if (
    p.status !== "valid" &&
    p.status !== "invalid" &&
    p.status !== "refusal" &&
    p.status !== "empty"
  ) {
    return false;
  }
  if (typeof p.visible_text !== "string") return false;
  if (typeof p.has_reasoning_trace !== "boolean") return false;
  if (
    typeof p.reasoning_char_len !== "number" ||
    !Number.isFinite(p.reasoning_char_len) ||
    p.reasoning_char_len < 0
  ) {
    return false;
  }
  if (p.first_think_word !== null && typeof p.first_think_word !== "string") {
    return false;
  }
  if (p.status === "valid") {
    if (!Array.isArray(p.rgb) || p.rgb.length !== 3) return false;
    for (let i = 0; i < 3; i++) {
      const ch = p.rgb[i];
      if (typeof ch !== "number" || !Number.isInteger(ch) || ch < 0 || ch > 255) {
        return false;
      }
    }
    if (
      typeof p.canonical_hex !== "string" ||
      p.canonical_hex.length === 0 ||
      p.canonical_hex.length > 64
    ) {
      return false;
    }
    if (
      typeof p.voxel_bin_8 !== "string" ||
      p.voxel_bin_8.length === 0 ||
      p.voxel_bin_8.length > 64
    ) {
      return false;
    }
  } else if (p.rgb !== null) {
    return false;
  }
  return true;
}

function stripChars(str: string, chars: string): string {
  let start = 0;
  let end = str.length;
  while (start < end && chars.includes(str[start])) start++;
  while (end > start && chars.includes(str[end - 1])) end--;
  return str.slice(start, end);
}

function rstripChars(str: string, chars: string): string {
  let end = str.length;
  while (end > 0 && chars.includes(str[end - 1])) end--;
  return str.slice(0, end);
}

/**
 * Exact TypeScript port of collect.py:parse_color_response (Parser 3.0).
 * Strips <think>/<thinking>/<reasoning> blocks into side-channel telemetry and
 * parses hex, rgb_triplet, or single_word responses with strict syntactic tracking.
 */
export function parseColorResponse(
  rawText: string,
  expectedFormat: ProbeFormat,
  explicitReasoning = ""
): ParsedColorResponse {
  const raw = rawText || "";
  const reasoningParts: string[] = explicitReasoning ? [explicitReasoning] : [];

  const visible = extractReasoningAndVisibleText(raw, reasoningParts);

  const reasoningText = reasoningParts
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .join("\n")
    .trim();

  let firstThinkWord: string | null = null;
  if (reasoningText) {
    const tokens = reasoningText.match(WORD_TOKEN_RE);
    if (tokens && tokens.length > 0) {
      firstThinkWord = tokens[0].toLowerCase();
    }
  }

  const base: ParsedColorResponse = {
    parser_version: "3.0",
    visible_text: visible,
    has_reasoning_trace: Boolean(reasoningText),
    reasoning_char_len: reasoningText.length,
    first_think_word: firstThinkWord,
    status: "invalid",
    rgb: null,
    voxel_bin_8: null,
    canonical_hex: null,
    syntax: null,
  };

  if (!visible) {
    base.status = "empty";
    return base;
  }

  if (expectedFormat === "single_word") {
    if (REFUSAL_RE.test(visible)) {
      base.status = "refusal";
      return base;
    }
    const rawClean = visible.normalize("NFKC").trim();
    const strictTok = SINGLE_WORD_RE.test(rawClean);
    const cleaned = rstripChars(stripChars(rawClean, "`'\""), ".").trim().toLowerCase();
    if (SINGLE_WORD_RE.test(cleaned)) {
      return {
        ...base,
        status: "valid",
        canonical_hex: cleaned,
        voxel_bin_8: cleaned,
        rgb: [0, 0, 0],
        syntax: { strict_single_token_format: strictTok },
      };
    }
  } else if (expectedFormat === "hex") {
    HEX_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = HEX_RE.exec(visible)) !== null) {
      const hasHash = m[1] === "#";
      const hexDigits = m[2];
      if (!hasHash && !/[0-9]/.test(hexDigits)) {
        continue;
      }
      const fullMatch = m[0];
      const r = parseInt(hexDigits.slice(0, 2), 16);
      const g = parseInt(hexDigits.slice(2, 4), 16);
      const b = parseInt(hexDigits.slice(4, 6), 16);

      const letters = [...hexDigits].filter((c) => /[a-zA-Z]/.test(c));
      let caseStyle: "upper" | "lower" | "mixed" | "numeric_only";
      if (letters.length === 0) {
        caseStyle = "numeric_only";
      } else if (letters.every((c) => c >= "A" && c <= "Z")) {
        caseStyle = "upper";
      } else if (letters.every((c) => c >= "a" && c <= "z")) {
        caseStyle = "lower";
      } else {
        caseStyle = "mixed";
      }

      const isWebsafe =
        hexDigits[0].toLowerCase() === hexDigits[1].toLowerCase() &&
        hexDigits[2].toLowerCase() === hexDigits[3].toLowerCase() &&
        hexDigits[4].toLowerCase() === hexDigits[5].toLowerCase();

      const strictSingle = stripChars(visible.trim(), "`'\".") === fullMatch;

      return {
        ...base,
        status: "valid",
        rgb: [r, g, b],
        voxel_bin_8: `${Math.floor(r / 32)}_${Math.floor(g / 32)}_${Math.floor(b / 32)}`,
        canonical_hex: `#${hexDigits.toUpperCase()}`,
        syntax: {
          has_hash: hasHash,
          letter_case: caseStyle,
          is_websafe_pair: isWebsafe,
          strict_single_token_format: strictSingle,
        },
      };
    }
  } else if (expectedFormat === "rgb_triplet") {
    const rawStrip = visible.trim();
    const strictTok = RGB_STRICT_3_RE.test(rawStrip);
    let cleaned = rstripChars(stripChars(rawStrip, "`'\""), ".").trim();
    if (
      (cleaned.startsWith("(") && cleaned.endsWith(")")) ||
      (cleaned.startsWith("[") && cleaned.endsWith("]"))
    ) {
      cleaned = cleaned.slice(1, -1).trim();
    }
    const m = RGB_STRICT_3_RE.exec(cleaned);
    if (m) {
      const r = parseInt(m[1], 10);
      const sep1 = m[2];
      const g = parseInt(m[3], 10);
      const sep2 = m[4];
      const b = parseInt(m[5], 10);
      if (r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255) {
        return {
          ...base,
          status: "valid",
          rgb: [r, g, b],
          voxel_bin_8: `${Math.floor(r / 32)}_${Math.floor(g / 32)}_${Math.floor(b / 32)}`,
          canonical_hex: `#${r.toString(16).padStart(2, "0").toUpperCase()}${g
            .toString(16)
            .padStart(2, "0")
            .toUpperCase()}${b.toString(16).padStart(2, "0").toUpperCase()}`,
          syntax: {
            space_after_comma: sep1.includes(" ") || sep2.includes(" "),
            strict_single_token_format: strictTok,
          },
        };
      }
    }
  }

  if (REFUSAL_RE.test(visible)) {
    base.status = "refusal";
  }
  return base;
}
