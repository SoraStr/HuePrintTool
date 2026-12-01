import type {
  ApiProtocol,
  CompareReport,
  Locale,
  ProbePreset,
  ProbeSample,
  PromptsBatteryData,
  ReferenceModel,
  ThresholdsData,
  VerificationReport,
} from "../core/types.js";
import type {
  AuditResultPayload,
  CompareResultPayload,
  DemoScenarioSummary,
  EndpointsListResponse,
  EnrollResultPayload,
  LibraryModelSummary,
  SavedEndpointSummary,
  StreamSampleEvent,
  StreamStartEvent,
} from "./types.js";

export interface SseCallbacks<TResult> {
  onStart?: (data: StreamStartEvent) => void;
  onSample?: (data: StreamSampleEvent) => void;
  onResult?: (data: TResult) => void;
  onError?: (message: string) => void;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let msg = text || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {}
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export async function getLibrary(): Promise<{ models: LibraryModelSummary[]; customCount: number }> {
  return fetchJson("/api/library");
}

export async function getLibraryDetail(id: string): Promise<ReferenceModel> {
  return fetchJson(`/api/library/detail?id=${encodeURIComponent(id)}`);
}

export async function getDemos(): Promise<{ scenarios: DemoScenarioSummary[] }> {
  return fetchJson("/api/demos");
}

export async function getPrompts(): Promise<PromptsBatteryData> {
  return fetchJson("/api/prompts");
}

export async function getThresholds(): Promise<ThresholdsData> {
  return fetchJson("/api/thresholds");
}

export async function saveBaseline(
  payload: { model: ReferenceModel } | { samples: ProbeSample[]; meta: { id: string; displayName?: string; vendor?: string; family?: string } }
): Promise<{ savedModel: ReferenceModel }> {
  return fetchJson("/api/baselines", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function deleteBaseline(id: string): Promise<{ ok: boolean }> {
  return fetchJson(`/api/baselines?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function getEndpoints(locale: Locale): Promise<EndpointsListResponse> {
  return fetchJson(`/api/endpoints?locale=${encodeURIComponent(locale)}`);
}

export async function saveEndpoint(payload: {
  id?: string;
  name: string;
  url: string;
  key?: string;
  protocol?: ApiProtocol;
  defaultModel?: string;
  setDefault?: boolean;
}): Promise<{
  ok: boolean;
  displayPath: string;
  defaultEndpointId: string | null;
  endpoint: SavedEndpointSummary;
  endpoints: SavedEndpointSummary[];
}> {
  return fetchJson("/api/endpoints", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function setDefaultEndpointApi(id: string): Promise<{
  ok: boolean;
  defaultEndpointId: string | null;
  endpoints: SavedEndpointSummary[];
}> {
  return fetchJson("/api/endpoints/default", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
}

export async function deleteEndpoint(id: string): Promise<{
  ok: boolean;
  defaultEndpointId: string | null;
  endpoints: SavedEndpointSummary[];
}> {
  return fetchJson(`/api/endpoints?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * Generic POST-based SSE stream consumer supporting AbortController and typed events.
 */
export async function streamSsePost<TResult>(
  url: string,
  body: unknown,
  callbacks: SseCallbacks<TResult>,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    let msg = text || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {}
    throw new Error(msg);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatchBlock = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;
    let eventName = "message";
    const dataLines: string[] = [];

    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join("\n");
    let parsed: unknown = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {}

    if (eventName === "start") {
      callbacks.onStart?.(parsed as StreamStartEvent);
    } else if (eventName === "sample") {
      callbacks.onSample?.(parsed as StreamSampleEvent);
    } else if (eventName === "result") {
      callbacks.onResult?.(parsed as TResult);
    } else if (eventName === "error") {
      let msg = String(parsed);
      if (typeof parsed === "object" && parsed) {
        const obj = parsed as { message?: unknown; error?: unknown };
        if (typeof obj.message === "string" && obj.message) msg = obj.message;
        else if (typeof obj.error === "string" && obj.error) msg = obj.error;
        else msg = JSON.stringify(obj);
      }
      callbacks.onError?.(msg);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const chunk = buffer.slice(0, idx);
      const sepMatch = buffer.slice(idx).match(/^\r?\n\r?\n/);
      buffer = buffer.slice(idx + (sepMatch ? sepMatch[0].length : 2));
      dispatchBlock(chunk);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    dispatchBlock(buffer);
  }
}

export function runDemoStream(
  body: {
    scenarioId: string;
    stage?: 1 | 2;
    instant?: boolean;
    locale: Locale;
    previousSamples?: ProbeSample[];
  },
  callbacks: SseCallbacks<AuditResultPayload>,
  signal?: AbortSignal
): Promise<void> {
  return streamSsePost<AuditResultPayload>("/api/demo", body, callbacks, signal);
}

export function runAuditStream(
  body: {
    endpointId?: string;
    baseUrl?: string;
    apiKey?: string;
    model: string;
    protocol?: ApiProtocol;
    accountId?: string;
    preset?: ProbePreset;
    refModelId?: string;
    claimedBinding?: "auto" | "manual";
    locale: Locale;
    concurrency?: number;
    previousSamples?: ProbeSample[];
  },
  callbacks: SseCallbacks<AuditResultPayload>,
  signal?: AbortSignal
): Promise<void> {
  return streamSsePost<AuditResultPayload>("/api/audit", body, callbacks, signal);
}

export function runCompareStream(
  body: {
    endpointA: {
      endpointId?: string;
      baseUrl?: string;
      apiKey?: string;
      model: string;
      protocol?: ApiProtocol;
      accountId?: string;
    };
    endpointB: {
      endpointId?: string;
      baseUrl?: string;
      apiKey?: string;
      model: string;
      protocol?: ApiProtocol;
      accountId?: string;
    };
    preset: ProbePreset;
    locale: Locale;
    concurrency?: number;
  },
  callbacks: SseCallbacks<CompareResultPayload>,
  signal?: AbortSignal
): Promise<void> {
  return streamSsePost<CompareResultPayload>("/api/compare", body, callbacks, signal);
}

export function runEnrollStream(
  body: {
    endpointId?: string;
    baseUrl?: string;
    apiKey?: string;
    model: string;
    protocol?: ApiProtocol;
    accountId?: string;
    id: string;
    displayName?: string;
    vendor?: string;
    family?: string;
    preset?: ProbePreset;
    locale: Locale;
    concurrency?: number;
  },
  callbacks: SseCallbacks<EnrollResultPayload>,
  signal?: AbortSignal
): Promise<void> {
  return streamSsePost<EnrollResultPayload>("/api/enroll", body, callbacks, signal);
}

export async function reanalyzeVerify(body: {
  kind: "verify";
  samples: readonly ProbeSample[];
  claimedModel: string;
  requestModelId?: string;
  refModelId?: string;
  claimedBinding?: "auto" | "manual";
  stageUsed?: "stage1" | "stage2" | "custom";
  locale: Locale;
}): Promise<{ report: VerificationReport }> {
  return fetchJson("/api/reanalyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function reanalyzeCompare(body: {
  kind: "compare";
  samplesA: readonly ProbeSample[];
  samplesB: readonly ProbeSample[];
  locale: Locale;
}): Promise<{ report: CompareReport }> {
  return fetchJson("/api/reanalyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
