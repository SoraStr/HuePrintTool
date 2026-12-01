#!/usr/bin/env node
/**
 * Live OpenRouter expansion collector for HuePrint reference library.
 *
 * Modes:
 *   node scripts/collect-openrouter-expansion.mjs --plan-shards
 *   node scripts/collect-openrouter-expansion.mjs --manifest corpus/targets_shard_a.json \
 *     --output corpus/openrouter_shard_a.jsonl [--mode standard|stealth] [--concurrency 6] [--budget-cap 8.50]
 *
 * Reads OPENROUTER_API_KEY from environment (never hardcoded). Zero external deps.
 */

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { parseColorResponse } from "../dist/core/parser.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const CORPUS_DIR = path.join(ROOT, "corpus");

const OR_MODELS_URL = "https://openrouter.ai/api/v1/models";
const OR_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
const OR_AUTH_URL = "https://openrouter.ai/api/v1/auth/key";

const CROSS_PREFIX_ALIASES = {
  "z-ai/glm-4.7-flash": "zai-org/glm-4.7-flash",
  "zai-org/glm-4.7-flash": "z-ai/glm-4.7-flash",
  "deepseek/deepseek-v4.1-flash-1017": "deepseek-ai/deepseek-v4.1-flash-1017",
  "deepseek-ai/deepseek-v4.1-flash-1017": "deepseek/deepseek-v4.1-flash-1017",
};

const BAD_SUFFIXES = [":batch", ":nitro", ":floor", ":online", ":exacto", ":extended"];
const BAD_SUBSTRINGS = [
  "image",
  "lyria",
  "guard",
  "safety",
  "embed",
  "whisper",
  "tts",
  "audio",
  "voxtral",
  "moondream",
  "ui-tars",
  "summarize",
  "extract",
  "search",
  "apply-",
  "deep-research",
  "customtools",
  "contributor",
  "codex",
  "nano-banana",
  "omni-1.1",
  "flash-vision-exp",
  "vl",
  "legal",
  "ultraspeed",
];

const SHARD_A_VENDORS = new Set([
  "openai",
  "anthropic",
  "google",
  "x-ai",
  "meta",
  "meta-llama",
  "mistralai",
]);

const SHARD_B_VENDORS = new Set([
  "deepseek",
  "qwen",
  "minimax",
  "moonshotai",
  "z-ai",
  "bytedance-seed",
  "xiaomi",
  "tencent",
  "baidu",
  "stepfun",
  "upstage",
  "inclusionai",
  "kt",
]);

const STEALTH_TOP25_IDS = [
  "openai/gpt-6.2-astra",
  "openai/gpt-6.2-sol",
  "anthropic/claude-fable-5.2",
  "anthropic/claude-sonnet-5.5",
  "google/gemini-4-neon",
  "google/gemini-4-hydrogen",
  "google/gemini-4-carbon",
  "x-ai/grok-4.7",
  "x-ai/grok-4.6",
  "deepseek/deepseek-v4.1-flash",
  "deepseek/deepseek-v4-pro",
  "qwen/qwen4-max",
  "minimax/minimax-m3",
  "minimax/minimax-m3.1-flash",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.3",
  "meta/muse-wonder",
  "meta/muse-spark-open",
  "mistralai/mistral-large-4-0",
  "bytedance-seed/seed-2-1-turbo",
  "xiaomi/mimo-v2.6-pro",
  "tencent/hy4",
  "stepfun/step-5-preview",
  "meta-llama/llama-4-maverick",
  "nvidia/nemotron-3-ultra-550b-a55b",
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function seededShuffle(items, seed) {
  const arr = [...items];
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------------------------------------------------------------------------
// Shard Planning
// ---------------------------------------------------------------------------
async function planShards() {
  fs.mkdirSync(CORPUS_DIR, { recursive: true });
  const refLib = JSON.parse(
    fs.readFileSync(path.join(DATA_DIR, "reference-library.json"), "utf8")
  );

  const existingKeys = new Set();
  for (const m of refLib.models) {
    existingKeys.add(m.id.toLowerCase());
    for (const a of m.aliases || []) {
      existingKeys.add(String(a).toLowerCase());
    }
  }

  const res = await fetch(OR_MODELS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch OpenRouter models: HTTP ${res.status}`);
  }
  const payload = await res.json();
  const models = Array.isArray(payload.data) ? payload.data : [];
  const baseIdSet = new Set(models.map((m) => m.id));
  const cutoffSec = Date.UTC(2025, 0, 1) / 1000;

  const shardA = [];
  const shardB = [];
  const shardC = [];
  const stealthMatches = [];
  const byId = new Map(models.map((m) => [m.id, m]));

  const toTargetEntry = (m) => {
    const promptPerM = Number((Number(m.pricing?.prompt ?? 0) * 1e6).toFixed(6));
    const compPerM = Number((Number(m.pricing?.completion ?? 0) * 1e6).toFixed(6));
    return {
      id: m.id,
      name: m.name || m.id,
      vendor: m.id.split("/")[0],
      created: m.created || 0,
      pricingPerM: { prompt: promptPerM, completion: compPerM },
    };
  };

  for (const sid of STEALTH_TOP25_IDS) {
    const m = byId.get(sid);
    if (m) stealthMatches.push(toTargetEntry(m));
  }

  for (const m of models) {
    const id = m.id;
    const lower = id.toLowerCase();
    if ((m.created || 0) < cutoffSec) continue;
    if (
      lower.startsWith("openrouter/") ||
      lower.startsWith("~") ||
      lower.startsWith("scaledown/")
    ) {
      continue;
    }
    if (BAD_SUFFIXES.some((suf) => lower.endsWith(suf))) continue;
    if (lower.endsWith(":free") && baseIdSet.has(id.slice(0, -5))) continue;

    const outMods = m.architecture?.output_modalities || [];
    if (outMods.length > 0 && (!outMods.includes("text") || outMods.some((x) => x !== "text"))) {
      continue;
    }
    if (BAD_SUBSTRINGS.some((sub) => lower.includes(sub))) continue;

    const pPrompt = Number(m.pricing?.prompt ?? -1);
    const pComp = Number(m.pricing?.completion ?? -1);
    if (
      !Number.isFinite(pPrompt) ||
      !Number.isFinite(pComp) ||
      pPrompt < 0 ||
      pComp < 0 ||
      pComp * 1e6 > 60
    ) {
      continue;
    }

    const alt = CROSS_PREFIX_ALIASES[lower];
    if (existingKeys.has(lower) || (alt && existingKeys.has(alt))) {
      continue;
    }

    const entry = toTargetEntry(m);
    const vendor = entry.vendor.toLowerCase();
    if (SHARD_A_VENDORS.has(vendor)) shardA.push(entry);
    else if (SHARD_B_VENDORS.has(vendor)) shardB.push(entry);
    else shardC.push(entry);
  }

  const sortByCreatedDesc = (a, b) => b.created - a.created || a.id.localeCompare(b.id);
  shardA.sort(sortByCreatedDesc);
  shardB.sort(sortByCreatedDesc);
  shardC.sort(sortByCreatedDesc);

  const writeManifest = (filename, targets, extra = {}) => {
    const outPath = path.join(CORPUS_DIR, filename);
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          count: targets.length,
          ...extra,
          targets,
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
    return outPath;
  };

  writeManifest("targets_shard_a.json", shardA, { shard: "a" });
  writeManifest("targets_shard_b.json", shardB, { shard: "b" });
  writeManifest("targets_shard_c.json", shardC, { shard: "c" });
  writeManifest("targets_stealth_top25.json", stealthMatches, { shard: "stealth_top25" });

  console.log(
    `Planned OpenRouter shards -> A: ${shardA.length}, B: ${shardB.length}, C: ${shardC.length}, Stealth: ${stealthMatches.length}`
  );
}

// ---------------------------------------------------------------------------
// Live Collection
// ---------------------------------------------------------------------------
async function checkBudgetUsage(apiKey) {
  const res = await fetch(OR_AUTH_URL, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) return null;
  const json = await res.json();
  const usage = json?.data?.usage;
  return typeof usage === "number" ? usage : null;
}

function extractOpenRouterCompletion(data, fallbackModel) {
  const choices = Array.isArray(data?.choices) ? data.choices : [];
  const first = choices[0] || {};
  const msg = first.message || {};
  let rawText = typeof msg.content === "string" ? msg.content : "";
  let explicitReasoning =
    (typeof msg.reasoning_content === "string" ? msg.reasoning_content : "") ||
    (typeof msg.reasoning === "string" ? msg.reasoning : "");
  if (!rawText && explicitReasoning && explicitReasoning.trim().length <= 24) {
    rawText = explicitReasoning;
    explicitReasoning = "";
  }
  const usage = data?.usage || {};
  const promptDetails = usage.prompt_tokens_details || {};
  const compDetails = usage.completion_tokens_details || {};
  return {
    raw_text: rawText,
    explicit_reasoning: explicitReasoning,
    finish_reason: first.finish_reason ?? null,
    reported_model: data?.model || fallbackModel,
    provider: data?.provider || "openrouter",
    response_id: data?.id || null,
    usage: {
      input_tokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null,
      output_tokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : null,
      reasoning_tokens:
        typeof compDetails.reasoning_tokens === "number" ? compDetails.reasoning_tokens : 0,
      cached_tokens:
        typeof promptDetails.cached_tokens === "number" ? promptDetails.cached_tokens : 0,
      neurons: null,
    },
  };
}

function scrubOrSecrets(text) {
  return String(text || "")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/\b(?:sk-or-v1-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,})\b/g, "[REDACTED]");
}

class HttpErr extends Error {
  constructor(status, body) {
    super(`HTTP ${status}: ${scrubOrSecrets(String(body || "").slice(0, 300))}`);
    this.status = status;
  }
}

async function callOpenRouter(apiKey, model, systemPrompt, userPrompt, opts) {
  const body = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: 1.0,
    max_tokens: opts.maxTokens,
  };
  if (opts.reasoning !== undefined) {
    body.reasoning = opts.reasoning;
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    const t0 = performance.now();
    try {
      const resp = await fetch(OR_CHAT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const latencyMs = Number((performance.now() - t0).toFixed(2));
      const text = await resp.text();
      clearTimeout(timer);
      if (!resp.ok) {
        throw new HttpErr(resp.status, text);
      }
      const parsedJson = JSON.parse(text);
      return { ...extractOpenRouterCompletion(parsedJson, model), latencyMs };
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof HttpErr && [400, 401, 403, 404, 410].includes(err.status)) {
        throw err;
      }
      if (attempt < 3) {
        await sleep(Math.pow(1.6, attempt) * 350 + Math.random() * 200);
        continue;
      }
      throw err;
    }
  }
}

function loadCompletedTrialKeys(outPath) {
  const done = new Set();
  if (!fs.existsSync(outPath)) return done;
  const lines = fs.readFileSync(outPath, "utf8").split(/\r?\n/);
  for (const ln of lines) {
    if (!ln.trim()) continue;
    try {
      const obj = JSON.parse(ln);
      if (obj.trial_key) done.add(obj.trial_key);
    } catch {
      // ignore truncated tail line
    }
  }
  return done;
}

function loadCompletedModelValidCounts(outPath) {
  const counts = new Map();
  if (!fs.existsSync(outPath)) return counts;
  const lines = fs.readFileSync(outPath, "utf8").split(/\r?\n/);
  const seen = new Set();
  for (const ln of lines) {
    if (!ln.trim()) continue;
    try {
      const obj = JSON.parse(ln);
      if (!obj.trial_key || seen.has(obj.trial_key)) continue;
      seen.add(obj.trial_key);
      if (obj.parsed?.status === "valid" && obj.target_id) {
        counts.set(obj.target_id, (counts.get(obj.target_id) || 0) + 1);
      }
    } catch {
      // ignore truncated tail line
    }
  }
  return counts;
}

async function runManifestCollection(manifestPath, outputPath, mode, concurrency, budgetCap) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY environment variable is required");
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const targets = manifest.targets || [];
  const battery = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "prompts.json"), "utf8"));
  const stdSuite = battery.standard;
  const impSuite = battery.implicit_css;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const completedKeys = loadCompletedTrialKeys(outputPath);
  const completedValidByModel = loadCompletedModelValidCounts(outputPath);
  const resumeThreshold = mode === "stealth" ? 16 : 25;
  const stream = fs.createWriteStream(outputPath, { flags: "a", encoding: "utf8" });

  let modelsProbed = 0;
  let modelsSkipped = 0;
  let rowsWritten = 0;

  try {
    for (let mIdx = 0; mIdx < targets.length; mIdx++) {
      const target = targets[mIdx];
      const modelId = target.id;
      const outPricePerM = Number(target.pricingPerM?.completion ?? 0);
      const inPricePerM = Number(target.pricingPerM?.prompt ?? 0);

      if ((completedValidByModel.get(modelId) || 0) >= resumeThreshold) {
        console.log(`[resume-complete] ${modelId} (valid=${completedValidByModel.get(modelId)})`);
        continue;
      }

      // Budget check before every model & every 5 models
      if (mIdx === 0 || mIdx % 5 === 0) {
        const usageUsd = await checkBudgetUsage(apiKey);
        if (usageUsd != null) {
          console.log(`[budget] Current key usage: $${usageUsd.toFixed(4)} / cap $${budgetCap.toFixed(2)}`);
          if (usageUsd >= budgetCap) {
            console.log(`[budget] Aborting cleanly: usage $${usageUsd.toFixed(4)} >= cap $${budgetCap.toFixed(2)}`);
            break;
          }
        }
      }

      // 2-call Preflight Canary: hex_random|en & hex_favorite|en
      const preflightTasks = ["hex_random", "hex_favorite"];
      let callOpts = { maxTokens: 64, reasoning: { enabled: false } };

      const runPreflight = async (opts) => {
        const results = [];
        for (const tid of preflightTasks) {
          const task = stdSuite.tasks[tid];
          const sys = stdSuite.systemPrompts[task.format].en;
          const usr = task.prompts.en;
          const res = await callOpenRouter(apiKey, modelId, sys, usr, opts);
          const parsed = parseColorResponse(res.raw_text, task.format, res.explicit_reasoning);
          results.push({ res, parsed });
        }
        return results;
      };

      let preflight = null;
      let preflightErr = null;
      try {
        preflight = await runPreflight(callOpts);
      } catch (err) {
        preflightErr = err;
        if (!(err instanceof HttpErr && err.status === 400)) {
          modelsSkipped++;
          console.log(`[skip] ${modelId}: preflight error (${err.message})`);
          continue;
        }
      }

      const validAttempt1 = preflight
        ? preflight.filter((x) => x.parsed.status === "valid").length
        : 0;

      if (preflightErr || validAttempt1 === 0) {
        callOpts = { maxTokens: 1024 };
        try {
          preflight = await runPreflight(callOpts);
        } catch (err) {
          modelsSkipped++;
          console.log(`[skip] ${modelId}: preflight attempt 2 failed (${err.message})`);
          continue;
        }

        const validAttempt2 = preflight.filter((x) => x.parsed.status === "valid").length;
        const needsMoreTokens = preflight.some(
          (x) =>
            !x.parsed.visible_text &&
            (x.parsed.has_reasoning_trace ||
              (x.res.usage.reasoning_tokens ?? 0) > 0 ||
              x.res.finish_reason === "length")
        );
        if (validAttempt2 === 0 && needsMoreTokens && outPricePerM <= 25) {
          callOpts = { maxTokens: 2048 };
          try {
            preflight = await runPreflight(callOpts);
          } catch (err) {
            modelsSkipped++;
            console.log(`[skip] ${modelId}: preflight attempt 3 failed (${err.message})`);
            continue;
          }
        }
      }

      const validResults = (preflight || []).filter((x) => x.parsed.status === "valid");
      if (validResults.length === 0) {
        modelsSkipped++;
        console.log(`[skip] ${modelId}: 0/2 valid in preflight`);
        continue;
      }

      const avgIn =
        validResults.reduce((a, x) => a + (x.res.usage.input_tokens ?? 60), 0) /
        validResults.length;
      const avgOut =
        validResults.reduce((a, x) => a + (x.res.usage.output_tokens ?? 16), 0) /
        validResults.length;
      const est120Usd = 120 * ((avgIn * inPricePerM + avgOut * outPricePerM) / 1e6);

      if (est120Usd / 6 > 0.65) {
        modelsSkipped++;
        console.log(`[skip] ${modelId}: ultra-expensive est120=$${est120Usd.toFixed(3)} (20-call est $${(est120Usd / 6).toFixed(3)} > $0.65)`);
        continue;
      }

      let suite;
      let langs;
      let reps;
      if (mode === "stealth") {
        suite = impSuite;
        langs = ["en", "zh"];
        reps = est120Usd <= 0.8 ? 4 : 2;
        callOpts = { ...callOpts, maxTokens: Math.max(callOpts.maxTokens, 64) };
      } else {
        suite = stdSuite;
        if (est120Usd / 4 > 0.45) {
          langs = ["en"];
          reps = 2;
        } else if (est120Usd <= 0.3) {
          langs = ["en", "zh"];
          reps = 6;
        } else if (est120Usd <= 0.8) {
          langs = ["en", "zh"];
          reps = 3;
        } else {
          langs = ["en"];
          reps = 3;
        }
      }

      const jobs = [];
      for (const taskId of Object.keys(suite.tasks)) {
        const task = suite.tasks[taskId];
        for (const lang of langs) {
          const sys = suite.systemPrompts[task.format]?.[lang] || suite.systemPrompts.hex[lang];
          const usr = task.prompts[lang];
          for (let rep = 1; rep <= reps; rep++) {
            const trialKey = `${modelId}|${taskId}|${lang}|T1.0|r${rep}`;
            if (completedKeys.has(trialKey)) continue;
            jobs.push({
              trialKey,
              taskId,
              format: task.format,
              condition: task.condition,
              lang,
              rep,
              parity: rep % 2 === 1 ? "odd" : "even",
              sys,
              usr,
            });
          }
        }
      }

      if (jobs.length === 0) {
        console.log(`[resume] ${modelId}: all cells already collected`);
        continue;
      }

      const shuffled = seededShuffle(jobs, 20261126 + mIdx);
      let nextIdx = 0;
      let modelValid = 0;
      let modelFailed = 0;

      const worker = async () => {
        while (true) {
          const idx = nextIdx++;
          if (idx >= shuffled.length) return;
          const job = shuffled[idx];
          try {
            const res = await callOpenRouter(apiKey, modelId, job.sys, job.usr, callOpts);
            const parsed = parseColorResponse(res.raw_text, job.format, res.explicit_reasoning);
            const record = {
              trial_key: job.trialKey,
              timestamp_utc: new Date().toISOString(),
              target_id: modelId,
              protocol: "cc",
              claimed_model: modelId,
              reported_model: res.reported_model,
              provider: res.provider,
              task_id: job.taskId,
              condition: job.condition,
              format: job.format,
              lang: job.lang,
              temperature: 1.0,
              rep: job.rep,
              parity: job.parity,
              latency_ms: res.latencyMs,
              usage: res.usage,
              raw_text: res.raw_text,
              explicit_reasoning: res.explicit_reasoning,
              parsed,
            };
            stream.write(JSON.stringify(record) + "\n");
            completedKeys.add(job.trialKey);
            rowsWritten++;
            if (parsed.status === "valid") modelValid++;
          } catch {
            modelFailed++;
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, shuffled.length) }, () => worker())
      );
      modelsProbed++;
      console.log(
        `[${modelsProbed}] ${modelId}: est120=$${est120Usd.toFixed(3)} | jobs=${shuffled.length} | valid=${modelValid} | failed=${modelFailed}`
      );
    }
  } finally {
    await new Promise((resolve) => stream.end(resolve));
  }

  console.log(
    `[Done] probed=${modelsProbed}, skipped=${modelsSkipped}, rowsWritten=${rowsWritten} -> ${outputPath}`
  );
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------
const { values } = parseArgs({
  options: {
    "plan-shards": { type: "boolean", default: false },
    manifest: { type: "string" },
    output: { type: "string" },
    mode: { type: "string", default: "standard" },
    concurrency: { type: "string", default: "6" },
    "budget-cap": { type: "string", default: "8.50" },
  },
  strict: true,
});

if (values["plan-shards"]) {
  await planShards();
} else if (values.manifest && values.output) {
  const mode = values.mode === "stealth" ? "stealth" : "standard";
  const concurrency = Math.max(1, Number(values.concurrency) || 6);
  const budgetCap = Math.max(0.01, Number(values["budget-cap"]) || 8.5);
  await runManifestCollection(
    path.resolve(ROOT, values.manifest),
    path.resolve(ROOT, values.output),
    mode,
    concurrency,
    budgetCap
  );
} else {
  console.error(
    "Usage:\n  node scripts/collect-openrouter-expansion.mjs --plan-shards\n  node scripts/collect-openrouter-expansion.mjs --manifest <path> --output <jsonl> [--mode standard|stealth] [--concurrency 6] [--budget-cap 8.50]"
  );
  process.exit(1);
}
