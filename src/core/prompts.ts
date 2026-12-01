import type {
  ProbeCondition,
  ProbeFormat,
  ProbeLang,
  ProbePreset,
  ProbeSample,
  PromptsBatteryData,
} from "./types.js";

let cachedPrompts: PromptsBatteryData | null = null;

async function readJsonRelativeToCore<T>(filename: string): Promise<T> {
  const url = new URL(`../../data/${filename}`, import.meta.url);
  const fsMod = "node:fs/promises";
  const urlMod = "node:url";
  const fs = (await import(/* @vite-ignore */ fsMod)) as typeof import("node:fs/promises");
  const { fileURLToPath } = (await import(/* @vite-ignore */ urlMod)) as typeof import("node:url");
  const raw = await fs.readFile(fileURLToPath(url), "utf8");
  return JSON.parse(raw) as T;
}

/**
 * Load data/prompts.json resolved relative to import.meta.url (works via npx from any cwd).
 */
export async function loadPrompts(): Promise<PromptsBatteryData> {
  if (cachedPrompts) return cachedPrompts;
  cachedPrompts = await readJsonRelativeToCore<PromptsBatteryData>("prompts.json");
  return cachedPrompts;
}

export function setPromptsCache(data: PromptsBatteryData): void {
  cachedPrompts = data;
}

export interface PresetScheduleSpec {
  preset: ProbePreset;
  suite: "standard" | "implicit_css";
  languages: ProbeLang[];
  tasks?: string[];
  repsT1: number;
  repsT0: number;
  repStart: number;
  expectedCalls: number;
}

export const VALID_PROBE_PRESETS: readonly ProbePreset[] = [
  "quick",
  "stage2",
  "standard",
  "deep",
  "stealth",
  "stealth_stage2",
  "standard_stage2",
  "deep_stage2",
] as const;

export function isValidProbePreset(value: unknown): value is ProbePreset {
  return typeof value === "string" && (VALID_PROBE_PRESETS as readonly string[]).includes(value);
}

export function getPresetScheduleSpec(preset: ProbePreset): PresetScheduleSpec {
  switch (preset) {
    case "quick":
      return {
        preset,
        suite: "standard",
        languages: ["en"],
        repsT1: 3,
        repsT0: 0,
        repStart: 1,
        expectedCalls: 30,
      };
    case "stage2":
      return {
        preset,
        suite: "standard",
        languages: ["en"],
        repsT1: 3,
        repsT0: 0,
        repStart: 4,
        expectedCalls: 30,
      };
    case "standard":
      return {
        preset,
        suite: "standard",
        languages: ["en", "zh"],
        repsT1: 3,
        repsT0: 0,
        repStart: 1,
        expectedCalls: 60,
      };
    case "deep":
      return {
        preset,
        suite: "standard",
        languages: ["en", "zh", "ru", "ar"],
        repsT1: 3,
        repsT0: 0,
        repStart: 1,
        expectedCalls: 120,
      };
    case "stealth":
      return {
        preset,
        suite: "implicit_css",
        languages: ["en", "zh"],
        repsT1: 2,
        repsT0: 0,
        repStart: 1,
        expectedCalls: 32,
      };
    case "stealth_stage2":
      return {
        preset,
        suite: "implicit_css",
        languages: ["en", "zh"],
        repsT1: 2,
        repsT0: 0,
        repStart: 3,
        expectedCalls: 32,
      };
    case "standard_stage2":
      return {
        preset,
        suite: "standard",
        languages: ["en", "zh"],
        repsT1: 3,
        repsT0: 0,
        repStart: 4,
        expectedCalls: 60,
      };
    case "deep_stage2":
      return {
        preset,
        suite: "standard",
        languages: ["en", "zh", "ru", "ar"],
        repsT1: 3,
        repsT0: 0,
        repStart: 4,
        expectedCalls: 120,
      };
    default:
      throw new Error(
        `Invalid probe preset "${String(preset)}". Expected one of: ${VALID_PROBE_PRESETS.join(", ")}.`
      );
  }
}

/**
 * Pick the matching Stage-2 continuation preset for a Stage-1 run so standard and
 * stealth suites are never mixed and repetition indices stay strictly disjoint.
 */
export function resolveStage2Preset(
  stage1Preset?: ProbePreset,
  previousSamples?: readonly ProbeSample[]
): ProbePreset {
  if (previousSamples && previousSamples.length > 0) {
    const isStealth = previousSamples.every((s) => String(s.task_id || "").startsWith("imp_"));
    if (isStealth) return "stealth_stage2";
    const langs = new Set(previousSamples.map((s) => String(s.lang || "").toLowerCase()));
    if (langs.has("ru") || langs.has("ar")) return "deep_stage2";
    if (langs.has("zh")) return "standard_stage2";
    return "stage2";
  }
  switch (stage1Preset) {
    case "stealth":
    case "stealth_stage2":
      return "stealth_stage2";
    case "deep":
    case "deep_stage2":
      return "deep_stage2";
    case "standard":
    case "standard_stage2":
      return "standard_stage2";
    default:
      return "stage2";
  }
}

export interface ProbeJob {
  trialKey: string;
  taskId: string;
  format: ProbeFormat;
  condition: ProbeCondition;
  lang: ProbeLang;
  temperature: number;
  rep: number;
  parity: "odd" | "even";
  systemPrompt: string;
  userPrompt: string;
}

function seededShuffle<T>(items: T[], seed: number): T[] {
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
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function buildProbeJobs(
  battery: PromptsBatteryData,
  options: {
    preset?: ProbePreset;
    tasks?: string[];
    languages?: ProbeLang[];
    repsT1?: number;
    repsT0?: number;
    repStart?: number;
    seed?: number;
    targetId?: string;
  } = {}
): ProbeJob[] {
  const preset = options.preset ?? "quick";
  const spec = getPresetScheduleSpec(preset);
  const suite = spec.suite === "implicit_css" ? battery.implicit_css : battery.standard;

  const taskIds =
    options.tasks && options.tasks.length > 0
      ? options.tasks.filter((t) => t in suite.tasks)
      : Object.keys(suite.tasks);

  const languages =
    options.languages && options.languages.length > 0
      ? options.languages.filter((l) => suite.languages.includes(l))
      : spec.languages;

  const repsT1 = options.repsT1 ?? spec.repsT1;
  const repsT0 = options.repsT0 ?? spec.repsT0;
  const repStart = options.repStart ?? spec.repStart;
  const targetId = options.targetId ?? "probe";

  const jobs: ProbeJob[] = [];

  for (const taskId of taskIds) {
    const task = suite.tasks[taskId];
    for (const lang of languages) {
      const systemPrompt = suite.systemPrompts[task.format]?.[lang] ?? suite.systemPrompts.hex[lang];
      const userPrompt = task.prompts[lang];
      if (!systemPrompt || !userPrompt) continue;

      const tempConfigs: Array<[number, number, number]> = [
        [1.0, repsT1, repStart],
        [0.0, repsT0, 1],
      ];
      for (const [temp, count, startIdx] of tempConfigs) {
        for (let offset = 0; offset < count; offset++) {
          const rep = startIdx + offset;
          jobs.push({
            trialKey: `${targetId}|${taskId}|${lang}|T${temp.toFixed(1)}|r${rep}`,
            taskId,
            format: task.format,
            condition: task.condition,
            lang,
            temperature: temp,
            rep,
            parity: rep % 2 === 1 ? "odd" : "even",
            systemPrompt,
            userPrompt,
          });
        }
      }
    }
  }

  return seededShuffle(jobs, options.seed ?? 20260711);
}
