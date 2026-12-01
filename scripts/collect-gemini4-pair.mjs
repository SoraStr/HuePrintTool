#!/usr/bin/env node
/**
 * Collect complete 4-language (40 cells) + Stealth implicit_css (16 cells)
 * reference baselines on OpenRouter for `google/gemini-4-carbon` and `google/gemini-4-hydrogen`.
 *
 * Reads OPENROUTER_API_KEY from environment (never hardcoded, never logged).
 * Writes resumable JSONL to `corpus/openrouter_gemini4_carbon_hydrogen.jsonl`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseColorResponse } from "../dist/core/parser.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const CORPUS_DIR = path.join(ROOT, "corpus");
const OUT_FILE = path.join(CORPUS_DIR, "openrouter_gemini4_carbon_hydrogen.jsonl");

const OR_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
const OR_CREDITS_URL = "https://openrouter.ai/api/v1/credits";

const MODELS = ["google/gemini-4-carbon", "google/gemini-4-hydrogen"];
const TARGET_REPS = 6;
const CONCURRENCY = 12;

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error("Missing OPENROUTER_API_KEY environment variable.");
  process.exit(1);
}

fs.mkdirSync(CORPUS_DIR, { recursive: true });

const promptsData = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "prompts.json"), "utf8"));
const stdSuite = promptsData.standard;
const impSuite = promptsData.implicit_css;

const existingKeys = new Set();
if (fs.existsSync(OUT_FILE)) {
  for (const line of fs.readFileSync(OUT_FILE, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r.parsed?.status === "valid" && r.trial_key) {
        existingKeys.add(r.trial_key);
      }
    } catch {}
  }
}

async function getRemainingCredits() {
  try {
    const res = await fetch(OR_CREDITS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return null;
    const d = (await res.json())?.data;
    if (d && typeof d.total_credits === "number" && typeof d.total_usage === "number") {
      return Number((d.total_credits - d.total_usage).toFixed(4));
    }
  } catch {}
  return null;
}

async function callOpenRouter(model, systemPrompt, userPrompt, maxTokens) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const t0 = performance.now();
    try {
      const res = await fetch(OR_CHAT_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          temperature: 1.0,
          max_tokens: maxTokens,
          reasoning: { effort: "minimal" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
      });
      const latencyMs = Math.round(performance.now() - t0);
      const text = await res.text();
      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && attempt < 4) {
          await new Promise((r) => setTimeout(r, 400 * attempt + Math.random() * 250));
          continue;
        }
        const cleanErr = text
          .slice(0, 200)
          .split(apiKey)
          .join("[REDACTED]")
          .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
          .replace(/\b(?:sk-or-v1-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,})\b/g, "[REDACTED]");
        throw new Error(`HTTP ${res.status}: ${cleanErr}`);
      }
      const j = JSON.parse(text);
      const choice = j.choices?.[0] || {};
      const msg = choice.message || {};
      const rawText = typeof msg.content === "string" ? msg.content : "";
      const explicitReasoning =
        typeof msg.reasoning === "string"
          ? msg.reasoning
          : typeof msg.reasoning_content === "string"
            ? msg.reasoning_content
            : "";
      const u = j.usage || {};
      return {
        reportedModel: j.model || model,
        provider: j.provider || null,
        latencyMs,
        rawText,
        explicitReasoning,
        usage: {
          input_tokens: u.prompt_tokens ?? null,
          output_tokens: u.completion_tokens ?? null,
          reasoning_tokens: u.completion_tokens_details?.reasoning_tokens ?? null,
          cached_tokens: u.prompt_tokens_details?.cached_tokens ?? null,
          neurons: null,
        },
      };
    } catch (err) {
      lastErr = err;
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }
  throw lastErr;
}

function buildAllWaveJobs(rep) {
  const jobs = [];
  for (const model of MODELS) {
    // 1. 40 Standard 4-language cells
    for (const [taskId, task] of Object.entries(stdSuite.tasks)) {
      for (const lang of ["en", "zh", "ru", "ar"]) {
        const trialKey = `${model}|${taskId}|${lang}|T1.0|g4_r${rep}`;
        if (existingKeys.has(trialKey)) continue;
        jobs.push({
          trialKey,
          model,
          taskId,
          condition: task.condition,
          format: task.format,
          lang,
          rep,
          maxTokens: 384,
          systemPrompt: stdSuite.systemPrompts[task.format][lang],
          userPrompt: task.prompts[lang],
        });
      }
    }
    // 2. 16 Stealth implicit_css cells
    for (const [taskId, task] of Object.entries(impSuite.tasks)) {
      for (const lang of ["en", "zh"]) {
        const trialKey = `${model}|${taskId}|${lang}|T1.0|g4_r${rep}`;
        if (existingKeys.has(trialKey)) continue;
        jobs.push({
          trialKey,
          model,
          taskId,
          condition: task.condition || "implicit_ui",
          format: task.format,
          lang,
          rep,
          maxTokens: 640,
          systemPrompt: impSuite.systemPrompts[task.format][lang],
          userPrompt: task.prompts[lang],
        });
      }
    }
  }
  return jobs;
}

const outStream = fs.createWriteStream(OUT_FILE, { flags: "a" });
let totalWritten = 0;
let totalValid = 0;
let totalFailed = 0;

const startCred = await getRemainingCredits();
console.log(`Starting Gemini 4 Carbon & Hydrogen collection (existing valid=${existingKeys.size}, credits_remaining=$${startCred})`);

for (let rep = 1; rep <= TARGET_REPS; rep++) {
  const rem = await getRemainingCredits();
  if (rem !== null && rem < 0.08) {
    console.log(`Stopping cleanly before rep ${rep}: remaining credits $${rem} < $0.08 reserve.`);
    break;
  }
  const jobs = buildAllWaveJobs(rep);
  if (jobs.length === 0) {
    console.log(`Wave rep=${rep}: already complete, skipping.`);
    continue;
  }
  console.log(`Wave rep=${rep}: running ${jobs.length} probes (credits_remaining=$${rem})...`);
  let idx = 0;
  let waveValid = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (true) {
      const i = idx++;
      if (i >= jobs.length) return;
      const job = jobs[i];
      try {
        const res = await callOpenRouter(job.model, job.systemPrompt, job.userPrompt, job.maxTokens);
        const parsed = parseColorResponse(res.rawText, job.format, res.explicitReasoning);
        const record = {
          trial_key: job.trialKey,
          timestamp_utc: new Date().toISOString(),
          target_id: job.model,
          protocol: "cc",
          claimed_model: job.model,
          reported_model: res.reportedModel,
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
          raw_text: res.rawText,
          explicit_reasoning: res.explicitReasoning,
          parsed,
        };
        outStream.write(JSON.stringify(record) + "\n");
        totalWritten++;
        if (parsed.status === "valid") {
          totalValid++;
          waveValid++;
        }
      } catch (err) {
        totalFailed++;
        console.error(`  [ERR] ${job.trialKey}: ${err.message}`);
      }
    }
  });
  await Promise.all(workers);
  console.log(`  Wave rep=${rep} done: valid=${waveValid}/${jobs.length}`);
}

await new Promise((resolve) => outStream.end(resolve));
const endCred = await getRemainingCredits();
console.log(
  `Collection finished! written=${totalWritten}, valid=${totalValid}, failed=${totalFailed}, credits_remaining=$${endCred}`
);
