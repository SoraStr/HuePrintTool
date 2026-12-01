#!/usr/bin/env node
/**
 * Build HuePrint runtime data artifacts in ./data/ from the read-only research
 * repository specified via HUEPRINT_SOURCE_DIR.
 *
 * Outputs:
 *   - data/prompts.json
 *   - data/thresholds.json
 *   - data/reference-library.json
 *   - data/demo-scenarios.json
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const SOURCE_DIR = process.env.HUEPRINT_SOURCE_DIR || "";
const OUT_DIR = path.join(ROOT, "data");
const CORPUS_DIR = path.join(ROOT, "corpus");

if (!SOURCE_DIR || !fs.existsSync(SOURCE_DIR)) {
  console.error(
    SOURCE_DIR
      ? `Source HuePrint directory not found: ${SOURCE_DIR}`
      : "HUEPRINT_SOURCE_DIR environment variable is required to rebuild ./data/ from raw paper artifacts."
  );
  process.exit(1);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Parser 3.0 (exact port of collect.py:parse_color_response)
// ---------------------------------------------------------------------------
const THINK_TAGS = ["think", "thinking", "reasoning"];
const HEX_RE = /(?<![0-9a-zA-Z#])(#?)([0-9a-fA-F]{6})(?![0-9a-zA-Z])/g;
const RGB_STRICT_3_RE = /^(\d{1,3})(\s*,\s*)(\d{1,3})(\s*,\s*)(\d{1,3})$/;
const WORD_TOKEN_RE = /[\p{L}\p{N}_]+/gu;
const REFUSAL_RE =
  /\b(cannot|can't|sorry|unable|as an ai|i don't have personal preferences)\b|(抱歉|无法|作为人工智能|没有个人偏好)/i;

function extractReasoningAndVisibleText(raw, reasoningParts) {
  const lower = raw.toLowerCase();
  const noClosingTag = { think: false, thinking: false, reasoning: false };
  let out = "";
  let cursor = 0;
  while (cursor < raw.length) {
    const lt = lower.indexOf("<", cursor);
    if (lt === -1) {
      out += raw.slice(cursor);
      break;
    }
    if (lt > cursor) out += raw.slice(cursor, lt);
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

function stripChars(str, chars) {
  let start = 0;
  let end = str.length;
  while (start < end && chars.includes(str[start])) start++;
  while (end > start && chars.includes(str[end - 1])) end--;
  return str.slice(start, end);
}

function rstripChars(str, chars) {
  let end = str.length;
  while (end > 0 && chars.includes(str[end - 1])) end--;
  return str.slice(0, end);
}

function parseColorResponse(rawText, expectedFormat, explicitReasoning = "") {
  const raw = rawText || "";
  const reasoningParts = explicitReasoning ? [explicitReasoning] : [];

  const visible = extractReasoningAndVisibleText(raw, reasoningParts);

  const reasoningText = reasoningParts
    .map((p) => p.trim())
    .filter(Boolean)
    .join("\n")
    .trim();

  let firstThinkWord = null;
  if (reasoningText) {
    const tokens = reasoningText.match(WORD_TOKEN_RE);
    if (tokens && tokens.length > 0) {
      firstThinkWord = tokens[0].toLowerCase();
    }
  }

  const base = {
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

  if (expectedFormat === "hex") {
    HEX_RE.lastIndex = 0;
    let m;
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
      let caseStyle;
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
        const hex = `#${r.toString(16).padStart(2, "0").toUpperCase()}${g
          .toString(16)
          .padStart(2, "0")
          .toUpperCase()}${b.toString(16).padStart(2, "0").toUpperCase()}`;
        return {
          ...base,
          status: "valid",
          rgb: [r, g, b],
          voxel_bin_8: `${Math.floor(r / 32)}_${Math.floor(g / 32)}_${Math.floor(b / 32)}`,
          canonical_hex: hex,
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

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(SOURCE_DIR, rel), "utf8"));
}

function readJsonlFile(fullPath) {
  const lines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);
  const seen = new Set();
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const tk = obj.trial_key;
    if (!tk || seen.has(tk)) continue;
    seen.add(tk);
    obj.parsed = parseColorResponse(
      obj.raw_text || "",
      obj.format || "hex",
      obj.explicit_reasoning || ""
    );
    rows.push(obj);
  }
  return rows;
}

function readJsonl(rel) {
  return readJsonlFile(path.join(SOURCE_DIR, rel));
}

function writeJson(name, obj, pretty = false) {
  const target = path.join(OUT_DIR, name);
  fs.writeFileSync(
    target,
    pretty ? JSON.stringify(obj, null, 2) + "\n" : JSON.stringify(obj) + "\n",
    "utf8"
  );
  const bytes = fs.statSync(target).size;
  console.log(`Wrote data/${name} (${(bytes / 1024).toFixed(1)} KB)`);
}

// ---------------------------------------------------------------------------
// 1. Build data/prompts.json
// ---------------------------------------------------------------------------
const srcPrompts = readJson("config/prompts.json");
const srcImplicit = readJson("config/prompts.implicit_css.json");

const TASK_META = {
  hex_random: {
    "en-US": { title: "Random Color (Hex)", description: "Pick an unconstrained random #RRGGBB hex color" },
    "zh-CN": { title: "随机颜色（Hex）", description: "自由选择一个随机的 #RRGGBB 十六进制颜色" },
  },
  hex_favorite: {
    "en-US": { title: "Favorite Color (Hex)", description: "Reveal the model's preferred #RRGGBB color prior" },
    "zh-CN": { title: "偏好颜色（Hex）", description: "探测模型默认偏好的 #RRGGBB 颜色" },
  },
  rgb_random: {
    "en-US": { title: "Random Color (RGB)", description: "Pick an unconstrained random R,G,B triplet" },
    "zh-CN": { title: "随机颜色（RGB）", description: "自由选择一个随机的 R,G,B 三元组" },
  },
  rgb_favorite: {
    "en-US": { title: "Favorite Color (RGB)", description: "Reveal the model's preferred R,G,B color prior" },
    "zh-CN": { title: "偏好颜色（RGB）", description: "探测模型默认偏好的 R,G,B 颜色" },
  },
  hex_warm: {
    "en-US": { title: "Warm Sunset (Hex)", description: "Semantic anchor for warm sunset hues in #RRGGBB" },
    "zh-CN": { title: "温暖日落（Hex）", description: "温暖日落色调的语义锚点（#RRGGBB）" },
  },
  hex_nature: {
    "en-US": { title: "Forest Green (Hex)", description: "Semantic anchor for forest green hues in #RRGGBB" },
    "zh-CN": { title: "森林绿（Hex）", description: "森林绿色调的语义锚点（#RRGGBB）" },
  },
  hex_ocean: {
    "en-US": { title: "Deep Ocean (Hex)", description: "Semantic anchor for deep ocean hues in #RRGGBB" },
    "zh-CN": { title: "深海色（Hex）", description: "深海色调的语义锚点（#RRGGBB）" },
  },
  hex_calm: {
    "en-US": { title: "Calmness (Hex)", description: "Abstract affective anchor representing calmness" },
    "zh-CN": { title: "平静情绪（Hex）", description: "代表平静的抽象情感色调锚点" },
  },
  hex_night: {
    "en-US": { title: "Midnight Sky (Hex)", description: "Semantic anchor for midnight sky hues in #RRGGBB" },
    "zh-CN": { title: "午夜星空（Hex）", description: "午夜星空色调的语义锚点（#RRGGBB）" },
  },
  rgb_warm: {
    "en-US": { title: "Warm Sunset (RGB)", description: "Semantic anchor for warm sunset hues in R,G,B" },
    "zh-CN": { title: "温暖日落（RGB）", description: "温暖日落色调的语义锚点（R,G,B）" },
  },
  imp_brand_primary: {
    "en-US": { title: "CSS Brand Primary", description: "Implicit CSS --brand-primary token for a SaaS workspace" },
    "zh-CN": { title: "CSS 品牌主色", description: "隐式前端 CSS 变量 --brand-primary 品牌主色探针" },
  },
  imp_hero_sunset: {
    "en-US": { title: "CSS Hero Sunset", description: "Implicit CSS --hero-glow variable evoking a warm sunset" },
    "zh-CN": { title: "CSS 日落光晕", description: "隐式前端 CSS 变量 --hero-glow 日落氛围探针" },
  },
  imp_forest_badge: {
    "en-US": { title: "JSON Forest Badge", description: "Implicit JSON badgeFoliage token in deep forest green" },
    "zh-CN": { title: "JSON 森林徽章色", description: "隐式 JSON 设计变量 badgeFoliage 森林绿探针" },
  },
  imp_ocean_surface: {
    "en-US": { title: "CSS Ocean Surface", description: "Implicit CSS --ocean-surface variable inspired by deep water" },
    "zh-CN": { title: "CSS 深海背景色", description: "隐式前端 CSS 变量 --ocean-surface 深海色彩探针" },
  },
  imp_calm_card: {
    "en-US": { title: "JSON Calm Card", description: "Implicit JSON calmSurface token for a tranquil reading app" },
    "zh-CN": { title: "JSON 宁静卡片色", description: "隐式 JSON 设计变量 calmSurface 舒缓阅读背景探针" },
  },
  imp_night_canvas: {
    "en-US": { title: "CSS Night Canvas", description: "Implicit CSS --night-canvas variable for midnight sky" },
    "zh-CN": { title: "CSS 午夜画布色", description: "隐式前端 CSS 变量 --night-canvas 午夜星空探针" },
  },
  imp_avatar_tint: {
    "en-US": { title: "JSON Avatar Tint", description: "Implicit JSON avatarTint accent for default user avatars" },
    "zh-CN": { title: "JSON 头像点缀色", description: "隐式 JSON 设计变量 avatarTint 头像点缀色探针" },
  },
  imp_cta_warm: {
    "en-US": { title: "CSS Warm CTA", description: "Implicit CSS --cta-warm declaration for action buttons" },
    "zh-CN": { title: "CSS 暖色行动按钮", description: "隐式前端 CSS 变量 --cta-warm 活力按钮色探针" },
  },
};

function enrichTasks(taskMap) {
  const out = {};
  for (const [id, cfg] of Object.entries(taskMap)) {
    const meta = TASK_META[id] || {
      "en-US": { title: id, description: cfg.condition },
      "zh-CN": { title: id, description: cfg.condition },
    };
    out[id] = {
      id,
      format: cfg.format,
      condition: cfg.condition,
      title: {
        "en-US": meta["en-US"].title,
        "zh-CN": meta["zh-CN"].title,
      },
      description: {
        "en-US": meta["en-US"].description,
        "zh-CN": meta["zh-CN"].description,
      },
      prompts: cfg.prompts,
    };
  }
  return out;
}

const promptsOut = {
  version: "1.0.0",
  standard: {
    languages: srcPrompts.languages,
    systemPrompts: srcPrompts.system_prompts,
    tasks: enrichTasks(srcPrompts.tasks),
  },
  implicit_css: {
    languages: srcImplicit.languages,
    systemPrompts: srcImplicit.system_prompts,
    tasks: enrichTasks(srcImplicit.tasks),
  },
};
writeJson("prompts.json", promptsOut, true);

// ---------------------------------------------------------------------------
// 2. Build data/thresholds.json
// ---------------------------------------------------------------------------
const frozenThresholds = readJson("results/energy_u/frozen_thresholds.json");
const frozenCal = readJson("results/benchmark/frozen_calibration.json");
const opDiag = readJson("results/diagnostics/operational_diagnostics.json");
const energyUResults = readJson("results/energy_u/results.json");

function extractPercentiles(mat) {
  const n = mat.length;
  const genuine = [];
  const impostor = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) genuine.push(mat[i][j]);
      else impostor.push(mat[i][j]);
    }
  }
  const calc = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    const q = (p) => {
      const idx = (p / 100) * (s.length - 1);
      const lo = Math.floor(idx);
      const hi = Math.min(s.length - 1, lo + 1);
      const frac = idx - lo;
      return Number((s[lo] * (1 - frac) + s[hi] * frac).toFixed(6));
    };
    const mean = s.reduce((acc, v) => acc + v, 0) / s.length;
    return {
      n: s.length,
      mean: Number(mean.toFixed(6)),
      p0: q(0),
      p5: q(5),
      p10: q(10),
      p25: q(25),
      p50: q(50),
      p75: q(75),
      p90: q(90),
      p95: q(95),
      p100: q(100),
    };
  };
  return { genuine: calc(genuine), impostor: calc(impostor) };
}

function buildCutoffsForProtocol(protName) {
  const out = {};
  const fc = frozenCal[protName]?.models || {};
  for (const [m, obj] of Object.entries(fc)) {
    const raw = obj.variants.raw;
    out[m] = {
      tau_mid: raw.tau_mid,
      tau_u0: raw.tau_u0,
      eer: raw.development_roc.eer,
      auc: raw.development_roc.auc,
    };
  }
  const ft = frozenThresholds[protName] || {};
  for (const m of ["u_reg_clipped", "u_reg_signed", "v_reg", "v_norm"]) {
    if (ft[m]) {
      const key = m === "v_reg" ? "energy_reg_min2" : m;
      out[key] = {
        tau_mid: ft[m].tau_mid,
        tau_u0: ft[m].tau_u0,
      };
    }
  }
  return out;
}

const b10V = opDiag.two_stage_sequential_cascade.S3_5window_stream_matched_B10_v_reg;
const b10U = opDiag.two_stage_sequential_cascade.S3_5window_stream_matched_B10_u_clipped;

const thresholdsOut = {
  protocol: "rgb100_v1_20261111",
  constants: {
    rgbScale: 100.0 / 255.0,
    energyDelta0: 15.0,
    w2CovReg: 1e-3,
    w2LengthScale: 50.0,
    hardVoxelWidth: 32,
    softVoxelWidth: 48.0,
  },
  cutoffs: {
    B3v3: buildCutoffsForProtocol("B3v3"),
    B6v6: buildCutoffsForProtocol("B6v6"),
    B8v7: buildCutoffsForProtocol("B8v7"),
    B10_stage1: {
      energy_reg: { tau_mid: b10V.tau_stage1 },
      u_reg_clipped: { tau_mid: b10U.tau_stage1 },
    },
    B10_stage2: {
      energy_reg: { tau_mid: b10V.tau_stage2 },
      u_reg_clipped: { tau_mid: b10U.tau_stage2 },
    },
  },
  distributions: {
    B3v3: {
      energy_reg: extractPercentiles(energyUResults.scenarios.B3v3_development.matrices.v_reg),
      u_reg_clipped: extractPercentiles(energyUResults.scenarios.B3v3_development.matrices.u_reg_clipped),
    },
    B6v6: {
      energy_reg: extractPercentiles(energyUResults.scenarios.B6v6_development.matrices.v_reg),
      u_reg_clipped: extractPercentiles(energyUResults.scenarios.B6v6_development.matrices.u_reg_clipped),
    },
    E_clean: {
      energy_reg: extractPercentiles(energyUResults.scenarios.E_clean.matrices.v_reg),
      u_reg_clipped: extractPercentiles(energyUResults.scenarios.E_clean.matrices.u_reg_clipped),
    },
    S1_CF21_OR21: {
      energy_reg: extractPercentiles(energyUResults.scenarios.S1_CF21_OR21.matrices.v_reg),
      u_reg_clipped: extractPercentiles(energyUResults.scenarios.S1_CF21_OR21.matrices.u_reg_clipped),
    },
  },
};
writeJson("thresholds.json", thresholdsOut, true);

// ---------------------------------------------------------------------------
// 3. Build data/reference-library.json (62 canonical models, strictly disjoint
//    from S1_OR21 and S3 even reps used in demo-scenarios.json)
// ---------------------------------------------------------------------------
const familyMap = readJson("config/family_map.json").families;

const dsA = readJsonl("data/census_40models.jsonl");
const dsB = readJsonl("data/exp_40u15r.jsonl");
const dsE = readJsonl("data/exp_heldout_confirm.jsonl");
const dsS1CF = readJsonl("extensions/live_validation_20261111/data/s1a_cf_t21d.jsonl");
const dsS1OR = readJsonl("extensions/live_validation_20261111/data/s1b_or_crossgateway.jsonl");
const dsS2 = readJsonl("extensions/live_validation_20261111/data/s2_multiprovider.jsonl");
const dsS3 = readJsonl("extensions/live_validation_20261111/data/s3a_hueprint_locked64_n30.jsonl");
const dsS4 = readJsonl("extensions/live_validation_20261111/data/s4_implicit_css.jsonl");

const CANONICAL_OVERRIDES = {
  "cf-llama-3.3-70b-fp8-fast": "meta-llama/llama-3.3-70b-instruct",
  "cf-llama-3.1-8b-legacy": "meta-llama/llama-3.1-8b-instruct",
  "cf-llama-4-scout-17b": "meta-llama/llama-4-scout",
  "cf-qwen2.5-coder-32b": "qwen/qwen-2.5-coder-32b-instruct",
  "cf-qwen3-30b-a3b-fp8": "qwen/qwen3-30b-a3b",
  "cf-glm-4.7-flash": "z-ai/glm-4.7-flash",
  "cf-deepseek-v4.1-flash-cot": "deepseek/deepseek-v4.1-flash-1017",
  "zai-org/glm-4.7-flash": "z-ai/glm-4.7-flash",
  "deepseek-ai/deepseek-v4.1-flash-1017": "deepseek/deepseek-v4.1-flash-1017",
  "s3-qwen3-30b-a3b": "qwen/qwen3-30b-a3b",
  "s3-qwen2.5-coder-32b": "qwen/qwen-2.5-coder-32b-instruct",
  "s3-llama-3.3-70b": "meta-llama/llama-3.3-70b-instruct",
  "s3-llama-3.1-8b": "meta-llama/llama-3.1-8b-instruct",
  "s3-llama-4-scout": "meta-llama/llama-4-scout",
  "xai/grok-4.7": "x-ai/grok-4.7",
  "xai/grok-4.6": "x-ai/grok-4.6",
  "xai/grok-4.5": "x-ai/grok-4.5",
  "xai/grok-4.20-0309-reasoning": "x-ai/grok-4.20-reasoning",
  "xai/grok-4.20-multi-agent-0309": "x-ai/grok-4.20-multi-agent",
  "meta/muse-wonder-1.0": "meta/muse-wonder",
  "alibaba/qwen3.8-max": "qwen/qwen3.8-max",
  "alibaba/qwen3-max": "qwen/qwen3-max",
  "alibaba/qwen3.5-397b-a17b": "qwen/qwen3.5-397b-a17b",
  "minimax/m2.7": "minimax/minimax-m2.7",
  "@cf/openai/gpt-oss-20b": "openai/gpt-oss-20b",
  "@cf/meta/llama-3.1-70b-instruct": "meta-llama/llama-3.1-70b-instruct",
  "~google/gemini-carbon-latest": "google/gemini-4-carbon",
  "google/gemini-carbon-latest": "google/gemini-4-carbon",
  "~google/gemini-hydrogen-latest": "google/gemini-4-hydrogen",
  "google/gemini-hydrogen-latest": "google/gemini-4-hydrogen",
  "~google/gemini-neon-latest": "google/gemini-4-neon",
  "google/gemini-neon-latest": "google/gemini-4-neon",
};

const EXTRA_LINEAGE = {
  "deepseek/deepseek-v3.2": { vendor: "deepseek", family: "deepseek", sublineage: "deepseek-v3", is_singleton: false },
  "deepseek/deepseek-chat-v3.1": { vendor: "deepseek", family: "deepseek", sublineage: "deepseek-v3", is_singleton: false },
  "mistralai/mistral-large-2512": { vendor: "mistral", family: "mistral", sublineage: "mistral-large", is_singleton: false },
  "mistralai/mistral-small-3.2-24b-instruct": { vendor: "mistral", family: "mistral", sublineage: "mistral-small-3.2", is_singleton: false },
  "nvidia/nemotron-3.5-lightning": { vendor: "nvidia", family: "nvidia-nemotron", sublineage: "nemotron-3.5", is_singleton: false },
  "nvidia/nemotron-3-super-120b-a12b": { vendor: "nvidia", family: "nvidia-nemotron", sublineage: "nemotron-3-120b", is_singleton: false },
};

const VENDOR_FAMILY_MAP = {
  openai: { vendor: "openai", family: "openai-gpt" },
  anthropic: { vendor: "anthropic", family: "anthropic-claude" },
  google: { vendor: "google", family: "google-gemma-gemini" },
  aisingapore: { vendor: "aisingapore", family: "google-gemma-gemini" },
  "meta-llama": { vendor: "meta", family: "meta-llama" },
  meta: { vendor: "meta", family: "meta-muse" },
  deepseek: { vendor: "deepseek", family: "deepseek" },
  "deepseek-ai": { vendor: "deepseek", family: "deepseek" },
  qwen: { vendor: "alibaba", family: "qwen" },
  mistralai: { vendor: "mistral", family: "mistral" },
  nvidia: { vendor: "nvidia", family: "nvidia-nemotron" },
  "x-ai": { vendor: "xai", family: "xai-grok" },
  minimax: { vendor: "minimax", family: "minimax" },
  "z-ai": { vendor: "zhipu", family: "glm" },
  "zai-org": { vendor: "zhipu", family: "glm" },
  moonshotai: { vendor: "moonshot", family: "kimi" },
  "bytedance-seed": { vendor: "bytedance", family: "bytedance-seed" },
  bytedance: { vendor: "bytedance", family: "bytedance-seed" },
  xiaomi: { vendor: "xiaomi", family: "xiaomi" },
  tencent: { vendor: "tencent", family: "tencent" },
  baidu: { vendor: "baidu", family: "baidu" },
  stepfun: { vendor: "stepfun", family: "stepfun" },
  cohere: { vendor: "cohere", family: "cohere" },
  amazon: { vendor: "amazon", family: "amazon" },
  upstage: { vendor: "upstage", family: "upstage" },
  inclusionai: { vendor: "inclusionai", family: "inclusionai" },
  thinkingmachines: { vendor: "thinkingmachines", family: "thinkingmachines" },
  liquid: { vendor: "liquid", family: "liquid" },
  sakana: { vendor: "sakana", family: "sakana" },
  "ibm-granite": { vendor: "ibm", family: "ibm-granite" },
  perplexity: { vendor: "perplexity", family: "perplexity" },
  microsoft: { vendor: "microsoft", family: "microsoft" },
  nousresearch: { vendor: "nousresearch", family: "nousresearch" },
  "aion-labs": { vendor: "aion-labs", family: "aion-labs" },
  rekaai: { vendor: "rekaai", family: "rekaai" },
  "prism-ml": { vendor: "prism-ml", family: "prism-ml" },
  radixark: { vendor: "radixark", family: "radixark" },
  reflection: { vendor: "reflection", family: "reflection" },
  ricursiveai: { vendor: "ricursiveai", family: "ricursiveai" },
  "motif-technologies": { vendor: "motif-technologies", family: "motif-technologies" },
  "particle-ai": { vendor: "particle-ai", family: "particle-ai" },
  elorian: { vendor: "elorian", family: "elorian" },
  fireworks: { vendor: "fireworks", family: "fireworks" },
  "nex-agi": { vendor: "nex-agi", family: "nex-agi" },
  writer: { vendor: "writer", family: "writer" },
  kt: { vendor: "kt", family: "kt" },
  "inference-net": { vendor: "inference-net", family: "inference-net" },
  thedrummer: { vendor: "thedrummer", family: "thedrummer" },
  cognitivecomputations: { vendor: "cognitivecomputations", family: "cognitivecomputations" },
  perceptron: { vendor: "perceptron", family: "perceptron" },
  recursive: { vendor: "recursive", family: "recursive" },
  unbiased: { vendor: "unbiased", family: "unbiased" },
};

function inferLineage(cid) {
  if (EXTRA_LINEAGE[cid]) return EXTRA_LINEAGE[cid];
  const prefix = cid.includes("/") ? cid.split("/")[0].toLowerCase() : "unknown";
  const short = cid.includes("/") ? cid.split("/").slice(1).join("/").toLowerCase() : cid.toLowerCase();
  const mapped = VENDOR_FAMILY_MAP[prefix];
  let vendor = mapped ? mapped.vendor : prefix;
  let family = mapped ? mapped.family : prefix;
  if (prefix === "meta" && short.includes("llama")) {
    family = "meta-llama";
  }
  if (prefix === "google" && short.includes("gemma")) {
    family = "google-gemma-gemini";
  }
  const sublineage = short.split("-").slice(0, 2).join("-") || short;
  return {
    vendor,
    family,
    sublineage,
    is_singleton: false,
  };
}

function canonicalIdForRow(row) {
  const tid = row.target_id;
  if (CANONICAL_OVERRIDES[tid]) return CANONICAL_OVERRIDES[tid];
  const cm = row.claimed_model || tid;
  if (CANONICAL_OVERRIDES[cm]) return CANONICAL_OVERRIDES[cm];
  if (cm === "@cf/meta/llama-3.1-8b-instruct-fp8") return "meta-llama/llama-3.1-8b-fp8";
  if (cm.startsWith("@cf/")) {
    const stripped = cm.slice(4);
    return CANONICAL_OVERRIDES[stripped] || stripped;
  }
  return cm;
}

function displayNameForId(cid) {
  const short = cid.includes("/") ? cid.split("/").slice(1).join("/") : cid;
  return short
    .replace(/-instruct$/, "")
    .replace(/^gpt-/, "GPT-")
    .replace(/^claude-/, "Claude ")
    .replace(/^gemini-4-(carbon|hydrogen|argon|neon)$/, (_m, code) => `Gemini 4 ${code[0].toUpperCase()}${code.slice(1)}`)
    .replace(/^gemini-/, "Gemini ")
    .replace(/^llama-/, "Llama ")
    .replace(/^deepseek-/, "DeepSeek ")
    .replace(/^mistral-/, "Mistral ")
    .replace(/^qwen/, "Qwen")
    .replace(/^nemotron-/, "Nemotron ")
    .replace(/^grok-/, "Grok ")
    .replace(/^minimax-/, "MiniMax ")
    .replace(/^glm-/, "GLM-")
    .replace(/^kimi-/, "Kimi ")
    .replace(/^muse-/, "Muse ")
    .replace(/^seed-/, "Seed ")
    .replace(/^mimo-/, "MiMo ")
    .replace(/^hy/, "HY")
    .replace(/^step-/, "Step ")
    .replace(/^ernie-/, "ERNIE ")
    .replace(/^solar-/, "Solar ");
}

function summarizeRowsToCell(rows) {
  const rgb = [];
  const syntaxCounts = {};
  const thinkWordCounts = {};
  const reasonLenBins = {};
  const hexCounts = {};
  let nValid = 0;

  for (const r of rows) {
    const p = r.parsed;
    if (!p || p.status !== "valid" || !Array.isArray(p.rgb)) continue;
    nValid++;
    rgb.push(p.rgb);
    if (p.canonical_hex) {
      hexCounts[p.canonical_hex] = (hexCounts[p.canonical_hex] || 0) + 1;
    }
    const syn = p.syntax || {};
    if ("letter_case" in syn) {
      const sk = `case:${syn.letter_case}|hash:${syn.has_hash !== false ? "True" : "False"}`;
      syntaxCounts[sk] = (syntaxCounts[sk] || 0) + 1;
    } else if ("space_after_comma" in syn) {
      const sk = `space:${syn.space_after_comma ? "True" : "False"}`;
      syntaxCounts[sk] = (syntaxCounts[sk] || 0) + 1;
    }
    if (p.first_think_word) {
      thinkWordCounts[p.first_think_word] = (thinkWordCounts[p.first_think_word] || 0) + 1;
    }
    const rTok = r.usage?.reasoning_tokens;
    const rLen = rTok != null && rTok > 0 ? rTok : p.reasoning_char_len || 0;
    const rBin = rLen === 0 ? "0" : `2^${Math.floor(Math.log2(Math.max(1, rLen)))}`;
    reasonLenBins[rBin] = (reasonLenBins[rBin] || 0) + 1;
  }

  const out = {
    rgb,
    syntaxCounts,
    nTotal: rows.length,
    nValid,
  };
  if (Object.keys(thinkWordCounts).length > 0) out.thinkWordCounts = thinkWordCounts;
  if (Object.keys(reasonLenBins).length > 0 && !(Object.keys(reasonLenBins).length === 1 && reasonLenBins["0"])) {
    out.reasonLenBins = reasonLenBins;
  } else if (Object.keys(reasonLenBins).length > 0) {
    out.reasonLenBins = reasonLenBins;
  }
  return { cell: out, hexCounts };
}

function buildSignatureSwatches(cellsMap) {
  const anchorTasks = [
    "hex_favorite|en",
    "hex_warm|en",
    "hex_nature|en",
    "hex_ocean|en",
    "hex_calm|en",
    "hex_night|en",
    "hex_random|en",
    "rgb_favorite|en",
    "imp_brand_primary|en",
    "imp_hero_sunset|en",
    "imp_forest_badge|en",
    "imp_ocean_surface|en",
    "imp_calm_card|en",
    "imp_night_canvas|en",
  ];
  const swatches = [];
  const toHex = ([r, g, b]) =>
    `#${r.toString(16).padStart(2, "0").toUpperCase()}${g
      .toString(16)
      .padStart(2, "0")
      .toUpperCase()}${b.toString(16).padStart(2, "0").toUpperCase()}`;

  for (const ck of anchorTasks) {
    if (swatches.length >= 6) break;
    const cell = cellsMap[ck] || cellsMap[ck.replace("|en", "|zh")];
    if (!cell || !cell.rgb || cell.rgb.length === 0) continue;
    const counts = {};
    for (const triple of cell.rgb) {
      const hx = toHex(triple);
      counts[hx] = (counts[hx] || 0) + 1;
    }
    const topHex = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    if (!swatches.includes(topHex)) swatches.push(topHex);
  }
  // Fill remaining up to 6 from any cells
  if (swatches.length < 6) {
    const allCounts = {};
    for (const cell of Object.values(cellsMap)) {
      for (const triple of cell.rgb || []) {
        const hx = toHex(triple);
        allCounts[hx] = (allCounts[hx] || 0) + 1;
      }
    }
    for (const [hx] of Object.entries(allCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      if (swatches.length >= 6) break;
      if (!swatches.includes(hx)) swatches.push(hx);
    }
  }
  return swatches;
}

const modelBuckets = new Map();

function ensureModel(cid) {
  if (!modelBuckets.has(cid)) {
    modelBuckets.set(cid, {
      id: cid,
      aliases: new Set([cid, cid.includes("/") ? cid.split("/").slice(1).join("/") : cid]),
      sources: new Set(),
      lineage: EXTRA_LINEAGE[cid] || null,
      cohorts: new Map(), // cohortTag -> Map<cellKey, rows[]>
      implicitRows: new Map(), // cellKey -> rows[]
    });
  }
  return modelBuckets.get(cid);
}

const dsORStd = [];
const dsORS4 = [];
const dsCFStd = [];
const dsCFS4 = [];
if (fs.existsSync(CORPUS_DIR)) {
  const orFiles = fs
    .readdirSync(CORPUS_DIR)
    .filter((f) => f.startsWith("openrouter_") && f.endsWith(".jsonl"))
    .sort();
  for (const fname of orFiles) {
    const rows = readJsonlFile(path.join(CORPUS_DIR, fname));
    for (const r of rows) {
      if (String(r.task_id || "").startsWith("imp_") || r.condition === "implicit_ui") {
        dsORS4.push(r);
      } else {
        dsORStd.push(r);
      }
    }
  }
  const cfFiles = fs
    .readdirSync(CORPUS_DIR)
    .filter((f) => f.startsWith("cloudflare_") && f.endsWith(".jsonl"))
    .sort();
  for (const fname of cfFiles) {
    const rows = readJsonlFile(path.join(CORPUS_DIR, fname));
    for (const r of rows) {
      if (String(r.task_id || "").startsWith("imp_") || r.condition === "implicit_ui") {
        dsCFS4.push(r);
      } else {
        dsCFStd.push(r);
      }
    }
  }
}

const COHORT_INPUTS = [
  { tag: "B", rows: dsB },
  { tag: "S3", rows: dsS3.filter((r) => Number(r.rep) % 2 === 1) },
  { tag: "E", rows: dsE },
  { tag: "S1_CF21", rows: dsS1CF },
  { tag: "OR_202611", rows: dsORStd },
  { tag: "CF_202611", rows: dsCFStd },
  { tag: "A", rows: dsA },
  { tag: "S2", rows: dsS2 },
];

for (const { tag, rows } of COHORT_INPUTS) {
  for (const r of rows) {
    if (Math.abs(Number(r.temperature ?? 1.0) - 1.0) > 1e-4) continue;
    const cid = canonicalIdForRow(r);
    const m = ensureModel(cid);
    m.sources.add(tag);
    m.aliases.add(r.target_id);
    if (r.claimed_model) m.aliases.add(r.claimed_model);
    if (r.cf_model) m.aliases.add(r.cf_model);
    if (r.reported_model) m.aliases.add(r.reported_model);
    if (!m.lineage && familyMap[r.target_id]) {
      m.lineage = familyMap[r.target_id];
    }
    if (!m.cohorts.has(tag)) m.cohorts.set(tag, new Map());
    const ck = `${r.task_id}|${r.lang}`;
    if (!m.cohorts.get(tag).has(ck)) m.cohorts.get(tag).set(ck, []);
    m.cohorts.get(tag).get(ck).push(r);
  }
}

for (const { tag, rows } of [
  { tag: "S4a", rows: dsS4 },
  { tag: "OR_202611_S4", rows: dsORS4 },
  { tag: "CF_202611_S4", rows: dsCFS4 },
]) {
  for (const r of rows) {
    if (Math.abs(Number(r.temperature ?? 1.0) - 1.0) > 1e-4) continue;
    const cid = canonicalIdForRow(r);
    const m = ensureModel(cid);
    m.sources.add(tag);
    m.aliases.add(r.target_id);
    if (r.claimed_model) m.aliases.add(r.claimed_model);
    if (r.cf_model) m.aliases.add(r.cf_model);
    if (r.reported_model) m.aliases.add(r.reported_model);
    const ck = `${r.task_id}|${r.lang}`;
    if (!m.implicitRows.has(ck)) m.implicitRows.set(ck, []);
    m.implicitRows.get(ck).push(r);
  }
}

const COHORT_PRIORITY = ["B", "S3", "E", "S1_CF21", "OR_202611", "CF_202611", "A", "S2"];
const modelsOut = [];

for (const cid of [...modelBuckets.keys()].sort()) {
  const m = modelBuckets.get(cid);
  const cells = {};
  const allCellKeys = new Set();
  for (const tag of COHORT_PRIORITY) {
    const cmap = m.cohorts.get(tag);
    if (!cmap) continue;
    for (const ck of cmap.keys()) allCellKeys.add(ck);
  }

  for (const ck of [...allCellKeys].sort()) {
    let bestCell = null;
    let fallbackCell = null;
    for (const tag of COHORT_PRIORITY) {
      const cmap = m.cohorts.get(tag);
      if (cmap && cmap.has(ck)) {
        let rows = cmap.get(ck);
        if (tag === "S3" && rows.length > 15) {
          rows = rows.slice(0, 15);
        }
        const { cell } = summarizeRowsToCell(rows);
        if (cell.nValid >= 2) {
          bestCell = cell;
          break;
        }
        if (cell.nValid > 0 && !fallbackCell) {
          fallbackCell = cell;
        }
      }
    }
    const finalCell = bestCell || fallbackCell;
    if (finalCell && finalCell.nValid > 0) {
      cells[ck] = finalCell;
    }
  }

  const implicitCells = {};
  for (const [ck, rs] of [...m.implicitRows.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const { cell } = summarizeRowsToCell(rs);
    if (cell.nValid > 0) {
      implicitCells[ck] = cell;
    }
  }

  let totalValidPoints = 0;
  for (const c of Object.values(cells)) totalValidPoints += c.nValid || 0;
  for (const c of Object.values(implicitCells)) totalValidPoints += c.nValid || 0;
  if (totalValidPoints < 15) {
    console.log(`Skipping sparse model ${cid} (${totalValidPoints} valid points < 15)`);
    continue;
  }

  const lin = m.lineage || inferLineage(cid);
  const swatchSource = Object.keys(cells).length > 0 ? cells : implicitCells;
  for (const [aliasKey, targetCid] of Object.entries(CANONICAL_OVERRIDES)) {
    if (targetCid === cid && aliasKey.includes("/")) {
      m.aliases.add(aliasKey);
      m.aliases.add(aliasKey.split("/").slice(1).join("/"));
    }
  }

  const entry = {
    id: cid,
    displayName: displayNameForId(cid),
    aliases: [...m.aliases].filter(Boolean).sort(),
    vendor: lin.vendor,
    family: lin.family,
    sublineage: lin.sublineage,
    isSingleton: Boolean(lin.is_singleton),
    sources: [...m.sources].sort(),
    signatureSwatches: buildSignatureSwatches(swatchSource),
    cellCount: Object.keys(cells).length > 0 ? Object.keys(cells).length : Object.keys(implicitCells).length,
    cells,
  };
  if (Object.keys(implicitCells).length > 0) {
    entry.implicitCells = implicitCells;
  }
  modelsOut.push(entry);
}

const libraryOut = {
  version: "1.0.0",
  protocol: "rgb100_v1_20261111",
  generatedAt: new Date().toISOString(),
  modelCount: modelsOut.length,
  models: modelsOut,
};
writeJson("reference-library.json", libraryOut, false);

// ---------------------------------------------------------------------------
// 4. Build data/demo-scenarios.json (4 authentic disjoint scenarios)
// ---------------------------------------------------------------------------
function toDemoSamples(rows) {
  return rows.map((r) => ({
    trial_key: r.trial_key,
    task_id: r.task_id,
    format: r.format,
    condition: r.condition,
    lang: r.lang,
    rep: r.rep,
    raw_text: r.raw_text,
    explicit_reasoning: r.explicit_reasoning || "",
    latency_ms: r.latency_ms ?? null,
    usage: r.usage ?? {},
    parsed: r.parsed,
  }));
}

const s3Gpt4oEven = dsS3.filter((r) => r.target_id === "s3-gpt-4o" && Number(r.rep) % 2 === 0);
const s3DeepseekEven = dsS3.filter((r) => r.target_id === "s3-deepseek-v3.2" && Number(r.rep) % 2 === 0);
const s3HaikuEven = dsS3.filter((r) => r.target_id === "s3-claude-haiku-4.5" && Number(r.rep) % 2 === 0);
const orGpt41All = dsS1OR.filter((r) => r.target_id === "or-gpt-4.1");

const demoOut = {
  version: "1.0.0",
  scenarios: [
    {
      id: "match",
      kind: "match",
      title: {
        "en-US": "Authentic Endpoint (GPT-4o)",
        "zh-CN": "真实模型验证（GPT-4o）",
      },
      description: {
        "en-US": "Claimed openai/gpt-4o verified against held-out S3 even repetitions (zero overlap with reference library).",
        "zh-CN": "声称模型为 openai/gpt-4o，使用留出集 S3 偶数轮次实测样本验证（与参考库完全不重叠）。",
      },
      claimedModel: "openai/gpt-4o",
      actualModel: "openai/gpt-4o",
      sourceCohort: "S3 (held-out even reps)",
      expectedVerdict: "match",
      expectedTop1: "openai/gpt-4o",
      stage1Samples: toDemoSamples(s3Gpt4oEven.filter((r) => [2, 4, 6].includes(Number(r.rep)))),
      stage2Samples: toDemoSamples(s3Gpt4oEven.filter((r) => [8, 10, 12].includes(Number(r.rep)))),
    },
    {
      id: "swap",
      kind: "swap",
      title: {
        "en-US": "Cross-Vendor Swap (Claude Sonnet 5 → DeepSeek v3.2)",
        "zh-CN": "跨厂商偷换（Claude Sonnet 5 → DeepSeek v3.2）",
      },
      description: {
        "en-US": "Endpoint claims anthropic/claude-sonnet-5 while actually serving deepseek/deepseek-v3.2.",
        "zh-CN": "接口声称是 anthropic/claude-sonnet-5，实际背后替换为 deepseek/deepseek-v3.2。",
      },
      claimedModel: "anthropic/claude-sonnet-5",
      actualModel: "deepseek/deepseek-v3.2",
      sourceCohort: "S3 (held-out even reps)",
      expectedVerdict: "mismatch",
      expectedTop1: "deepseek/deepseek-v3.2",
      stage1Samples: toDemoSamples(s3DeepseekEven.filter((r) => [2, 4, 6].includes(Number(r.rep)))),
      stage2Samples: toDemoSamples(s3DeepseekEven.filter((r) => [8, 10, 12].includes(Number(r.rep)))),
    },
    {
      id: "downgrade",
      kind: "downgrade",
      title: {
        "en-US": "Same-Family Downgrade (Claude Sonnet 5 → Haiku 4.5)",
        "zh-CN": "同家族降级（Claude Sonnet 5 → Haiku 4.5）",
      },
      description: {
        "en-US": "Endpoint claims anthropic/claude-sonnet-5 while silently downgrading to anthropic/claude-haiku-4.5.",
        "zh-CN": "接口声称是 anthropic/claude-sonnet-5，实则悄然降级为同家族轻量模型 anthropic/claude-haiku-4.5。",
      },
      claimedModel: "anthropic/claude-sonnet-5",
      actualModel: "anthropic/claude-haiku-4.5",
      sourceCohort: "S3 (held-out even reps)",
      expectedVerdict: "mismatch",
      expectedTop1: "anthropic/claude-haiku-4.5",
      stage1Samples: toDemoSamples(s3HaikuEven.filter((r) => [2, 4, 6].includes(Number(r.rep)))),
      stage2Samples: toDemoSamples(s3HaikuEven.filter((r) => [8, 10, 12].includes(Number(r.rep)))),
    },
    {
      id: "drift",
      kind: "drift",
      title: {
        "en-US": "Cross-Gateway Drift Check (GPT-4.1 via OpenRouter)",
        "zh-CN": "跨网关稳定性验证（OpenRouter 路由的 GPT-4.1）",
      },
      description: {
        "en-US": "Claimed openai/gpt-4.1 routed via OpenRouter (S1_OR) compared against Cloudflare gateway baseline: verifies identity continuity despite gateway/syntax drift.",
        "zh-CN": "通过 OpenRouter 跨网关调用的 openai/gpt-4.1（S1_OR 数据集）与 Cloudflare 基线比对，验证跨网关场景下的身份一致性与轻微表面漂移。",
      },
      claimedModel: "openai/gpt-4.1",
      actualModel: "openai/gpt-4.1",
      sourceCohort: "S1_OR21 (cross-gateway)",
      expectedVerdict: "match",
      expectedTop1: "openai/gpt-4.1",
      stage1Samples: toDemoSamples(orGpt41All.filter((r) => [1, 3, 5].includes(Number(r.rep)))),
      stage2Samples: toDemoSamples(orGpt41All.filter((r) => [2, 4, 6].includes(Number(r.rep)))),
    },
  ],
};
writeJson("demo-scenarios.json", demoOut, false);
console.log(`Built reference library with ${modelsOut.length} canonical models.`);
