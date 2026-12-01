#!/usr/bin/env node
/**
 * Live Cloudflare Workers AI / AI Gateway expansion collector for HuePrint.
 *
 * Modes:
 *   node scripts/collect-cloudflare-expansion.mjs --plan-shards
 *   node scripts/collect-cloudflare-expansion.mjs --manifest corpus/cf_shard_a.json \
 *     --output corpus/cloudflare_shard_a.jsonl [--mode standard|stealth] [--concurrency 5]
 *
 * Reads CF_API_TOKEN (required in live mode) and CF_ACCOUNT_ID from environment.
 * NEVER writes any token or secret into the repository.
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
// Manifest Definitions (--plan-shards)
// ---------------------------------------------------------------------------
function buildCfManifests() {
  return {
    cf_shard_a: {
      shard: "cf_a",
      targets: [
        { canonicalId: "openai/gpt-6.2-astra", cfModel: "openai/gpt-6.2-astra", apiMode: "cf-messages", fallbackApiMode: "cf-chat", outPricePerM: 40 },
        { canonicalId: "openai/gpt-6.2-sol", cfModel: "openai/gpt-6.2-sol", apiMode: "cf-messages", fallbackApiMode: "cf-chat", outPricePerM: 10 },
        { canonicalId: "anthropic/claude-fable-5.2", cfModel: "anthropic/claude-fable-5.2", apiMode: "cf-messages", outPricePerM: 40 },
        { canonicalId: "anthropic/claude-sonnet-5.5", cfModel: "anthropic/claude-sonnet-5.5", apiMode: "cf-messages", outPricePerM: 10 },
        { canonicalId: "openai/gpt-5", cfModel: "openai/gpt-5", apiMode: "cf-messages", fallbackApiMode: "cf-chat", outPricePerM: 10 },
        { canonicalId: "openai/gpt-5-mini", cfModel: "openai/gpt-5-mini", apiMode: "cf-messages", fallbackApiMode: "cf-chat", outPricePerM: 2 },
        { canonicalId: "openai/o3", cfModel: "openai/o3", apiMode: "cf-messages", fallbackApiMode: "cf-chat", outPricePerM: 8 },
        { canonicalId: "openai/o4-mini", cfModel: "openai/o4-mini", apiMode: "cf-messages", fallbackApiMode: "cf-chat", outPricePerM: 4.4 },
        { canonicalId: "google/gemini-3.5-flash-lite", cfModel: "google/gemini-3.5-flash-lite", apiMode: "cf-messages", fallbackApiMode: "cf-chat", outPricePerM: 1.2 },
        { canonicalId: "google/gemini-4-hydrogen", cfModel: "google/gemini-4-hydrogen", apiMode: "cf-chat", outPricePerM: 7.5 },
        { canonicalId: "google/gemini-4-carbon", cfModel: "google/gemini-4-carbon", apiMode: "cf-chat", outPricePerM: 10 },
      ],
    },
    cf_shard_b: {
      shard: "cf_b",
      targets: [
        { canonicalId: "x-ai/grok-4.7", cfModel: "xai/grok-4.7", apiMode: "cf-chat", outPricePerM: 6 },
        { canonicalId: "x-ai/grok-4.6", cfModel: "xai/grok-4.6", apiMode: "cf-chat", outPricePerM: 6 },
        { canonicalId: "x-ai/grok-4.5", cfModel: "xai/grok-4.5", apiMode: "cf-chat", outPricePerM: 6 },
        { canonicalId: "x-ai/grok-4.20-reasoning", cfModel: "xai/grok-4.20-0309-reasoning", apiMode: "cf-chat", outPricePerM: 6 },
        { canonicalId: "x-ai/grok-4.20-multi-agent", cfModel: "xai/grok-4.20-multi-agent-0309", apiMode: "cf-responses", outPricePerM: 6 },
        { canonicalId: "meta/muse-wonder", cfModel: "meta/muse-wonder-1.0", apiMode: "cf-responses", outPricePerM: 20 },
        { canonicalId: "meta/muse-spark-1.1", cfModel: "meta/muse-spark-1.1", apiMode: "cf-messages", fallbackApiMode: "cf-responses", outPricePerM: 5 },
        { canonicalId: "meta/muse-spark-1.2", cfModel: "meta/muse-spark-1.2", apiMode: "cf-responses", fallbackApiMode: "cf-messages", outPricePerM: 5 },
        { canonicalId: "openai/gpt-oss-20b", cfModel: "@cf/openai/gpt-oss-20b", apiMode: "cf-run", reasoningEffort: "low", outPricePerM: 0.3 },
        { canonicalId: "meta-llama/llama-3.1-70b-instruct", cfModel: "@cf/meta/llama-3.1-70b-instruct", apiMode: "cf-run", outPricePerM: 0.8 },
      ],
    },
    cf_shard_c: {
      shard: "cf_c",
      targets: [
        { canonicalId: "qwen/qwen3.8-max", cfModel: "alibaba/qwen3.8-max", apiMode: "cf-chat", outPricePerM: 6 },
        { canonicalId: "qwen/qwen3-max", cfModel: "alibaba/qwen3-max", apiMode: "cf-chat", outPricePerM: 6 },
        { canonicalId: "qwen/qwen3.5-397b-a17b", cfModel: "alibaba/qwen3.5-397b-a17b", apiMode: "cf-chat", outPricePerM: 3.6 },
        { canonicalId: "minimax/minimax-m2.7", cfModel: "minimax/m2.7", apiMode: "cf-chat", outPricePerM: 1.2 },
        { canonicalId: "moonshotai/kimi-k3.1-pro-highspeed", cfModel: "moonshotai/kimi-k3.1-pro-highspeed", apiMode: "cf-chat", outPricePerM: 20 },
        { canonicalId: "unbiased/pareto", cfModel: "unbiased/pareto", apiMode: "cf-chat", outPricePerM: 5 },
        { canonicalId: "thinkingmachines/inkling-256k", cfModel: "thinkingmachines/inkling-256k", apiMode: "cf-messages", outPricePerM: 9.36 },
      ],
    },
    cf_stealth_fill: {
      shard: "cf_stealth_fill",
      targets: [
        { canonicalId: "anthropic/claude-sonnet-5.5", cfModel: "anthropic/claude-sonnet-5.5", apiMode: "cf-messages", outPricePerM: 10 },
        { canonicalId: "x-ai/grok-4.7", cfModel: "xai/grok-4.7", apiMode: "cf-chat", outPricePerM: 6 },
        { canonicalId: "x-ai/grok-4.6", cfModel: "xai/grok-4.6", apiMode: "cf-chat", outPricePerM: 6 },
        { canonicalId: "meta/muse-wonder", cfModel: "meta/muse-wonder-1.0", apiMode: "cf-responses", outPricePerM: 20 },
        { canonicalId: "google/gemini-4-neon", cfModel: "google/gemini-4-neon", apiMode: "cf-chat", outPricePerM: 15 },
        { canonicalId: "google/gemini-4-hydrogen", cfModel: "google/gemini-4-hydrogen", apiMode: "cf-chat", outPricePerM: 7.5 },
        { canonicalId: "google/gemini-4-carbon", cfModel: "google/gemini-4-carbon", apiMode: "cf-chat", outPricePerM: 10 },
      ],
    },
  };
}

function planShards() {
  fs.mkdirSync(CORPUS_DIR, { recursive: true });
  const manifests = buildCfManifests();
  const summary = [];
  for (const [name, data] of Object.entries(manifests)) {
    const outPath = path.join(CORPUS_DIR, `${name}.json`);
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          shard: data.shard,
          count: data.targets.length,
          targets: data.targets,
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
    summary.push(`${name}: ${data.targets.length}`);
  }
  console.log(`Planned Cloudflare shards -> ${summary.join(", ")}`);
}

// ---------------------------------------------------------------------------
// Response Extraction & HTTP Transport
// ---------------------------------------------------------------------------
function scrubCfSecrets(text, extraSecrets = []) {
  let out = String(text || "");
  for (const s of extraSecrets) {
    if (typeof s === "string" && s.trim().length >= 8) {
      out = out.split(s.trim()).join("[REDACTED]");
    }
  }
  return out
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/\b(?:cfut_[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{12,})\b/g, "[REDACTED]")
    .replace(/(\/accounts\/)[0-9a-fA-F]{32}(?=\/|$|[?#\s"'])/g, "$1REDACTED");
}

class CfHttpError extends Error {
  constructor(status, body, extraSecrets = []) {
    const clean = scrubCfSecrets(String(body || "").slice(0, 350), extraSecrets);
    super(`HTTP ${status}: ${clean}`);
    this.status = status;
    this.body = scrubCfSecrets(String(body || ""), extraSecrets);
  }
}

function isBillingExhaustionError(err) {
  if (!(err instanceof CfHttpError)) return false;
  if (err.status === 402) return true;
  if (err.status === 403 && /billing|credit|quota|balance|exhaust|payment|limit/i.test(err.body)) {
    return true;
  }
  return false;
}

function isPersistent503Code7005(err) {
  return (
    err instanceof CfHttpError &&
    err.status === 503 &&
    (/7005/.test(err.body) || /"code"\s*:\s*7005/.test(err.body))
  );
}

function normalizeUsage(u) {
  if (!u || typeof u !== "object") {
    return { input_tokens: null, output_tokens: null, reasoning_tokens: 0, cached_tokens: 0, neurons: null };
  }
  if ("prompt_tokens" in u || "completion_tokens" in u) {
    return {
      input_tokens: typeof u.prompt_tokens === "number" ? u.prompt_tokens : null,
      output_tokens: typeof u.completion_tokens === "number" ? u.completion_tokens : null,
      reasoning_tokens: typeof u.completion_tokens_details?.reasoning_tokens === "number" ? u.completion_tokens_details.reasoning_tokens : 0,
      cached_tokens: typeof u.prompt_tokens_details?.cached_tokens === "number" ? u.prompt_tokens_details.cached_tokens : 0,
      neurons: typeof u.neurons === "number" ? u.neurons : null,
    };
  }
  return {
    input_tokens: typeof u.input_tokens === "number" ? u.input_tokens : null,
    output_tokens: typeof u.output_tokens === "number" ? u.output_tokens : null,
    reasoning_tokens: typeof u.output_tokens_details?.reasoning_tokens === "number" ? u.output_tokens_details.reasoning_tokens : 0,
    cached_tokens: typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0,
    neurons: typeof u.neurons === "number" ? u.neurons : null,
  };
}

function extractCfCompletion(data, apiMode, fallbackModel) {
  const root = data && typeof data === "object" ? data : {};
  const res = root.result && typeof root.result === "object" ? root.result : root;

  let rawText = "";
  let explicitReasoning = "";
  let finishReason = res.stop_reason ?? res.finish_reason ?? res.status ?? null;

  if (apiMode === "cf-messages") {
    if (Array.isArray(res.content)) {
      const texts = [];
      const thinks = [];
      for (const blk of res.content) {
        if (!blk || typeof blk !== "object") continue;
        if (blk.type === "text" && typeof blk.text === "string") texts.push(blk.text);
        else if ((blk.type === "thinking" || blk.type === "redacted_thinking") && typeof blk.thinking === "string") {
          thinks.push(blk.thinking);
        }
      }
      rawText = texts.join("");
      explicitReasoning = thinks.join("\n");
    } else if (typeof res.output_text === "string") {
      rawText = res.output_text;
    }
  } else if (apiMode === "cf-responses") {
    if (typeof res.output_text === "string" && res.output_text) {
      rawText = res.output_text;
    }
    const textParts = [];
    const reasonParts = [];
    if (Array.isArray(res.output)) {
      for (const item of res.output) {
        if (!item || typeof item !== "object") continue;
        if (item.type === "message" && Array.isArray(item.content)) {
          for (const c of item.content) {
            if (c && typeof c === "object" && typeof c.text === "string") {
              textParts.push(c.text);
            }
          }
        } else if (item.type === "reasoning") {
          if (Array.isArray(item.summary)) {
            for (const s of item.summary) {
              if (s && typeof s === "object" && typeof s.text === "string") reasonParts.push(s.text);
              else if (typeof s === "string") reasonParts.push(s);
            }
          }
          if (Array.isArray(item.content)) {
            for (const c of item.content) {
              if (c && typeof c === "object" && typeof c.text === "string") reasonParts.push(c.text);
              else if (typeof c === "string") reasonParts.push(c);
            }
          }
        }
      }
    }
    if (!rawText && textParts.length > 0) rawText = textParts.join("");
    explicitReasoning = reasonParts.join("\n");
    if (!finishReason && res.incomplete_details?.reason) {
      finishReason = res.incomplete_details.reason;
    }
  } else {
    // cf-chat or cf-run
    const choices = Array.isArray(res.choices) ? res.choices : [];
    if (choices.length > 0) {
      const first = choices[0] || {};
      const msg = first.message || {};
      rawText = typeof msg.content === "string" ? msg.content : "";
      explicitReasoning =
        (typeof msg.reasoning_content === "string" ? msg.reasoning_content : "") ||
        (typeof msg.reasoning === "string" ? msg.reasoning : "");
      finishReason = first.finish_reason ?? finishReason;
      if (!rawText && explicitReasoning && explicitReasoning.trim().length <= 24) {
        rawText = explicitReasoning;
        explicitReasoning = "";
      }
    } else if (typeof res.response === "string") {
      rawText = res.response;
    }
  }

  return {
    raw_text: rawText,
    explicit_reasoning: explicitReasoning,
    finish_reason: finishReason,
    reported_model: typeof res.model === "string" && res.model ? res.model : fallbackModel,
    provider: apiMode === "cf-run" ? "cloudflare-workers-ai" : "cloudflare-ai-gateway",
    response_id: typeof res.id === "string" ? res.id : null,
    usage: normalizeUsage(res.usage),
  };
}

function buildCfRequest(acct, target, apiMode, systemPrompt, userPrompt, opts) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(acct || "").trim())) {
    throw new Error("Invalid Cloudflare account ID format");
  }
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(String(acct).trim())}`;
  if (apiMode === "cf-chat") {
    const body = {
      model: target.cfModel,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      max_tokens: opts.maxTokens,
    };
    if (opts.sendTemperature !== false) {
      body.temperature = 1.0;
    }
    return { url: `${base}/ai/v1/chat/completions`, body };
  }
  if (apiMode === "cf-messages") {
    return {
      url: `${base}/ai/v1/messages`,
      body: {
        model: target.cfModel,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
        max_tokens: opts.maxTokens,
      },
    };
  }
  if (apiMode === "cf-responses") {
    return {
      url: `${base}/ai/v1/responses`,
      body: {
        model: target.cfModel,
        instructions: systemPrompt,
        input: userPrompt,
        max_output_tokens: Math.max(512, opts.maxTokens),
      },
    };
  }
  // cf-run
  const body = {
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: 1.0,
    max_tokens: opts.maxTokens,
  };
  if (target.reasoningEffort) {
    body.reasoning_effort = target.reasoningEffort;
  }
  return { url: `${base}/ai/run/${target.cfModel}`, body };
}

async function callCloudflare(apiToken, acct, target, apiMode, systemPrompt, userPrompt, opts) {
  let sendTemperature = opts.sendTemperature !== false;

  for (let attempt = 1; attempt <= 4; attempt++) {
    const { url, body } = buildCfRequest(acct, target, apiMode, systemPrompt, userPrompt, {
      ...opts,
      sendTemperature,
    });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    const t0 = performance.now();
    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${apiToken}`,
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const latencyMs = Number((performance.now() - t0).toFixed(2));
      const text = await resp.text();
      clearTimeout(timer);

      if (!resp.ok) {
        const err = new CfHttpError(resp.status, text, [apiToken, acct]);
        if (
          apiMode === "cf-chat" &&
          resp.status === 400 &&
          sendTemperature &&
          /temperature/i.test(text)
        ) {
          sendTemperature = false;
          opts.onTemperatureUnsupported?.();
          continue;
        }
        throw err;
      }

      const json = JSON.parse(text);
      return { ...extractCfCompletion(json, apiMode, target.cfModel), latencyMs };
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof CfHttpError) {
        if ([400, 401, 402, 403, 404, 410].includes(err.status)) {
          throw err;
        }
        if (isPersistent503Code7005(err) && attempt >= 2) {
          throw err;
        }
        const retryable = [429, 500, 502, 503].includes(err.status);
        if (retryable && attempt < 4) {
          await sleep(600 * Math.pow(1.8, attempt - 1) + Math.random() * 250);
          continue;
        }
        throw err;
      }
      // Transient network / TLS EOF / timeout error
      if (attempt < 4) {
        await sleep(600 * Math.pow(1.8, attempt - 1) + Math.random() * 250);
        continue;
      }
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Resumability & Live Runner
// ---------------------------------------------------------------------------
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

async function runManifestCollection(manifestPath, outputPath, mode, concurrency) {
  const apiToken = process.env.CF_API_TOKEN;
  if (!apiToken) {
    throw new Error("CF_API_TOKEN environment variable is required");
  }
  const acct = process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!acct) {
    throw new Error("CF_ACCOUNT_ID environment variable is required");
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
  let consecutiveBillingErrors = 0;

  try {
    for (let mIdx = 0; mIdx < targets.length; mIdx++) {
      const target = targets[mIdx];
      const canonicalId = target.canonicalId || target.id;
      const outPricePerM = Number(target.outPricePerM ?? 0);

      if ((completedValidByModel.get(canonicalId) || 0) >= resumeThreshold) {
        console.log(`[resume-complete] ${canonicalId} (valid=${completedValidByModel.get(canonicalId)})`);
        continue;
      }

      const preflightTasks = ["hex_random", "hex_favorite"];
      const initialMax =
        target.apiMode === "cf-run" && !target.reasoningEffort ? 64 : 1024;

      const tryApiModePreflight = async (apiMode) => {
        let sendTemp = true;
        let maxTokens = apiMode === "cf-responses" ? Math.max(1024, initialMax) : initialMax;

        const execPair = async (mt) => {
          const results = [];
          for (const tid of preflightTasks) {
            const task = stdSuite.tasks[tid];
            const sys = stdSuite.systemPrompts[task.format].en;
            const usr = task.prompts.en;
            const res = await callCloudflare(apiToken, acct, target, apiMode, sys, usr, {
              maxTokens: mt,
              sendTemperature: sendTemp,
              onTemperatureUnsupported: () => {
                sendTemp = false;
              },
            });
            const parsed = parseColorResponse(res.raw_text, task.format, res.explicit_reasoning);
            results.push({ res, parsed });
          }
          return results;
        };

        let pf = await execPair(maxTokens);
        let validCount = pf.filter((x) => x.parsed.status === "valid").length;
        const needsBump = pf.some(
          (x) =>
            !x.parsed.visible_text &&
            (x.parsed.has_reasoning_trace ||
              (x.res.usage.reasoning_tokens ?? 0) > 0 ||
              x.res.finish_reason === "length" ||
              x.res.finish_reason === "max_tokens")
        );
        if (validCount === 0 && needsBump && outPricePerM <= 20 && maxTokens < 2048) {
          maxTokens = 2048;
          pf = await execPair(maxTokens);
          validCount = pf.filter((x) => x.parsed.status === "valid").length;
        }
        return { pf, validCount, maxTokens, sendTemp, apiMode };
      };

      let chosen = null;
      let lastPreflightErr = null;
      const modesToTry = [target.apiMode];
      if (target.fallbackApiMode) modesToTry.push(target.fallbackApiMode);

      for (const apiMode of modesToTry) {
        try {
          const attemptRes = await tryApiModePreflight(apiMode);
          consecutiveBillingErrors = 0;
          if (attemptRes.validCount > 0) {
            chosen = attemptRes;
            break;
          }
          lastPreflightErr = new Error(`0/2 valid under ${apiMode}`);
        } catch (err) {
          lastPreflightErr = err;
          if (isBillingExhaustionError(err)) {
            consecutiveBillingErrors++;
            if (consecutiveBillingErrors >= 2) {
              console.log(`[billing-abort] Account-wide billing exhaustion detected: ${err.message}`);
              return;
            }
          }
          // If 400/404 and fallback exists, continue loop to try fallbackApiMode
          if (target.fallbackApiMode && apiMode === target.apiMode) {
            continue;
          }
        }
      }

      if (!chosen) {
        modelsSkipped++;
        console.log(`[skip] ${canonicalId} (${target.cfModel}): ${lastPreflightErr?.message ?? "preflight failed"}`);
        if (consecutiveBillingErrors >= 2) break;
        continue;
      }

      const validPf = chosen.pf.filter((x) => x.parsed.status === "valid");
      const avgOut =
        validPf.reduce((acc, x) => acc + (x.res.usage.output_tokens ?? 16), 0) / validPf.length;

      let suite;
      let langs;
      let reps;
      let effectiveMaxTokens = chosen.maxTokens;
      if (mode === "stealth") {
        suite = impSuite;
        langs = ["en", "zh"];
        reps = outPricePerM >= 10 || avgOut > 250 ? 2 : 4;
        effectiveMaxTokens = Math.max(effectiveMaxTokens, 64);
      } else {
        suite = stdSuite;
        if (outPricePerM >= 20) {
          langs = avgOut > 180 ? ["en"] : ["en", "zh"];
          reps = 3;
        } else if (outPricePerM >= 8) {
          langs = avgOut > 250 ? ["en"] : ["en", "zh"];
          reps = 3;
        } else {
          langs = ["en", "zh"];
          reps = avgOut > 250 ? 3 : 6;
        }
      }

      const jobs = [];
      for (const taskId of Object.keys(suite.tasks)) {
        const task = suite.tasks[taskId];
        for (const lang of langs) {
          const sys = suite.systemPrompts[task.format]?.[lang] || suite.systemPrompts.hex[lang];
          const usr = task.prompts[lang];
          for (let rep = 1; rep <= reps; rep++) {
            const trialKey = `${canonicalId}|${taskId}|${lang}|T1.0|r${rep}`;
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
        console.log(`[resume] ${canonicalId}: all cells already collected`);
        continue;
      }

      const shuffled = seededShuffle(jobs, 20261126 + mIdx);
      let nextIdx = 0;
      let modelValid = 0;
      let modelFailed = 0;
      let sendTemperature = chosen.sendTemp;
      let billingAborted = false;

      const worker = async () => {
        while (true) {
          if (billingAborted) return;
          const idx = nextIdx++;
          if (idx >= shuffled.length) return;
          const job = shuffled[idx];
          try {
            const res = await callCloudflare(
              apiToken,
              acct,
              target,
              chosen.apiMode,
              job.sys,
              job.usr,
              {
                maxTokens: effectiveMaxTokens,
                sendTemperature,
                onTemperatureUnsupported: () => {
                  sendTemperature = false;
                },
              }
            );
            const parsed = parseColorResponse(res.raw_text, job.format, res.explicit_reasoning);
            const record = {
              trial_key: job.trialKey,
              timestamp_utc: new Date().toISOString(),
              target_id: canonicalId,
              protocol: chosen.apiMode,
              claimed_model: canonicalId,
              cf_model: target.cfModel,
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
          } catch (err) {
            modelFailed++;
            if (isBillingExhaustionError(err)) {
              billingAborted = true;
              console.log(`[billing-abort] ${canonicalId} hit billing limit: ${err.message}`);
              return;
            }
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, shuffled.length) }, () => worker())
      );
      modelsProbed++;
      console.log(
        `[${modelsProbed}] ${canonicalId} (${chosen.apiMode}, avgOut=${avgOut.toFixed(0)}): jobs=${shuffled.length} | valid=${modelValid} | failed=${modelFailed}`
      );
      if (billingAborted) break;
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
    concurrency: { type: "string", default: "5" },
  },
  strict: true,
});

if (values["plan-shards"]) {
  planShards();
} else if (values.manifest && values.output) {
  const mode = values.mode === "stealth" ? "stealth" : "standard";
  const concurrency = Math.max(1, Number(values.concurrency) || 5);
  await runManifestCollection(
    path.resolve(ROOT, values.manifest),
    path.resolve(ROOT, values.output),
    mode,
    concurrency
  );
} else {
  console.error(
    "Usage:\n  node scripts/collect-cloudflare-expansion.mjs --plan-shards\n  node scripts/collect-cloudflare-expansion.mjs --manifest <path> --output <jsonl> [--mode standard|stealth] [--concurrency 5]"
  );
  process.exit(1);
}
