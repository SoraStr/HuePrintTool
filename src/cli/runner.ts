import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  collectProbes,
  compareEndpoints,
  loadDemoScenarios,
  loadReferenceLibrary,
  loadThresholds,
  mergeCustomBaselines,
  redactUrlCredentials,
  resolveReferenceModel,
  resolveStage2Preset,
  samplesToReferenceModel,
  verifyEndpoint,
  resolveModelBinding,
} from "../core/index.js";
import {
  loadCustomBaselines as loadCustomBaselinesFromStore,
  upsertCustomBaselineWithList,
} from "../server/baselines.js";
import {
  getSavedEndpoint,
  loadEndpointStore,
  normalizeStoredProtocol,
  type SavedEndpoint,
} from "./endpoints.js";
import type {
  ApiProtocol,
  CollectResult,
  CollectorProgress,
  CollectorTarget,
  CompareReport,
  DemoScenario,
  Locale,
  ProbePreset,
  ProbeSample,
  ReferenceLibraryData,
  ReferenceModel,
  VerificationReport,
} from "../core/types.js";

export function getHueprintHome(): string {
  return process.env.HUEPRINT_HOME || path.join(os.homedir(), ".hueprint");
}

export function getBaselinesPath(): string {
  return path.join(getHueprintHome(), "baselines.json");
}

export async function loadCustomBaselines(storePath = getBaselinesPath()): Promise<ReferenceModel[]> {
  return loadCustomBaselinesFromStore(storePath);
}

export async function saveCustomBaseline(
  model: ReferenceModel,
  storePath = getBaselinesPath()
): Promise<{ path: string; models: ReferenceModel[] }> {
  const res = await upsertCustomBaselineWithList(model, storePath);
  return { path: res.path, models: res.models };
}

export async function loadMergedLibrary(storePath = getBaselinesPath()): Promise<ReferenceLibraryData> {
  const [builtin, custom] = await Promise.all([loadReferenceLibrary(), loadCustomBaselines(storePath)]);
  return mergeCustomBaselines(builtin, custom);
}

export interface EndpointInput {
  url?: string;
  key?: string;
  model?: string;
  protocol?: ApiProtocol | string;
  accountId?: string;
}

function hasExplicitEndpointEnv(): boolean {
  return Boolean(
    process.env.HUEPRINT_BASE_URL ||
      process.env.OPENAI_BASE_URL ||
      process.env.HUEPRINT_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.OPENROUTER_API_KEY ||
      process.env.CF_API_TOKEN ||
      process.env.CLOUDFLARE_API_TOKEN
  );
}

/**
 * Resolve an endpoint target, layering explicit CLI/form flags > named saved endpoint > env / default saved endpoint.
 */
export async function resolveEndpointTarget(
  input: EndpointInput & {
    endpointName?: string;
    endpointStorePath?: string;
    fallbackToDefault?: boolean;
  }
): Promise<CollectorTarget> {
  let saved: SavedEndpoint | null = null;
  if (input.endpointName?.trim()) {
    saved = await getSavedEndpoint(input.endpointName.trim(), input.endpointStorePath);
    if (!saved) {
      throw new Error(`Saved endpoint "${input.endpointName}" not found`);
    }
  } else if (input.fallbackToDefault && !input.url && !input.key && !hasExplicitEndpointEnv()) {
    const store = await loadEndpointStore(input.endpointStorePath);
    if (store.defaultEndpointId) {
      saved = store.endpoints.find((ep) => ep.id === store.defaultEndpointId) ?? store.endpoints[0] ?? null;
    } else if (store.endpoints.length > 0) {
      saved = store.endpoints[0];
    }
  }

  if (
    saved &&
    input.url?.trim() &&
    !input.key?.trim() &&
    saved.key &&
    input.url.trim().replace(/\/+$/, "") !== saved.url.trim().replace(/\/+$/, "")
  ) {
    throw new Error(
      `Refusing to send stored API key for "${saved.name}" to overridden --url; pass an explicit --key or omit --endpoint.`
    );
  }

  return resolveEndpointFromEnv({
    url: input.url ?? saved?.url,
    key: input.key ?? saved?.key,
    model: (input.model?.trim() ? input.model : undefined) ?? saved?.defaultModel,
    protocol: input.protocol ?? (saved ? normalizeStoredProtocol(saved.protocol) : undefined),
    accountId: input.accountId,
  });
}

export function resolveEndpointFromEnv(input: EndpointInput): CollectorTarget {
  const protocol = (input.protocol || "auto") as ApiProtocol;
  const protoLower = String(protocol).toLowerCase();
  const isAnthropicHint =
    protoLower === "anthropic" ||
    protoLower === "anthropic-messages" ||
    protoLower === "messages";
  const isCloudflareHint =
    protoLower === "cloudflare" ||
    protoLower === "cf" ||
    protoLower === "cloudflare-gateway" ||
    protoLower === "workers-ai" ||
    (input.model ?? "").trim().toLowerCase().startsWith("@cf/");

  const envUrl = process.env.HUEPRINT_BASE_URL || process.env.OPENAI_BASE_URL;
  const defaultUrl = isAnthropicHint ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1";
  const baseUrl = (input.url || envUrl || defaultUrl).trim();

  const apiKey = (
    input.key ??
    process.env.HUEPRINT_API_KEY ??
    (isCloudflareHint ? process.env.CF_API_TOKEN ?? process.env.CLOUDFLARE_API_TOKEN : undefined) ??
    (isAnthropicHint ? process.env.ANTHROPIC_API_KEY : undefined) ??
    process.env.OPENAI_API_KEY ??
    process.env.ANTHROPIC_API_KEY ??
    process.env.OPENROUTER_API_KEY ??
    process.env.CF_API_TOKEN ??
    process.env.CLOUDFLARE_API_TOKEN ??
    ""
  ).trim();

  const accountId = (
    input.accountId ??
    process.env.CF_ACCOUNT_ID ??
    process.env.CLOUDFLARE_ACCOUNT_ID ??
    ""
  ).trim();

  const model = (input.model || "").trim();
  if (!model) {
    throw new Error("Missing required model name (--model)");
  }

  return {
    protocol,
    baseUrl,
    apiKey: apiKey || undefined,
    model,
    ...(accountId ? { accountId } : {}),
  };
}

export function getExitCodeForVerification(report: VerificationReport): number {
  switch (report.verdict) {
    case "match":
      return 0;
    case "suspicious":
    case "unknown":
      return 2;
    case "mismatch":
      return 3;
  }
}

export function getExitCodeForCompare(report: CompareReport): number {
  switch (report.verdict) {
    case "same_model":
      return 0;
    case "drifted":
    case "insufficient_data":
      return 2;
    case "different_model":
      return 3;
  }
}

export interface RunCheckOptions {
  url?: string;
  key?: string;
  /** Request model ID sent to the endpoint (`model` parameter). */
  model?: string;
  endpoint?: string;
  endpointStorePath?: string;
  /** Claimed baseline override; when omitted it is auto-bound from `model`. */
  claimed?: string;
  /** @deprecated alias of `claimed`. */
  ref?: string;
  protocol?: ApiProtocol | string;
  accountId?: string;
  mode?: ProbePreset;
  stage2?: "auto" | "off";
  concurrency?: number;
  locale?: Locale;
  saveReportPath?: string;
  permutations?: number;
  signal?: AbortSignal;
  baselineStorePath?: string;
  onSample?: (sample: ProbeSample, progress: CollectorProgress) => void;
  onError?: (err: Error, trialKey: string) => void;
  onStage2Start?: () => void;
}

export interface RunCheckResult {
  report: VerificationReport;
  samples: ProbeSample[];
  collectResult: CollectResult;
  library: ReferenceLibraryData;
  exitCode: number;
}

export async function runCheck(options: RunCheckOptions): Promise<RunCheckResult> {
  const locale = options.locale ?? "zh-CN";
  const preset = options.mode ?? "quick";
  const target = await resolveEndpointTarget({
    url: options.url,
    key: options.key,
    model: options.model,
    protocol: options.protocol,
    accountId: options.accountId,
    endpointName: options.endpoint,
    endpointStorePath: options.endpointStorePath,
    fallbackToDefault: Boolean(options.endpoint || (!options.url && !options.key)),
  });

  const [library, thresholds] = await Promise.all([
    loadMergedLibrary(options.baselineStorePath),
    loadThresholds(),
  ]);

  let firstError: Error | null = null;
  let collectResult = await collectProbes({
    target,
    preset,
    concurrency: options.concurrency ?? 6,
    signal: options.signal,
    onSample: options.onSample,
    onError: (err, trialKey) => {
      if (!firstError) firstError = err;
      options.onError?.(err, trialKey);
    },
  });

  if (!options.signal?.aborted && collectResult.samples.length === 0 && collectResult.failedCount > 0) {
    throw firstError ?? new Error("All probe requests failed");
  }

  let allSamples = [...collectResult.samples];
  const modelBinding = resolveModelBinding({
    models: library.models,
    requestModelId: target.model,
    claimedOverride: options.claimed ?? options.ref,
  });
  const claimedModel = modelBinding.claimedModelId ?? target.model.trim();

  let report = await verifyEndpoint({
    claimedModel,
    modelBinding,
    samples: allSamples,
    locale,
    library,
    thresholds,
    permutations: options.permutations ?? 999,
    topK: 10,
  });

  if (
    options.stage2 !== "off" &&
    report.recommendStage2 &&
    !options.signal?.aborted
  ) {
    options.onStage2Start?.();
    const s2 = await collectProbes({
      target,
      preset: resolveStage2Preset(preset, allSamples),
      concurrency: options.concurrency ?? 6,
      signal: options.signal,
      onSample: options.onSample,
      onError: options.onError,
    });
    allSamples = [...allSamples, ...s2.samples];
    collectResult = {
      ...s2,
      samples: allSamples,
      totalCalls: collectResult.totalCalls + s2.totalCalls,
      validCount: collectResult.validCount + s2.validCount,
      invalidCount: collectResult.invalidCount + s2.invalidCount,
      failedCount: collectResult.failedCount + s2.failedCount,
      elapsedMs: collectResult.elapsedMs + s2.elapsedMs,
      usageSummary: {
        inputTokens: collectResult.usageSummary.inputTokens + s2.usageSummary.inputTokens,
        outputTokens: collectResult.usageSummary.outputTokens + s2.usageSummary.outputTokens,
        reasoningTokens: collectResult.usageSummary.reasoningTokens + s2.usageSummary.reasoningTokens,
      },
    };
    report = await verifyEndpoint({
      claimedModel,
      modelBinding,
      samples: allSamples,
      locale,
      library,
      thresholds,
      stage: "stage2",
      permutations: options.permutations ?? 999,
      topK: 10,
    });
  }

  if (options.saveReportPath) {
    await saveReportJson(options.saveReportPath, {
      generatedAt: new Date().toISOString(),
      claimedModel,
      target: {
        baseUrl: redactUrlCredentials(target.baseUrl),
        model: target.model,
        protocol: collectResult.protocolUsed,
      },
      report,
      usageSummary: collectResult.usageSummary,
      samples: allSamples,
    });
  }

  return {
    report,
    samples: allSamples,
    collectResult,
    library,
    exitCode: getExitCodeForVerification(report),
  };
}

export async function saveReportJson(filePath: string, payload: unknown): Promise<string> {
  const abs = path.resolve(filePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, JSON.stringify(payload, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  if (process.platform !== "win32") {
    await fs.chmod(abs, 0o600).catch(() => {});
  }
  return abs;
}

export interface RunCompareOptions {
  aUrl?: string;
  aKey?: string;
  aModel?: string;
  aEndpoint?: string;
  aProtocol?: ApiProtocol | string;
  bUrl?: string;
  bKey?: string;
  bModel?: string;
  bEndpoint?: string;
  bProtocol?: ApiProtocol | string;
  endpointStorePath?: string;
  mode?: ProbePreset;
  concurrency?: number;
  locale?: Locale;
  permutations?: number;
  signal?: AbortSignal;
  onSample?: (side: "A" | "B", sample: ProbeSample, progress: CollectorProgress) => void;
  onError?: (side: "A" | "B", err: Error, trialKey: string) => void;
}

export interface RunCompareResult {
  report: CompareReport;
  samplesA: ProbeSample[];
  samplesB: ProbeSample[];
  collectA: CollectResult;
  collectB: CollectResult;
  exitCode: number;
}

export async function runCompare(options: RunCompareOptions): Promise<RunCompareResult> {
  const locale = options.locale ?? "zh-CN";
  const preset = options.mode ?? "quick";
  const [targetA, targetB] = await Promise.all([
    resolveEndpointTarget({
      url: options.aUrl,
      key: options.aKey,
      model: options.aModel,
      protocol: options.aProtocol,
      endpointName: options.aEndpoint,
      endpointStorePath: options.endpointStorePath,
      fallbackToDefault: Boolean(options.aEndpoint || (!options.aUrl && !options.aKey)),
    }),
    resolveEndpointTarget({
      url: options.bUrl,
      key: options.bKey,
      model: options.bModel,
      protocol: options.bProtocol,
      endpointName: options.bEndpoint,
      endpointStorePath: options.endpointStorePath,
      fallbackToDefault: Boolean(options.bEndpoint || (!options.bUrl && !options.bKey)),
    }),
  ]);

  let firstErrorA: Error | null = null;
  let firstErrorB: Error | null = null;

  const [thresholds, collectA, collectB] = await Promise.all([
    loadThresholds(),
    collectProbes({
      target: targetA,
      preset,
      concurrency: options.concurrency ?? 6,
      signal: options.signal,
      onSample: (s, p) => options.onSample?.("A", s, p),
      onError: (err, trialKey) => {
        if (!firstErrorA) firstErrorA = err;
        options.onError?.("A", err, trialKey);
      },
    }),
    collectProbes({
      target: targetB,
      preset,
      concurrency: options.concurrency ?? 6,
      signal: options.signal,
      onSample: (s, p) => options.onSample?.("B", s, p),
      onError: (err, trialKey) => {
        if (!firstErrorB) firstErrorB = err;
        options.onError?.("B", err, trialKey);
      },
    }),
  ]);

  if (!options.signal?.aborted) {
    if (collectA.samples.length === 0 && collectA.failedCount > 0) {
      throw new Error(`Endpoint A failed: ${(firstErrorA as Error | null)?.message ?? "All probe requests failed"}`);
    }
    if (collectB.samples.length === 0 && collectB.failedCount > 0) {
      throw new Error(`Endpoint B failed: ${(firstErrorB as Error | null)?.message ?? "All probe requests failed"}`);
    }
  }

  const report = await compareEndpoints({
    samplesA: collectA.samples,
    samplesB: collectB.samples,
    locale,
    thresholds,
    permutations: options.permutations ?? 999,
  });

  return {
    report,
    samplesA: collectA.samples,
    samplesB: collectB.samples,
    collectA,
    collectB,
    exitCode: getExitCodeForCompare(report),
  };
}

export interface RunDemoOptions {
  scenario?: "match" | "swap" | "downgrade" | "drift";
  stage?: 1 | 2;
  instant?: boolean;
  locale?: Locale;
  permutations?: number;
  baselineStorePath?: string;
  onSample?: (sample: ProbeSample, progress: CollectorProgress) => void;
}

export interface RunDemoResult {
  scenario: DemoScenario;
  report: VerificationReport;
  samples: ProbeSample[];
  library: ReferenceLibraryData;
  exitCode: number;
}

export async function runDemo(options: RunDemoOptions = {}): Promise<RunDemoResult> {
  const locale = options.locale ?? "zh-CN";
  const kind = options.scenario ?? "swap";
  const [demos, library, thresholds] = await Promise.all([
    loadDemoScenarios(),
    loadMergedLibrary(options.baselineStorePath),
    loadThresholds(),
  ]);

  const scenario =
    demos.scenarios.find((s) => s.id === kind || s.kind === kind) ?? demos.scenarios[0];
  if (!scenario) {
    throw new Error(`Demo scenario not found: ${kind}`);
  }

  const samples =
    options.stage === 2
      ? [...scenario.stage1Samples, ...scenario.stage2Samples]
      : [...scenario.stage1Samples];

  if (options.onSample) {
    const start = Date.now();
    let valid = 0;
    let invalid = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.parsed?.status === "valid") valid++;
      else invalid++;
      options.onSample(s, {
        completed: i + 1,
        total: samples.length,
        valid,
        invalid,
        failed: 0,
        latestSample: s,
        elapsedMs: Date.now() - start,
        estimatedInputTokens: (i + 1) * 55,
        estimatedOutputTokens: (i + 1) * 8,
      });
      if (!options.instant) {
        await new Promise((r) => setTimeout(r, 15));
      }
    }
  }

  const report = await verifyEndpoint({
    claimedModel: scenario.claimedModel,
    samples,
    locale,
    library,
    thresholds,
    stage: options.stage === 2 ? "stage2" : "auto",
    permutations: options.permutations ?? 499,
    topK: 10,
  });

  return {
    scenario,
    report,
    samples,
    library,
    exitCode: getExitCodeForVerification(report),
  };
}

export interface RunEnrollOptions {
  url?: string;
  key?: string;
  model?: string;
  endpoint?: string;
  endpointStorePath?: string;
  name: string;
  displayName?: string;
  vendor?: string;
  family?: string;
  protocol?: ApiProtocol | string;
  accountId?: string;
  mode?: ProbePreset;
  concurrency?: number;
  baselineStorePath?: string;
  signal?: AbortSignal;
  onSample?: (sample: ProbeSample, progress: CollectorProgress) => void;
}

export async function runEnroll(options: RunEnrollOptions): Promise<{
  model: ReferenceModel;
  baselinesPath: string;
  collectResult: CollectResult;
}> {
  const target = await resolveEndpointTarget({
    url: options.url,
    key: options.key,
    model: options.model,
    protocol: options.protocol,
    accountId: options.accountId,
    endpointName: options.endpoint,
    endpointStorePath: options.endpointStorePath,
    fallbackToDefault: Boolean(options.endpoint || (!options.url && !options.key)),
  });

  let firstError: Error | null = null;
  const collectResult = await collectProbes({
    target,
    preset: options.mode ?? "standard",
    concurrency: options.concurrency ?? 6,
    signal: options.signal,
    onSample: options.onSample,
    onError: (err) => {
      if (!firstError) firstError = err;
    },
  });

  if (!options.signal?.aborted && collectResult.samples.length === 0 && collectResult.failedCount > 0) {
    throw firstError ?? new Error("All enrollment probe requests failed");
  }

  const refModel = samplesToReferenceModel(collectResult.samples, {
    id: options.name.trim(),
    displayName: options.displayName?.trim() || options.name.trim(),
    vendor: options.vendor?.trim(),
    family: options.family?.trim(),
    aliases: [target.model.trim()],
    isCustom: true,
  });

  const validCellCount =
    Object.keys(refModel.cells).length + Object.keys(refModel.implicitCells ?? {}).length;
  if (validCellCount < 2) {
    throw new Error(
      `Enrollment failed: only ${validCellCount} valid probe cell(s) collected (need at least 2). Baseline not saved.`
    );
  }

  const saved = await saveCustomBaseline(refModel, options.baselineStorePath);
  return {
    model: refModel,
    baselinesPath: saved.path,
    collectResult,
  };
}

export async function runLibraryQuery(options: {
  search?: string;
  show?: string;
  baselineStorePath?: string;
}): Promise<{
  models: ReferenceModel[];
  selected: ReferenceModel | null;
}> {
  const library = await loadMergedLibrary(options.baselineStorePath);
  if (options.show) {
    const resolved = resolveReferenceModel(library, options.show);
    const bySub =
      resolved ??
      library.models.find((m) => m.id.toLowerCase().includes(options.show!.toLowerCase())) ??
      null;
    return { models: library.models, selected: bySub };
  }
  const q = (options.search ?? "").trim().toLowerCase();
  const filtered = q
    ? library.models.filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          m.displayName.toLowerCase().includes(q) ||
          m.vendor.toLowerCase().includes(q) ||
          m.family.toLowerCase().includes(q) ||
          m.aliases.some((a) => a.toLowerCase().includes(q))
      )
    : library.models;
  return { models: filtered, selected: null };
}
