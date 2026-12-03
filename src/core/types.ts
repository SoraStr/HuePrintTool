export type Locale = "en-US" | "zh-CN";
export type ProbeLang = "en" | "zh" | "ru" | "ar";
export type ProbeFormat = "hex" | "rgb_triplet" | "single_word";
export type ProbeCondition = "random" | "favorite" | "semantic_anchor" | "implicit_ui";

export type ApiProtocol =
  | "auto"
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "cloudflare"
  | "cloudflare-gateway"
  | "openai"
  | "cc"
  | "responses"
  | "anthropic";

export type NormalizedProtocol =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "cloudflare"
  | "cloudflare-gateway";

export type ReasoningMode = "disabled" | "auto" | "low" | "medium" | "high";

export type ParseStatus = "valid" | "empty" | "refusal" | "invalid";

export interface HexSyntaxInfo {
  has_hash: boolean;
  letter_case: "upper" | "lower" | "mixed" | "numeric_only";
  is_websafe_pair: boolean;
  strict_single_token_format: boolean;
}

export interface RgbTripletSyntaxInfo {
  space_after_comma: boolean;
  strict_single_token_format: boolean;
}

export interface SingleWordSyntaxInfo {
  strict_single_token_format: boolean;
}

export type SyntaxInfo = HexSyntaxInfo | RgbTripletSyntaxInfo | SingleWordSyntaxInfo;

export interface ParsedColorResponse {
  parser_version: "3.0";
  visible_text: string;
  has_reasoning_trace: boolean;
  reasoning_char_len: number;
  first_think_word: string | null;
  status: ParseStatus;
  rgb: [number, number, number] | null;
  voxel_bin_8: string | null;
  canonical_hex: string | null;
  syntax: SyntaxInfo | null;
}

export interface SampleUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  reasoning_tokens?: number | null;
  cached_tokens?: number | null;
  neurons?: number | null;
}

export interface ProbeSample {
  trial_key: string;
  timestamp_utc?: string;
  target_id?: string;
  protocol?: string;
  claimed_model?: string;
  reported_model?: string | null;
  provider?: string | null;
  task_id: string;
  condition?: ProbeCondition | string;
  format: ProbeFormat;
  lang: ProbeLang | string;
  temperature?: number;
  temperature_sent?: number | null;
  rep: number;
  parity?: "odd" | "even";
  latency_ms?: number | null;
  response_id?: string | null;
  finish_reason?: string | null;
  usage?: SampleUsage;
  raw_text: string;
  explicit_reasoning?: string;
  parsed: ParsedColorResponse;
}

export interface CellSummary {
  n_valid: number;
  hex_counts: Record<string, number>;
  voxel_counts: Record<string, number>;
  soft_voxel_counts: Record<string, number>;
  syntax_counts: Record<string, number>;
  think_word_counts: Record<string, number>;
  reason_len_bins: Record<string, number>;
  rgb_arr: [number, number, number][]; // RGB100 coordinates
}

export interface CellDistanceMetrics {
  robust_manifold: number;
  hybrid: number;
  hybrid_reg: number;
  soft_voxel_jsd: number;
  energy_reg: number;
  voxel_jsd: number;
  hex_jsd: number;
  energy_norm: number;
  energy_raw: number;
  w2_norm: number;
  w2_raw: number;
  w2_centroid: number;
  w2_cov: number;
  side_jsd: number;
  u_e2: number | null;
  u_reg_signed: number | null;
  u_reg_clipped: number | null;
}

export interface ReferenceCell {
  rgb: [number, number, number][]; // raw [0..255] integers
  syntaxCounts: Record<string, number>;
  thinkWordCounts?: Record<string, number>;
  reasonLenBins?: Record<string, number>;
  nTotal?: number;
  nValid?: number;
}

export interface ReferenceModel {
  id: string;
  displayName: string;
  aliases: string[];
  vendor: string;
  family: string;
  sublineage: string;
  isSingleton: boolean;
  sources: string[];
  signatureSwatches: string[];
  cellCount: number;
  cells: Record<string, ReferenceCell>;
  implicitCells?: Record<string, ReferenceCell>;
  isCustom?: boolean;
}

export interface ReferenceLibraryData {
  version: string;
  protocol: string;
  generatedAt: string;
  modelCount: number;
  models: ReferenceModel[];
}

export interface PromptTask {
  id: string;
  format: ProbeFormat;
  condition: ProbeCondition;
  title: Record<Locale, string>;
  description: Record<Locale, string>;
  prompts: Record<string, string>;
}

export interface PromptSuite {
  languages: ProbeLang[];
  systemPrompts: Record<string, Record<string, string>>;
  tasks: Record<string, PromptTask>;
}

export interface PromptsBatteryData {
  version: string;
  standard: PromptSuite;
  implicit_css: PromptSuite;
}

export interface CutoffPair {
  tau_mid: number;
  tau_u0?: number;
  eer?: number;
  auc?: number;
}

export interface DistributionPercentiles {
  n: number;
  mean: number;
  p0: number;
  p5: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  p100: number;
}

export interface ThresholdsData {
  protocol: string;
  constants: {
    rgbScale: number;
    energyDelta0: number;
    w2CovReg: number;
    w2LengthScale: number;
    hardVoxelWidth: number;
    softVoxelWidth: number;
  };
  cutoffs: {
    B3v3: Record<string, CutoffPair>;
    B6v6: Record<string, CutoffPair>;
    B8v7: Record<string, CutoffPair>;
    B10_stage1: Record<string, CutoffPair>;
    B10_stage2: Record<string, CutoffPair>;
  };
  distributions: Record<
    string,
    Record<string, { genuine: DistributionPercentiles; impostor: DistributionPercentiles }>
  >;
}

export interface DemoScenario {
  id: string;
  kind: "match" | "swap" | "downgrade" | "drift";
  title: Record<Locale, string>;
  description: Record<Locale, string>;
  claimedModel: string;
  actualModel: string;
  sourceCohort: string;
  expectedVerdict: VerdictLevel;
  expectedTop1: string;
  stage1Samples: ProbeSample[];
  stage2Samples: ProbeSample[];
}

export interface DemoScenariosData {
  version: string;
  scenarios: DemoScenario[];
}

export type ProbePreset =
  | "quick"
  | "standard"
  | "deep"
  | "stealth"
  | "stage2"
  | "stealth_stage2"
  | "standard_stage2"
  | "deep_stage2";

export interface CollectorTarget {
  protocol?: ApiProtocol;
  baseUrl: string;
  apiKey?: string;
  model: string;
  accountId?: string;
  maxTokens?: number;
  reasoningMode?: ReasoningMode;
  temperature?: number;
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
}

export interface CollectorProgress {
  completed: number;
  total: number;
  valid: number;
  invalid: number;
  failed: number;
  latestSample?: ProbeSample;
  elapsedMs: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
}

export interface CollectOptions {
  target: CollectorTarget;
  preset?: ProbePreset;
  tasks?: string[];
  languages?: ProbeLang[];
  repsT1?: number;
  repsT0?: number;
  repStart?: number;
  concurrency?: number;
  timeoutMs?: number;
  maxRetries?: number;
  seed?: number;
  signal?: AbortSignal;
  onSample?: (sample: ProbeSample, progress: CollectorProgress) => void;
  onError?: (error: Error, trialKey: string) => void;
  promptsBattery?: PromptsBatteryData;
}

export interface CollectResult {
  samples: ProbeSample[];
  protocolUsed: NormalizedProtocol;
  totalCalls: number;
  validCount: number;
  invalidCount: number;
  failedCount: number;
  aborted: boolean;
  elapsedMs: number;
  usageSummary: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
  };
}

export type VerdictLevel = "match" | "suspicious" | "mismatch" | "unknown";
export type CompareVerdictLevel = "same_model" | "drifted" | "different_model" | "insufficient_data";

export type AttributionMode = "quick" | "stealth" | "standard" | "deep";
export type AttributionGateReason =
  | "mode_cutoff"
  | "small_n_rescue"
  | "below_cutoff"
  | "excess_dispersion";

export interface AttributionGateResult {
  policy: "abg-core";
  mode: AttributionMode;
  modeCutoff: number;
  passed: boolean;
  reason: AttributionGateReason;
  refMedianN: number | null;
  top1ScoreU: number | null;
  gap12: number | null;
  excessDispersion: number | null;
}

export interface CandidateMatch {
  modelId: string;
  displayName: string;
  vendor: string;
  family: string;
  sublineage: string;
  signatureSwatches: string[];
  sharedCells: number;
  matchScore: number; // 0-100
  metrics: CellDistanceMetrics;
  sameFamilyAsClaimed: boolean;
  sameModelVariantAsClaimed?: boolean;
}

export interface AnomalyItem {
  code:
    | "unrequested_reasoning_traces"
    | "hidden_token_overhead"
    | "injected_system_prompt"
    | "input_token_variance"
    | "mixed_upstream_telemetry"
    | "response_caching_suspect"
    | "low_entropy_replay_suspect"
    | "t0_non_determinism"
    | "low_validity_rate"
    | "reported_model_mismatch"
    | "cross_gateway_surface_drift";
  severity: "info" | "warning" | "critical";
  title: string;
  detail: string;
  count?: number;
  share?: number;
}

export interface VerificationReport {
  locale: Locale;
  verdict: VerdictLevel;
  matchScore: number; // 0-100
  headline: string;
  summary: string;
  claimedModelInput: string;
  claimedModelResolved: CandidateMatch | null;
  /** Request model ID ↔ claimed model binding (present when the caller supplied a request model ID). */
  modelBinding?: import("./modelBinding.js").ModelBinding;
  topCandidate: CandidateMatch | null;
  topCandidates: CandidateMatch[];
  sameFamilyDowngrade: boolean;
  sameModelVariant?: boolean;
  recommendStage2: boolean;
  attributionMetric?: "energy_hybrid";
  attributionConfirmed?: boolean;
  attributionGate?: AttributionGateResult;
  stageUsed: "stage1" | "stage2" | "custom";
  thresholdUsed: {
    protocol: string;
    metric: "u_reg_clipped" | "energy_reg";
    tauMid: number;
    tauU0?: number;
  };
  permutationPValue: number | null;
  queryStats: {
    totalResponses: number;
    validResponses: number;
    validityRate: number;
    activeCells: number;
    medianHexEntropyBits: number | null;
    medianVoxelEntropyBits: number | null;
    medianLatencyMs: number | null;
    signatureSwatches: string[];
    reportedModels: string[];
  };
  anomalies: AnomalyItem[];
}

export interface CompareReport {
  locale: Locale;
  verdict: CompareVerdictLevel;
  similarityScore: number; // 0-100
  headline: string;
  summary: string;
  sharedCells: number;
  metrics: CellDistanceMetrics;
  permutationPValue: number | null;
  thresholdTauMid: number;
  thresholdMetric?: "u_reg_clipped" | "energy_reg";
  anomalies: AnomalyItem[];
}
