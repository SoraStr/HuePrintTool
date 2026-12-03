import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertSafeEndpointUrl,
  autoBindClaimedModel,
  buildEndpointUrl,
  buildProbeJobs,
  collectProbes,
  compareEndpoints,
  computeCellDistance,
  groupSamplesByCell,
  isValidProbePreset,
  loadDemoScenarios,
  loadPrompts,
  loadReferenceLibrary,
  loadThresholds,
  mergeCustomBaselines,
  normalizeLocale,
  normalizeProtocol,
  redactSecrets,
  redactUrlCredentials,
  resolveModelBinding,
  resolveReferenceModel,
  resolveStage2Preset,
  samplesToReferenceModel,
  summarizeReferenceCell,
  VALID_PROBE_PRESETS,
  verifyEndpoint,
  type CollectorProgress,
  type CollectorTarget,
  type Locale,
  type ModelBinding,
  type ProbePreset,
  type ProbeSample,
  type ReferenceCell,
  type ReferenceLibraryData,
  type ReferenceModel,
  type VerificationReport,
} from "../core/index.js";
import {
  deleteSavedEndpoint,
  formatDisplayStorePath,
  getEndpointStorePath,
  getOfflineNoticeText,
  getSavedEndpoint,
  loadEndpointStore,
  maskApiKey,
  setDefaultEndpoint,
  upsertSavedEndpoint,
  type SavedEndpoint,
} from "../cli/endpoints.js";
import {
  deleteCustomBaseline,
  loadCustomBaselines,
  saveCustomBaseline,
  validateBaselineModelOrThrow,
} from "./baselines.js";

const SERVER_VERSION = "1.0.0";
const DEFAULT_WEB_DIST_DIR = fileURLToPath(new URL("../../dist/web", import.meta.url));
const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB
const MAX_SAMPLE_INPUT_COUNT = 2000;
const FORBIDDEN_CELL_PARTS = new Set(["__proto__", "constructor", "prototype"]);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

export interface AppServerOptions {
  webDistDir?: string;
  baselineStorePath?: string;
  endpointStorePath?: string;
  defaultLocale?: Locale;
  allowedHost?: string;
}

export interface StartServerOptions extends AppServerOptions {
  port?: number;
  host?: string;
  open?: boolean;
  locale?: Locale;
  strictPort?: boolean;
}

export interface StartedServer {
  server: http.Server;
  host: string;
  port: number;
  url: string;
}

type Point3 = [number, number, number];
type PointsByCell = Record<string, Point3[]>;

const COMMON_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const HTML_CSP_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...COMMON_SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function beginSse(res: http.ServerResponse): void {
  res.writeHead(200, {
    ...COMMON_SECURITY_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
}

function sendSseEvent(res: http.ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function readJsonBody<T extends Record<string, unknown>>(req: http.IncomingMessage): Promise<T> {
  const ct = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!ct.startsWith("application/json")) {
    throw new BodyError(415, "Content-Type must be application/json");
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      req.resume();
      throw new BodyError(413, "Request body exceeds 4 MiB limit");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {} as T;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new BodyError(400, "Request body must be a JSON object");
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof BodyError) throw err;
    throw new BodyError(400, "Invalid JSON request body");
  }
}

function extractHostNameOnly(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    return closeIdx > 1 ? trimmed.slice(1, closeIdx) : trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

function isLoopbackBoundHost(boundHost?: string): boolean {
  const h = extractHostNameOnly(boundHost ?? "127.0.0.1");
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

function assertAllowedHostAndSameOrigin(
  req: http.IncomingMessage,
  isApiRoute: boolean,
  allowedHost?: string
): void {
  const rawHost = typeof req.headers.host === "string" ? req.headers.host.trim() : "";
  if (!rawHost || !/^[a-z0-9.\-[\]:]+$/i.test(rawHost)) {
    throw new BodyError(403, "Invalid or missing Host header");
  }
  const bound = (allowedHost ?? "127.0.0.1").trim().toLowerCase();
  const reqHostname = extractHostNameOnly(rawHost);
  const isLoopback =
    reqHostname === "127.0.0.1" || reqHostname === "localhost" || reqHostname === "::1";

  if (bound === "0.0.0.0" || bound === "::") {
    const localMachineHost = os.hostname().trim().toLowerCase();
    const isAllowedWildcardHost =
      isLoopback ||
      net.isIP(reqHostname) !== 0 ||
      reqHostname.endsWith(".local") ||
      (Boolean(localMachineHost) && reqHostname === localMachineHost);
    if (!isAllowedWildcardHost) {
      throw new BodyError(403, "Forbidden Host header (DNS rebinding guard)");
    }
  } else {
    const boundHostname = extractHostNameOnly(bound);
    if (!isLoopback && reqHostname !== boundHostname) {
      throw new BodyError(403, "Forbidden Host header (DNS rebinding guard)");
    }
  }

  if (isApiRoute) {
    const secFetchSite = String(req.headers["sec-fetch-site"] ?? "")
      .trim()
      .toLowerCase();
    if (secFetchSite === "cross-site") {
      throw new BodyError(403, "Cross-site API requests are forbidden");
    }

    const rawOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (rawOrigin) {
      if (rawOrigin === "null") {
        throw new BodyError(403, "Null-origin API requests are forbidden");
      }
      let originUrl: URL;
      try {
        originUrl = new URL(rawOrigin);
      } catch {
        throw new BodyError(403, "Malformed Origin header");
      }
      if (
        (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") ||
        originUrl.host.toLowerCase() !== rawHost.toLowerCase()
      ) {
        throw new BodyError(403, "Cross-origin API requests are forbidden");
      }
    }
  }
}

class BodyError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function attachDisconnectAbort(res: http.ServerResponse): AbortController {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });
  return controller;
}

async function getMergedLibrary(baselineStorePath?: string): Promise<{
  library: ReferenceLibraryData;
  builtInCount: number;
  customCount: number;
}> {
  const [baseLib, customModels] = await Promise.all([
    loadReferenceLibrary(),
    loadCustomBaselines(baselineStorePath),
  ]);
  const library = mergeCustomBaselines(baseLib, customModels);
  return {
    library,
    builtInCount: baseLib.models.length,
    customCount: customModels.length,
  };
}

function summarizeLibraryModel(model: ReferenceModel) {
  const { cells, implicitCells, ...rest } = model;
  const implicitCellCount = implicitCells ? Object.keys(implicitCells).length : 0;
  let totalPoints = 0;
  for (const c of Object.values(cells)) {
    totalPoints += c.rgb.length;
  }
  if (implicitCells) {
    for (const c of Object.values(implicitCells)) {
      totalPoints += c.rgb.length;
    }
  }
  return {
    ...rest,
    hasImplicitCanary: implicitCellCount > 0,
    implicitCellCount,
    totalPoints,
  };
}

function getModelSourceCells(
  model: ReferenceModel,
  mode: "standard" | "implicit" | "both"
): Record<string, ReferenceCell> {
  if (mode === "both") {
    return { ...model.cells, ...(model.implicitCells ?? {}) };
  }
  if (mode === "implicit" && model.implicitCells && Object.keys(model.implicitCells).length > 0) {
    return model.implicitCells;
  }
  return model.cells;
}

function computeServerModelBinding(
  models: readonly ReferenceModel[],
  requestModelId: string,
  rawRefModelId?: string,
  rawClaimedBinding?: string
): ModelBinding {
  const reqId = requestModelId.trim();
  const refTrimmed = (rawRefModelId ?? "").trim();
  if (rawClaimedBinding === "manual") {
    if (!refTrimmed) {
      return { requestModelId: reqId, claimedModelId: null, source: "manual" };
    }
    return resolveModelBinding({
      models,
      requestModelId: reqId,
      claimedOverride: refTrimmed,
    });
  }
  if (rawClaimedBinding === "auto") {
    return autoBindClaimedModel(models, reqId);
  }
  if (refTrimmed && refTrimmed.toLowerCase() !== reqId.toLowerCase()) {
    return resolveModelBinding({
      models,
      requestModelId: reqId,
      claimedOverride: refTrimmed,
    });
  }
  return autoBindClaimedModel(models, reqId);
}

function sanitizeEndpointForClient(ep: SavedEndpoint, defaultEndpointId: string | null) {
  return {
    id: ep.id,
    name: ep.name,
    url: redactUrlCredentials(ep.url),
    keyMasked: maskApiKey(ep.key),
    hasKey: Boolean(ep.key),
    protocol: ep.protocol,
    defaultModel: ep.defaultModel ?? null,
    isDefault: ep.id === defaultEndpointId,
    createdAt: ep.createdAt,
    updatedAt: ep.updatedAt,
  };
}

async function resolveTargetWithSavedEndpoint(
  raw: {
    endpointId?: unknown;
    baseUrl?: unknown;
    apiKey?: unknown;
    model?: unknown;
    protocol?: unknown;
    accountId?: unknown;
    maxTokens?: unknown;
    temperature?: unknown;
    reasoningMode?: unknown;
  },
  endpointStorePath?: string,
  allowLoopback = true
): Promise<CollectorTarget | null> {
  const endpointId = typeof raw.endpointId === "string" ? raw.endpointId.trim() : "";
  const saved = endpointId ? await getSavedEndpoint(endpointId, endpointStorePath) : null;
  if (endpointId && !saved) {
    throw new BodyError(404, `Saved endpoint not found: ${endpointId}`);
  }
  const explicitBaseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  const savedTrimmed = saved ? saved.url.trim().replace(/\/+$/, "") : "";
  const savedRedactedTrimmed = saved
    ? redactUrlCredentials(saved.url.trim()).replace(/\/+$/, "")
    : "";
  const explicitNorm = explicitBaseUrl.replace(/\/+$/, "");
  const matchesSavedUrl =
    Boolean(saved) &&
    Boolean(explicitBaseUrl) &&
    (explicitNorm === savedTrimmed || explicitNorm === savedRedactedTrimmed);

  const baseUrl = matchesSavedUrl ? saved!.url.trim() : explicitBaseUrl || (saved?.url ?? "");
  const model =
    typeof raw.model === "string" && raw.model.trim()
      ? raw.model.trim()
      : saved?.defaultModel ?? "";
  if (!baseUrl || !model) {
    return null;
  }
  const explicitKey = typeof raw.apiKey === "string" && raw.apiKey.trim() ? raw.apiKey : "";
  if (saved && explicitBaseUrl && !explicitKey && saved.key && !matchesSavedUrl) {
    throw new BodyError(
      400,
      "Cannot override baseUrl while reusing a saved endpoint's API key; provide an explicit apiKey or clear endpointId."
    );
  }
  const apiKey = explicitKey || saved?.key || undefined;
  const protocolRaw =
    typeof raw.protocol === "string" && raw.protocol.trim()
      ? raw.protocol.trim()
      : saved?.protocol ?? "auto";
  const accountId =
    typeof raw.accountId === "string" && raw.accountId.trim()
      ? raw.accountId.trim()
      : undefined;

  try {
    const normalizedProto = normalizeProtocol(protocolRaw, baseUrl, model);
    const fullUrl = buildEndpointUrl(baseUrl, normalizedProto, model, accountId ?? "");
    assertSafeEndpointUrl(fullUrl, { allowLoopback });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid target endpoint configuration";
    throw new BodyError(400, redactSecrets(msg, [explicitKey, saved?.key, accountId]));
  }

  return {
    baseUrl,
    apiKey,
    model,
    protocol: protocolRaw as CollectorTarget["protocol"],
    accountId,
    maxTokens: typeof raw.maxTokens === "number" ? raw.maxTokens : undefined,
    temperature: typeof raw.temperature === "number" ? raw.temperature : undefined,
    reasoningMode:
      typeof raw.reasoningMode === "string"
        ? (raw.reasoningMode as CollectorTarget["reasoningMode"])
        : undefined,
  };
}

function buildSharedPointsForModel(
  model: ReferenceModel | undefined,
  queryCells: Record<string, ReturnType<typeof groupSamplesByCell>[string]>,
  cellMode: "standard" | "implicit" | "both"
): {
  sharedKeys: string[];
  refPointsByCell: PointsByCell;
  cellDistancesByCell: Record<string, number>;
} {
  const refPointsByCell: PointsByCell = {};
  const cellDistancesByCell: Record<string, number> = {};
  if (!model) return { sharedKeys: [], refPointsByCell, cellDistancesByCell };
  const sourceCells = getModelSourceCells(model, cellMode);
  const sharedKeys = Object.keys(queryCells)
    .filter((ck) => ck in sourceCells && queryCells[ck].n_valid > 0)
    .sort();
  for (const ck of sharedKeys) {
    const sum = summarizeReferenceCell(sourceCells[ck]);
    if (sum.n_valid > 0) {
      refPointsByCell[ck] = sum.rgb_arr;
      cellDistancesByCell[ck] = Number(
        computeCellDistance(sum, queryCells[ck]).energy_reg.toFixed(6)
      );
    }
  }
  return {
    sharedKeys: Object.keys(refPointsByCell),
    refPointsByCell,
    cellDistancesByCell,
  };
}

function buildVerificationPointClouds(
  report: VerificationReport,
  samples: readonly ProbeSample[],
  library: ReferenceLibraryData
): {
  targetModelId: string | null;
  referencePointsByCell: PointsByCell;
  queryPointsByCell: PointsByCell;
  cellDistancesByCell: Record<string, number>;
  topCandidatePointsByCell?: PointsByCell;
  topCandidateCellDistancesByCell?: Record<string, number>;
} {
  const queryCells = groupSamplesByCell(samples, 1.0);
  const queryKeys = Object.keys(queryCells).sort();
  const hasImplicit = queryKeys.some((ck) => ck.startsWith("imp_"));
  const hasStandard = queryKeys.some((ck) => !ck.startsWith("imp_"));
  const cellMode: "standard" | "implicit" | "both" =
    hasImplicit && hasStandard ? "both" : hasImplicit ? "implicit" : "standard";

  const targetModelId =
    report.claimedModelResolved?.modelId ?? report.topCandidate?.modelId ?? null;
  const targetModel = targetModelId
    ? library.models.find((m) => m.id === targetModelId)
    : undefined;

  const { sharedKeys, refPointsByCell, cellDistancesByCell } = buildSharedPointsForModel(
    targetModel,
    queryCells,
    cellMode
  );

  const queryPointsByCell: PointsByCell = {};
  const keysToInclude = sharedKeys.length > 0 ? new Set(sharedKeys) : new Set(queryKeys);

  let topCandidatePointsByCell: PointsByCell | undefined;
  let topCandidateCellDistancesByCell: Record<string, number> | undefined;
  if (report.topCandidate && report.topCandidate.modelId !== targetModelId) {
    const topModel = library.models.find((m) => m.id === report.topCandidate!.modelId);
    const topRes = buildSharedPointsForModel(topModel, queryCells, cellMode);
    topCandidatePointsByCell = topRes.refPointsByCell;
    topCandidateCellDistancesByCell = topRes.cellDistancesByCell;
    for (const ck of topRes.sharedKeys) {
      keysToInclude.add(ck);
    }
  }

  for (const ck of Array.from(keysToInclude).sort()) {
    if (queryCells[ck]?.n_valid > 0) {
      queryPointsByCell[ck] = queryCells[ck].rgb_arr;
    }
  }

  return {
    targetModelId,
    referencePointsByCell: refPointsByCell,
    queryPointsByCell,
    cellDistancesByCell,
    ...(topCandidatePointsByCell ? { topCandidatePointsByCell } : {}),
    ...(topCandidateCellDistancesByCell ? { topCandidateCellDistancesByCell } : {}),
  };
}

function computeUsageSummary(samples: readonly ProbeSample[], _modelName?: string) {
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  for (const s of samples) {
    inputTokens += s.usage?.input_tokens ?? 55;
    outputTokens += s.usage?.output_tokens ?? 8;
    reasoningTokens += s.usage?.reasoning_tokens ?? 0;
  }
  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
  };
}

function mergeSampleLists(
  previous: readonly ProbeSample[],
  incoming: readonly ProbeSample[]
): ProbeSample[] {
  if (previous.length === 0) return [...incoming];
  const byKey = new Map<string, ProbeSample>();
  for (const s of previous) {
    byKey.set(s.trial_key, s);
  }
  for (const s of incoming) {
    byKey.set(s.trial_key, s);
  }
  return Array.from(byKey.values());
}

function sanitizeSamplesInput(raw: unknown): ProbeSample[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length > MAX_SAMPLE_INPUT_COUNT) {
    throw new BodyError(413, `Sample count exceeds maximum of ${MAX_SAMPLE_INPUT_COUNT}`);
  }
  const out: ProbeSample[] = [];
  for (const s of raw) {
    if (!s || typeof s !== "object" || Array.isArray(s)) continue;
    const sample = s as ProbeSample;
    if (typeof sample.task_id !== "string" || !sample.task_id || sample.task_id.length > 96) {
      continue;
    }
    if (FORBIDDEN_CELL_PARTS.has(sample.task_id)) continue;
    if (
      sample.trial_key !== undefined &&
      (typeof sample.trial_key !== "string" ||
        sample.trial_key.length > 256 ||
        FORBIDDEN_CELL_PARTS.has(sample.trial_key))
    ) {
      continue;
    }
    if (
      sample.lang !== undefined &&
      (typeof sample.lang !== "string" ||
        sample.lang.length > 32 ||
        FORBIDDEN_CELL_PARTS.has(sample.lang))
    ) {
      continue;
    }
    const cleanRawText =
      typeof sample.raw_text === "string" ? sample.raw_text.slice(0, 16384) : "";
    const cleanReasoning =
      typeof sample.explicit_reasoning === "string"
        ? sample.explicit_reasoning.slice(0, 32768)
        : undefined;
    out.push({
      ...sample,
      raw_text: cleanRawText,
      ...(cleanReasoning !== undefined ? { explicit_reasoning: cleanReasoning } : {}),
    });
  }
  return out;
}

async function serveStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  webDistDir: string
): Promise<void> {
  if (pathname.includes("\0") || pathname.includes("\\")) {
    res.writeHead(400, COMMON_SECURITY_HEADERS);
    res.end("Bad Request");
    return;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, COMMON_SECURITY_HEADERS);
    res.end("Bad Request");
    return;
  }

  if (decodedPathname.includes("\0") || decodedPathname.includes("\\")) {
    res.writeHead(400, COMMON_SECURITY_HEADERS);
    res.end("Bad Request");
    return;
  }

  const rootDir = path.resolve(webDistDir);
  const relPath =
    decodedPathname === "/" ? "index.html" : decodedPathname.replace(/^\/+/, "");
  const resolved = path.resolve(rootDir, relPath);

  if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {
    res.writeHead(403, COMMON_SECURITY_HEADERS);
    res.end("Forbidden");
    return;
  }

  const realRoot = await fs.realpath(rootDir).catch(() => null);

  const isInsideRealRoot = async (candidatePath: string): Promise<string | null> => {
    if (!realRoot) return null;
    try {
      const realCandidate = await fs.realpath(candidatePath);
      if (realCandidate === realRoot || realCandidate.startsWith(realRoot + path.sep)) {
        return realCandidate;
      }
      return null;
    } catch {
      return null;
    }
  };

  const tryRead = async (targetPath: string): Promise<{ data: Buffer; filePath: string } | null> => {
    try {
      const stat = await fs.stat(targetPath);
      if (stat.isFile()) {
        const realFile = await isInsideRealRoot(targetPath);
        if (!realFile) return null;
        const data = await fs.readFile(realFile);
        return { data, filePath: realFile };
      }
      if (stat.isDirectory()) {
        const idx = path.join(targetPath, "index.html");
        const idxStat = await fs.stat(idx);
        if (idxStat.isFile()) {
          const realIdx = await isInsideRealRoot(idx);
          if (!realIdx) return null;
          return { data: await fs.readFile(realIdx), filePath: realIdx };
        }
      }
      return null;
    } catch {
      return null;
    }
  };

  const ASSET_EXT_RE = /\.(?:js|mjs|css|map|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|eot|json|txt|xml)$/i;

  let hit = await tryRead(resolved);
  if (!hit && !ASSET_EXT_RE.test(decodedPathname)) {
    // SPA fallback for client-side navigation routes only; missing static assets return 404
    hit = await tryRead(path.join(rootDir, "index.html"));
  }

  if (!hit) {
    res.writeHead(404, {
      ...COMMON_SECURITY_HEADERS,
      "Content-Type": "text/plain; charset=utf-8",
    });
    res.end(
      ASSET_EXT_RE.test(decodedPathname)
        ? "Static asset not found"
        : "Static bundle not found. Run `npm run build:web` first."
    );
    return;
  }

  const ext = path.extname(hit.filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const headers: Record<string, string | number> = {
    ...COMMON_SECURITY_HEADERS,
    "Content-Type": contentType,
    "Content-Length": hit.data.length,
  };
  if (ext === ".html") {
    headers["Cache-Control"] = "no-cache";
    headers["Content-Security-Policy"] = HTML_CSP_POLICY;
  } else if (hit.filePath.includes(`${path.sep}assets${path.sep}`)) {
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
  }

  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
  } else {
    res.end(hit.data);
  }
}

/**
 * Create the zero-dependency HuePrint HTTP + SSE server without binding to a port yet.
 */
export function createAppServer(options: AppServerOptions = {}): http.Server {
  const webDistDir = options.webDistDir
    ? path.resolve(options.webDistDir)
    : DEFAULT_WEB_DIST_DIR;
  const baselineStorePath = options.baselineStorePath;
  const endpointStorePath = options.endpointStorePath;
  const defaultLocale = options.defaultLocale ?? "zh-CN";
  const allowedHost = options.allowedHost;
  const allowLoopbackTargets = isLoopbackBoundHost(allowedHost);

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = parsedUrl.pathname;
      const isApiRoute = pathname.startsWith("/api/") || pathname === "/api";

      assertAllowedHostAndSameOrigin(req, isApiRoute, allowedHost);

      if (!isApiRoute) {
        if (method === "GET" || method === "HEAD") {
          await serveStaticFile(req, res, pathname, webDistDir);
          return;
        }
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }

      // GET /api/health
      if (method === "GET" && pathname === "/api/health") {
        const [baseLib, customModels, endpointStore] = await Promise.all([
          loadReferenceLibrary(),
          loadCustomBaselines(baselineStorePath),
          loadEndpointStore(endpointStorePath),
        ]);
        sendJson(res, 200, {
          ok: true,
          version: SERVER_VERSION,
          libraryCount: baseLib.models.length,
          customCount: customModels.length,
          endpointCount: endpointStore.endpoints.length,
        });
        return;
      }

      // GET /api/endpoints
      if (method === "GET" && pathname === "/api/endpoints") {
        const locale = normalizeLocale(parsedUrl.searchParams.get("locale") ?? defaultLocale);
        const storePath = getEndpointStorePath(endpointStorePath);
        const store = await loadEndpointStore(storePath);
        sendJson(res, 200, {
          displayPath: formatDisplayStorePath(storePath),
          notice: getOfflineNoticeText(locale),
          defaultEndpointId: store.defaultEndpointId,
          count: store.endpoints.length,
          endpoints: store.endpoints.map((ep) =>
            sanitizeEndpointForClient(ep, store.defaultEndpointId)
          ),
        });
        return;
      }

      // POST /api/endpoints/default
      if (method === "POST" && pathname === "/api/endpoints/default") {
        const body = await readJsonBody(req);
        const id = typeof body.id === "string" ? body.id.trim() : "";
        if (!id) {
          sendJson(res, 400, { error: "Missing endpoint `id`" });
          return;
        }
        const resDef = await setDefaultEndpoint(id, endpointStorePath);
        if (!resDef.endpoint) {
          sendJson(res, 404, { error: `Saved endpoint not found: ${id}` });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          defaultEndpointId: resDef.store.defaultEndpointId,
          endpoints: resDef.store.endpoints.map((ep) =>
            sanitizeEndpointForClient(ep, resDef.store.defaultEndpointId)
          ),
        });
        return;
      }

      // POST /api/endpoints
      if (method === "POST" && pathname === "/api/endpoints") {
        const body = await readJsonBody(req);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const url = typeof body.url === "string" ? body.url.trim() : "";
        if (!name || !url) {
          sendJson(res, 400, { error: "Missing required `name` or `url`" });
          return;
        }
        try {
          assertSafeEndpointUrl(url, { allowLoopback: allowLoopbackTargets });
          if (typeof body.protocol === "string" && body.protocol.trim()) {
            normalizeProtocol(body.protocol.trim(), url, "");
          }
        } catch (err) {
          sendJson(res, 400, {
            error: redactSecrets(
              err instanceof Error ? err.message : "Invalid endpoint URL or protocol",
              [typeof body.key === "string" ? body.key : undefined]
            ),
          });
          return;
        }
        const saved = await upsertSavedEndpoint(
          {
            id: typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined,
            name,
            url,
            key: typeof body.key === "string" ? body.key : undefined,
            protocol: typeof body.protocol === "string" ? body.protocol : undefined,
            defaultModel: typeof body.defaultModel === "string" ? body.defaultModel : undefined,
            setDefault: Boolean(body.setDefault),
          },
          endpointStorePath
        );
        sendJson(res, 201, {
          ok: true,
          displayPath: formatDisplayStorePath(saved.path),
          defaultEndpointId: saved.store.defaultEndpointId,
          endpoint: sanitizeEndpointForClient(saved.endpoint, saved.store.defaultEndpointId),
          endpoints: saved.store.endpoints.map((ep) =>
            sanitizeEndpointForClient(ep, saved.store.defaultEndpointId)
          ),
        });
        return;
      }

      // DELETE /api/endpoints?id=... or DELETE /api/endpoints/:encodedId
      if (
        method === "DELETE" &&
        (pathname === "/api/endpoints" || pathname.startsWith("/api/endpoints/"))
      ) {
        let id = parsedUrl.searchParams.get("id") ?? "";
        if (!id && pathname.startsWith("/api/endpoints/")) {
          try {
            id = decodeURIComponent(pathname.slice("/api/endpoints/".length));
          } catch {
            sendJson(res, 400, { error: "Invalid endpoint id encoding" });
            return;
          }
        }
        if (!id.trim()) {
          sendJson(res, 400, { error: "Missing endpoint `id`" });
          return;
        }
        const delRes = await deleteSavedEndpoint(id, endpointStorePath);
        if (!delRes.deleted) {
          sendJson(res, 404, { ok: false, error: `Saved endpoint not found: ${id}` });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          deleted: true,
          id,
          defaultEndpointId: delRes.store.defaultEndpointId,
          endpoints: delRes.store.endpoints.map((ep) =>
            sanitizeEndpointForClient(ep, delRes.store.defaultEndpointId)
          ),
        });
        return;
      }

      // GET /api/prompts
      if (method === "GET" && pathname === "/api/prompts") {
        const prompts = await loadPrompts();
        sendJson(res, 200, prompts);
        return;
      }

      // GET /api/thresholds
      if (method === "GET" && pathname === "/api/thresholds") {
        const thresholds = await loadThresholds();
        sendJson(res, 200, thresholds);
        return;
      }

      // GET /api/library
      if (method === "GET" && pathname === "/api/library") {
        const { library, customCount } = await getMergedLibrary(baselineStorePath);
        sendJson(res, 200, {
          models: library.models.map(summarizeLibraryModel),
          customCount,
        });
        return;
      }

      // GET /api/library/detail?id=...
      if (method === "GET" && pathname === "/api/library/detail") {
        const rawId = parsedUrl.searchParams.get("id") ?? "";
        if (!rawId.trim()) {
          sendJson(res, 400, { error: "Missing `id` query parameter" });
          return;
        }
        const { library } = await getMergedLibrary(baselineStorePath);
        const found = resolveReferenceModel(library, rawId);
        if (!found) {
          sendJson(res, 404, { error: `Model not found: ${rawId}` });
          return;
        }
        sendJson(res, 200, found);
        return;
      }

      // GET /api/library/:encodedId
      if (method === "GET" && pathname.startsWith("/api/library/")) {
        const encoded = pathname.slice("/api/library/".length);
        let decodedId = encoded;
        try {
          decodedId = decodeURIComponent(encoded);
        } catch {
          sendJson(res, 400, { error: "Invalid model id encoding" });
          return;
        }
        if (!decodedId.trim()) {
          sendJson(res, 400, { error: "Missing model id" });
          return;
        }
        const { library } = await getMergedLibrary(baselineStorePath);
        const found = resolveReferenceModel(library, decodedId);
        if (!found) {
          sendJson(res, 404, { error: `Model not found: ${decodedId}` });
          return;
        }
        sendJson(res, 200, found);
        return;
      }

      // GET /api/demos
      if (method === "GET" && pathname === "/api/demos") {
        const demos = await loadDemoScenarios();
        sendJson(res, 200, {
          scenarios: demos.scenarios.map(({ stage1Samples, stage2Samples, ...meta }) => ({
            ...meta,
            stage1Count: stage1Samples.length,
            stage2Count: stage2Samples.length,
          })),
        });
        return;
      }

      // POST /api/demo (SSE)
      if (method === "POST" && pathname === "/api/demo") {
        const body = await readJsonBody(req);
        const scenarioId = typeof body.scenarioId === "string" ? body.scenarioId.trim() : "";
        if (!scenarioId) {
          sendJson(res, 400, { error: "Missing `scenarioId`" });
          return;
        }
        const demos = await loadDemoScenarios();
        const scenario = demos.scenarios.find((s) => s.id === scenarioId);
        if (!scenario) {
          sendJson(res, 404, { error: `Unknown demo scenario: ${scenarioId}` });
          return;
        }

        const stage: 1 | 2 = body.stage === 2 ? 2 : 1;
        const instant = Boolean(body.instant);
        const locale = normalizeLocale(
          typeof body.locale === "string" ? body.locale : defaultLocale
        );
        const previousSamples = sanitizeSamplesInput(body.previousSamples);

        const streamSamples =
          stage === 2 ? scenario.stage2Samples : scenario.stage1Samples;
        const allSamples =
          stage === 2
            ? mergeSampleLists(
                previousSamples.length > 0 ? previousSamples : scenario.stage1Samples,
                scenario.stage2Samples
              )
            : [...scenario.stage1Samples];

        const abortController = attachDisconnectAbort(res);
        beginSse(res);
        sendSseEvent(res, "start", {
          mode: "demo",
          scenarioId: scenario.id,
          stage,
          claimedModel: scenario.claimedModel,
          actualModel: scenario.actualModel,
          total: streamSamples.length,
          totalSamples: allSamples.length,
        });

        const tStart = performance.now();
        let valid = 0;
        let invalid = 0;
        let inTok = 0;
        let outTok = 0;

        try {
          for (let i = 0; i < streamSamples.length; i++) {
            if (abortController.signal.aborted) {
              res.end();
              return;
            }
            const sample = streamSamples[i];
            if (sample.parsed?.status === "valid") valid++;
            else invalid++;
            inTok += sample.usage?.input_tokens ?? 55;
            outTok += sample.usage?.output_tokens ?? 8;

            const progress: CollectorProgress = {
              completed: i + 1,
              total: streamSamples.length,
              valid,
              invalid,
              failed: 0,
              latestSample: sample,
              elapsedMs: Math.round(performance.now() - tStart),
              estimatedInputTokens: inTok,
              estimatedOutputTokens: outTok,
            };
            sendSseEvent(res, "sample", { sample, progress });

            if (!instant && i < streamSamples.length - 1) {
              await sleepAbortable(18, abortController.signal);
            }
          }

          if (abortController.signal.aborted) {
            res.end();
            return;
          }

          const [{ library }, thresholds] = await Promise.all([
            getMergedLibrary(baselineStorePath),
            loadThresholds(),
          ]);

          const report = await verifyEndpoint({
            claimedModel: scenario.claimedModel,
            samples: allSamples,
            locale,
            library,
            thresholds,
            stage: stage === 2 ? "stage2" : "stage1",
          });

          const clouds = buildVerificationPointClouds(report, allSamples, library);
          const usageSummary = computeUsageSummary(allSamples, scenario.actualModel);

          sendSseEvent(res, "result", {
            report,
            samples: allSamples,
            ...clouds,
            usageSummary,
          });
        } catch (err) {
          sendSseEvent(res, "error", {
            message: redactSecrets(err instanceof Error ? err.message : String(err)),
          });
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      // POST /api/audit (SSE)
      if (method === "POST" && pathname === "/api/audit") {
        const body = await readJsonBody(req);
        const target = await resolveTargetWithSavedEndpoint(
          body,
          endpointStorePath,
          allowLoopbackTargets
        );
        if (!target) {
          sendJson(res, 400, { error: "Missing required `baseUrl` or `model`" });
          return;
        }
        const model = target.model;

        const previousSamples = sanitizeSamplesInput(body.previousSamples);
        const isStage2 = body.stage === 2 || body.preset === "stage2" || previousSamples.length > 0;
        const requestedPreset = typeof body.preset === "string" ? body.preset.trim() : "";
        if (requestedPreset && !isValidProbePreset(requestedPreset)) {
          sendJson(res, 400, {
            error: `Invalid preset "${requestedPreset}". Expected one of: ${VALID_PROBE_PRESETS.join(", ")}.`,
          });
          return;
        }
        const preset: ProbePreset =
          isStage2 && (!requestedPreset || requestedPreset === "stage2")
            ? resolveStage2Preset(undefined, previousSamples)
            : ((requestedPreset || "quick") as ProbePreset);
        const rawRefModelId =
          typeof body.refModelId === "string" ? body.refModelId.trim() : "";
        const rawClaimedBinding =
          body.claimedBinding === "manual" || body.claimedBinding === "auto"
            ? body.claimedBinding
            : undefined;
        const locale = normalizeLocale(
          typeof body.locale === "string" ? body.locale : defaultLocale
        );
        const concurrency =
          typeof body.concurrency === "number" && Number.isFinite(body.concurrency)
            ? Math.max(1, Math.min(24, Math.floor(body.concurrency)))
            : 6;

        const [promptsBattery, initialLibRes] = await Promise.all([
          loadPrompts(),
          getMergedLibrary(baselineStorePath),
        ]);
        const initialBinding = computeServerModelBinding(
          initialLibRes.library.models,
          model,
          rawRefModelId,
          rawClaimedBinding
        );
        const initialClaimedModel =
          rawClaimedBinding !== undefined || Boolean(rawRefModelId)
            ? initialBinding.claimedModelId ?? model.trim()
            : model.trim();
        const jobCount = buildProbeJobs(promptsBattery, { preset }).length;
        const abortController = attachDisconnectAbort(res);
        beginSse(res);
        sendSseEvent(res, "start", {
          mode: "audit",
          model,
          claimedModel: initialClaimedModel,
          preset,
          previousCount: previousSamples.length,
          total: jobCount,
          totalSamples: previousSamples.length + jobCount,
        });

        let firstError: Error | null = null;
        try {
          const collectRes = await collectProbes({
            target,
            preset,
            concurrency,
            promptsBattery,
            signal: abortController.signal,
            onSample: (sample, progress) => {
              sendSseEvent(res, "sample", { sample, progress });
            },
            onError: (err) => {
              if (!firstError) firstError = err;
            },
          });

          if (abortController.signal.aborted) {
            res.end();
            return;
          }

          if (collectRes.samples.length === 0 && collectRes.failedCount > 0 && firstError) {
            sendSseEvent(res, "error", {
              message: redactSecrets((firstError as Error).message, [
                target.apiKey,
                target.accountId,
              ]),
            });
            return;
          }

          const allSamples = mergeSampleLists(previousSamples, collectRes.samples);
          const [{ library }, thresholds] = await Promise.all([
            getMergedLibrary(baselineStorePath),
            loadThresholds(),
          ]);
          const modelBinding = computeServerModelBinding(
            library.models,
            model,
            rawRefModelId,
            rawClaimedBinding
          );
          const effectiveClaimedModel =
            rawClaimedBinding !== undefined || Boolean(rawRefModelId)
              ? modelBinding.claimedModelId ?? model.trim()
              : model.trim();

          const report = await verifyEndpoint({
            claimedModel: effectiveClaimedModel,
            modelBinding,
            samples: allSamples,
            locale,
            library,
            thresholds,
            stage:
              previousSamples.length > 0 ||
              preset === "stage2" ||
              preset === "stealth_stage2" ||
              preset === "standard_stage2" ||
              preset === "deep_stage2"
                ? "stage2"
                : "auto",
          });

          const clouds = buildVerificationPointClouds(report, allSamples, library);
          const usageSummary =
            previousSamples.length > 0
              ? computeUsageSummary(allSamples, model)
              : collectRes.usageSummary;

          sendSseEvent(res, "result", {
            report,
            samples: allSamples,
            ...clouds,
            usageSummary,
          });
        } catch (err) {
          if (!abortController.signal.aborted) {
            sendSseEvent(res, "error", {
              message: redactSecrets(err instanceof Error ? err.message : String(err), [
                target.apiKey,
                target.accountId,
              ]),
            });
          }
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      // POST /api/compare (SSE)
      if (method === "POST" && pathname === "/api/compare") {
        const body = await readJsonBody(req);
        const rawA = (body.endpointA && typeof body.endpointA === "object"
          ? body.endpointA
          : {}) as Record<string, unknown>;
        const rawB = (body.endpointB && typeof body.endpointB === "object"
          ? body.endpointB
          : {}) as Record<string, unknown>;
        const [targetA, targetB] = await Promise.all([
          resolveTargetWithSavedEndpoint(rawA, endpointStorePath, allowLoopbackTargets),
          resolveTargetWithSavedEndpoint(rawB, endpointStorePath, allowLoopbackTargets),
        ]);
        if (!targetA || !targetB) {
          sendJson(res, 400, {
            error: "Both `endpointA` and `endpointB` must specify `baseUrl` and `model`",
          });
          return;
        }

        const presetCandidate =
          typeof body.preset === "string" && body.preset.trim() ? body.preset.trim() : "quick";
        if (!isValidProbePreset(presetCandidate)) {
          sendJson(res, 400, {
            error: `Invalid preset "${presetCandidate}". Expected one of: ${VALID_PROBE_PRESETS.join(", ")}.`,
          });
          return;
        }
        const preset: ProbePreset = presetCandidate;
        const locale = normalizeLocale(
          typeof body.locale === "string" ? body.locale : defaultLocale
        );
        const concurrency =
          typeof body.concurrency === "number" && Number.isFinite(body.concurrency)
            ? Math.max(1, Math.min(24, Math.floor(body.concurrency)))
            : 6;

        const promptsBattery = await loadPrompts();
        const jobCount = buildProbeJobs(promptsBattery, { preset }).length;
        const abortController = attachDisconnectAbort(res);
        beginSse(res);
        sendSseEvent(res, "start", {
          mode: "compare",
          preset,
          modelA: targetA.model,
          modelB: targetB.model,
          total: jobCount * 2,
          totalPerSide: jobCount,
        });

        let errA: Error | null = null;
        let errB: Error | null = null;
        try {
          const [resA, resB, thresholds] = await Promise.all([
            collectProbes({
              target: targetA,
              preset,
              concurrency,
              promptsBattery,
              signal: abortController.signal,
              onSample: (sample, progress) => {
                sendSseEvent(res, "sample", { side: "A", sample, progress });
              },
              onError: (err) => {
                if (!errA) errA = err;
              },
            }),
            collectProbes({
              target: targetB,
              preset,
              concurrency,
              promptsBattery,
              signal: abortController.signal,
              onSample: (sample, progress) => {
                sendSseEvent(res, "sample", { side: "B", sample, progress });
              },
              onError: (err) => {
                if (!errB) errB = err;
              },
            }),
            loadThresholds(),
          ]);

          if (abortController.signal.aborted) {
            res.end();
            return;
          }

          if (
            (resA.samples.length === 0 && resA.failedCount > 0) ||
            (resB.samples.length === 0 && resB.failedCount > 0)
          ) {
            const rawMsg =
              resA.samples.length === 0 && errA
                ? `[A] ${(errA as Error).message}`
                : `[B] ${((errB ?? errA) as Error | null)?.message ?? "Compare endpoint request failed"}`;
            sendSseEvent(res, "error", {
              message: redactSecrets(rawMsg, [
                targetA.apiKey,
                targetA.accountId,
                targetB.apiKey,
                targetB.accountId,
              ]),
            });
            return;
          }

          const report = await compareEndpoints({
            samplesA: resA.samples,
            samplesB: resB.samples,
            locale,
            thresholds,
          });

          const cellsA = groupSamplesByCell(resA.samples, 1.0);
          const cellsB = groupSamplesByCell(resB.samples, 1.0);
          const sharedKeys = Object.keys(cellsA)
            .filter((ck) => ck in cellsB && cellsA[ck].n_valid > 0 && cellsB[ck].n_valid > 0)
            .sort();
          const pointsAByCell: PointsByCell = {};
          const pointsBByCell: PointsByCell = {};
          const cellDistancesByCell: Record<string, number> = {};
          for (const ck of sharedKeys) {
            pointsAByCell[ck] = cellsA[ck].rgb_arr;
            pointsBByCell[ck] = cellsB[ck].rgb_arr;
            cellDistancesByCell[ck] = Number(
              computeCellDistance(cellsA[ck], cellsB[ck]).energy_reg.toFixed(6)
            );
          }

          sendSseEvent(res, "result", {
            report,
            samplesA: resA.samples,
            samplesB: resB.samples,
            pointsAByCell,
            pointsBByCell,
            cellDistancesByCell,
            usageA: resA.usageSummary,
            usageB: resB.usageSummary,
          });
        } catch (err) {
          if (!abortController.signal.aborted) {
            sendSseEvent(res, "error", {
              message: redactSecrets(err instanceof Error ? err.message : String(err), [
                targetA.apiKey,
                targetA.accountId,
                targetB.apiKey,
                targetB.accountId,
              ]),
            });
          }
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      // POST /api/enroll (SSE)
      if (method === "POST" && pathname === "/api/enroll") {
        const body = await readJsonBody(req);
        const target = await resolveTargetWithSavedEndpoint(
          body,
          endpointStorePath,
          allowLoopbackTargets
        );
        const id = typeof body.id === "string" ? body.id.trim() : "";
        if (!target || !id) {
          sendJson(res, 400, { error: "Missing required `baseUrl`, `model`, or `id`" });
          return;
        }
        const model = target.model;

        const presetCandidate =
          typeof body.preset === "string" && body.preset.trim() ? body.preset.trim() : "standard";
        if (!isValidProbePreset(presetCandidate)) {
          sendJson(res, 400, {
            error: `Invalid preset "${presetCandidate}". Expected one of: ${VALID_PROBE_PRESETS.join(", ")}.`,
          });
          return;
        }
        const preset: ProbePreset = presetCandidate;
        const concurrency =
          typeof body.concurrency === "number" && Number.isFinite(body.concurrency)
            ? Math.max(1, Math.min(24, Math.floor(body.concurrency)))
            : 6;

        const promptsBattery = await loadPrompts();
        const jobCount = buildProbeJobs(promptsBattery, { preset }).length;
        const abortController = attachDisconnectAbort(res);
        beginSse(res);
        sendSseEvent(res, "start", {
          mode: "enroll",
          id,
          model,
          preset,
          total: jobCount,
        });

        let firstError: Error | null = null;
        try {
          const collectRes = await collectProbes({
            target,
            preset,
            concurrency,
            promptsBattery,
            signal: abortController.signal,
            onSample: (sample, progress) => {
              sendSseEvent(res, "sample", { sample, progress });
            },
            onError: (err) => {
              if (!firstError) firstError = err;
            },
          });

          if (abortController.signal.aborted) {
            res.end();
            return;
          }

          if (collectRes.samples.length === 0 && collectRes.failedCount > 0 && firstError) {
            sendSseEvent(res, "error", {
              message: redactSecrets((firstError as Error).message, [
                target.apiKey,
                target.accountId,
              ]),
            });
            return;
          }

          const refModel = samplesToReferenceModel(collectRes.samples, {
            id,
            displayName: typeof body.displayName === "string" ? body.displayName : undefined,
            vendor: typeof body.vendor === "string" ? body.vendor : undefined,
            family: typeof body.family === "string" ? body.family : undefined,
            aliases: Array.isArray(body.aliases)
              ? body.aliases.filter((a): a is string => typeof a === "string")
              : [model],
            isCustom: true,
          });

          const validCellCount =
            Object.keys(refModel.cells).length + Object.keys(refModel.implicitCells ?? {}).length;
          if (validCellCount < 2) {
            sendSseEvent(res, "error", {
              message: `Enrollment failed: only ${validCellCount} valid probe cell(s) collected (need at least 2). Baseline not saved.`,
            });
            return;
          }

          const savedModel = await saveCustomBaseline(refModel, baselineStorePath);
          sendSseEvent(res, "result", {
            savedModel,
            usageSummary: collectRes.usageSummary,
            sampleCount: collectRes.samples.length,
          });
        } catch (err) {
          if (!abortController.signal.aborted) {
            sendSseEvent(res, "error", {
              message: redactSecrets(err instanceof Error ? err.message : String(err), [
                target.apiKey,
                target.accountId,
              ]),
            });
          }
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      // GET /api/baselines
      if (method === "GET" && pathname === "/api/baselines") {
        const models = await loadCustomBaselines(baselineStorePath);
        sendJson(res, 200, { models, count: models.length });
        return;
      }

      // POST /api/baselines
      if (method === "POST" && pathname === "/api/baselines") {
        const body = await readJsonBody(req);
        let toSave: ReferenceModel;

        if (body.model && typeof body.model === "object" && !Array.isArray(body.model)) {
          try {
            toSave = validateBaselineModelOrThrow(body.model);
          } catch (err) {
            sendJson(res, 400, {
              error: err instanceof Error ? err.message : "Invalid baseline model",
            });
            return;
          }
        } else if (Array.isArray(body.samples)) {
          const meta = (
            body.meta && typeof body.meta === "object" && !Array.isArray(body.meta)
              ? body.meta
              : {}
          ) as Record<string, unknown>;
          const id = typeof meta.id === "string" ? meta.id.trim() : "";
          if (!id) {
            sendJson(res, 400, { error: "Baseline `meta.id` is required when saving from samples" });
            return;
          }
          toSave = samplesToReferenceModel(sanitizeSamplesInput(body.samples), {
            id,
            displayName: typeof meta.displayName === "string" ? meta.displayName : undefined,
            vendor: typeof meta.vendor === "string" ? meta.vendor : undefined,
            family: typeof meta.family === "string" ? meta.family : undefined,
            sublineage: typeof meta.sublineage === "string" ? meta.sublineage : undefined,
            aliases: Array.isArray(meta.aliases)
              ? meta.aliases.filter((a): a is string => typeof a === "string")
              : undefined,
            isCustom: true,
          });
        } else {
          sendJson(res, 400, {
            error: "Request body must provide `{ model }` or `{ samples, meta }`",
          });
          return;
        }

        const savedModel = await saveCustomBaseline(toSave, baselineStorePath);
        sendJson(res, 201, { ok: true, savedModel });
        return;
      }

      // DELETE /api/baselines?id=... or DELETE /api/baselines/:encodedId
      if (
        method === "DELETE" &&
        (pathname === "/api/baselines" || pathname.startsWith("/api/baselines/"))
      ) {
        let id = parsedUrl.searchParams.get("id") ?? "";
        if (!id && pathname.startsWith("/api/baselines/")) {
          const encoded = pathname.slice("/api/baselines/".length);
          try {
            id = decodeURIComponent(encoded);
          } catch {
            sendJson(res, 400, { error: "Invalid baseline id encoding" });
            return;
          }
        }
        if (!id.trim()) {
          sendJson(res, 400, { error: "Missing baseline `id`" });
          return;
        }
        const deleted = await deleteCustomBaseline(id, baselineStorePath);
        if (!deleted) {
          sendJson(res, 404, { ok: false, error: `Baseline not found: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true, deleted: true, id });
        return;
      }

      // POST /api/reanalyze
      if (method === "POST" && pathname === "/api/reanalyze") {
        const body = await readJsonBody(req);
        const kind = typeof body.kind === "string" ? body.kind.trim() : "";
        const locale = normalizeLocale(
          typeof body.locale === "string" ? body.locale : defaultLocale
        );

        if (kind === "verify") {
          if (!Array.isArray(body.samples)) {
            sendJson(res, 400, { error: "Missing `samples` array for verify reanalyze" });
            return;
          }
          const samples = sanitizeSamplesInput(body.samples);
          const refModelId =
            typeof body.refModelId === "string" && body.refModelId.trim()
              ? body.refModelId.trim()
              : "";
          const rawClaimedInput =
            typeof body.claimedModel === "string" ? body.claimedModel.trim() : "";
          const requestModelId =
            typeof body.requestModelId === "string" && body.requestModelId.trim()
              ? body.requestModelId.trim()
              : rawClaimedInput || refModelId;
          const rawClaimedBinding =
            body.claimedBinding === "manual" || body.claimedBinding === "auto"
              ? body.claimedBinding
              : undefined;
          if (!requestModelId && !refModelId) {
            sendJson(res, 400, { error: "Missing `claimedModel` or `refModelId`" });
            return;
          }
          const stageUsed = typeof body.stageUsed === "string" ? body.stageUsed.trim() : "";
          const stage: "stage1" | "stage2" = stageUsed === "stage2" ? "stage2" : "stage1";
          const [{ library }, thresholds] = await Promise.all([
            getMergedLibrary(baselineStorePath),
            loadThresholds(),
          ]);
          const hasExplicitBindingContext =
            rawClaimedBinding !== undefined || typeof body.requestModelId === "string";
          const modelBinding = hasExplicitBindingContext
            ? computeServerModelBinding(
                library.models,
                requestModelId,
                refModelId,
                rawClaimedBinding
              )
            : undefined;
          const claimedModel = modelBinding
            ? modelBinding.claimedModelId ?? requestModelId
            : refModelId || rawClaimedInput;
          const report = await verifyEndpoint({
            claimedModel,
            ...(modelBinding ? { modelBinding } : {}),
            samples,
            locale,
            library,
            thresholds,
            stage,
          });
          sendJson(res, 200, { report });
          return;
        }

        if (kind === "compare") {
          if (!Array.isArray(body.samplesA) || !Array.isArray(body.samplesB)) {
            sendJson(res, 400, {
              error: "Missing `samplesA` or `samplesB` arrays for compare reanalyze",
            });
            return;
          }
          const samplesA = sanitizeSamplesInput(body.samplesA);
          const samplesB = sanitizeSamplesInput(body.samplesB);
          const thresholds = await loadThresholds();
          const report = await compareEndpoints({
            samplesA,
            samplesB,
            locale,
            thresholds,
          });
          sendJson(res, 200, { report });
          return;
        }

        sendJson(res, 400, { error: "Invalid `kind`: expected 'verify' or 'compare'" });
        return;
      }

      sendJson(res, 404, { error: `Unknown API endpoint: ${method} ${pathname}` });
    } catch (err) {
      if (err instanceof BodyError) {
        if (!res.headersSent) {
          sendJson(res, err.status, { error: redactSecrets(err.message) });
        }
        return;
      }
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: redactSecrets(err instanceof Error ? err.message : "Internal server error"),
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  server.headersTimeout = 15_000;
  server.requestTimeout = 300_000;
  server.keepAliveTimeout = 5_000;

  return server;
}

function openBrowser(url: string): void {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    const safeUrl = parsed.toString();
    if (/[\s&|<>^%\r\n"'`]/.test(safeUrl)) return;

    const platform = process.platform;
    if (platform === "darwin") {
      const child = spawn("open", [safeUrl], { detached: true, stdio: "ignore" });
      child.unref();
    } else if (platform === "win32") {
      const child = spawn("rundll32", ["url.dll,FileProtocolHandler", safeUrl], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
    } else {
      const child = spawn("xdg-open", [safeUrl], { detached: true, stdio: "ignore" });
      child.unref();
    }
  } catch {
    // Best-effort browser launch
  }
}

/**
 * Start the HuePrint HTTP/SSE server bound to `127.0.0.1` (by default),
 * auto-probing port..port+20 on EADDRINUSE unless `strictPort` is true.
 */
export async function startServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const host = options.host?.trim() || "127.0.0.1";
  const requestedPort = options.port ?? 4173;
  const maxAttempts = options.strictPort ? 1 : 21;

  const server = createAppServer({
    webDistDir: options.webDistDir,
    baselineStorePath: options.baselineStorePath,
    endpointStorePath: options.endpointStorePath,
    defaultLocale: options.locale,
    allowedHost: host,
  });

  let boundPort: number | null = null;
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidatePort = requestedPort + offset;
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.removeListener("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(candidatePort, host);
      });
      const addr = server.address();
      boundPort = addr && typeof addr === "object" ? addr.port : candidatePort;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EADDRINUSE" && offset < maxAttempts - 1) {
        continue;
      }
      throw err;
    }
  }

  if (boundPort === null) {
    throw new Error(`Unable to bind server starting at ${host}:${requestedPort}`);
  }

  const url = `http://${host}:${boundPort}`;
  if (options.open) {
    openBrowser(url);
  }

  return { server, host, port: boundPort, url };
}

export * from "./baselines.js";
