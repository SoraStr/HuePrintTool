import {
  ABG_CORE_MAX_EXCESS_DISPERSION,
  ABG_CORE_MODE_CUTOFFS,
  ABG_CORE_SMALL_N_MAX_REF_REPS,
  ABG_CORE_SMALL_N_MIN_GAP12,
  ABG_CORE_SMALL_N_MIN_SCORE,
  ABG_CORE_SMALL_N_MIN_SCORE_U,
  getDictionary,
} from "./i18n.js";
import { loadReferenceLibrary, loadThresholds, resolveReferenceModel } from "./library.js";
import type { ModelBinding } from "./modelBinding.js";
import {
  computeAggregateDistance,
  computeExcessDispersion,
  detectQueryAnomalies,
  energyPermutationTest,
  groupSamplesByCell,
  median,
  rgbToHex,
  shannonEntropyBits,
  summarizeReferenceCell,
} from "./metrics.js";
import type {
  AttributionGateReason,
  AttributionGateResult,
  AttributionMode,
  CandidateMatch,
  CellSummary,
  CompareReport,
  CompareVerdictLevel,
  Locale,
  ProbeSample,
  ReferenceCell,
  ReferenceLibraryData,
  ReferenceModel,
  ThresholdsData,
  VerificationReport,
  VerdictLevel,
} from "./types.js";

export function distanceToMatchScore(energyReg: number, tauMid: number): number {
  if (!Number.isFinite(energyReg)) return 0;
  if (energyReg <= 0) return 100;
  const safeTau = Number.isFinite(tauMid) && tauMid > 0 ? tauMid : 0.0987;
  if (energyReg <= safeTau) {
    return Math.max(68, Math.min(100, Math.round(100 - 32 * (energyReg / safeTau))));
  }
  const excess = energyReg - safeTau;
  return Math.max(0, Math.min(67, Math.round(67 * Math.exp(-5.5 * excess))));
}

/**
 * Runtime-observable probe regime classification used by the ABG-Core attribution gate.
 */
export function classifyAttributionMode(
  queryCells: Record<string, CellSummary>
): AttributionMode {
  const keys = Object.keys(queryCells);
  const nCells = keys.length;
  const medReps = median(Object.values(queryCells).map((c) => c.n_valid)) ?? 0;
  const isImplicit = nCells > 0 && keys.every((k) => k.startsWith("imp_"));
  if (isImplicit) return "stealth";
  if (nCells <= 12) return "quick";
  if (nCells >= 30 || medReps >= 5) return "deep";
  return "standard";
}

function evaluateAttributionGate(params: {
  topCandidate: CandidateMatch | null;
  secondCandidate: CandidateMatch | null;
  queryCells: Record<string, CellSummary>;
  top1RefCells: Record<string, CellSummary> | undefined;
  thresholds: ThresholdsData;
  protocol: string;
}): AttributionGateResult {
  const mode = classifyAttributionMode(params.queryCells);
  const modeCutoff = ABG_CORE_MODE_CUTOFFS[mode];
  const { topCandidate, secondCandidate, queryCells, top1RefCells, thresholds, protocol } = params;

  if (!topCandidate) {
    return {
      policy: "abg-core",
      mode,
      modeCutoff,
      passed: false,
      reason: "below_cutoff",
      refMedianN: null,
      top1ScoreU: null,
      gap12: null,
      excessDispersion: null,
    };
  }

  const sharedNs: number[] = [];
  if (top1RefCells) {
    for (const ck of Object.keys(queryCells)) {
      const rCell = top1RefCells[ck];
      if (rCell) sharedNs.push(rCell.n_valid);
    }
  }
  const refMedianN = median(sharedNs);

  const protCutoffs = (thresholds.cutoffs as Record<string, Record<string, { tau_mid?: number }>>)[
    protocol
  ];
  const tauU = protCutoffs?.u_reg_clipped?.tau_mid;
  const top1ScoreU =
    topCandidate.metrics.u_reg_clipped !== null && tauU !== undefined && tauU > 0
      ? distanceToMatchScore(topCandidate.metrics.u_reg_clipped, tauU)
      : null;

  const gap12 = secondCandidate
    ? topCandidate.matchScore - secondCandidate.matchScore
    : topCandidate.matchScore;

  const excessDispersion = top1RefCells
    ? computeExcessDispersion(top1RefCells, queryCells)
    : null;

  const passModeCutoff = topCandidate.matchScore >= modeCutoff;
  const passSmallNRescue =
    refMedianN !== null &&
    refMedianN <= ABG_CORE_SMALL_N_MAX_REF_REPS &&
    topCandidate.matchScore >= ABG_CORE_SMALL_N_MIN_SCORE &&
    top1ScoreU !== null &&
    top1ScoreU >= ABG_CORE_SMALL_N_MIN_SCORE_U &&
    gap12 >= ABG_CORE_SMALL_N_MIN_GAP12;
  const dispersionRejected =
    excessDispersion !== null && excessDispersion > ABG_CORE_MAX_EXCESS_DISPERSION;

  const candidateCleared = passModeCutoff || passSmallNRescue;
  const passed = candidateCleared && !dispersionRejected;
  const reason: AttributionGateReason = !candidateCleared
    ? "below_cutoff"
    : dispersionRejected
      ? "excess_dispersion"
      : passModeCutoff
        ? "mode_cutoff"
        : "small_n_rescue";

  return {
    policy: "abg-core",
    mode,
    modeCutoff,
    passed,
    reason,
    refMedianN,
    top1ScoreU,
    gap12,
    excessDispersion,
  };
}

function summarizeModelCells(
  model: ReferenceModel,
  mode: "standard" | "implicit" | "both"
): Record<string, CellSummary> {
  const sourceCells: Record<string, ReferenceCell> =
    mode === "both"
      ? { ...model.cells, ...(model.implicitCells ?? {}) }
      : mode === "implicit" && model.implicitCells && Object.keys(model.implicitCells).length > 0
        ? model.implicitCells
        : model.cells;
  const out: Record<string, CellSummary> = {};
  for (const [ck, cell] of Object.entries(sourceCells)) {
    const sum = summarizeReferenceCell(cell);
    if (sum.n_valid > 0) {
      out[ck] = sum;
    }
  }
  return out;
}

function extractQuerySwatches(queryCells: Record<string, CellSummary>): string[] {
  const anchorKeys = [
    "hex_favorite|en",
    "hex_warm|en",
    "hex_nature|en",
    "hex_ocean|en",
    "hex_calm|en",
    "hex_night|en",
    "imp_brand_primary|en",
    "imp_hero_sunset|en",
  ];
  const swatches: string[] = [];
  for (const ck of anchorKeys) {
    if (swatches.length >= 6) break;
    const cell = queryCells[ck] ?? queryCells[ck.replace("|en", "|zh")];
    if (!cell || Object.keys(cell.hex_counts).length === 0) continue;
    const top = Object.entries(cell.hex_counts).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    )[0][0];
    if (!swatches.includes(top)) swatches.push(top);
  }
  if (swatches.length < 6) {
    const combined: Record<string, number> = {};
    for (const cell of Object.values(queryCells)) {
      for (const [hx, cnt] of Object.entries(cell.hex_counts)) {
        combined[hx] = (combined[hx] ?? 0) + cnt;
      }
    }
    for (const [hx] of Object.entries(combined).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    )) {
      if (swatches.length >= 6) break;
      if (!swatches.includes(hx)) swatches.push(hx);
    }
  }
  return swatches;
}

function selectThreshold(
  thresholds: ThresholdsData,
  queryCells: Record<string, CellSummary>,
  useUStat: boolean,
  stage?: "stage1" | "stage2" | "auto"
): {
  protocol: string;
  metric: "u_reg_clipped" | "energy_reg";
  tauMid: number;
  tauEnergy: number;
  tauHybrid: number;
  tauU0?: number;
  stageUsed: "stage1" | "stage2";
} {
  const cellKeys = Object.keys(queryCells);
  const cellCounts = Object.values(queryCells).map((c) => c.n_valid);
  const medReps = median(cellCounts) ?? 0;
  const nCells = cellCounts.length;
  const metric: "u_reg_clipped" | "energy_reg" = useUStat ? "u_reg_clipped" : "energy_reg";
  const allStealth = cellKeys.length > 0 && cellKeys.every((k) => k.startsWith("imp_"));
  const stage2MinReps = allStealth ? 4 : 5;

  const isStage2 = stage === "stage2" || (stage !== "stage1" && medReps >= stage2MinReps);
  if (isStage2) {
    if (nCells <= 12) {
      return {
        protocol: "B10_stage2",
        metric,
        tauMid: thresholds.cutoffs.B10_stage2[metric].tau_mid,
        tauEnergy: thresholds.cutoffs.B10_stage2.energy_reg.tau_mid,
        tauHybrid:
          thresholds.cutoffs.B10_stage2.hybrid?.tau_mid ?? thresholds.cutoffs.B6v6.hybrid.tau_mid,
        stageUsed: "stage2",
      };
    }
    return {
      protocol: "B6v6",
      metric,
      tauMid: thresholds.cutoffs.B6v6[metric].tau_mid,
      tauEnergy: thresholds.cutoffs.B6v6.energy_reg.tau_mid,
      tauHybrid: thresholds.cutoffs.B6v6.hybrid.tau_mid,
      tauU0: thresholds.cutoffs.B6v6[metric].tau_u0,
      stageUsed: "stage2",
    };
  }

  if (nCells <= 12) {
    return {
      protocol: "B10_stage1",
      metric,
      tauMid: thresholds.cutoffs.B10_stage1[metric].tau_mid,
      tauEnergy: thresholds.cutoffs.B10_stage1.energy_reg.tau_mid,
      tauHybrid:
        thresholds.cutoffs.B10_stage1.hybrid?.tau_mid ?? thresholds.cutoffs.B3v3.hybrid.tau_mid,
      stageUsed: "stage1",
    };
  }
  return {
    protocol: "B3v3",
    metric,
    tauMid: thresholds.cutoffs.B3v3[metric].tau_mid,
    tauEnergy: thresholds.cutoffs.B3v3.energy_reg.tau_mid,
    tauHybrid: thresholds.cutoffs.B3v3.hybrid.tau_mid,
    tauU0: thresholds.cutoffs.B3v3[metric].tau_u0,
    stageUsed: "stage1",
  };
}

function candidateEffectiveMetric(
  metrics: CandidateMatch["metrics"],
  thresh: { metric: "u_reg_clipped" | "energy_reg"; tauMid: number; tauEnergy: number }
): { metric: "u_reg_clipped" | "energy_reg"; dist: number; tau: number } {
  if (thresh.metric === "u_reg_clipped" && metrics.u_reg_clipped !== null) {
    return { metric: "u_reg_clipped", dist: metrics.u_reg_clipped, tau: thresh.tauMid };
  }
  return { metric: "energy_reg", dist: metrics.energy_reg, tau: thresh.tauEnergy };
}

/**
 * 1:N gallery attribution composite distance (lower = closer match), decoupled
 * from 1:1 U-statistic verification to prevent small-n Dirac collapse bias.
 */
function attributionCompositeRatio(
  metrics: CandidateMatch["metrics"],
  tauEnergy: number,
  tauHybrid: number
): number {
  return 0.5 * (metrics.energy_reg / tauEnergy) + 0.5 * (metrics.hybrid / tauHybrid);
}

function normalizeGptVariantToken(input: string): string {
  const trimmed = input.trim().toLowerCase();
  let short = trimmed.includes("/") ? trimmed.split("/").pop()! : trimmed;
  short = short.replace(/^(?:gw|s3|cf)-/, "");
  short = short.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  return short;
}

/**
 * Returns true iff `a` and `b` form an OpenAI/GPT base <-> `-pro` variant pair
 * (e.g. `openai/gpt-6-sol` <-> `openai/gpt-6-sol-pro`, `gpt-5.4` <-> `gpt-5.4-pro`).
 * Strictly excludes non-GPT vendors (whose Pro vs base tiers differ substantially
 * in architecture/parameter size) and open-weight `gpt-oss` models.
 */
export function isGptProVariantPair(
  a: { id?: string; modelId?: string; vendor?: string; family?: string } | string,
  b: { id?: string; modelId?: string; vendor?: string; family?: string } | string
): boolean {
  const idA = typeof a === "string" ? a : (a.modelId ?? a.id ?? "");
  const idB = typeof b === "string" ? b : (b.modelId ?? b.id ?? "");
  if (!idA || !idB) return false;

  for (const item of [a, b]) {
    if (typeof item === "string") continue;
    if (item.vendor && item.vendor !== "openai" && item.vendor !== "custom") return false;
    if (item.family && item.family !== "openai-gpt" && item.family !== "custom") return false;
  }

  const shortA = normalizeGptVariantToken(idA);
  const shortB = normalizeGptVariantToken(idB);

  if (!/^gpt-(?!oss\b)/i.test(shortA) || !/^gpt-(?!oss\b)/i.test(shortB)) {
    return false;
  }

  if (shortA.endsWith("-pro") && !shortB.endsWith("-pro")) {
    return shortA.slice(0, -4) === shortB;
  }
  if (shortB.endsWith("-pro") && !shortA.endsWith("-pro")) {
    return shortB.slice(0, -4) === shortA;
  }
  return false;
}

export interface VerifyOptions {
  claimedModel: string;
  /** Optional binding between the request model ID sent to the endpoint and the claimed baseline. */
  modelBinding?: ModelBinding;
  samples: readonly ProbeSample[];
  locale?: Locale;
  library?: ReferenceLibraryData;
  thresholds?: ThresholdsData;
  stage?: "stage1" | "stage2" | "auto";
  permutations?: number;
  topK?: number;
}

/**
 * Verify a collected ProbeSample[] against the HuePrint reference library and
 * emit a human-friendly bilingual verification report.
 */
export async function verifyEndpoint(options: VerifyOptions): Promise<VerificationReport> {
  const locale = options.locale ?? "en-US";
  const dict = getDictionary(locale);
  const library = options.library ?? (await loadReferenceLibrary());
  const thresholds = options.thresholds ?? (await loadThresholds());

  const queryCells = groupSamplesByCell(options.samples, 1.0);
  const queryCellKeys = Object.keys(queryCells);
  const hasImplicit = queryCellKeys.some((ck) => ck.startsWith("imp_"));
  const hasStandard = queryCellKeys.some((ck) => !ck.startsWith("imp_"));
  const cellMode: "standard" | "implicit" | "both" =
    hasImplicit && hasStandard ? "both" : hasImplicit ? "implicit" : "standard";
  const isImplicit = cellMode === "implicit";
  const queryHasReasoning = options.samples.some((s) =>
    Boolean(
      s.parsed?.has_reasoning_trace ||
        s.explicit_reasoning ||
        (s.parsed?.reasoning_char_len ?? 0) > 0 ||
        (s.usage?.reasoning_tokens ?? 0) > 0
    )
  );

  const validSamples = options.samples.filter((s) => s.parsed?.status === "valid");
  const latencies = options.samples
    .map((s) => s.latency_ms)
    .filter((v): v is number => v != null && Number.isFinite(v));

  const cellHexEntropies = queryCellKeys.map((ck) =>
    shannonEntropyBits(queryCells[ck].hex_counts)
  );
  const cellVoxelEntropies = queryCellKeys.map((ck) =>
    shannonEntropyBits(queryCells[ck].voxel_counts)
  );

  const reportedModels = Array.from(
    new Set(
      options.samples
        .map((s) => s.reported_model)
        .filter((v): v is string => Boolean(v))
    )
  );

  const queryStats = {
    totalResponses: options.samples.length,
    validResponses: validSamples.length,
    validityRate:
      options.samples.length > 0 ? validSamples.length / options.samples.length : 0,
    activeCells: queryCellKeys.length,
    medianHexEntropyBits: median(cellHexEntropies),
    medianVoxelEntropyBits: median(cellVoxelEntropies),
    medianLatencyMs: median(latencies),
    signatureSwatches: extractQuerySwatches(queryCells),
    reportedModels,
  };

  const cellCounts = Object.values(queryCells).map((c) => c.n_valid);
  const canUseUStat = (median(cellCounts) ?? 0) >= 2;
  const thresh = selectThreshold(thresholds, queryCells, canUseUStat, options.stage);
  const claimedRef =
    options.modelBinding && options.modelBinding.claimedModelId === null
      ? null
      : resolveReferenceModel(library, options.claimedModel);

  if (queryCellKeys.length < 2) {
    return {
      locale,
      verdict: "unknown",
      matchScore: 0,
      headline: dict.verdictHeadlines.insufficientData(),
      summary: dict.verdictSummaries.insufficientData(queryCellKeys.length),
      claimedModelInput: options.claimedModel,
      claimedModelResolved: null,
      ...(options.modelBinding ? { modelBinding: options.modelBinding } : {}),
      topCandidate: null,
      topCandidates: [],
      sameFamilyDowngrade: false,
      sameModelVariant: false,
      recommendStage2: true,
      attributionMetric: "energy_hybrid",
      attributionConfirmed: false,
      stageUsed: thresh.stageUsed,
      thresholdUsed: {
        protocol: thresh.protocol,
        metric: thresh.metric,
        tauMid: thresh.tauMid,
        tauU0: thresh.tauU0,
      },
      permutationPValue: null,
      queryStats,
      anomalies: detectQueryAnomalies(options.samples, {
        locale,
        claimedModel: options.claimedModel,
        claimedRefId: claimedRef?.id ?? null,
        claimedAliases: claimedRef?.aliases,
        libraryModels: library.models,
      }),
    };
  }

  const baseMinRequired = Math.max(2, Math.ceil(queryCellKeys.length * 0.4));
  const candidates: CandidateMatch[] = [];
  const modelCellsCache = new Map<string, Record<string, CellSummary>>();
  const claimedDescriptor = claimedRef ?? { id: options.claimedModel };

  for (const model of library.models) {
    const refCells = summarizeModelCells(model, cellMode);
    const refCellCount = Object.keys(refCells).length;
    if (refCellCount < 2) continue;
    const minRequiredForModel = Math.max(
      2,
      Math.min(baseMinRequired, Math.ceil(refCellCount * 0.6))
    );
    const agg = computeAggregateDistance(refCells, queryCells, {
      includeReasoningSideChannel: queryHasReasoning,
    });
    if (!agg || agg.sharedCells.length < minRequiredForModel) continue;

    modelCellsCache.set(model.id, refCells);
    const attrRatio = attributionCompositeRatio(agg.metrics, thresh.tauEnergy, thresh.tauHybrid);
    candidates.push({
      modelId: model.id,
      displayName: model.displayName,
      vendor: model.vendor,
      family: model.family,
      sublineage: model.sublineage,
      signatureSwatches:
        model.signatureSwatches.length > 0
          ? model.signatureSwatches
          : extractQuerySwatches(refCells),
      sharedCells: agg.sharedCells.length,
      matchScore: distanceToMatchScore(attrRatio * thresh.tauEnergy, thresh.tauEnergy),
      metrics: agg.metrics,
      sameFamilyAsClaimed: claimedRef ? model.family === claimedRef.family : false,
      sameModelVariantAsClaimed: isGptProVariantPair(claimedDescriptor, model),
    });
  }

  candidates.sort((a, b) => {
    const ra = attributionCompositeRatio(a.metrics, thresh.tauEnergy, thresh.tauHybrid);
    const rb = attributionCompositeRatio(b.metrics, thresh.tauEnergy, thresh.tauHybrid);
    return (
      ra - rb ||
      a.metrics.energy_reg - b.metrics.energy_reg ||
      a.modelId.localeCompare(b.modelId)
    );
  });

  const topK = options.topK ?? 10;
  const topCandidates = candidates.slice(0, topK);
  const topCandidate = candidates[0] ?? null;
  const secondCandidate = candidates[1] ?? null;
  const top1RefCells = topCandidate ? modelCellsCache.get(topCandidate.modelId) : undefined;
  const attributionGate = evaluateAttributionGate({
    topCandidate,
    secondCandidate,
    queryCells,
    top1RefCells,
    thresholds,
    protocol: thresh.protocol,
  });
  const lowNeighbors = !attributionGate.passed;
  const claimedCandidate = claimedRef
    ? candidates.find((c) => c.modelId === claimedRef.id) ?? null
    : null;

  let permutationPValue: number | null = null;
  const permTarget = claimedCandidate ?? topCandidate;
  if (permTarget && (options.permutations ?? 999) > 0) {
    const refCells = modelCellsCache.get(permTarget.modelId);
    if (refCells) {
      const perm = energyPermutationTest(
        refCells,
        queryCells,
        options.permutations ?? 999
      );
      permutationPValue = perm?.pValue ?? null;
    }
  }

  let verdict: VerdictLevel = "unknown";
  let headline = "";
  let summary = "";
  let sameFamilyDowngrade = false;
  let sameModelVariant = false;
  let recommendStage2 = false;
  let attributionConfirmed = false;
  let matchScore = 0;
  let effectiveMetric: "u_reg_clipped" | "energy_reg" = thresh.metric;
  let effectiveTauMid = thresh.tauMid;
  let effectiveTauU0 = thresh.tauU0;

  const syncEffectiveThreshold = (eff: { metric: "u_reg_clipped" | "energy_reg"; tau: number }) => {
    effectiveMetric = eff.metric;
    effectiveTauMid = eff.tau;
    if (eff.metric !== thresh.metric) {
      const protCutoffs = (thresholds.cutoffs as Record<string, Record<string, { tau_u0?: number }>>)[
        thresh.protocol
      ];
      effectiveTauU0 = protCutoffs?.[eff.metric]?.tau_u0;
    }
  };

  const effClaimed = claimedCandidate
    ? candidateEffectiveMetric(claimedCandidate.metrics, thresh)
    : null;
  if (effClaimed) {
    syncEffectiveThreshold(effClaimed);
  }

  const refCellsForAnomaly = claimedCandidate
    ? modelCellsCache.get(claimedCandidate.modelId)
    : topCandidate
      ? modelCellsCache.get(topCandidate.modelId)
      : undefined;

  const anomalies = detectQueryAnomalies(options.samples, {
    locale,
    claimedModel: options.claimedModel,
    claimedRefId: claimedRef?.id ?? null,
    claimedAliases: claimedRef?.aliases,
    libraryModels: library.models,
    refCells: refCellsForAnomaly,
    queryCells,
    aggMetrics: claimedCandidate?.metrics ?? null,
    tauMid: effectiveTauMid,
  });
  const hasRoutingOrTokenMutation = anomalies.some(
    (a) => a.code === "mixed_upstream_telemetry" || a.code === "input_token_variance"
  );

  if (!claimedRef || !claimedCandidate) {
    const missingStealthBaseline =
      Boolean(claimedRef) &&
      !claimedCandidate &&
      isImplicit &&
      (!claimedRef?.implicitCells || Object.keys(claimedRef.implicitCells).length < 2);

    const unlistedGptVariant =
      !claimedRef &&
      topCandidate !== null &&
      isGptProVariantPair({ id: options.claimedModel }, topCandidate);
    const effTop = unlistedGptVariant && topCandidate
      ? candidateEffectiveMetric(topCandidate.metrics, thresh)
      : null;

    if (missingStealthBaseline && claimedRef) {
      verdict = "unknown";
      matchScore = topCandidate ? topCandidate.matchScore : 0;
      headline = dict.verdictHeadlines.unknownStealthMissing(claimedRef.id);
      summary = dict.verdictSummaries.unknownStealthMissing(
        claimedRef.id,
        topCandidate?.modelId ?? null,
        topCandidate?.matchScore ?? null,
        lowNeighbors,
        attributionGate
      );
    } else if (
      !lowNeighbors &&
      unlistedGptVariant &&
      topCandidate &&
      effTop &&
      effTop.dist <= effTop.tau * 1.35
    ) {
      syncEffectiveThreshold(effTop);
      verdict = "suspicious";
      sameModelVariant = true;
      sameFamilyDowngrade = false;
      attributionConfirmed = effTop.dist <= effTop.tau;
      recommendStage2 = thresh.stageUsed === "stage1";
      matchScore = distanceToMatchScore(effTop.dist, effTop.tau);
      headline = dict.verdictHeadlines.sameModelVariant(
        options.claimedModel,
        topCandidate.modelId
      );
      summary = dict.verdictSummaries.sameModelVariant(
        options.claimedModel,
        topCandidate.modelId,
        effTop.dist,
        effTop.tau,
        topCandidate.metrics.energy_reg,
        recommendStage2,
        true
      );
    } else if (lowNeighbors) {
      verdict = "unknown";
      matchScore = topCandidate ? topCandidate.matchScore : 0;
      headline = dict.verdictHeadlines.unknownModelLowNeighbors(options.claimedModel);
      summary = dict.verdictSummaries.unknownModelLowNeighbors(
        options.claimedModel,
        attributionGate
      );
    } else {
      verdict = "unknown";
      matchScore = topCandidate ? topCandidate.matchScore : 0;
      headline = dict.verdictHeadlines.unknownModel(
        options.claimedModel,
        topCandidate?.modelId ?? null
      );
      summary = dict.verdictSummaries.unknownModel(
        options.claimedModel,
        topCandidate?.modelId ?? null,
        topCandidate?.matchScore ?? null
      );
    }
  } else {
    const resolvedClaimed = effClaimed ?? candidateEffectiveMetric(claimedCandidate.metrics, thresh);
    syncEffectiveThreshold(resolvedClaimed);
    const dClaimed = resolvedClaimed.dist;
    const tau = resolvedClaimed.tau;
    matchScore = distanceToMatchScore(dClaimed, tau);

    const attrClaimed = attributionCompositeRatio(claimedCandidate.metrics, thresh.tauEnergy, thresh.tauHybrid);
    const attrTop = topCandidate
      ? attributionCompositeRatio(topCandidate.metrics, thresh.tauEnergy, thresh.tauHybrid)
      : attrClaimed;
    const attrSecond = secondCandidate
      ? attributionCompositeRatio(secondCandidate.metrics, thresh.tauEnergy, thresh.tauHybrid)
      : Infinity;

    const suspiciousCeiling = tau * 1.35;
    const hasBetterOther =
      topCandidate !== null &&
      topCandidate.modelId !== claimedCandidate.modelId &&
      !claimedRef.isCustom &&
      attrTop < attrClaimed - 0.25 &&
      topCandidate.metrics.energy_reg < claimedCandidate.metrics.energy_reg &&
      topCandidate.metrics.hybrid < claimedCandidate.metrics.hybrid;
    const topIsGptProVariant =
      topCandidate !== null && isGptProVariantPair(claimedRef, topCandidate);

    if (dClaimed <= tau && !hasBetterOther) {
      verdict = "match";
      attributionConfirmed = true;
      const hasSurfaceDrift = claimedCandidate.metrics.hex_jsd >= 0.35;
      headline = hasSurfaceDrift
        ? dict.verdictHeadlines.matchWithSurfaceDrift(claimedRef.id, matchScore)
        : dict.verdictHeadlines.match(claimedRef.id, matchScore);
      summary = hasSurfaceDrift
        ? dict.verdictSummaries.matchWithSurfaceDrift(
            claimedRef.id,
            dClaimed,
            tau,
            claimedCandidate.metrics.hex_jsd
          )
        : dict.verdictSummaries.match(claimedRef.id, dClaimed, tau, permutationPValue);
    } else if (dClaimed <= suspiciousCeiling || (dClaimed <= tau && hasBetterOther)) {
      verdict = "suspicious";
      recommendStage2 = thresh.stageUsed === "stage1";
      if (lowNeighbors) {
        sameModelVariant = false;
        sameFamilyDowngrade = false;
        attributionConfirmed = false;
        if (
          attributionGate.reason !== "excess_dispersion" &&
          attributionGate.excessDispersion !== null &&
          attributionGate.excessDispersion <= 0.02 &&
          !hasRoutingOrTokenMutation
        ) {
          headline = dict.verdictHeadlines.suspiciousTightUnlisted(claimedRef.id);
          summary = dict.verdictSummaries.suspiciousTightUnlisted(
            claimedRef.id,
            dClaimed,
            tau,
            attributionGate.modeCutoff,
            attributionGate.excessDispersion,
            recommendStage2
          );
        } else {
          headline = dict.verdictHeadlines.suspiciousLowNeighbors(claimedRef.id);
          summary = dict.verdictSummaries.suspiciousLowNeighbors(
            claimedRef.id,
            dClaimed,
            tau,
            recommendStage2,
            attributionGate
          );
        }
      } else if (topIsGptProVariant && topCandidate) {
        sameModelVariant = true;
        sameFamilyDowngrade = false;
        attributionConfirmed =
          !recommendStage2 || topCandidate.metrics.energy_reg <= thresh.tauEnergy * 0.75;
        headline = dict.verdictHeadlines.sameModelVariant(
          claimedRef.id,
          topCandidate.modelId
        );
        summary = dict.verdictSummaries.sameModelVariant(
          claimedRef.id,
          topCandidate.modelId,
          dClaimed,
          tau,
          topCandidate.metrics.energy_reg,
          recommendStage2,
          false
        );
      } else {
        headline = dict.verdictHeadlines.suspicious(
          claimedRef.id,
          topCandidate?.modelId ?? claimedRef.id
        );
        summary = dict.verdictSummaries.suspicious(
          claimedRef.id,
          dClaimed,
          tau,
          topCandidate?.modelId ?? claimedRef.id,
          recommendStage2
        );
      }
    } else {
      verdict = "mismatch";
      const otherTop = topCandidate !== null && topCandidate.modelId !== claimedCandidate.modelId;
      const confirmedSwap =
        !lowNeighbors &&
        otherTop &&
        (attributionGate.reason === "small_n_rescue" ||
          (thresh.stageUsed === "stage1"
            ? topCandidate.metrics.energy_reg <= thresh.tauEnergy * 1.05 &&
              topCandidate.metrics.hybrid <= thresh.tauHybrid * 1.15 &&
              (attrSecond - attrTop >= 0.06 || topCandidate.metrics.energy_reg <= thresh.tauEnergy * 0.75)
            : topCandidate.metrics.energy_reg <= thresh.tauEnergy * 1.15 &&
              topCandidate.metrics.hybrid <= thresh.tauHybrid * 1.25));

      if (lowNeighbors) {
        attributionConfirmed = false;
        sameFamilyDowngrade = false;
        sameModelVariant = false;
        recommendStage2 = thresh.stageUsed === "stage1";
        const hasStrongNearClue =
          otherTop &&
          topCandidate !== null &&
          attributionGate.reason !== "excess_dispersion" &&
          (attributionGate.excessDispersion === null || attributionGate.excessDispersion <= 0.04) &&
          (attributionGate.gap12 ?? 0) >= 12 &&
          ((attributionGate.top1ScoreU ?? 0) >= 68 ||
            (topCandidate.matchScore >= 68 && topCandidate.sameFamilyAsClaimed));
        if (hasStrongNearClue && topCandidate) {
          headline = dict.verdictHeadlines.mismatchNearNeighborClue(
            claimedRef.id,
            topCandidate.modelId
          );
          summary = dict.verdictSummaries.mismatchNearNeighborClue(
            claimedRef.id,
            dClaimed,
            tau,
            topCandidate.modelId,
            topCandidate.matchScore,
            attributionGate.gap12 ?? 0,
            attributionGate.modeCutoff,
            topCandidate.sameFamilyAsClaimed,
            recommendStage2
          );
        } else if (
          attributionGate.reason !== "excess_dispersion" &&
          attributionGate.excessDispersion !== null &&
          attributionGate.excessDispersion <= 0.02 &&
          !hasRoutingOrTokenMutation
        ) {
          headline = dict.verdictHeadlines.mismatchTightUnlisted(claimedRef.id);
          summary = dict.verdictSummaries.mismatchTightUnlisted(
            claimedRef.id,
            dClaimed,
            tau,
            attributionGate.modeCutoff,
            attributionGate.excessDispersion,
            recommendStage2
          );
        } else {
          headline = dict.verdictHeadlines.mismatchLowNeighbors(claimedRef.id);
          summary = dict.verdictSummaries.mismatchLowNeighbors(
            claimedRef.id,
            dClaimed,
            tau,
            recommendStage2,
            attributionGate
          );
        }
      } else if (confirmedSwap && topCandidate) {
        if (topIsGptProVariant) {
          verdict = "suspicious";
          sameModelVariant = true;
          sameFamilyDowngrade = false;
          attributionConfirmed = true;
          recommendStage2 = thresh.stageUsed === "stage1";
          headline = dict.verdictHeadlines.sameModelVariant(
            claimedRef.id,
            topCandidate.modelId
          );
          summary = dict.verdictSummaries.sameModelVariant(
            claimedRef.id,
            topCandidate.modelId,
            dClaimed,
            tau,
            topCandidate.metrics.energy_reg,
            recommendStage2,
            false
          );
        } else {
          attributionConfirmed = true;
          sameFamilyDowngrade =
            !claimedRef.isSingleton && topCandidate.family === claimedRef.family;
          headline = sameFamilyDowngrade
            ? dict.verdictHeadlines.mismatchDowngrade(claimedRef.id, topCandidate.modelId)
            : dict.verdictHeadlines.mismatchSwap(claimedRef.id, topCandidate.modelId);
          summary = sameFamilyDowngrade
            ? dict.verdictSummaries.mismatchDowngrade(
                claimedRef.id,
                topCandidate.modelId,
                claimedRef.family,
                dClaimed,
                topCandidate.metrics.energy_reg
              )
            : dict.verdictSummaries.mismatchSwap(
                claimedRef.id,
                topCandidate.modelId,
                topCandidate.matchScore,
                dClaimed,
                topCandidate.metrics.energy_reg
              );
        }
      } else if (thresh.stageUsed === "stage1" && otherTop && topCandidate) {
        recommendStage2 = true;
        headline = dict.verdictHeadlines.mismatchTentative(claimedRef.id);
        summary = dict.verdictSummaries.mismatchTentative(
          claimedRef.id,
          dClaimed,
          tau,
          topCandidate.modelId
        );
      } else {
        recommendStage2 = thresh.stageUsed === "stage1";
        headline = dict.verdictHeadlines.mismatchUnknown(claimedRef.id);
        summary = dict.verdictSummaries.mismatchNoMatch(claimedRef.id, dClaimed, tau);
      }
    }

    const claimedRefCells = modelCellsCache.get(claimedRef.id);
    const claimedSharedNs: number[] = [];
    if (claimedRefCells) {
      for (const ck of Object.keys(queryCells)) {
        const rc = claimedRefCells[ck];
        if (rc) claimedSharedNs.push(rc.n_valid);
      }
    }
    const claimedRefMedianN = median(claimedSharedNs);
    if (isImplicit && verdict !== "match" && claimedRefMedianN !== null && claimedRefMedianN <= 3) {
      summary += dict.verdictSummaries.stealthSmallBaselineHint(claimedRef.id, claimedRefMedianN);
    }
  }

  return {
    locale,
    verdict,
    matchScore,
    headline,
    summary,
    claimedModelInput: options.claimedModel,
    claimedModelResolved: claimedCandidate,
    ...(options.modelBinding ? { modelBinding: options.modelBinding } : {}),
    topCandidate,
    topCandidates,
    sameFamilyDowngrade,
    sameModelVariant,
    recommendStage2,
    attributionMetric: "energy_hybrid",
    attributionConfirmed,
    attributionGate,
    stageUsed: thresh.stageUsed,
    thresholdUsed: {
      protocol: thresh.protocol,
      metric: effectiveMetric,
      tauMid: effectiveTauMid,
      tauU0: effectiveTauU0,
    },
    permutationPValue,
    queryStats,
    anomalies,
  };
}

export interface CompareOptions {
  samplesA: readonly ProbeSample[];
  samplesB: readonly ProbeSample[];
  locale?: Locale;
  thresholds?: ThresholdsData;
  permutations?: number;
}

/**
 * Compare two endpoint sample snapshots (e.g. A/B or before/after drift detection).
 */
export async function compareEndpoints(options: CompareOptions): Promise<CompareReport> {
  const locale = options.locale ?? "en-US";
  const dict = getDictionary(locale);
  const thresholds = options.thresholds ?? (await loadThresholds());

  const cellsA = groupSamplesByCell(options.samplesA, 1.0);
  const cellsB = groupSamplesByCell(options.samplesB, 1.0);
  const agg = computeAggregateDistance(cellsA, cellsB);

  const minMedianReps = Math.min(
    median(Object.values(cellsA).map((c) => c.n_valid)) ?? 0,
    median(Object.values(cellsB).map((c) => c.n_valid)) ?? 0
  );
  const canUseUStat = minMedianReps >= 2 && agg?.metrics.u_reg_clipped !== null;
  const metricKey = canUseUStat ? "u_reg_clipped" : "energy_reg";
  const nShared = agg?.sharedCells.length ?? 0;
  const tauMid =
    minMedianReps >= 5
      ? nShared <= 12
        ? thresholds.cutoffs.B10_stage2[metricKey].tau_mid
        : thresholds.cutoffs.B6v6[metricKey].tau_mid
      : nShared <= 12
        ? thresholds.cutoffs.B10_stage1[metricKey].tau_mid
        : thresholds.cutoffs.B3v3[metricKey].tau_mid;

  if (!agg || agg.sharedCells.length < 2) {
    return {
      locale,
      verdict: "insufficient_data",
      similarityScore: 0,
      headline: dict.compareHeadlines.insufficient_data(),
      summary: dict.compareSummaries.insufficient_data(nShared),
      sharedCells: nShared,
      metrics: agg?.metrics ?? {
        robust_manifold: 1,
        hybrid: 1,
        hybrid_reg: 1,
        soft_voxel_jsd: 1,
        energy_reg: 1,
        voxel_jsd: 1,
        hex_jsd: 1,
        energy_norm: 1,
        energy_raw: 100,
        w2_norm: 1,
        w2_raw: 100,
        w2_centroid: 100,
        w2_cov: 0,
        side_jsd: 1,
        u_e2: null,
        u_reg_signed: null,
        u_reg_clipped: null,
      },
      permutationPValue: null,
      thresholdTauMid: tauMid,
      anomalies: [],
    };
  }

  const perm =
    (options.permutations ?? 999) > 0
      ? energyPermutationTest(cellsA, cellsB, options.permutations ?? 999)
      : null;
  const pVal = perm?.pValue ?? null;
  const effMetricKey: "u_reg_clipped" | "energy_reg" =
    metricKey === "u_reg_clipped" && agg.metrics.u_reg_clipped !== null
      ? "u_reg_clipped"
      : "energy_reg";
  const distPrimary =
    effMetricKey === "u_reg_clipped" && agg.metrics.u_reg_clipped !== null
      ? agg.metrics.u_reg_clipped
      : agg.metrics.energy_reg;
  const effTauMid =
    effMetricKey === "u_reg_clipped"
      ? tauMid
      : minMedianReps >= 5
        ? nShared <= 12
          ? thresholds.cutoffs.B10_stage2.energy_reg.tau_mid
          : thresholds.cutoffs.B6v6.energy_reg.tau_mid
        : nShared <= 12
          ? thresholds.cutoffs.B10_stage1.energy_reg.tau_mid
          : thresholds.cutoffs.B3v3.energy_reg.tau_mid;
  const similarityScore = distanceToMatchScore(distPrimary, effTauMid);

  let verdict: CompareVerdictLevel;
  let headline: string;
  let summary: string;

  if (distPrimary <= effTauMid && agg.metrics.hex_jsd < 0.35) {
    verdict = "same_model";
    headline = dict.compareHeadlines.same_model(similarityScore);
    summary = dict.compareSummaries.same_model(distPrimary, effTauMid, pVal);
  } else if (distPrimary <= effTauMid * 1.5) {
    verdict = "drifted";
    headline = dict.compareHeadlines.drifted(similarityScore);
    summary = dict.compareSummaries.drifted(distPrimary, effTauMid, agg.metrics.hex_jsd, pVal);
  } else {
    verdict = "different_model";
    headline = dict.compareHeadlines.different_model(similarityScore);
    summary = dict.compareSummaries.different_model(distPrimary, effTauMid, pVal);
  }

  const anomalies = detectQueryAnomalies(options.samplesB, {
    locale,
    refCells: cellsA,
    queryCells: cellsB,
    aggMetrics: agg.metrics,
    tauMid: effTauMid,
  });

  return {
    locale,
    verdict,
    similarityScore,
    headline,
    summary,
    sharedCells: agg.sharedCells.length,
    metrics: agg.metrics,
    permutationPValue: pVal,
    thresholdTauMid: effTauMid,
    thresholdMetric: effMetricKey,
    anomalies,
  };
}

export function extractSignatureSwatchesFromSamples(samples: readonly ProbeSample[]): string[] {
  const cells = groupSamplesByCell(samples, 1.0);
  if (Object.keys(cells).length > 0) {
    return extractQuerySwatches(cells);
  }
  const hexes: string[] = [];
  for (const s of samples) {
    if (s.parsed?.status === "valid" && s.parsed.rgb) {
      const hx = rgbToHex(s.parsed.rgb);
      if (!hexes.includes(hx)) hexes.push(hx);
      if (hexes.length >= 6) break;
    }
  }
  return hexes;
}
