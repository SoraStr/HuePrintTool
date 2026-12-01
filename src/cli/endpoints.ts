import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertSafeEndpointUrl, SELECTABLE_PROTOCOLS } from "../core/index.js";
import type { ApiProtocol, Locale } from "../core/types.js";

export interface SavedEndpoint {
  id: string;
  name: string;
  url: string;
  key: string;
  protocol: ApiProtocol;
  defaultModel?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EndpointStoreData {
  version: "1.0.0";
  updatedAt: string;
  defaultEndpointId: string | null;
  endpoints: SavedEndpoint[];
}

export interface UpsertEndpointInput {
  id?: string;
  name: string;
  url: string;
  key?: string;
  protocol?: ApiProtocol | string;
  defaultModel?: string;
  setDefault?: boolean;
}

export interface AboutInfo {
  title: string;
  authorLine: string;
  doiLine: string;
  licenseLine: string;
  privacyLine: string;
}

const writeQueues = new Map<string, Promise<unknown>>();

function enqueueWrite<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(filePath) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  writeQueues.set(
    filePath,
    next.finally(() => {
      if (writeQueues.get(filePath) === next) {
        writeQueues.delete(filePath);
      }
    })
  );
  return next;
}

/**
 * Resolve the local offline database file path for saved API endpoints and keys.
 * Precedence: explicit `storePath` > `HUEPRINT_HOME/endpoints.json` > `~/.hueprint/endpoints.json`.
 */
export function getEndpointStorePath(storePath?: string): string {
  if (storePath && storePath.trim()) {
    return path.resolve(storePath);
  }
  const envHome = process.env.HUEPRINT_HOME?.trim();
  if (envHome) {
    return path.join(path.resolve(envHome), "endpoints.json");
  }
  return path.join(os.homedir(), ".hueprint", "endpoints.json");
}

/**
 * Replace leading user home directory with `~` for concise display.
 */
export function formatDisplayStorePath(filePath: string): string {
  const home = os.homedir();
  if (!home) return filePath;
  if (filePath === home) return "~";
  if (filePath.startsWith(home + path.sep)) {
    return `~${path.sep}${filePath.slice(home.length + 1)}`;
  }
  return filePath;
}

/**
 * Mask an API key for display without leaking full secrets in terminals or JSON metadata.
 */
export function maskApiKey(val: string): string {
  if (!val) return "";
  if (val.length <= 8) return "*".repeat(val.length);
  return `${val.slice(0, 4)}…${val.slice(-4)}`;
}

/**
 * Normalize protocol aliases and validate against supported protocol options.
 */
export function normalizeStoredProtocol(raw?: string): ApiProtocol {
  const cleaned = (raw ?? "auto").trim().toLowerCase();
  if (!cleaned || cleaned === "auto") return "auto";
  if (cleaned === "openai" || cleaned === "chat" || cleaned === "openai-chat") return "openai-chat";
  if (cleaned === "responses" || cleaned === "openai-responses") return "openai-responses";
  if (cleaned === "anthropic" || cleaned === "messages" || cleaned === "anthropic-messages" || cleaned === "claude-code") {
    return "anthropic-messages";
  }
  if (cleaned === "cf" || cleaned === "workers-ai" || cleaned === "cloudflare") return "cloudflare";
  if ((SELECTABLE_PROTOCOLS as readonly string[]).includes(cleaned)) {
    return cleaned as ApiProtocol;
  }
  return "auto";
}

export function slugifyEndpointId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9\-_./\u4e00-\u9fff]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "endpoint";
}

/**
 * Single source of truth for the verbatim offline database notice shown in CLI & TUI.
 */
export function getOfflineNoticeText(locale: Locale): string {
  if (locale === "zh-CN") {
    return "注意：本工具不保留任何信息。该页面填写的信息将会以离线数据库形式保存在您的用户文件夹下。";
  }
  return "Note: This tool does not retain any data externally. Information entered on this page is saved locally in an offline database under your user home directory.";
}

/**
 * Single source of truth for About HuePrint metadata and copy across CLI & TUI.
 */
export function getAboutInfo(locale: Locale): AboutInfo {
  if (locale === "zh-CN") {
    return {
      title: "关于影色舞 HuePrint",
      authorLine: "工具及论文作者: Kirarin (kirarin@kirarin.dev)",
      doiLine: "影色舞 HuePrint 预印本 DOI: 10.5281/zenodo.24340930",
      licenseLine: "本工具采用 MIT 协议。",
      privacyLine: "离线隐私: 所有端点地址、API Key 与自定义基线仅存储在本地用户文件夹，不向外部上传任何信息。",
    };
  }
  return {
    title: "About HuePrint",
    authorLine: "Tool & Paper Author: Kirarin (kirarin@kirarin.dev)",
    doiLine: "HuePrint Preprint DOI: 10.5281/zenodo.24340930",
    licenseLine: "Licensed under the MIT License.",
    privacyLine: "Offline Privacy: All endpoints, API keys, and custom baselines are stored strictly in your local user directory and never transmitted externally.",
  };
}

function emptyStore(): EndpointStoreData {
  return {
    version: "1.0.0",
    updatedAt: new Date(0).toISOString(),
    defaultEndpointId: null,
    endpoints: [],
  };
}

function sanitizeStoredEndpoint(raw: unknown): SavedEndpoint | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  const url = typeof obj.url === "string" ? obj.url.trim() : "";
  const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : name ? slugifyEndpointId(name) : "";
  if (!id || !name || !url) return null;
  const key = typeof obj.key === "string" ? obj.key : "";
  const protocol = normalizeStoredProtocol(typeof obj.protocol === "string" ? obj.protocol : undefined);
  const defaultModel =
    typeof obj.defaultModel === "string" && obj.defaultModel.trim() ? obj.defaultModel.trim() : undefined;
  const now = new Date().toISOString();
  return {
    id,
    name,
    url,
    key,
    protocol,
    ...(defaultModel ? { defaultModel } : {}),
    createdAt: typeof obj.createdAt === "string" && obj.createdAt ? obj.createdAt : now,
    updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : now,
  };
}

async function readStoreFile(filePath: string): Promise<EndpointStoreData> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return emptyStore();
    const obj = parsed as Record<string, unknown>;
    const rawList = Array.isArray(obj.endpoints) ? obj.endpoints : [];
    const endpoints = rawList
      .map((item) => sanitizeStoredEndpoint(item))
      .filter((item): item is SavedEndpoint => item !== null);
    const defaultRaw = typeof obj.defaultEndpointId === "string" ? obj.defaultEndpointId.trim() : null;
    const defaultExists = defaultRaw && endpoints.some((ep) => ep.id === defaultRaw);
    return {
      version: "1.0.0",
      updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString(),
      defaultEndpointId: defaultExists ? defaultRaw : endpoints[0]?.id ?? null,
      endpoints,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return emptyStore();
    }
    throw err;
  }
}

async function writeStoreFile(filePath: string, data: EndpointStoreData): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await fs.chmod(dir, 0o700).catch(() => {});
  }
  const payload: EndpointStoreData = {
    version: "1.0.0",
    updatedAt: new Date().toISOString(),
    defaultEndpointId: data.defaultEndpointId,
    endpoints: data.endpoints,
  };
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
  await fs.rename(tmpPath, filePath);
  if (process.platform !== "win32") {
    await fs.chmod(filePath, 0o600).catch(() => {});
  }
}

function findEndpointIndex(endpoints: readonly SavedEndpoint[], nameOrId: string): number {
  const q = nameOrId.trim().toLowerCase();
  if (!q) return -1;
  const byId = endpoints.findIndex((e) => e.id.toLowerCase() === q);
  if (byId >= 0) return byId;
  return endpoints.findIndex((e) => e.name.toLowerCase() === q);
}

/**
 * Load all saved offline endpoints from the local user database.
 */
export async function loadEndpointStore(storePath?: string): Promise<EndpointStoreData> {
  const filePath = getEndpointStorePath(storePath);
  return readStoreFile(filePath);
}

/**
 * Find a saved endpoint by ID or name (case-insensitive).
 */
export async function getSavedEndpoint(nameOrId: string, storePath?: string): Promise<SavedEndpoint | null> {
  const store = await loadEndpointStore(storePath);
  const idx = findEndpointIndex(store.endpoints, nameOrId);
  return idx >= 0 ? store.endpoints[idx] : null;
}

/**
 * Insert or update a saved endpoint in the offline JSON database.
 */
export async function upsertSavedEndpoint(
  input: UpsertEndpointInput,
  storePath?: string
): Promise<{ path: string; endpoint: SavedEndpoint; store: EndpointStoreData }> {
  const name = input.name?.trim() ?? "";
  const url = input.url?.trim() ?? "";
  if (!name) {
    throw new Error("Endpoint name is required");
  }
  if (!url) {
    throw new Error("Endpoint Base URL is required");
  }
  assertSafeEndpointUrl(url);

  const filePath = getEndpointStorePath(storePath);
  return enqueueWrite(filePath, async () => {
    const store = await readStoreFile(filePath);
    const now = new Date().toISOString();
    const editIdx = input.id?.trim()
      ? findEndpointIndex(store.endpoints, input.id)
      : findEndpointIndex(store.endpoints, name);

    const cleanKey = (input.key ?? "").trim();
    const cleanModel = input.defaultModel?.trim();
    const protocol = normalizeStoredProtocol(input.protocol);

    let saved: SavedEndpoint;
    const nextEndpoints = [...store.endpoints];
    let nextDefaultId = store.defaultEndpointId;

    if (editIdx >= 0) {
      const prev = nextEndpoints[editIdx];
      saved = {
        id: prev.id,
        name,
        url,
        key: input.key !== undefined ? cleanKey : prev.key,
        protocol: input.protocol !== undefined ? protocol : prev.protocol,
        ...(cleanModel ? { defaultModel: cleanModel } : {}),
        createdAt: prev.createdAt,
        updatedAt: now,
      };
      nextEndpoints[editIdx] = saved;
    } else {
      const baseSlug = slugifyEndpointId(name);
      let candidateId = baseSlug;
      let suffix = 2;
      while (nextEndpoints.some((e) => e.id.toLowerCase() === candidateId.toLowerCase())) {
        candidateId = `${baseSlug}-${suffix++}`;
      }
      saved = {
        id: candidateId,
        name,
        url,
        key: cleanKey,
        protocol,
        ...(cleanModel ? { defaultModel: cleanModel } : {}),
        createdAt: now,
        updatedAt: now,
      };
      nextEndpoints.push(saved);
      if (nextEndpoints.length === 1 && !nextDefaultId) {
        nextDefaultId = saved.id;
      }
    }

    if (input.setDefault) {
      nextDefaultId = saved.id;
    }

    const nextStore: EndpointStoreData = {
      version: "1.0.0",
      updatedAt: now,
      defaultEndpointId: nextDefaultId,
      endpoints: nextEndpoints,
    };
    await writeStoreFile(filePath, nextStore);
    return { path: filePath, endpoint: saved, store: nextStore };
  });
}

/**
 * Remove a saved endpoint by ID or name from the local offline database.
 */
export async function deleteSavedEndpoint(
  nameOrId: string,
  storePath?: string
): Promise<{ path: string; deleted: boolean; store: EndpointStoreData }> {
  const filePath = getEndpointStorePath(storePath);
  return enqueueWrite(filePath, async () => {
    const store = await readStoreFile(filePath);
    const idx = findEndpointIndex(store.endpoints, nameOrId);
    if (idx < 0) {
      return { path: filePath, deleted: false, store };
    }
    const [removed] = store.endpoints.splice(idx, 1);
    const now = new Date().toISOString();
    const nextDefault =
      store.defaultEndpointId === removed.id ? (store.endpoints[0]?.id ?? null) : store.defaultEndpointId;
    const nextStore: EndpointStoreData = {
      version: "1.0.0",
      updatedAt: now,
      defaultEndpointId: nextDefault,
      endpoints: store.endpoints,
    };
    await writeStoreFile(filePath, nextStore);
    return { path: filePath, deleted: true, store: nextStore };
  });
}

/**
 * Mark an existing saved endpoint as the default prefill target.
 */
export async function setDefaultEndpoint(
  nameOrId: string,
  storePath?: string
): Promise<{ path: string; endpoint: SavedEndpoint | null; store: EndpointStoreData }> {
  const filePath = getEndpointStorePath(storePath);
  return enqueueWrite(filePath, async () => {
    const store = await readStoreFile(filePath);
    const idx = findEndpointIndex(store.endpoints, nameOrId);
    if (idx < 0) {
      return { path: filePath, endpoint: null, store };
    }
    const ep = store.endpoints[idx];
    const nextStore: EndpointStoreData = {
      version: "1.0.0",
      updatedAt: new Date().toISOString(),
      defaultEndpointId: ep.id,
      endpoints: store.endpoints,
    };
    await writeStoreFile(filePath, nextStore);
    return { path: filePath, endpoint: ep, store: nextStore };
  });
}
