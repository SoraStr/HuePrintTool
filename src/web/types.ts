import type {
  ApiProtocol,
  CompareReport,
  Locale,
  ProbePreset,
  ProbeSample,
  ReferenceModel,
  VerificationReport,
} from "../core/types.js";

export type AppTab = "check" | "compare" | "library";
export type ThemePreference = "system" | "light" | "dark";
export type LabelsPreference = "hover" | "always";
export type DensityPreference = "comfy" | "compact";
export type ColorbarPreference = "on" | "off";

export interface LibraryModelSummary {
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
  hasImplicitCanary?: boolean;
  implicitCellCount?: number;
  totalPoints?: number;
  isCustom?: boolean;
}

export interface DemoScenarioSummary {
  id: string;
  kind: "match" | "swap" | "downgrade" | "drift";
  title: Record<Locale, string>;
  description: Record<Locale, string>;
  claimedModel: string;
  actualModel: string;
  sourceCohort: string;
  expectedVerdict: string;
  expectedTop1: string;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

export interface SavedEndpointSummary {
  id: string;
  name: string;
  url: string;
  keyMasked: string;
  hasKey: boolean;
  protocol: ApiProtocol;
  defaultModel: string | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EndpointsListResponse {
  path?: string;
  displayPath: string;
  notice: string;
  defaultEndpointId: string | null;
  count: number;
  endpoints: SavedEndpointSummary[];
}

export type PointCloudMap = Record<string, [number, number, number][]>;

export interface AuditResultPayload {
  report: VerificationReport;
  samples: ProbeSample[];
  referencePointsByCell: PointCloudMap;
  queryPointsByCell: PointCloudMap;
  cellDistancesByCell?: Record<string, number>;
  topCandidatePointsByCell?: PointCloudMap;
  topCandidateCellDistancesByCell?: Record<string, number>;
  targetModelId?: string | null;
  usageSummary?: UsageSummary;
}

export interface CompareResultPayload {
  report: CompareReport;
  samplesA: ProbeSample[];
  samplesB: ProbeSample[];
  pointsAByCell: PointCloudMap;
  pointsBByCell: PointCloudMap;
  cellDistancesByCell?: Record<string, number>;
  usageA?: UsageSummary;
  usageB?: UsageSummary;
}

export interface EnrollResultPayload {
  savedModel: ReferenceModel;
  samples?: ProbeSample[];
  usageSummary?: UsageSummary;
}

export interface StreamStartEvent {
  total?: number;
  totalSamples?: number;
  totalPerSide?: number;
  protocol?: string;
  scenarioId?: string;
  claimedModel?: string;
  stage?: number;
}

export interface StreamProgressSnapshot {
  completed?: number;
  total?: number;
  valid?: number;
  invalid?: number;
  failed?: number;
  elapsedMs?: number;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
}

export interface StreamSampleEvent {
  sample: ProbeSample;
  completed?: number;
  total?: number;
  valid?: number;
  invalid?: number;
  failed?: number;
  elapsedMs?: number;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
  progress?: StreamProgressSnapshot;
  side?: "A" | "B";
}

export interface EndpointDraft {
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol: ApiProtocol;
  accountId: string;
  preset: ProbePreset;
  refModelId: string;
}
