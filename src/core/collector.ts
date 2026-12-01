import { parseColorResponse } from "./parser.js";
import { buildProbeJobs, loadPrompts } from "./prompts.js";
import type {
  ApiProtocol,
  CollectOptions,
  CollectResult,
  CollectorProgress,
  CollectorTarget,
  NormalizedProtocol,
  ProbeSample,
  SampleUsage,
} from "./types.js";

export function normalizeProtocol(
  protocol: ApiProtocol | string | undefined,
  baseUrl = "",
  model = ""
): NormalizedProtocol {
  const raw = (protocol ?? "auto").trim().toLowerCase().replace(/_/g, "-");
  if (raw === "auto" || raw === "") {
    const urlLower = baseUrl.toLowerCase();
    const modelLower = model.toLowerCase();
    if (urlLower.includes("/ai/run") || modelLower.startsWith("@cf/")) {
      return "cloudflare";
    }
    if (urlLower.includes("/responses")) {
      return "openai-responses";
    }
    if (urlLower.includes("/chat/completions")) {
      return "openai-chat";
    }
    if (urlLower.includes("/ai/v1")) {
      return "cloudflare-gateway";
    }
    if (
      urlLower.includes("api.anthropic.com") ||
      urlLower.endsWith("/messages") ||
      (baseUrl.trim() === "" && modelLower.startsWith("claude-") && !modelLower.includes("/"))
    ) {
      return "anthropic-messages";
    }
    return "openai-chat";
  }
  if (
    raw === "openai-chat" ||
    raw === "openai" ||
    raw === "cc" ||
    raw === "chat-completions" ||
    raw === "openai-cc" ||
    raw === "chat"
  ) {
    return "openai-chat";
  }
  if (
    raw === "openai-responses" ||
    raw === "responses" ||
    raw === "openai-resp" ||
    raw === "resp"
  ) {
    return "openai-responses";
  }
  if (
    raw === "anthropic" ||
    raw === "anthropic-messages" ||
    raw === "messages" ||
    raw === "claude-code" ||
    raw === "cc-anthropic" ||
    raw === "claude-code-messages"
  ) {
    return "anthropic-messages";
  }
  if (
    raw === "cloudflare" ||
    raw === "cf" ||
    raw === "workers-ai" ||
    raw === "cloudflare-workers-ai" ||
    raw === "cloudflare-rest"
  ) {
    return "cloudflare";
  }
  if (raw === "cloudflare-gateway" || raw === "cf-gateway" || raw === "cf-ai-v1" || raw === "ai-gateway") {
    return "cloudflare-gateway";
  }
  throw new Error(`Unsupported protocol: ${protocol}`);
}

const MAX_UPSTREAM_RESPONSE_BYTES = 2 * 1024 * 1024;

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "169.254.169.253",
  "100.100.100.200",
  "fd00:ec2::254",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "instance-data",
]);

const FORBIDDEN_EXTRA_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "__proto__",
  "constructor",
  "prototype",
]);

const FORBIDDEN_BODY_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const NON_SECRET_PLACEHOLDERS = new Set([
  "ollama",
  "local",
  "lmstudio",
  "lm-studio",
  "vllm",
  "none",
  "null",
  "empty",
  "dummy",
  "test",
  "anonymous",
]);

function extractIpv4OctetsFromHost(cleanHost: string): [number, number, number, number] | null {
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(cleanHost);
  if (ipv4Match) {
    const octets = [
      Number(ipv4Match[1]),
      Number(ipv4Match[2]),
      Number(ipv4Match[3]),
      Number(ipv4Match[4]),
    ] as [number, number, number, number];
    if (octets.every((o) => o >= 0 && o <= 255)) return octets;
    return null;
  }
  const mappedHex = /^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(
    cleanHost
  );
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
  }
  const mappedDec = /^(?:::ffff:|0:0:0:0:0:ffff:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(
    cleanHost
  );
  if (mappedDec) {
    const octets = [
      Number(mappedDec[1]),
      Number(mappedDec[2]),
      Number(mappedDec[3]),
      Number(mappedDec[4]),
    ] as [number, number, number, number];
    if (octets.every((o) => o >= 0 && o <= 255)) return octets;
  }
  return null;
}

export interface SafeUrlOptions {
  /** Whether 127.0.0.0/8, ::1, and localhost are permitted. Defaults to true for local LLM servers (Ollama/vLLM). */
  allowLoopback?: boolean;
  /** Whether RFC1918 / ULA private LAN addresses are permitted. Defaults to true. */
  allowPrivateNetwork?: boolean;
}

/**
 * Validate that an endpoint URL uses http: or https: and does not target cloud instance
 * metadata services, unspecified addresses (0.0.0.0 / ::), or disallowed loopback/LAN ranges.
 */
export function assertSafeEndpointUrl(rawUrl: string, options: SafeUrlOptions = {}): URL {
  const allowLoopback = options.allowLoopback ?? true;
  const allowPrivate = options.allowPrivateNetwork ?? true;
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Endpoint URL cannot be empty");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid endpoint URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported endpoint URL scheme "${parsed.protocol}". Only http: and https: are allowed.`
    );
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (!host) {
    throw new Error("Endpoint URL is missing a hostname");
  }

  if (BLOCKED_METADATA_HOSTS.has(host)) {
    throw new Error(`Blocked unsafe or cloud-metadata endpoint host "${host}"`);
  }

  // EC2 IPv6 metadata prefix
  if (host.startsWith("fd00:ec2:")) {
    throw new Error(`Blocked unsafe IPv6 endpoint host "${host}"`);
  }

  const octets = extractIpv4OctetsFromHost(host);
  if (octets) {
    const [a, b, c, d] = octets;
    // 169.254.0.0/16 (link-local / cloud IMDS) and 100.100.100.200 (Alibaba IMDS)
    if ((a === 169 && b === 254) || (a === 100 && b === 100 && c === 100 && d === 200)) {
      throw new Error(`Blocked unsafe or link-local endpoint address "${host}"`);
    }
    if (!allowLoopback && (a === 127 || a === 0)) {
      throw new Error("Loopback endpoint URLs are not permitted when server is exposed on the network");
    }
    if (
      !allowPrivate &&
      (a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127))
    ) {
      throw new Error("Private network endpoint URLs are not permitted in this mode");
    }
  } else {
    const isIpv6Loopback =
      host === "::1" || host === "::" || /^(?:0+:){7}0*[01]$/.test(host);
    const isLocalhostName = host === "localhost" || host.endsWith(".localhost");
    const isIpv6LinkLocal = /^fe[89ab][0-9a-f]:/i.test(host);
    const isIpv6UniqueLocal = /^f[cd][0-9a-f]{2}:/i.test(host);

    if (isIpv6LinkLocal) {
      throw new Error(`Blocked link-local IPv6 endpoint address "${host}"`);
    }
    if (!allowLoopback && (isIpv6Loopback || isLocalhostName)) {
      throw new Error("Loopback endpoint URLs are not permitted when server is exposed on the network");
    }
    if (!allowPrivate && (isIpv6UniqueLocal || host.endsWith(".local") || host.endsWith(".internal"))) {
      throw new Error("Private network endpoint URLs are not permitted in this mode");
    }
  }

  return parsed;
}

function sanitizeCloudflareAccountId(accountId: string): string {
  const trimmed = accountId.trim();
  if (!trimmed) {
    throw new Error("Cloudflare protocol requires accountId");
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) {
    throw new Error("Invalid Cloudflare accountId format");
  }
  return trimmed;
}

function sanitizeCloudflareModelPath(model: string): string {
  const trimmed = model.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) {
    throw new Error("Cloudflare protocol requires a non-empty model identifier");
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f?#\\]/.test(trimmed)) {
    throw new Error("Invalid characters in Cloudflare model identifier");
  }
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || !/^[A-Za-z0-9._:@+-]+$/.test(seg)) {
      throw new Error("Invalid segment in Cloudflare model identifier");
    }
  }
  return segments.join("/");
}

function appendEndpointPath(
  baseUrl: string,
  terminalPath: string,
  hasVersionOrCompatPrefix: (pathname: string) => boolean
): string {
  const parsed = assertSafeEndpointUrl(baseUrl);
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (cleanPath.endsWith(terminalPath)) {
    parsed.pathname = cleanPath;
    return parsed.toString();
  }
  parsed.pathname = hasVersionOrCompatPrefix(cleanPath)
    ? `${cleanPath}${terminalPath}`
    : `${cleanPath}/v1${terminalPath}`;
  return parsed.toString();
}

export function buildEndpointUrl(
  baseUrl: string,
  protocol: NormalizedProtocol,
  model = "",
  accountId = ""
): string {
  const base = (baseUrl || "https://api.openai.com/v1").trim().replace(/\/+$/, "");
  if (protocol === "cloudflare") {
    if (baseUrl.trim()) {
      const parsed = assertSafeEndpointUrl(base);
      const cleanPath = parsed.pathname.replace(/\/+$/, "");
      if (cleanPath.includes("/ai/run/")) {
        parsed.pathname = cleanPath;
        return parsed.toString();
      }
      const safeModel = sanitizeCloudflareModelPath(model);
      if (cleanPath.endsWith("/ai/run")) {
        parsed.pathname = `${cleanPath}/${safeModel}`;
        return parsed.toString();
      }
      if (cleanPath.includes("/accounts/")) {
        parsed.pathname = `${cleanPath}/ai/run/${safeModel}`;
        return parsed.toString();
      }
    }
    const safeAcct = sanitizeCloudflareAccountId(accountId);
    const safeModel = sanitizeCloudflareModelPath(model);
    return `https://api.cloudflare.com/client/v4/accounts/${safeAcct}/ai/run/${safeModel}`;
  }
  if (protocol === "cloudflare-gateway") {
    if (baseUrl.trim()) {
      const parsed = assertSafeEndpointUrl(base);
      const cleanPath = parsed.pathname.replace(/\/+$/, "");
      if (
        cleanPath.endsWith("/messages") ||
        cleanPath.endsWith("/chat/completions") ||
        cleanPath.endsWith("/responses")
      ) {
        parsed.pathname = cleanPath;
        return parsed.toString();
      }
      if (cleanPath.includes("/ai/v1")) {
        parsed.pathname = `${cleanPath}/messages`;
        return parsed.toString();
      }
      if (cleanPath.includes("/accounts/")) {
        parsed.pathname = `${cleanPath}/ai/v1/messages`;
        return parsed.toString();
      }
    }
    const safeAcct = sanitizeCloudflareAccountId(accountId);
    return `https://api.cloudflare.com/client/v4/accounts/${safeAcct}/ai/v1/messages`;
  }
  const hasOpenAiPrefix = (p: string) =>
    /\/v\d+(?:alpha|beta)?$/i.test(p) ||
    /\/openai$/i.test(p) ||
    /\/compatible-mode$/i.test(p) ||
    /\/deployments\/[^/]+$/i.test(p);

  if (protocol === "openai-chat") {
    return appendEndpointPath(base, "/chat/completions", hasOpenAiPrefix);
  }
  if (protocol === "openai-responses") {
    return appendEndpointPath(base, "/responses", hasOpenAiPrefix);
  }
  return appendEndpointPath(base, "/messages", (p) => /\/v\d+(?:alpha|beta)?$/i.test(p));
}

interface ExtractedCompletion {
  raw_text: string;
  explicit_reasoning: string;
  finish_reason: string | null;
  reported_model: string;
  provider: string;
  response_id: string | null;
  usage: SampleUsage;
}

export function extractCompletion(
  data: unknown,
  fallbackModel: string,
  fallbackProvider: string
): ExtractedCompletion {
  const root = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const resObj =
    root.result && typeof root.result === "object"
      ? (root.result as Record<string, unknown>)
      : root;

  let rawText = "";
  let explicitReasoning = "";
  let finishReason =
    (resObj.stop_reason as string | undefined) ??
    (resObj.finish_reason as string | undefined) ??
    null;

  const choices = Array.isArray(resObj.choices) ? resObj.choices : [];
  if (choices.length > 0) {
    const first = (choices[0] ?? {}) as Record<string, unknown>;
    const msg = (first.message ?? {}) as Record<string, unknown>;
    rawText = typeof msg.content === "string" ? msg.content : "";
    explicitReasoning =
      (typeof msg.reasoning_content === "string" ? msg.reasoning_content : "") ||
      (typeof msg.reasoning === "string" ? msg.reasoning : "");
    finishReason = (first.finish_reason as string | undefined) ?? finishReason;
    if (!rawText && explicitReasoning && explicitReasoning.trim().length <= 24) {
      rawText = explicitReasoning;
      explicitReasoning = "";
    }
  } else if (Array.isArray(resObj.output) || typeof resObj.output_text === "string") {
    const textParts: string[] = [];
    const thinkParts: string[] = [];
    if (Array.isArray(resObj.output)) {
      for (const item of resObj.output) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Record<string, unknown>;
        if (entry.type === "message" && Array.isArray(entry.content)) {
          for (const blk of entry.content) {
            if (!blk || typeof blk !== "object") continue;
            const b = blk as Record<string, unknown>;
            if ((b.type === "output_text" || b.type === "text") && typeof b.text === "string") {
              textParts.push(b.text);
            }
          }
        } else if (entry.type === "reasoning") {
          if (Array.isArray(entry.summary)) {
            for (const s of entry.summary) {
              if (s && typeof s === "object" && typeof (s as Record<string, unknown>).text === "string") {
                thinkParts.push((s as Record<string, unknown>).text as string);
              }
            }
          }
          if (Array.isArray(entry.content)) {
            for (const c of entry.content) {
              if (c && typeof c === "object" && typeof (c as Record<string, unknown>).text === "string") {
                thinkParts.push((c as Record<string, unknown>).text as string);
              }
            }
          }
        } else if ((entry.type === "output_text" || entry.type === "text") && typeof entry.text === "string") {
          textParts.push(entry.text);
        }
      }
    }
    rawText = textParts.join("") || (typeof resObj.output_text === "string" ? resObj.output_text : "");
    explicitReasoning = thinkParts.join("\n");
    const incompleteDetails =
      resObj.incomplete_details && typeof resObj.incomplete_details === "object"
        ? (resObj.incomplete_details as Record<string, unknown>)
        : null;
    finishReason =
      (typeof incompleteDetails?.reason === "string" ? incompleteDetails.reason : undefined) ??
      (typeof resObj.status === "string" ? resObj.status : undefined) ??
      finishReason;
  } else if (Array.isArray(resObj.content)) {
    const textParts: string[] = [];
    const thinkParts: string[] = [];
    for (const blk of resObj.content) {
      if (!blk || typeof blk !== "object") continue;
      const b = blk as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") {
        textParts.push(b.text);
      } else if (
        (b.type === "thinking" || b.type === "redacted_thinking") &&
        typeof b.thinking === "string"
      ) {
        thinkParts.push(b.thinking);
      }
    }
    rawText = textParts.join("");
    explicitReasoning = thinkParts.join("\n");
  } else if (typeof resObj.response === "string") {
    rawText = resObj.response;
  }

  const usage = (resObj.usage && typeof resObj.usage === "object" ? resObj.usage : {}) as Record<
    string,
    unknown
  >;
  const promptDetails = (
    usage.prompt_tokens_details && typeof usage.prompt_tokens_details === "object"
      ? usage.prompt_tokens_details
      : {}
  ) as Record<string, unknown>;
  const compDetails = (
    usage.completion_tokens_details && typeof usage.completion_tokens_details === "object"
      ? usage.completion_tokens_details
      : {}
  ) as Record<string, unknown>;
  const inputDetails = (
    usage.input_tokens_details && typeof usage.input_tokens_details === "object"
      ? usage.input_tokens_details
      : {}
  ) as Record<string, unknown>;
  const outputDetails = (
    usage.output_tokens_details && typeof usage.output_tokens_details === "object"
      ? usage.output_tokens_details
      : {}
  ) as Record<string, unknown>;

  let usageNorm: SampleUsage;
  if ("prompt_tokens" in usage) {
    usageNorm = {
      input_tokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : null,
      output_tokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : null,
      reasoning_tokens:
        typeof compDetails.reasoning_tokens === "number" ? compDetails.reasoning_tokens : 0,
      cached_tokens:
        typeof promptDetails.cached_tokens === "number" ? promptDetails.cached_tokens : 0,
      neurons: typeof usage.neurons === "number" ? usage.neurons : null,
    };
  } else {
    usageNorm = {
      input_tokens: typeof usage.input_tokens === "number" ? usage.input_tokens : null,
      output_tokens: typeof usage.output_tokens === "number" ? usage.output_tokens : null,
      reasoning_tokens:
        typeof outputDetails.reasoning_tokens === "number" ? outputDetails.reasoning_tokens : null,
      cached_tokens:
        typeof inputDetails.cached_tokens === "number"
          ? inputDetails.cached_tokens
          : typeof usage.cache_read_input_tokens === "number"
            ? usage.cache_read_input_tokens
            : 0,
      neurons: typeof usage.neurons === "number" ? usage.neurons : null,
    };
  }

  return {
    raw_text: sanitizeRemoteText(rawText, false),
    explicit_reasoning: sanitizeRemoteText(explicitReasoning, false),
    finish_reason: typeof finishReason === "string" ? sanitizeRemoteText(finishReason, true) : null,
    reported_model:
      typeof resObj.model === "string" && resObj.model
        ? sanitizeRemoteText(resObj.model, true)
        : fallbackModel,
    provider:
      typeof resObj.provider === "string" && resObj.provider
        ? sanitizeRemoteText(resObj.provider, true)
        : fallbackProvider,
    response_id: typeof resObj.id === "string" ? sanitizeRemoteText(resObj.id, true) : null,
    usage: usageNorm,
  };
}

const SENSITIVE_URL_QUERY_RE =
  /^(?:api[-_]?key|x[-_]?api[-_]?key|key|app[-_]?key|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|cf[-_]?token|auth|authorization|bearer|secret|sig|signature|password|pwd)$/i;

/**
 * Strip terminal escape sequences (CSI, OSC, DCS/APC/PM) and dangerous C0/C1 control
 * characters from untrusted remote strings before persisting or displaying them.
 */
export function sanitizeRemoteText(input: string, singleLine = false): string {
  // eslint-disable-next-line no-control-regex
  const stripped = input
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\|\x9c)/g, "")
    .replace(/\x9d[\s\S]*?(?:\x07|\x1b\\|\x9c)/g, "")
    .replace(/(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c)/g, "")
    .replace(/(?:\x1b\[|\x9b)[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[ -/]*[0-~]/g, "")
    .replace(/\x1b/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, " ")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
  return singleLine ? stripped.replace(/[\n\t]+/g, " ").trim() : stripped;
}

/**
 * Redact Basic-Auth userinfo, sensitive query-string tokens (e.g. `?key=...`),
 * and 32-hex Cloudflare account IDs from an endpoint URL before displaying or exporting.
 */
export function redactUrlCredentials(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    let mutated = false;
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
      mutated = true;
    }
    const redactedPathname = parsed.pathname.replace(
      /(\/accounts\/)[0-9a-fA-F]{32}(?=\/|$)/g,
      "$1REDACTED"
    );
    if (redactedPathname !== parsed.pathname) {
      parsed.pathname = redactedPathname;
      mutated = true;
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_URL_QUERY_RE.test(key)) {
        parsed.searchParams.set(key, "REDACTED");
        mutated = true;
      }
    }
    if (!mutated) return trimmed;
    return parsed.toString();
  } catch {
    return trimmed
      .replace(/\/\/[^/@\s]+@/g, "//")
      .replace(/(\/accounts\/)[0-9a-fA-F]{32}(?=\/|$|[?#\s])/g, "$1REDACTED")
      .replace(
        /([?&](?:api[-_]?key|x[-_]?api[-_]?key|key|app[-_]?key|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|cf[-_]?token|auth|authorization|bearer|secret|sig|signature|password|pwd)=)[^&#\s]*/gi,
        "$1REDACTED"
      );
  }
}

/**
 * Scrub API keys, Bearer/Basic credentials, Cloudflare account IDs, and URL secrets
 * from upstream error bodies, exception messages, and persisted model outputs.
 */
export function redactSecrets(
  input: string,
  extraSecrets: readonly (string | null | undefined)[] = []
): string {
  if (!input) return "";
  let out = input;

  const candidates = new Set<string>();
  for (const raw of extraSecrets) {
    if (!raw || typeof raw !== "string") continue;
    const s = raw.trim();
    if (!s || NON_SECRET_PLACEHOLDERS.has(s.toLowerCase())) continue;
    if (s.length >= 8 || /^(?:sk-|rk-|ak-|pk-|ant-|cfut_|gsk_|xai-|or-)/i.test(s)) {
      candidates.add(s);
      const enc = encodeURIComponent(s);
      if (enc !== s && enc.length >= 8) candidates.add(enc);
    }
  }

  if (candidates.size > 0) {
    const sorted = Array.from(candidates).sort((a, b) => b.length - a.length);
    for (const secret of sorted) {
      if (out.includes(secret)) {
        out = out.split(secret).join("[REDACTED]");
      }
    }
  }

  out = out
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/\b(Basic\s+)[A-Za-z0-9+/=]{8,}/gi, "$1[REDACTED]")
    .replace(
      /(["']?(?:x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|authorization|cf[-_]?api[-_]?token)["']?\s*[:=]\s*["']?)([^"'\s,&;}]{6,})/gi,
      "$1[REDACTED]"
    )
    .replace(
      /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-or-v1-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|rk-[A-Za-z0-9_-]{12,}|cfut_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g,
      "[REDACTED]"
    )
    .replace(/https?:\/\/[^\s"'<>)\]]+/gi, (match) => redactUrlCredentials(match))
    .replace(/(\/accounts\/)[0-9a-fA-F]{32}(?=\/|$|[?#\s"'])/g, "$1REDACTED");

  return out;
}

class HttpStatusError extends Error {
  status: number;
  constructor(status: number, body: string, secrets: readonly (string | null | undefined)[] = []) {
    const clean = redactSecrets(sanitizeRemoteText(body.slice(0, 400), true), secrets);
    super(`HTTP ${status}: ${clean}`);
    this.status = status;
  }
}

async function readBoundedResponseText(resp: Response, maxBytes: number): Promise<string> {
  const declaredLen = Number(resp.headers.get("content-length"));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await resp.body?.cancel().catch(() => {});
    throw new Error(`Upstream HTTP response exceeded maximum size (${maxBytes} bytes)`);
  }
  if (!resp.body) {
    const txt = await resp.text();
    if (txt.length > maxBytes) {
      throw new Error(`Upstream HTTP response exceeded maximum size (${maxBytes} bytes)`);
    }
    return txt;
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const parts: string[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Upstream HTTP response exceeded maximum size (${maxBytes} bytes)`);
        }
        parts.push(decoder.decode(value, { stream: true }));
      }
    }
    parts.push(decoder.decode());
    return parts.join("");
  } finally {
    reader.releaseLock();
  }
}

function collectTargetSecrets(target: CollectorTarget): string[] {
  const list: string[] = [];
  if (target.apiKey) list.push(target.apiKey);
  if (target.accountId) list.push(target.accountId);
  if (target.baseUrl) {
    try {
      const u = new URL(target.baseUrl.trim());
      if (u.password) list.push(decodeURIComponent(u.password));
      for (const [k, v] of u.searchParams.entries()) {
        if (SENSITIVE_URL_QUERY_RE.test(k) && v) list.push(v);
      }
    } catch {
      // ignore invalid URL here; buildEndpointUrl validates it
    }
  }
  return list;
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof HttpStatusError) {
    return err.status === 429 || err.status >= 500;
  }
  if (err instanceof Error && err.name === "AbortError") {
    return false;
  }
  if (
    err instanceof Error &&
    /Unsupported endpoint URL|Invalid endpoint URL|Blocked .*endpoint|Invalid Cloudflare|Invalid control characters/i.test(
      err.message
    )
  ) {
    return false;
  }
  return true;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function callModelEndpoint(
  target: CollectorTarget,
  protocol: NormalizedProtocol,
  systemPrompt: string,
  userPrompt: string,
  temperature: number,
  maxTokensDefault: number,
  timeoutMs: number,
  outerSignal?: AbortSignal,
  overrides?: {
    minimalReasoning?: boolean;
    omitReasoning?: boolean;
    omitTemperature?: boolean;
    maxTokensOverride?: number | null;
    useMaxCompletionTokens?: boolean;
  }
): Promise<ExtractedCompletion & { latency_ms: number; temperature_sent: number | null }> {
  const targetSecrets = collectTargetSecrets(target);
  const url = buildEndpointUrl(
    target.baseUrl,
    protocol,
    target.model,
    target.accountId ?? ""
  );
  const cleanApiKey = target.apiKey ? target.apiKey.trim() : "";
  if (cleanApiKey && /[\r\n\0]/.test(cleanApiKey)) {
    throw new Error("Invalid control characters in API key");
  }

  const maxTokens = overrides?.maxTokensOverride ?? target.maxTokens ?? maxTokensDefault;
  const reasoningMode = target.reasoningMode ?? "disabled";

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  let payload: Record<string, unknown>;

  if (protocol === "cloudflare-gateway") {
    if (cleanApiKey) headers.Authorization = `Bearer ${cleanApiKey}`;
    payload = {
      model: target.model,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
      max_tokens: maxTokens,
    };
    if (!overrides?.omitTemperature) {
      payload.temperature = temperature;
    }
  } else if (protocol === "openai-chat" || protocol === "cloudflare") {
    if (cleanApiKey) headers.Authorization = `Bearer ${cleanApiKey}`;
    payload = {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    };
    if (protocol === "openai-chat" && overrides?.useMaxCompletionTokens) {
      payload.max_completion_tokens = maxTokens;
    } else {
      payload.max_tokens = maxTokens;
    }
    if (!overrides?.omitTemperature) {
      payload.temperature = temperature;
    }
    if (protocol === "openai-chat") {
      payload.model = target.model;
    }
    if (reasoningMode === "low" || reasoningMode === "medium" || reasoningMode === "high") {
      payload.reasoning_effort = reasoningMode;
    } else if (!overrides?.omitReasoning && reasoningMode === "disabled") {
      if (url.includes("openrouter.ai")) {
        payload.reasoning = overrides?.minimalReasoning
          ? { effort: "minimal" }
          : { enabled: false };
      } else if (
        protocol === "cloudflare" &&
        (target.model.toLowerCase().includes("qwen3") ||
          target.model.toLowerCase().includes("glm-4.7"))
      ) {
        payload.chat_template_kwargs = { enable_thinking: false };
      }
    }
  } else if (protocol === "openai-responses") {
    if (cleanApiKey) headers.Authorization = `Bearer ${cleanApiKey}`;
    payload = {
      model: target.model,
      instructions: systemPrompt,
      input: userPrompt,
      max_output_tokens: maxTokens,
    };
    if (!overrides?.omitTemperature) {
      payload.temperature = temperature;
    }
    if (reasoningMode === "low" || reasoningMode === "medium" || reasoningMode === "high") {
      payload.reasoning = { effort: reasoningMode };
    }
  } else {
    if (cleanApiKey) {
      headers["x-api-key"] = cleanApiKey;
    }
    headers["anthropic-version"] = "2023-06-01";
    payload = {
      model: target.model,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
      max_tokens: maxTokens,
    };
    if (!overrides?.omitTemperature) {
      payload.temperature = temperature;
    }
    if (reasoningMode === "low" || reasoningMode === "medium" || reasoningMode === "high") {
      const budgetMap = { low: 1024, medium: 2048, high: 4096 };
      const budget = budgetMap[reasoningMode];
      payload.thinking = { type: "enabled", budget_tokens: budget };
      payload.temperature = 1.0;
      if (maxTokens <= budget) {
        payload.max_tokens = budget + 64;
      }
    }
  }

  if (target.extraHeaders && typeof target.extraHeaders === "object") {
    for (const [hk, hv] of Object.entries(target.extraHeaders)) {
      if (typeof hv !== "string") continue;
      const cleanName = hk.trim();
      if (!cleanName || FORBIDDEN_EXTRA_HEADERS.has(cleanName.toLowerCase())) continue;
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(cleanName)) continue;
      if (/[\r\n\0]/.test(hv)) continue;
      headers[cleanName] = hv;
      if (hv.trim().length >= 8) targetSecrets.push(hv.trim());
    }
  }
  if (target.extraBody && typeof target.extraBody === "object") {
    for (const [bk, bv] of Object.entries(target.extraBody)) {
      if (FORBIDDEN_BODY_KEYS.has(bk)) continue;
      payload[bk] = bv;
    }
  }
  if (overrides?.omitReasoning) {
    delete payload.reasoning;
    delete payload.chat_template_kwargs;
  }
  if (overrides?.omitTemperature) {
    delete payload.temperature;
  }

  const tempSent = typeof payload.temperature === "number" ? payload.temperature : null;

  const timeoutController = new AbortController();
  const timeoutHandle = setTimeout(() => timeoutController.abort(), timeoutMs);
  const onOuterAbort = () => timeoutController.abort();
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timeoutHandle);
      throw new DOMException("Aborted", "AbortError");
    }
    outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }

  const serializedBody = JSON.stringify(payload);
  const t0 = performance.now();
  try {
    const targetUrlObj = assertSafeEndpointUrl(url);
    const resp = await fetch(targetUrlObj.toString(), {
      method: "POST",
      headers,
      body: serializedBody,
      redirect: "follow",
      signal: timeoutController.signal,
    });

    const latencyMs = Number((performance.now() - t0).toFixed(2));
    const rawBody = await readBoundedResponseText(resp, MAX_UPSTREAM_RESPONSE_BYTES);
    if (!resp.ok) {
      throw new HttpStatusError(resp.status, rawBody, targetSecrets);
    }
    const json = JSON.parse(rawBody);
    const extracted = extractCompletion(json, target.model, protocol);
    return {
      ...extracted,
      raw_text: redactSecrets(extracted.raw_text, targetSecrets),
      explicit_reasoning: redactSecrets(extracted.explicit_reasoning, targetSecrets),
      provider: protocol === "cloudflare" ? "cloudflare-workers-ai" : extracted.provider,
      latency_ms: latencyMs,
      temperature_sent: tempSent,
    };
  } catch (err) {
    if (outerSignal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (err instanceof HttpStatusError) {
      throw err;
    }
    if (err instanceof Error && err.name !== "AbortError") {
      const scrubbed = redactSecrets(err.message, targetSecrets);
      if (scrubbed !== err.message) {
        const cleanErr = new Error(scrubbed);
        cleanErr.name = err.name;
        throw cleanErr;
      }
    }
    throw err;
  } finally {
    clearTimeout(timeoutHandle);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * Run live color-probe collection against OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, or Cloudflare endpoints.
 */
export async function collectProbes(options: CollectOptions): Promise<CollectResult> {
  const battery = options.promptsBattery ?? (await loadPrompts());
  const preset = options.preset ?? "quick";
  const protocol = normalizeProtocol(
    options.target.protocol,
    options.target.baseUrl,
    options.target.model
  );

  const jobs = buildProbeJobs(battery, {
    preset,
    tasks: options.tasks,
    languages: options.languages,
    repsT1: options.repsT1,
    repsT0: options.repsT0,
    repStart: options.repStart,
    seed: options.seed,
    targetId: `${protocol}:${options.target.model}`,
  });

  const concurrency = Math.min(64, Math.max(1, Math.floor(options.concurrency ?? 6)));
  const timeoutMs = Math.max(500, options.timeoutMs ?? 45000);
  const maxRetries = Math.min(10, Math.max(1, Math.floor(options.maxRetries ?? 3)));
  const maxTokensDefault = preset === "stealth" || preset === "stealth_stage2" ? 128 : 64;
  const targetSecrets = collectTargetSecrets(options.target);

  const tStart = performance.now();
  const samples: ProbeSample[] = [];
  let validCount = 0;
  let invalidCount = 0;
  let failedCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let nextIdx = 0;

  const canAdaptReasoning =
    options.target.reasoningMode == null || options.target.reasoningMode === "disabled";
  const adaptive = {
    minimalReasoning: false,
    omitReasoning: options.target.reasoningMode === "auto",
    omitTemperature: false,
    maxTokensOverride: options.target.maxTokens ?? (null as number | null),
    useMaxCompletionTokens: false,
  };

  const runWorker = async () => {
    while (true) {
      if (options.signal?.aborted) return;
      const idx = nextIdx++;
      if (idx >= jobs.length) return;
      const job = jobs[idx];

      let lastErr: unknown = null;
      let completed = false;
      let adaptedAttempts = 0;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        if (options.signal?.aborted) return;
        const sentFlags = {
          minimalReasoning: adaptive.minimalReasoning,
          omitReasoning: adaptive.omitReasoning,
          omitTemperature: adaptive.omitTemperature,
          maxTokensOverride: adaptive.maxTokensOverride,
          useMaxCompletionTokens: adaptive.useMaxCompletionTokens,
        };
        try {
          const temp =
            options.target.temperature != null ? options.target.temperature : job.temperature;
          const res = await callModelEndpoint(
            options.target,
            protocol,
            job.systemPrompt,
            job.userPrompt,
            temp,
            maxTokensDefault,
            timeoutMs,
            options.signal,
            sentFlags
          );
          const parsed = parseColorResponse(
            res.raw_text,
            job.format,
            res.explicit_reasoning
          );

          if (
            canAdaptReasoning &&
            adaptedAttempts < 2 &&
            parsed.status === "empty" &&
            (res.finish_reason === "length" ||
              res.finish_reason === "max_output_tokens" ||
              res.finish_reason === "incomplete" ||
              parsed.has_reasoning_trace ||
              (res.usage.reasoning_tokens ?? 0) > 0) &&
            options.target.maxTokens == null &&
            (sentFlags.maxTokensOverride ?? maxTokensDefault) < 1024
          ) {
            adaptive.omitReasoning = true;
            adaptive.maxTokensOverride = Math.max(adaptive.maxTokensOverride ?? 0, 1024);
            adaptedAttempts++;
            attempt--;
            continue;
          }

          const sample: ProbeSample = {
            trial_key: job.trialKey,
            timestamp_utc: new Date().toISOString(),
            target_id: `${protocol}:${options.target.model}`,
            protocol,
            claimed_model: options.target.model,
            reported_model: res.reported_model,
            provider: res.provider,
            task_id: job.taskId,
            condition: job.condition,
            format: job.format,
            lang: job.lang,
            temperature: temp,
            temperature_sent: res.temperature_sent,
            rep: job.rep,
            parity: job.parity,
            latency_ms: res.latency_ms,
            response_id: res.response_id,
            finish_reason: res.finish_reason,
            usage: res.usage,
            raw_text: res.raw_text,
            explicit_reasoning: res.explicit_reasoning,
            parsed,
          };

          samples.push(sample);
          if (parsed.status === "valid") validCount++;
          else invalidCount++;

          const inTok = res.usage.input_tokens ?? 55;
          const outTok = res.usage.output_tokens ?? 8;
          inputTokens += inTok;
          outputTokens += outTok;
          reasoningTokens += res.usage.reasoning_tokens ?? 0;

          const progress: CollectorProgress = {
            completed: validCount + invalidCount + failedCount,
            total: jobs.length,
            valid: validCount,
            invalid: invalidCount,
            failed: failedCount,
            latestSample: sample,
            elapsedMs: Math.round(performance.now() - tStart),
            estimatedInputTokens: inputTokens,
            estimatedOutputTokens: outputTokens,
          };
          options.onSample?.(sample, progress);
          completed = true;
          break;
        } catch (err) {
          lastErr = err;
          if (options.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
            return;
          }
          if (
            !sentFlags.useMaxCompletionTokens &&
            protocol === "openai-chat" &&
            adaptedAttempts < 3 &&
            err instanceof HttpStatusError &&
            err.status === 400 &&
            /max_completion_tokens|unsupported.*max_tokens/i.test(err.message)
          ) {
            adaptive.useMaxCompletionTokens = true;
            adaptedAttempts++;
            attempt--;
            continue;
          }
          if (
            !sentFlags.omitTemperature &&
            adaptedAttempts < 3 &&
            err instanceof HttpStatusError &&
            err.status === 400 &&
            /temperature/i.test(err.message)
          ) {
            adaptive.omitTemperature = true;
            adaptedAttempts++;
            attempt--;
            continue;
          }
          if (
            canAdaptReasoning &&
            !sentFlags.omitReasoning &&
            adaptedAttempts < 3 &&
            err instanceof HttpStatusError &&
            err.status === 400 &&
            /reason|think/i.test(err.message)
          ) {
            if (
              options.target.baseUrl.includes("openrouter.ai") &&
              !sentFlags.minimalReasoning &&
              !adaptive.omitReasoning
            ) {
              adaptive.minimalReasoning = true;
              if (options.target.maxTokens == null) {
                adaptive.maxTokensOverride = Math.max(adaptive.maxTokensOverride ?? 0, 512);
              }
            } else {
              adaptive.omitReasoning = true;
              if (options.target.maxTokens == null) {
                adaptive.maxTokensOverride = Math.max(adaptive.maxTokensOverride ?? 0, 1024);
              }
            }
            adaptedAttempts++;
            attempt--;
            continue;
          }
          if (attempt < maxRetries && isRetryableError(err)) {
            const backoff = Math.pow(1.5, attempt) * 250 + Math.random() * 150;
            try {
              await sleepWithAbort(backoff, options.signal);
            } catch {
              return;
            }
          } else {
            break;
          }
        }
      }

      if (!completed && !options.signal?.aborted) {
        failedCount++;
        const rawErr =
          lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? "Unknown collector error"));
        const scrubbedMsg = redactSecrets(rawErr.message, targetSecrets);
        const errObj = scrubbedMsg === rawErr.message ? rawErr : new Error(scrubbedMsg);
        options.onError?.(errObj, job.trialKey);
      }
    }
  };

  const workerCount = Math.min(concurrency, Math.max(1, jobs.length));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return {
    samples,
    protocolUsed: protocol,
    totalCalls: jobs.length,
    validCount,
    invalidCount,
    failedCount,
    aborted: Boolean(options.signal?.aborted),
    elapsedMs: Math.round(performance.now() - tStart),
    usageSummary: {
      inputTokens,
      outputTokens,
      reasoningTokens,
    },
  };
}
