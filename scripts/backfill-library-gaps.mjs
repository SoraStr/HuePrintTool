#!/usr/bin/env node
/**
 * Targeted OpenRouter gap backfiller for HuePrint reference-library.json.
 *
 * Fills ONLY missing or under-sampled (<2 valid samples) cells across:
 *   1. Standard 4-language battery: 10 tasks x 4 langs (en, zh, ru, ar)
 *   2. Stealth implicit_css battery: 8 tasks x 2 langs (en, zh)
 *
 * Outputs resumable JSONL shards compatible with `scripts/build-reference-library.mjs`:
 *   - corpus/openrouter_backfill_4lang.jsonl
 *   - corpus/openrouter_backfill_stealth.jsonl
 *
 * Usage:
 *   node scripts/backfill-library-gaps.mjs --dry-run
 *   OPENROUTER_API_KEY=... node scripts/backfill-library-gaps.mjs [--budget-cap 14.5] [--model-concurrency 4] [--job-concurrency 6]
 *
 * Reads OPENROUTER_API_KEY from environment (never hardcoded, never logged).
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

const STD_LANGS = ["en", "zh", "ru", "ar"];
const IMP_LANGS = ["en", "zh"];

// Exact-checkpoint OpenRouter ID aliases only (never cross-map different checkpoints/quantizations).
const SAFE_OR_MAP = {
  "google/gemini-3.1-pro": "google/gemini-3.1-pro-preview",
  "meta/llama-3.2-3b-instruct": "meta-llama/llama-3.2-3b-instruct",
  "x-ai/grok-4.20-reasoning": "x-ai/grok-4.20",
};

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

function scrubOrSecrets(text) {
  return String(text || "")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/\b(?:sk-or-v1-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,})\b/g, "[REDACTED]");
}

class HttpErr extends Error {
  constructor(status, body, retryAfterSec = null) {
    super(`HTTP ${status}: ${scrubOrSecrets(String(body || "").slice(0, 240))}`);
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

async function checkBudget(apiKey) {
  try {
    const [keyRes, credRes] = await Promise.all([
      fetch(OR_AUTH_URL, { headers: { Authorization: `Bearer ${apiKey}` } }),
      fetch("https://openrouter.ai/api/v1/credits", {
        headers: { Authorization: `Bearer ${apiKey}` },
      }).catch(() => null),
    ]);
    let usage = null;
    let limit = null;
    let remaining = null;
    if (keyRes.ok) {
      const d = (await keyRes.json())?.data || {};
      usage = typeof d.usage === "number" ? d.usage : null;
      limit = typeof d.limit === "number" ? d.limit : null;
      remaining = typeof d.limit_remaining === "number" ? d.limit_remaining : null;
    }
    if (credRes && credRes.ok) {
      const c = (await credRes.json())?.data || {};
      if (typeof c.total_credits === "number" && typeof c.total_usage === "number") {
        const acctRem = Math.max(0, c.total_credits - c.total_usage);
        remaining = remaining != null ? Math.min(remaining, acctRem) : acctRem;
      }
    }
    return { usage, limit, remaining };
  } catch {
    return null;
  }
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

async function callOpenRouter(apiKey, orModelId, systemPrompt, userPrompt, opts) {
  const body = {
    model: orModelId,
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

  for (let attempt = 1; attempt <= 4; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 50000);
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
        const ra = Number(resp.headers.get("retry-after"));
        throw new HttpErr(resp.status, text, Number.isFinite(ra) ? ra : null);
      }
      const parsedJson = JSON.parse(text);
      return { ...extractOpenRouterCompletion(parsedJson, orModelId), latencyMs };
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof HttpErr && [400, 401, 402, 403, 404, 410].includes(err.status)) {
        throw err;
      }
      if (attempt < 4) {
        const waitMs =
          err instanceof HttpErr && err.retryAfterSec
            ? Math.min(15000, err.retryAfterSec * 1000)
            : Math.pow(1.8, attempt) * 450 + Math.random() * 300;
        await sleep(waitMs);
        continue;
      }
      throw err;
    }
  }
}

function loadCompletedKeys(filePath) {
  const done = new Set();
  const validByCell = new Map(); // `${canonicalId}|${taskId}|${lang}` -> count
  if (!fs.existsSync(filePath)) return { done, validByCell };
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const ln of lines) {
    if (!ln.trim()) continue;
    try {
      const obj = JSON.parse(ln);
      if (obj.trial_key && !done.has(obj.trial_key)) {
        done.add(obj.trial_key);
        if (obj.parsed?.status === "valid" && obj.target_id && obj.task_id && obj.lang) {
          const k = `${obj.target_id}|${obj.task_id}|${obj.lang}`;
          validByCell.set(k, (validByCell.get(k) || 0) + 1);
        }
      }
    } catch {
      // ignore truncated tail line
    }
  }
  return { done, validByCell };
}

async function buildPlan(stdOutPath, impOutPath) {
  const lib = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "reference-library.json"), "utf8"));
  const prompts = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "prompts.json"), "utf8"));
  const stdTasks = Object.keys(prompts.standard.tasks);
  const impTasks = Object.keys(prompts.implicit_css.tasks);

  const res = await fetch(OR_MODELS_URL);
  if (!res.ok) throw new Error(`Failed to fetch OpenRouter models: HTTP ${res.status}`);
  const orData = (await res.json()).data || [];
  const orById = new Map(orData.map((m) => [m.id.toLowerCase(), m]));

  const stdPrev = loadCompletedKeys(stdOutPath);
  const impPrev = loadCompletedKeys(impOutPath);

  const plan = [];
  const unmatched = [];

  for (const m of lib.models) {
    const cands = [m.id, ...(m.aliases || []), SAFE_OR_MAP[m.id]].filter(Boolean);
    let orModel = null;
    for (const c of cands) {
      const hit = orById.get(String(c).toLowerCase());
      if (hit) {
        orModel = hit;
        break;
      }
    }
    if (!orModel) {
      unmatched.push(m.id);
      continue;
    }

    const inP = Math.max(0, Number(orModel.pricing?.prompt || 0));
    const outP = Math.max(0, Number(orModel.pricing?.completion || 0));
    const reqP = Math.max(0, Number(orModel.pricing?.request || 0));
    const outPerM = outP * 1e6;

    // Cells that already have >= 2 valid samples in reference-library.json are complete for u_reg_clipped.
    const stdCellsNeeded = [];
    for (const tid of stdTasks) {
      for (const lang of STD_LANGS) {
        const ck = `${tid}|${lang}`;
        const existingLibValid = m.cells?.[ck]?.rgb?.length || 0;
        const prevValid = stdPrev.validByCell.get(`${m.id}|${ck}`) || 0;
        if (existingLibValid >= 2 || prevValid >= 2) continue;
        stdCellsNeeded.push({ taskId: tid, lang });
      }
    }

    const impCellsNeeded = [];
    for (const tid of impTasks) {
      for (const lang of IMP_LANGS) {
        const ck = `${tid}|${lang}`;
        const existingLibValid = m.implicitCells?.[ck]?.rgb?.length || 0;
        const prevValid = impPrev.validByCell.get(`${m.id}|${ck}`) || 0;
        if (existingLibValid >= 2 || prevValid >= 2) continue;
        impCellsNeeded.push({ taskId: tid, lang });
      }
    }

    if (stdCellsNeeded.length === 0 && impCellsNeeded.length === 0) continue;

    // 3 reps gives a safety margin against occasional parse failures; cap ultra-expensive models to 2 reps.
    const baseReps = outPerM >= 25 || reqP >= 0.004 ? 2 : 3;
    const estCalls = (stdCellsNeeded.length + impCellsNeeded.length) * baseReps;
    const estCostUsd = estCalls * (70 * inP + 35 * outP + reqP);

    plan.push({
      canonicalId: m.id,
      orModelId: orModel.id,
      inP,
      outP,
      reqP,
      inPerM: inP * 1e6,
      outPerM,
      baseReps,
      stdCellsNeeded,
      impCellsNeeded,
      estCalls,
      estCostUsd,
    });
  }

  // Cheapest models first so budget maximizes total 100%-complete models.
  plan.sort((a, b) => a.estCostUsd - b.estCostUsd || a.canonicalId.localeCompare(b.canonicalId));
  return { plan, unmatched, prompts, stdPrev, impPrev };
}

async function runBackfill(opts) {
  const stdOutPath = path.join(CORPUS_DIR, "openrouter_backfill_4lang.jsonl");
  const impOutPath = path.join(CORPUS_DIR, "openrouter_backfill_stealth.jsonl");
  fs.mkdirSync(CORPUS_DIR, { recursive: true });

  const { plan, unmatched, prompts, stdPrev, impPrev } = await buildPlan(stdOutPath, impOutPath);
  const totalStdCells = plan.reduce((a, x) => a + x.stdCellsNeeded.length, 0);
  const totalImpCells = plan.reduce((a, x) => a + x.impCellsNeeded.length, 0);
  const totalEstCalls = plan.reduce((a, x) => a + x.estCalls, 0);
  const totalEstUsd = plan.reduce((a, x) => a + x.estCostUsd, 0);

  console.log(
    `[plan] modelsToBackfill=${plan.length} | unmatched=${unmatched.length} | stdCells=${totalStdCells} | impCells=${totalImpCells} | estCalls=${totalEstCalls} | estBaseUsd=$${totalEstUsd.toFixed(3)}`
  );
  if (unmatched.length > 0) {
    console.log(`[plan] unmatched (${unmatched.length}): ${unmatched.join(", ")}`);
  }
  if (opts.dryRun) {
    console.log("[dry-run] First 10 (cheapest) and last 10 (most expensive):");
    for (const p of [...plan.slice(0, 10), ...plan.slice(-10)]) {
      console.log(
        `  ${p.canonicalId} -> ${p.orModelId} | std=${p.stdCellsNeeded.length} imp=${p.impCellsNeeded.length} reps=${p.baseReps} est=$${p.estCostUsd.toFixed(4)}`
      );
    }
    return;
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY environment variable is required");
  }

  const stdStream = fs.createWriteStream(stdOutPath, { flags: "a", encoding: "utf8" });
  const impStream = fs.createWriteStream(impOutPath, { flags: "a", encoding: "utf8" });
  const stdSuite = prompts.standard;
  const impSuite = prompts.implicit_css;

  let stopRequested = false;
  let stopReason = "";
  let modelsDone = 0;
  let modelsSkipped = 0;
  let totalRows = 0;
  let totalValid = 0;
  let totalFailed = 0;
  let lastBudgetCheckAt = 0;
  let budgetCheckInFlight = null;

  async function ensureWithinBudget(force = false) {
    if (stopRequested) return false;
    const now = Date.now();
    if (!force && now - lastBudgetCheckAt < 12000) return true;
    if (budgetCheckInFlight) return budgetCheckInFlight;
    budgetCheckInFlight = (async () => {
      const b = await checkBudget(apiKey);
      lastBudgetCheckAt = Date.now();
      if (b) {
        const usageStr = b.usage != null ? `$${b.usage.toFixed(4)}` : "n/a";
        const remStr = b.remaining != null ? `$${b.remaining.toFixed(4)}` : "n/a";
        console.log(
          `[budget] usage=${usageStr} remaining=${remStr} cap=$${opts.budgetCap.toFixed(2)} | modelsDone=${modelsDone}/${plan.length} rows=${totalRows} valid=${totalValid}`
        );
        if (
          (b.usage != null && b.usage >= opts.budgetCap) ||
          (b.remaining != null && b.remaining <= 0.25)
        ) {
          stopRequested = true;
          stopReason = `budget cap reached (usage=${usageStr}, remaining=${remStr})`;
          return false;
        }
      }
      return true;
    })();
    try {
      return await budgetCheckInFlight;
    } finally {
      budgetCheckInFlight = null;
    }
  }

  await ensureWithinBudget(true);

  let nextModelIdx = 0;

  async function processModel(item, mIdx) {
    if (stopRequested) return;
    const okBudget = await ensureWithinBudget(false);
    if (!okBudget) return;

    // 1-call preflight to detect reasoning behavior & real token consumption
    let callOpts = { maxTokens: 64, reasoning: { enabled: false } };
    const preflightTask = stdSuite.tasks.hex_random;
    const pfSys = stdSuite.systemPrompts[preflightTask.format].en;
    const pfUsr = preflightTask.prompts.en;

    const tryPreflight = async (cOpts) => {
      const res = await callOpenRouter(apiKey, item.orModelId, pfSys, pfUsr, cOpts);
      const parsed = parseColorResponse(res.raw_text, preflightTask.format, res.explicit_reasoning);
      return { res, parsed };
    };

    let pf = null;
    let pfErr = null;
    try {
      pf = await tryPreflight(callOpts);
    } catch (err) {
      pfErr = err;
      if (err instanceof HttpErr && err.status === 402) {
        stopRequested = true;
        stopReason = "HTTP 402 payment/credit limit reached";
        return;
      }
      if (!(err instanceof HttpErr && err.status === 400)) {
        modelsSkipped++;
        console.log(`[skip] ${item.canonicalId}: preflight error (${err.message})`);
        return;
      }
    }

    if (pfErr || !pf || pf.parsed.status !== "valid") {
      callOpts = { maxTokens: 1024 };
      try {
        pf = await tryPreflight(callOpts);
      } catch (err) {
        if (err instanceof HttpErr && err.status === 402) {
          stopRequested = true;
          stopReason = "HTTP 402 payment/credit limit reached";
          return;
        }
        modelsSkipped++;
        console.log(`[skip] ${item.canonicalId}: preflight retry failed (${err.message})`);
        return;
      }
      if (
        pf.parsed.status !== "valid" &&
        !pf.parsed.visible_text &&
        (pf.parsed.has_reasoning_trace ||
          (pf.res.usage.reasoning_tokens ?? 0) > 0 ||
          pf.res.finish_reason === "length") &&
        item.outPerM <= 25
      ) {
        callOpts = { maxTokens: 2048 };
        try {
          pf = await tryPreflight(callOpts);
        } catch (err) {
          if (err instanceof HttpErr && err.status === 402) {
            stopRequested = true;
            stopReason = "HTTP 402 payment/credit limit reached";
            return;
          }
          modelsSkipped++;
          console.log(`[skip] ${item.canonicalId}: preflight 2048 failed (${err.message})`);
          return;
        }
      }
    }

    if (!pf || pf.parsed.status !== "valid") {
      modelsSkipped++;
      console.log(`[skip] ${item.canonicalId}: preflight invalid (${pf?.parsed?.status || "none"})`);
      return;
    }

    // Re-estimate real per-call cost based on measured preflight output tokens
    const measIn = pf.res.usage.input_tokens ?? 65;
    const measOut = pf.res.usage.output_tokens ?? 20;
    const realCallUsd = measIn * item.inP + measOut * item.outP + item.reqP;
    // Dynamically adjust reps if model actually used heavy reasoning tokens and is expensive
    const reps = realCallUsd > 0.004 ? 2 : item.baseReps;
    const totalNeededCells = item.stdCellsNeeded.length + item.impCellsNeeded.length;
    const estModelRealUsd = totalNeededCells * reps * realCallUsd;
    if (estModelRealUsd > 1.8) {
      modelsSkipped++;
      console.log(
        `[skip-cost] ${item.canonicalId}: measured out=${measOut} tok -> est $${estModelRealUsd.toFixed(3)} > $1.80 safety cap`
      );
      return;
    }

    const jobs = [];
    for (const c of item.stdCellsNeeded) {
      const task = stdSuite.tasks[c.taskId];
      const sys = stdSuite.systemPrompts[task.format]?.[c.lang] || stdSuite.systemPrompts.hex[c.lang];
      const usr = task.prompts[c.lang];
      const existingPrevValid = stdPrev.validByCell.get(`${item.canonicalId}|${c.taskId}|${c.lang}`) || 0;
      const neededNow = Math.max(1, reps - existingPrevValid);
      let added = 0;
      for (let rep = 1; rep <= 9 && added < neededNow; rep++) {
        const trialKey = `${item.canonicalId}|${c.taskId}|${c.lang}|T1.0|bf_r${rep}`;
        if (stdPrev.done.has(trialKey)) continue;
        added++;
        jobs.push({
          kind: "standard",
          trialKey,
          taskId: c.taskId,
          format: task.format,
          condition: task.condition,
          lang: c.lang,
          rep,
          sys,
          usr,
          callOpts: { ...callOpts },
        });
      }
    }

    const stealthCallOpts = {
      ...callOpts,
      maxTokens: Math.max(callOpts.maxTokens, 128),
    };
    for (const c of item.impCellsNeeded) {
      const task = impSuite.tasks[c.taskId];
      const sys = impSuite.systemPrompts[task.format]?.[c.lang] || impSuite.systemPrompts.hex[c.lang];
      const usr = task.prompts[c.lang];
      const existingPrevValid = impPrev.validByCell.get(`${item.canonicalId}|${c.taskId}|${c.lang}`) || 0;
      const neededNow = Math.max(1, reps - existingPrevValid);
      let added = 0;
      for (let rep = 1; rep <= 9 && added < neededNow; rep++) {
        const trialKey = `${item.canonicalId}|${c.taskId}|${c.lang}|T1.0|bf_r${rep}`;
        if (impPrev.done.has(trialKey)) continue;
        added++;
        jobs.push({
          kind: "stealth",
          trialKey,
          taskId: c.taskId,
          format: task.format,
          condition: task.condition,
          lang: c.lang,
          rep,
          sys,
          usr,
          callOpts: stealthCallOpts,
        });
      }
    }

    if (jobs.length === 0) {
      modelsDone++;
      return;
    }

    const shuffled = seededShuffle(jobs, 20261130 + mIdx);
    let nextJob = 0;
    let mValid = 0;
    let mFailed = 0;
    let mRows = 0;

    const jobWorker = async () => {
      while (!stopRequested) {
        const jIdx = nextJob++;
        if (jIdx >= shuffled.length) return;
        const job = shuffled[jIdx];
        try {
          const res = await callOpenRouter(apiKey, item.orModelId, job.sys, job.usr, job.callOpts);
          const parsed = parseColorResponse(res.raw_text, job.format, res.explicit_reasoning);
          const record = {
            trial_key: job.trialKey,
            timestamp_utc: new Date().toISOString(),
            target_id: item.canonicalId,
            protocol: "cc",
            claimed_model: item.canonicalId,
            reported_model: res.reported_model,
            provider: res.provider,
            task_id: job.taskId,
            condition: job.condition,
            format: job.format,
            lang: job.lang,
            temperature: 1.0,
            rep: job.rep,
            parity: job.rep % 2 === 1 ? "odd" : "even",
            latency_ms: res.latencyMs,
            usage: res.usage,
            raw_text: res.raw_text,
            explicit_reasoning: res.explicit_reasoning,
            parsed,
          };
          const line = JSON.stringify(record) + "\n";
          if (job.kind === "stealth") {
            impStream.write(line);
            impPrev.done.add(job.trialKey);
          } else {
            stdStream.write(line);
            stdPrev.done.add(job.trialKey);
          }
          mRows++;
          totalRows++;
          if (parsed.status === "valid") {
            mValid++;
            totalValid++;
          }
        } catch (err) {
          mFailed++;
          totalFailed++;
          if (err instanceof HttpErr && err.status === 402) {
            const b = await checkBudget(apiKey);
            if (!b || (b.remaining != null && b.remaining <= 0.35)) {
              stopRequested = true;
              stopReason = "HTTP 402 payment/credit limit reached";
            }
            return;
          }
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(opts.jobConcurrency, shuffled.length) }, () => jobWorker())
    );

    modelsDone++;
    console.log(
      `[model ${modelsDone}/${plan.length}] ${item.canonicalId} (outTok~${measOut}, reps=${reps}): jobs=${shuffled.length} written=${mRows} valid=${mValid} fail=${mFailed}`
    );
  }

  try {
    const modelWorker = async () => {
      while (!stopRequested) {
        const idx = nextModelIdx++;
        if (idx >= plan.length) return;
        await processModel(plan[idx], idx);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(opts.modelConcurrency, plan.length) }, () => modelWorker())
    );
  } finally {
    await Promise.all([
      new Promise((resolve) => stdStream.end(resolve)),
      new Promise((resolve) => impStream.end(resolve)),
    ]);
  }

  const finalBudget = await checkBudget(apiKey);
  console.log(
    `[DONE] modelsDone=${modelsDone}/${plan.length} skipped=${modelsSkipped} rows=${totalRows} valid=${totalValid} failed=${totalFailed} stopReason=${stopReason || "completed"} finalUsage=${finalBudget?.usage != null ? "$" + finalBudget.usage.toFixed(4) : "n/a"}`
  );
}

const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    "budget-cap": { type: "string", default: "14.5" },
    "model-concurrency": { type: "string", default: "5" },
    "job-concurrency": { type: "string", default: "6" },
  },
  strict: true,
});

await runBackfill({
  dryRun: Boolean(values["dry-run"]),
  budgetCap: Math.max(0.1, Number(values["budget-cap"]) || 14.5),
  modelConcurrency: Math.max(1, Math.min(10, Number(values["model-concurrency"]) || 5)),
  jobConcurrency: Math.max(1, Math.min(12, Number(values["job-concurrency"]) || 6)),
});
