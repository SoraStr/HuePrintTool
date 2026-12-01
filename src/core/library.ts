import { isValidParsedColorResponse, parseColorResponse } from "./parser.js";
import { rgbToHex } from "./metrics.js";
import { matchReferenceModel } from "./modelBinding.js";
import type {
  DemoScenariosData,
  ProbeSample,
  ReferenceCell,
  ReferenceLibraryData,
  ReferenceModel,
  ThresholdsData,
} from "./types.js";

let cachedLibrary: ReferenceLibraryData | null = null;
let cachedThresholds: ThresholdsData | null = null;
let cachedDemos: DemoScenariosData | null = null;

async function readDataJson<T>(filename: string): Promise<T> {
  const url = new URL(`../../data/${filename}`, import.meta.url);
  const fsMod = "node:fs/promises";
  const urlMod = "node:url";
  const fs = (await import(/* @vite-ignore */ fsMod)) as typeof import("node:fs/promises");
  const { fileURLToPath } = (await import(/* @vite-ignore */ urlMod)) as typeof import("node:url");
  const raw = await fs.readFile(fileURLToPath(url), "utf8");
  return JSON.parse(raw) as T;
}

export async function loadReferenceLibrary(): Promise<ReferenceLibraryData> {
  if (cachedLibrary) return cachedLibrary;
  cachedLibrary = await readDataJson<ReferenceLibraryData>("reference-library.json");
  return cachedLibrary;
}

export async function loadThresholds(): Promise<ThresholdsData> {
  if (cachedThresholds) return cachedThresholds;
  cachedThresholds = await readDataJson<ThresholdsData>("thresholds.json");
  return cachedThresholds;
}

export async function loadDemoScenarios(): Promise<DemoScenariosData> {
  if (cachedDemos) return cachedDemos;
  cachedDemos = await readDataJson<DemoScenariosData>("demo-scenarios.json");
  return cachedDemos;
}

export function setReferenceLibraryCache(data: ReferenceLibraryData): void {
  cachedLibrary = data;
}

export function setThresholdsCache(data: ThresholdsData): void {
  cachedThresholds = data;
}

export function setDemoScenariosCache(data: DemoScenariosData): void {
  cachedDemos = data;
}

/**
 * Resolve a user-supplied model name (e.g. "gpt-4o", "openai/gpt-4o", "claude-sonnet-5")
 * against canonical IDs and aliases in the reference library.
 */
export function resolveReferenceModel(
  library: ReferenceLibraryData,
  query: string
): ReferenceModel | null {
  return matchReferenceModel(library.models, query)?.model ?? null;
}

export function samplesToReferenceModel(
  samples: readonly ProbeSample[],
  meta: {
    id: string;
    displayName?: string;
    vendor?: string;
    family?: string;
    sublineage?: string;
    aliases?: string[];
    isCustom?: boolean;
  }
): ReferenceModel {
  const cellsByKey = new Map<string, ProbeSample[]>();
  const implicitByKey = new Map<string, ProbeSample[]>();

  const safeSet = <V>(obj: Record<string, V>, key: string, value: V): void => {
    if (key === "__proto__") {
      Object.defineProperty(obj, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    } else {
      obj[key] = value;
    }
  };
  const safeInc = (obj: Record<string, number>, key: string): void => {
    const prev = Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : 0;
    safeSet(obj, key, prev + 1);
  };

  for (const s of samples) {
    if (Math.abs((s.temperature ?? 1.0) - 1.0) > 1e-4) continue;
    const ck = `${s.task_id}|${s.lang}`;
    const targetMap =
      s.condition === "implicit_ui" || s.task_id.startsWith("imp_") ? implicitByKey : cellsByKey;
    let bucket = targetMap.get(ck);
    if (!bucket) {
      bucket = [];
      targetMap.set(ck, bucket);
    }
    bucket.push(s);
  }

  const buildCellMap = (grouped: Map<string, ProbeSample[]>): Record<string, ReferenceCell> => {
    const out: Record<string, ReferenceCell> = {};
    for (const ck of Array.from(grouped.keys()).sort()) {
      const rows = grouped.get(ck)!;
      const rgb: [number, number, number][] = [];
      const syntaxCounts: Record<string, number> = {};
      const thinkWordCounts: Record<string, number> = {};
      const reasonLenBins: Record<string, number> = {};

      for (const r of rows) {
        const p = isValidParsedColorResponse(r.parsed)
          ? r.parsed
          : parseColorResponse(r.raw_text || "", r.format || "hex", r.explicit_reasoning || "");
        if (p.status !== "valid" || !p.rgb) continue;
        rgb.push([p.rgb[0], p.rgb[1], p.rgb[2]]);

        const syn = p.syntax;
        if (syn && "letter_case" in syn) {
          const sk = `case:${syn.letter_case}|hash:${syn.has_hash !== false ? "True" : "False"}`;
          safeInc(syntaxCounts, sk);
        } else if (syn && "space_after_comma" in syn) {
          const sk = `space:${syn.space_after_comma ? "True" : "False"}`;
          safeInc(syntaxCounts, sk);
        }
        if (p.first_think_word) {
          safeInc(thinkWordCounts, p.first_think_word);
        }
        const rTok = r.usage?.reasoning_tokens;
        const rLen = rTok != null && rTok > 0 ? rTok : p.reasoning_char_len || 0;
        const rBin = rLen === 0 ? "0" : `2^${Math.floor(Math.log2(Math.max(1, rLen)))}`;
        safeInc(reasonLenBins, rBin);
      }

      if (rgb.length > 0) {
        const cell: ReferenceCell = {
          rgb,
          syntaxCounts,
          nTotal: rows.length,
          nValid: rgb.length,
        };
        if (Object.keys(thinkWordCounts).length > 0) cell.thinkWordCounts = thinkWordCounts;
        if (Object.keys(reasonLenBins).length > 0) cell.reasonLenBins = reasonLenBins;
        safeSet(out, ck, cell);
      }
    }
    return out;
  };

  const cells = buildCellMap(cellsByKey);
  const implicitCells = buildCellMap(implicitByKey);
  const primaryCellsForMeta =
    Object.keys(cells).length > 0 ? cells : implicitCells;

  // Extract up to 6 signature swatches (falling back to implicitCells for Stealth-only baselines)
  const swatches: string[] = [];
  const allHexes: Record<string, number> = {};
  for (const c of Object.values(primaryCellsForMeta)) {
    for (const triple of c.rgb) {
      const hx = rgbToHex(triple);
      allHexes[hx] = (allHexes[hx] ?? 0) + 1;
    }
  }
  for (const [hx] of Object.entries(allHexes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    if (swatches.length >= 6) break;
    swatches.push(hx);
  }

  const vendor = meta.vendor ?? (meta.id.includes("/") ? meta.id.split("/")[0] : "custom");
  const model: ReferenceModel = {
    id: meta.id,
    displayName: meta.displayName ?? meta.id,
    aliases: Array.from(new Set([meta.id, ...(meta.aliases ?? [])])),
    vendor,
    family: meta.family ?? vendor,
    sublineage: meta.sublineage ?? meta.id,
    isSingleton: false,
    sources: ["custom"],
    signatureSwatches: swatches,
    cellCount: Object.keys(primaryCellsForMeta).length,
    cells,
    isCustom: meta.isCustom ?? true,
  };
  if (Object.keys(implicitCells).length > 0) {
    model.implicitCells = implicitCells;
  }
  return model;
}

/**
 * Merge one or more user-enrolled custom baselines into a ReferenceLibraryData instance
 * without mutating the original built-in library object.
 * Preserves existing standard or implicit cells when an update only populates the other suite.
 */
export function mergeCustomBaselines(
  baseLibrary: ReferenceLibraryData,
  customModels: readonly ReferenceModel[]
): ReferenceLibraryData {
  if (customModels.length === 0) return baseLibrary;
  const byId = new Map<string, ReferenceModel>();
  for (const m of baseLibrary.models) {
    byId.set(m.id.toLowerCase(), m);
  }
  for (const cm of customModels) {
    const key = cm.id.toLowerCase();
    const prev = byId.get(key);
    let nextModel: ReferenceModel = { ...cm, isCustom: true };
    if (prev) {
      const nextHasStd = Object.keys(nextModel.cells).length > 0;
      const prevHasStd = Object.keys(prev.cells).length > 0;
      const nextHasImp = Boolean(
        nextModel.implicitCells && Object.keys(nextModel.implicitCells).length > 0
      );
      const prevHasImp = Boolean(
        prev.implicitCells && Object.keys(prev.implicitCells).length > 0
      );
      if (!nextHasStd && prevHasStd) {
        nextModel = {
          ...nextModel,
          cells: prev.cells,
          cellCount: Object.keys(prev.cells).length,
          signatureSwatches:
            prev.signatureSwatches.length > 0
              ? prev.signatureSwatches
              : nextModel.signatureSwatches,
        };
      }
      if (!nextHasImp && prevHasImp) {
        nextModel = {
          ...nextModel,
          implicitCells: prev.implicitCells,
        };
      }
    }
    byId.set(key, nextModel);
  }
  const merged = Array.from(byId.values());
  return {
    ...baseLibrary,
    modelCount: merged.length,
    models: merged,
  };
}
