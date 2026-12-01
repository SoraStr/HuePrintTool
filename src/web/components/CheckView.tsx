import React, { useEffect, useMemo, useRef, useState } from "react";
import { SELECTABLE_PROTOCOLS, formatProtocolLabel } from "../../core/i18n.js";
import {
  autoBindClaimedModel,
  formatBindingLabel,
  resolveModelBinding,
  type ModelBinding,
} from "../../core/modelBinding.js";
import type {
  ApiProtocol,
  Locale,
  ProbePreset,
  ProbeSample,
  PromptsBatteryData,
  ReferenceModel,
} from "../../core/types.js";
import {
  getLibraryDetail,
  reanalyzeVerify,
  runAuditStream,
  runDemoStream,
  saveBaseline,
} from "../api.js";
import type { WebStrings } from "../i18n/webI18n.js";
import type {
  AuditResultPayload,
  DemoScenarioSummary,
  LibraryModelSummary,
  PointCloudMap,
  SavedEndpointSummary,
  ThemePreference,
} from "../types.js";
import { rgb255ToHex, safeCssHex } from "../utils/color.js";
import { ColorDnaStrip } from "./ColorDnaStrip.js";
import { MatchRanking } from "./MatchRanking.js";
import { ProofSheet, type FactEntry } from "./ProofSheet.js";
import { RgbCubeCanvas } from "./RgbCubeCanvas.js";
import { DistanceReadoutTable, SwatchBook } from "./SwatchBook.js";
import { TechnicalDrawer } from "./TechnicalDrawer.js";

interface CheckViewProps {
  libraryModels: readonly LibraryModelSummary[];
  demos: readonly DemoScenarioSummary[];
  prompts: PromptsBatteryData | null;
  locale: Locale;
  theme: ThemePreference;
  concurrency: number;
  savedEndpoints: readonly SavedEndpointSummary[];
  prefillModel: string | null;
  onPrefillConsumed: () => void;
  onInspectModel: (id: string) => void;
  onSaveEndpoint: (input: {
    name: string;
    url: string;
    key?: string;
    protocol?: ApiProtocol;
    defaultModel?: string;
  }) => Promise<SavedEndpointSummary | null>;
  onActiveSwatchesChange?: (swatches: string[]) => void;
  strings: WebStrings;
  onAnnounce: (msg: string) => void;
  onBaselineSaved: (model: ReferenceModel) => void;
}

type ProviderKey = "openai" | "anthropic" | "openrouter" | "deepseek" | "custom";
type DeepTab = "space" | "book" | "log";

const PROVIDER_PRESETS: Record<
  ProviderKey,
  { baseUrl: string; protocol: ApiProtocol; defaultModel: string; defaultRef: string }
> = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
    protocol: "openai-chat",
    defaultModel: "gpt-4o",
    defaultRef: "",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    protocol: "anthropic-messages",
    defaultModel: "claude-sonnet-5",
    defaultRef: "",
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai-chat",
    defaultModel: "claude-sonnet-5",
    defaultRef: "",
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    protocol: "openai-chat",
    defaultModel: "deepseek-chat",
    defaultRef: "",
  },
  custom: {
    baseUrl: "",
    protocol: "auto",
    defaultModel: "",
    defaultRef: "",
  },
};

const DEMO_SHORT_ZH: Record<string, string> = {
  match: "真实模型验证",
  swap: "跨厂商偷换",
  downgrade: "同家族降级",
  drift: "跨网关稳定性",
};

const DEMO_SHORT_EN: Record<string, string> = {
  match: "Authentic Match",
  swap: "Cross-Vendor Swap",
  downgrade: "Same-Family Downgrade",
  drift: "Cross-Gateway Drift",
};

function downloadJson(filename: string, data: unknown) {
  const safeName = filename.replace(/[^A-Za-z0-9._-]+/g, "-");
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  a.click();
  URL.revokeObjectURL(url);
}

function estimateStage2Calls(samples: readonly ProbeSample[]): number {
  if (samples.length === 0) return 30;
  if (samples.every((s) => String(s.task_id || "").startsWith("imp_"))) return 32;
  const langs = new Set(samples.map((s) => String(s.lang || "").toLowerCase()));
  if (langs.has("ru") || langs.has("ar")) return 120;
  if (langs.has("zh")) return 60;
  return 30;
}

function modelCellsToPointCloud(
  refModel: ReferenceModel | null,
  preferImplicit: boolean
): PointCloudMap {
  if (!refModel) return {};
  const source =
    preferImplicit && refModel.implicitCells && Object.keys(refModel.implicitCells).length > 0
      ? refModel.implicitCells
      : Object.keys(refModel.cells).length > 0
        ? refModel.cells
        : refModel.implicitCells ?? {};
  const scale = 100 / 255;
  const out: PointCloudMap = {};
  for (const [ck, cell] of Object.entries(source)) {
    out[ck] = cell.rgb.map(([r, g, b]) => [r * scale, g * scale, b * scale]);
  }
  return out;
}

function shortModelId(id: string): string {
  return id.includes("/") ? id.split("/").pop()! : id;
}

export const CheckView: React.FC<CheckViewProps> = ({
  libraryModels,
  demos,
  prompts,
  locale,
  theme,
  concurrency,
  savedEndpoints,
  prefillModel,
  onPrefillConsumed,
  onInspectModel,
  onSaveEndpoint,
  onActiveSwatchesChange,
  strings,
  onAnnounce,
  onBaselineSaved,
}) => {
  const [selectedEndpointId, setSelectedEndpointId] = useState("");
  const [provider, setProvider] = useState<ProviderKey>("openrouter");
  const [baseUrl, setBaseUrl] = useState("https://openrouter.ai/api/v1");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState("claude-sonnet-5");
  const [modelUserEdited, setModelUserEdited] = useState(false);
  const [claimedId, setClaimedId] = useState("anthropic/claude-sonnet-5");
  const [claimedManual, setClaimedManual] = useState(false);
  const [protocol, setProtocol] = useState<ApiProtocol>("auto");
  const [preset, setPreset] = useState<ProbePreset>("quick");
  const [autoStage2, setAutoStage2] = useState(true);
  const [accountId, setAccountId] = useState("");

  const [saveEpOpen, setSaveEpOpen] = useState(false);
  const [saveEpName, setSaveEpName] = useState("");
  const [saveEpNotice, setSaveEpNotice] = useState<string | null>(null);

  const [urlError, setUrlError] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [modelInvalid, setModelInvalid] = useState(false);

  const [activeDemoId, setActiveDemoId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [samples, setSamples] = useState<ProbeSample[]>([]);
  const [totalCalls, setTotalCalls] = useState(30);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [estTokens, setEstTokens] = useState(0);
  const [result, setResult] = useState<AuditResultPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedCell, setSelectedCell] = useState<string | null>(null);
  const [deepTab, setDeepTab] = useState<DeepTab>("space");
  const [baselineSaved, setBaselineSaved] = useState(false);
  const [previewRefModel, setPreviewRefModel] = useState<ReferenceModel | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const modelInputRef = useRef<HTMLInputElement | null>(null);
  const deepSecRef = useRef<HTMLElement | null>(null);
  const refDetailCache = useRef<Map<string, ReferenceModel>>(new Map());

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!prefillModel) return;
    const bareId = prefillModel.startsWith("@cf/") ? prefillModel : shortModelId(prefillModel);
    setModel(bareId);
    setModelUserEdited(true);
    setClaimedManual(false);
    setModelInvalid(false);
    setModelError(null);
    onPrefillConsumed();
    modelInputRef.current?.focus();
  }, [prefillModel, onPrefillConsumed]);

  useEffect(() => {
    if (claimedManual) return;
    const bound = autoBindClaimedModel(libraryModels, model);
    setClaimedId(bound.claimedModelId ?? "");
  }, [libraryModels, model, claimedManual]);

  const currentBinding = useMemo<ModelBinding>(() => {
    if (claimedManual) {
      const trimmed = claimedId.trim();
      if (!trimmed) {
        return { requestModelId: model.trim(), claimedModelId: null, source: "manual" };
      }
      return resolveModelBinding({
        models: libraryModels,
        requestModelId: model,
        claimedOverride: trimmed,
      });
    }
    return autoBindClaimedModel(libraryModels, model);
  }, [libraryModels, model, claimedId, claimedManual]);

  const effectiveClaimedId = claimedManual ? claimedId : currentBinding.claimedModelId ?? "";

  // Re-localize active report on language switch without re-probing
  useEffect(() => {
    if (!result || running) return;
    if (result.report.locale === locale) return;
    let cancelled = false;
    (async () => {
      try {
        const mb = result.report.modelBinding;
        const { report: nextReport } = await reanalyzeVerify({
          kind: "verify",
          samples: result.samples,
          claimedModel: result.report.claimedModelInput,
          requestModelId: mb?.requestModelId,
          refModelId: mb ? mb.claimedModelId ?? undefined : effectiveClaimedId || undefined,
          claimedBinding: mb ? (mb.source === "manual" ? "manual" : "auto") : undefined,
          stageUsed: result.report.stageUsed,
          locale,
        });
        if (!cancelled) {
          setResult((prev) => (prev ? { ...prev, report: nextReport } : prev));
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [locale, result, running, effectiveClaimedId]);

  const selectedSavedEndpoint = useMemo(
    () => savedEndpoints.find((ep) => ep.id === selectedEndpointId) ?? null,
    [savedEndpoints, selectedEndpointId]
  );

  const matchedLibraryModel = useMemo(() => {
    const targetId = currentBinding.claimedModelId;
    if (!targetId) return null;
    return libraryModels.find((m) => m.id.toLowerCase() === targetId.toLowerCase()) ?? null;
  }, [libraryModels, currentBinding.claimedModelId]);

  // Preload reference model cells so DNA strip shows Claimed Reference immediately in idle/running
  useEffect(() => {
    const targetId = matchedLibraryModel?.id;
    if (!targetId) {
      setPreviewRefModel(null);
      return;
    }
    const cached = refDetailCache.current.get(targetId);
    if (cached) {
      setPreviewRefModel(cached);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const detail = await getLibraryDetail(targetId);
        refDetailCache.current.set(targetId, detail);
        if (!cancelled) setPreviewRefModel(detail);
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [matchedLibraryModel?.id]);

  // Sync top Press Color Bar with live arriving samples or final report swatches
  useEffect(() => {
    if (samples.length > 0) {
      const hexes = samples
        .map((s) =>
          s.parsed?.status === "valid" && s.parsed.rgb
            ? s.parsed.canonical_hex ?? rgb255ToHex(s.parsed.rgb)
            : null
        )
        .filter((h): h is string => Boolean(h));
      if (hexes.length > 0) {
        onActiveSwatchesChange?.(hexes);
        return;
      }
    }
    if (result?.report.queryStats.signatureSwatches?.length) {
      onActiveSwatchesChange?.(result.report.queryStats.signatureSwatches);
    }
  }, [samples, result, onActiveSwatchesChange]);

  const handlePickSavedEndpoint = (epId: string) => {
    setSelectedEndpointId(epId);
    setSaveEpNotice(null);
    if (!epId) return;
    const ep = savedEndpoints.find((x) => x.id === epId);
    if (!ep) return;
    setBaseUrl(ep.url);
    setProtocol(ep.protocol);
    setApiKey("");
    setProvider("custom");
    setUrlInvalid(false);
    setUrlError(null);
    if (ep.defaultModel) {
      setModel(ep.defaultModel);
      setModelUserEdited(true);
      setClaimedManual(false);
      setModelInvalid(false);
      setModelError(null);
    }
  };

  const handleSelectProvider = (key: ProviderKey) => {
    setProvider(key);
    setSelectedEndpointId("");
    const p = PROVIDER_PRESETS[key];
    if (p.baseUrl) setBaseUrl(p.baseUrl);
    else setBaseUrl("");
    setProtocol(p.protocol);
    if (!modelUserEdited || !model.trim()) {
      if (p.defaultModel) setModel(p.defaultModel);
      if (p.defaultRef) {
        setClaimedId(p.defaultRef);
        setClaimedManual(true);
      } else {
        setClaimedManual(false);
      }
      setModelUserEdited(false);
    }
    setUrlInvalid(false);
    setUrlError(null);
  };

  const handleConfirmSaveEndpoint = async () => {
    const name = saveEpName.trim();
    if (!name || !baseUrl.trim()) return;
    const saved = await onSaveEndpoint({
      name,
      url: baseUrl.trim(),
      key: apiKey.trim() || undefined,
      protocol,
      defaultModel: model.trim() || undefined,
    });
    if (saved) {
      setSelectedEndpointId(saved.id);
      setApiKey("");
      setSaveEpName("");
      setSaveEpOpen(false);
      setSaveEpNotice(strings.check.endpointSavedToast(saved.name));
      onAnnounce(strings.check.endpointSavedToast(saved.name));
    }
  };

  const resetRunState = (nextTotal: number) => {
    setSamples([]);
    setTotalCalls(nextTotal);
    setElapsedMs(0);
    setEstTokens(0);
    setResult(null);
    setErrorMsg(null);
    setSelectedCell(null);
    setBaselineSaved(false);
    onActiveSwatchesChange?.([]);
  };

  const handleRunDemo = async (scenarioId: string, stage: 1 | 2 = 1) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const demoMeta = demos.find((d) => d.id === scenarioId);
    if (demoMeta && stage === 1) {
      const bareDemoId = demoMeta.claimedModel.startsWith("@cf/")
        ? demoMeta.claimedModel
        : shortModelId(demoMeta.claimedModel);
      setModel(bareDemoId);
      setModelUserEdited(true);
      setClaimedManual(false);
    }

    setActiveDemoId(scenarioId);
    if (stage === 1) {
      resetRunState(scenarioId === "drift" ? 60 : 30);
    } else {
      setTotalCalls((prev) => prev + 30);
      setErrorMsg(null);
    }
    setRunning(true);
    onAnnounce(strings.probing.running);

    try {
      await runDemoStream(
        {
          scenarioId,
          stage,
          locale,
          previousSamples: stage === 2 ? samples : undefined,
        },
        {
          onStart: (d) => {
            if (stage === 1 && typeof d.total === "number" && d.total > 0) {
              setTotalCalls(d.total);
            } else if (stage === 2 && typeof d.totalSamples === "number" && d.totalSamples > 0) {
              setTotalCalls(d.totalSamples);
            }
          },
          onSample: (d) => {
            setSamples((prev) => [...prev, d.sample]);
            const prog = d.progress ?? d;
            if (prog.elapsedMs != null) setElapsedMs(prog.elapsedMs);
            if (prog.estimatedInputTokens != null || prog.estimatedOutputTokens != null) {
              setEstTokens((prog.estimatedInputTokens ?? 0) + (prog.estimatedOutputTokens ?? 0));
            }
          },
          onResult: (payload) => {
            setResult(payload);
            setSamples(payload.samples);
            onAnnounce(payload.report.headline);
          },
          onError: (msg) => setErrorMsg(msg),
        },
        controller.signal
      );
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setErrorMsg(strings.common.aborted);
      } else {
        setErrorMsg((err as Error).message);
      }
    } finally {
      setRunning(false);
    }
  };

  const runLiveStage2Internal = async (
    stage1Samples: ProbeSample[],
    controller: AbortController
  ) => {
    const baseCount = stage1Samples.length;
    const extra = estimateStage2Calls(stage1Samples);
    setTotalCalls(baseCount + extra);

    await runAuditStream(
      {
        endpointId: selectedEndpointId || undefined,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        model: model.trim(),
        protocol,
        accountId: accountId.trim() || undefined,
        preset: "stage2",
        refModelId: effectiveClaimedId || undefined,
        claimedBinding: claimedManual ? "manual" : "auto",
        locale,
        concurrency,
        previousSamples: stage1Samples,
      },
      {
        onStart: (d) => {
          const nextTotal =
            d.totalSamples ??
            (typeof d.total === "number" && d.total > 0 ? baseCount + d.total : 0);
          if (nextTotal > 0) setTotalCalls(nextTotal);
        },
        onSample: (d) => {
          setSamples((prev) => [...prev, d.sample]);
          const prog = d.progress ?? d;
          if (prog.elapsedMs != null) setElapsedMs(prog.elapsedMs);
          if (prog.estimatedInputTokens != null || prog.estimatedOutputTokens != null) {
            setEstTokens((prog.estimatedInputTokens ?? 0) + (prog.estimatedOutputTokens ?? 0));
          }
        },
        onResult: (payload) => {
          setResult(payload);
          setSamples(payload.samples);
          onAnnounce(payload.report.headline);
        },
        onError: (msg) => setErrorMsg(msg),
      },
      controller.signal
    );
  };

  const handleAuditSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!form.checkValidity()) {
      const urlEl = form.elements.namedItem("baseUrl") as HTMLInputElement | null;
      const modelEl = form.elements.namedItem("model") as HTMLInputElement | null;
      if (urlEl && !urlEl.validity.valid) {
        setUrlInvalid(true);
        setUrlError(strings.check.validationUrl);
      }
      if (modelEl && !modelEl.validity.valid) {
        setModelInvalid(true);
        setModelError(strings.check.validationModel);
      }
      form.reportValidity();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setActiveDemoId(null);
    const expectedTotal =
      preset === "quick" ? 30 : preset === "standard" ? 60 : preset === "deep" ? 120 : 32;
    resetRunState(expectedTotal);
    setRunning(true);
    onAnnounce(strings.probing.running);

    let stage1Payload: AuditResultPayload | null = null;

    try {
      await runAuditStream(
        {
          endpointId: selectedEndpointId || undefined,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim() || undefined,
          model: model.trim(),
          protocol,
          accountId: accountId.trim() || undefined,
          preset,
          refModelId: effectiveClaimedId || undefined,
          claimedBinding: claimedManual ? "manual" : "auto",
          locale,
          concurrency,
        },
        {
          onStart: (d) => {
            if (typeof d.total === "number" && d.total > 0) {
              setTotalCalls(d.total);
            }
          },
          onSample: (d) => {
            setSamples((prev) => [...prev, d.sample]);
            const prog = d.progress ?? d;
            if (prog.elapsedMs != null) setElapsedMs(prog.elapsedMs);
            if (prog.estimatedInputTokens != null || prog.estimatedOutputTokens != null) {
              setEstTokens((prog.estimatedInputTokens ?? 0) + (prog.estimatedOutputTokens ?? 0));
            }
          },
          onResult: (payload) => {
            stage1Payload = payload;
            setResult(payload);
            setSamples(payload.samples);
            onAnnounce(payload.report.headline);
          },
          onError: (msg) => setErrorMsg(msg),
        },
        controller.signal
      );

      // Automatic Stage-2 confirmation when borderline & autoStage2 enabled
      const s1 = stage1Payload as AuditResultPayload | null;
      if (
        autoStage2 &&
        s1 &&
        !controller.signal.aborted &&
        s1.report.recommendStage2 &&
        s1.report.stageUsed === "stage1"
      ) {
        await runLiveStage2Internal(s1.samples, controller);
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setErrorMsg(strings.common.aborted);
      } else {
        setErrorMsg((err as Error).message);
      }
    } finally {
      setRunning(false);
    }
  };

  const handleStage2 = async () => {
    if (activeDemoId) {
      await handleRunDemo(activeDemoId, 2);
      return;
    }
    if (!result) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setErrorMsg(null);
    try {
      await runLiveStage2Internal(samples, controller);
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        setErrorMsg(strings.common.aborted);
      } else {
        setErrorMsg((err as Error).message);
      }
    } finally {
      setRunning(false);
    }
  };

  const handleSaveAsBaseline = async () => {
    if (!result || activeDemoId) return;
    const defaultId = `custom/${shortModelId(result.report.claimedModelInput)}`;
    const entered = window.prompt(
      strings.results.saveBaselineOverwriteConfirm(defaultId),
      defaultId
    );
    if (!entered || !entered.trim()) return;
    try {
      const res = await saveBaseline({
        samples: result.samples,
        meta: {
          id: entered.trim(),
          displayName: entered.trim(),
          vendor: "custom",
          family: "custom",
        },
      });
      setBaselineSaved(true);
      onAnnounce(strings.results.savedBaselineDone);
      onBaselineSaved(res.savedModel);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleSelectDnaCell = (cellKey: string | null) => {
    setSelectedCell(cellKey);
    if (cellKey && result) {
      setDeepTab("space");
      const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
      deepSecRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    }
  };

  const phase: "idle" | "running" | "done" = running
    ? "running"
    : result
      ? "done"
      : "idle";

  const presetCallCount =
    preset === "quick" ? 30 : preset === "standard" ? 60 : preset === "deep" ? 120 : 32;
  const expectedSlotsPerCell = preset === "stealth" ? 2 : 3;

  const previewPointsByCell = useMemo(
    () => modelCellsToPointCloud(previewRefModel, preset === "stealth"),
    [previewRefModel, preset]
  );

  const dnaRefPoints =
    phase === "done" && result ? result.referencePointsByCell : previewPointsByCell;
  const dnaRefLabel =
    phase === "done" && result
      ? result.targetModelId ?? result.report.claimedModelInput
      : matchedLibraryModel?.id ?? (model.trim() || "—");

  const topCandidateId = result?.report.topCandidate?.modelId ?? "";
  const claimedResolvedId = result?.targetModelId ?? result?.report.claimedModelResolved?.modelId ?? "";
  const isCandSameAsClaimed = Boolean(topCandidateId && topCandidateId === claimedResolvedId);

  const runningFacts = useMemo<FactEntry[]>(() => {
    const epText = activeDemoId
      ? "replay://holdout/S3"
      : selectedSavedEndpoint
        ? selectedSavedEndpoint.name
        : baseUrl.replace(/^https?:\/\//, "").split("/")[0] || "—";
    const modeWord =
      preset === "quick"
        ? locale === "zh-CN"
          ? "快速 30"
          : "Quick 30"
        : preset === "standard"
          ? locale === "zh-CN"
            ? "标准 60"
            : "Standard 60"
          : preset === "deep"
            ? locale === "zh-CN"
              ? "深度 120"
              : "Deep 120"
            : locale === "zh-CN"
              ? "隐蔽 32"
              : "Stealth 32";
    const list: FactEntry[] = [
      { label: locale === "zh-CN" ? "端点" : "Endpoint", value: epText },
      { label: locale === "zh-CN" ? "模式" : "Mode", value: modeWord },
      { label: locale === "zh-CN" ? "并发" : "Concurrency", value: String(concurrency) },
      {
        label: "Stage-2",
        value: autoStage2
          ? locale === "zh-CN"
            ? "临界时自动"
            : "Auto"
          : locale === "zh-CN"
            ? "手动"
            : "Manual",
      },
    ];
    if (elapsedMs > 0) {
      list.push({
        label: locale === "zh-CN" ? "耗时" : "Elapsed",
        value: `${(elapsedMs / 1000).toFixed(1)} s`,
      });
    }
    if (estTokens > 0) {
      list.push({ label: "Token", value: estTokens.toLocaleString() });
    }
    return list;
  }, [activeDemoId, selectedSavedEndpoint, baseUrl, preset, locale, concurrency, autoStage2, elapsedMs, estTokens]);

  const doneFacts = useMemo<FactEntry[]>(() => {
    if (!result) return [];
    const rep = result.report;
    const cand = rep.claimedModelResolved;
    const metric = rep.thresholdUsed.metric;
    const dVal =
      cand != null
        ? metric === "u_reg_clipped" && cand.metrics.u_reg_clipped != null
          ? cand.metrics.u_reg_clipped
          : cand.metrics.energy_reg
        : null;
    const totalTok = result.usageSummary
      ? result.usageSummary.inputTokens +
        result.usageSummary.outputTokens +
        result.usageSummary.reasoningTokens
      : result.samples.reduce(
          (acc, s) =>
            acc +
            (s.usage?.input_tokens ?? 0) +
            (s.usage?.output_tokens ?? 0) +
            (s.usage?.reasoning_tokens ?? 0),
          0
        );
    const mb = rep.modelBinding;
    const reqModelText = mb?.requestModelId ?? rep.claimedModelInput;
    const claimedTargetText = mb
      ? mb.claimedModelId ?? (locale === "zh-CN" ? "未收录（盲测）" : "Unlisted (blind)")
      : rep.claimedModelResolved?.modelId ?? rep.claimedModelInput;
    const items: FactEntry[] = [
      {
        label: locale === "zh-CN" ? "模型 ID → 声称" : "Model ID → Claimed",
        value: `${reqModelText} → ${claimedTargetText}`,
      },
      { label: locale === "zh-CN" ? "统计量" : "Statistic", value: metric },
    ];
    if (dVal != null) {
      items.push({ label: "d", value: dVal.toFixed(4) });
    }
    items.push({
      label: "τ",
      value: `${rep.thresholdUsed.tauMid.toFixed(4)}  ${rep.thresholdUsed.protocol}`,
    });
    items.push({
      label: locale === "zh-CN" ? "置换 p" : "Perm p",
      value: rep.permutationPValue != null ? rep.permutationPValue.toFixed(3) : "—",
    });
    items.push({
      label: locale === "zh-CN" ? "有效" : "Valid",
      value: `${rep.queryStats.validResponses}/${rep.queryStats.totalResponses}`,
    });
    if (rep.queryStats.medianLatencyMs != null) {
      items.push({
        label: locale === "zh-CN" ? "中位延迟" : "Median Latency",
        value: `${(rep.queryStats.medianLatencyMs / 1000).toFixed(1)} s`,
      });
    }
    if (totalTok > 0) {
      items.push({ label: "Token", value: totalTok.toLocaleString() });
    }
    return items;
  }, [result, locale]);

  const activeDemoMeta = useMemo(
    () => (activeDemoId ? demos.find((d) => d.id === activeDemoId) ?? null : null),
    [demos, activeDemoId]
  );

  const runningHeadline = activeDemoMeta
    ? locale === "zh-CN"
      ? `正在向 ${activeDemoMeta.claimedModel} 发送 ${totalCalls} 次色彩探针`
      : `Sending ${totalCalls} color probes to ${activeDemoMeta.claimedModel}`
    : locale === "zh-CN"
      ? `正在向 ${model.trim()} 发送 ${totalCalls} 次色彩探针`
      : `Sending ${totalCalls} color probes to ${model.trim()}`;

  const runningSummary = activeDemoMeta
    ? locale === "zh-CN"
      ? `回放留出集：${activeDemoMeta.title["zh-CN"]}。参考分布已从指纹库载入，实测颜色到达后逐格落版。`
      : `Replaying held-out cohort: ${activeDemoMeta.title["en-US"]}. Live swatches populate slots on arrival.`
    : locale === "zh-CN"
      ? "声称参考分布已载入，实测颜色返回后将实时落入对应探针槽位。"
      : "Reference bands loaded; incoming endpoint responses drop into probe slots in real time.";

  const canStage2 = Boolean(
    result &&
      result.report.stageUsed === "stage1" &&
      (result.report.recommendStage2 ||
        result.report.verdict === "suspicious" ||
        (activeDemoId && ["swap", "downgrade"].includes(activeDemoId)))
  );

  const stealthMissing =
    preset === "stealth" &&
    matchedLibraryModel != null &&
    !matchedLibraryModel.hasImplicitCanary;

  return (
    <div className="shell">
      {/* ================= Left Specimen Rail ================= */}
      <aside className="rail" aria-label={locale === "zh-CN" ? "验真参数" : "Verification Specimen"}>
        <form onSubmit={handleAuditSubmit} noValidate>
          {/* 01 Endpoint */}
          <section className="rs">
            <h3 className="rs-h">
              <span className="idx">01</span>
              {locale === "zh-CN" ? "端点" : "Endpoint"}
              <em>ENDPOINT</em>
            </h3>

            <div className="fl">
              <label htmlFor="check-saved-ep">{strings.check.savedEndpointsLabel}</label>
              <button
                type="button"
                className="fl-link"
                onClick={() => {
                  setSaveEpOpen((v) => !v);
                  setSaveEpNotice(null);
                }}
              >
                {strings.check.saveCurrentEndpoint}
              </button>
            </div>

            <select
              id="check-saved-ep"
              className="in"
              value={selectedEndpointId}
              onChange={(e) => handlePickSavedEndpoint(e.target.value)}
            >
              <option value="">{strings.check.savedEndpointNone}</option>
              {savedEndpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.name} ({ep.url}){ep.isDefault ? " ★" : ""}
                </option>
              ))}
            </select>

            {saveEpOpen && (
              <div className="inline-save-ep">
                <input
                  type="text"
                  className="in"
                  value={saveEpName}
                  onChange={(e) => setSaveEpName(e.target.value)}
                  placeholder={strings.check.saveEndpointNamePlaceholder}
                />
                <button
                  type="button"
                  className="btn primary"
                  style={{ height: "36px" }}
                  onClick={handleConfirmSaveEndpoint}
                >
                  {strings.check.saveEndpointConfirm}
                </button>
              </div>
            )}

            {saveEpNotice && (
              <p className="fl" style={{ marginTop: "6px", color: "var(--ok)" }}>
                <span>{saveEpNotice}</span>
              </p>
            )}

            <div className="fl">
              <span>{locale === "zh-CN" ? "快速填充" : "Quick Preset"}</span>
            </div>
            <div
              className="seg"
              role="group"
              aria-label={locale === "zh-CN" ? "服务商快速填充" : "Provider presets"}
            >
              {(["openai", "anthropic", "openrouter", "deepseek", "custom"] as ProviderKey[]).map(
                (k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={provider === k && !selectedEndpointId}
                    onClick={() => handleSelectProvider(k)}
                  >
                    {strings.check.providers[k]}
                  </button>
                )
              )}
            </div>

            <label className="fl" htmlFor="check-url">
              <span>{strings.check.baseUrlLabel}</span>
            </label>
            <input
              id="check-url"
              name="baseUrl"
              type="url"
              required
              className="in mono"
              value={baseUrl}
              aria-invalid={urlInvalid || undefined}
              placeholder={strings.check.baseUrlPlaceholder}
              onBlur={(e) => {
                const ok = e.currentTarget.validity.valid;
                setUrlInvalid(!ok);
                setUrlError(ok ? null : strings.check.validationUrl);
              }}
              onInvalid={() => {
                setUrlInvalid(true);
                setUrlError(strings.check.validationUrl);
              }}
              onInput={(e) => {
                const nextUrl = e.currentTarget.value;
                setBaseUrl(nextUrl);
                if (
                  selectedSavedEndpoint &&
                  nextUrl.trim().replace(/\/+$/, "") !==
                    selectedSavedEndpoint.url.trim().replace(/\/+$/, "")
                ) {
                  setSelectedEndpointId("");
                }
                if (e.currentTarget.validity.valid) {
                  setUrlInvalid(false);
                  setUrlError(null);
                }
              }}
            />
            {urlError && <p className="field-err">{urlError}</p>}

            <label className="fl" htmlFor="check-key">
              <span>{strings.check.apiKeyLabel}</span>
              <span className="hint">
                {selectedSavedEndpoint?.hasKey && !apiKey
                  ? strings.check.endpointUsingStoredKey(selectedSavedEndpoint.keyMasked)
                  : strings.check.apiKeyHint}
              </span>
            </label>
            <div className="in-wrap">
              <input
                id="check-key"
                type={showKey ? "text" : "password"}
                className="in mono"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={
                  selectedSavedEndpoint?.hasKey
                    ? selectedSavedEndpoint.keyMasked
                    : strings.check.apiKeyPlaceholder
                }
                autoComplete="off"
              />
              <button
                type="button"
                className="ibtn"
                aria-label={showKey ? strings.check.hideKey : strings.check.showKey}
                aria-pressed={showKey}
                onClick={() => setShowKey((v) => !v)}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                  <path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" />
                  <circle cx="8" cy="8" r="2" />
                </svg>
              </button>
            </div>
          </section>

          {/* 02 Model ID & Claimed Baseline */}
          <section className="rs">
            <h3 className="rs-h">
              <span className="idx">02</span>
              {locale === "zh-CN" ? "模型与基线" : "Model & Baseline"}
              <em>CLAIMED</em>
            </h3>

            <label className="fl" htmlFor="check-model">
              <span>{strings.check.modelLabel}</span>
            </label>
            <input
              ref={modelInputRef}
              id="check-model"
              name="model"
              type="text"
              required
              autoComplete="off"
              className="in mono"
              value={model}
              aria-label={strings.check.modelLabel}
              aria-invalid={modelInvalid || undefined}
              placeholder={strings.check.modelPlaceholder}
              spellCheck={false}
              onBlur={(e) => {
                const ok = e.currentTarget.validity.valid;
                setModelInvalid(!ok);
                setModelError(ok ? null : strings.check.validationModel);
              }}
              onInvalid={() => {
                setModelInvalid(true);
                setModelError(strings.check.validationModel);
              }}
              onInput={(e) => {
                setModel(e.currentTarget.value);
                setModelUserEdited(true);
                if (e.currentTarget.validity.valid) {
                  setModelInvalid(false);
                  setModelError(null);
                }
              }}
            />
            {modelError && <p className="field-err">{modelError}</p>}

            <label className="fl" htmlFor="check-claimed">
              <span>{strings.check.claimedLabel}</span>
            </label>
            <select
              id="check-claimed"
              className="in mono"
              value={effectiveClaimedId}
              aria-label={strings.check.claimedLabel}
              onChange={(e) => {
                setClaimedId(e.target.value);
                setClaimedManual(true);
              }}
            >
              <option value="">{strings.check.blindOption}</option>
              {libraryModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                </option>
              ))}
            </select>

            <div className="fl" style={{ marginTop: "6px", marginBottom: 0 }}>
              <span className="hint">{formatBindingLabel(currentBinding, locale)}</span>
              {claimedManual && (
                <button
                  type="button"
                  className="fl-link"
                  onClick={() => {
                    setClaimedManual(false);
                  }}
                >
                  {strings.check.rebindAuto}
                </button>
              )}
            </div>

            {matchedLibraryModel ? (
              <button
                type="button"
                className="libhit-btn"
                title={strings.results.rankingClickHint}
                onClick={() => onInspectModel(matchedLibraryModel.id)}
              >
                <span className="vdot ok" />
                <span>
                  {strings.check.matchedLibraryBadge}  <span className="mono">{matchedLibraryModel.cellCount}</span>{" "}
                  {strings.library.cellsUnit}
                  {matchedLibraryModel.totalPoints ? (
                    <>
                      {"  "}
                      <span className="mono">{matchedLibraryModel.totalPoints}</span>{" "}
                      {strings.library.pointsUnit}
                    </>
                  ) : null}
                </span>
                <span className="sig" aria-hidden="true">
                  {matchedLibraryModel.signatureSwatches.slice(0, 6).map((hx, idx) => (
                    <i key={idx} style={{ backgroundColor: safeCssHex(hx) }} />
                  ))}
                </span>
              </button>
            ) : (
              <p className="libhit miss">
                <span className="vdot" />
                <span>{strings.check.blindTestBadge}</span>
              </p>
            )}

            {stealthMissing && matchedLibraryModel && (
              <p className="field-err" style={{ color: "var(--warn)", marginTop: "8px" }}>
                {strings.check.stealthMissingWarn(matchedLibraryModel.id)}
              </p>
            )}
          </section>

          {/* 03 Sampling */}
          <section className="rs">
            <h3 className="rs-h">
              <span className="idx">03</span>
              {locale === "zh-CN" ? "采样" : "Sampling"}
              <em>SAMPLING</em>
            </h3>

            <div className="modes" role="radiogroup" aria-label={strings.check.modeLabel}>
              {(
                [
                  {
                    key: "quick" as const,
                    title: locale === "zh-CN" ? "快速" : "Quick",
                    n: 30,
                    sub: locale === "zh-CN" ? "英文核心" : "EN core",
                  },
                  {
                    key: "standard" as const,
                    title: locale === "zh-CN" ? "标准" : "Standard",
                    n: 60,
                    sub: locale === "zh-CN" ? "中英双语" : "EN + ZH",
                  },
                  {
                    key: "deep" as const,
                    title: locale === "zh-CN" ? "深度" : "Deep",
                    n: 120,
                    sub: locale === "zh-CN" ? "四语全量" : "4 languages",
                  },
                  {
                    key: "stealth" as const,
                    title: locale === "zh-CN" ? "隐蔽" : "Stealth",
                    n: 32,
                    sub: "CSS / JSON",
                  },
                ] as const
              ).map((m) => (
                <label key={m.key} className="mode">
                  <input
                    type="radio"
                    name="preset"
                    value={m.key}
                    checked={preset === m.key}
                    onChange={() => setPreset(m.key)}
                  />
                  <b>{m.title}</b>
                  <span className="n">{m.n}</span>
                  <small>{m.sub}</small>
                </label>
              ))}
            </div>

            <div className="switch-row">
              <label htmlFor="check-auto-s2">
                {locale === "zh-CN" ? "临界时自动 Stage-2 复核" : "Auto Stage-2 on borderline"}
              </label>
              <input
                id="check-auto-s2"
                type="checkbox"
                className="switch"
                checked={autoStage2}
                onChange={(e) => setAutoStage2(e.target.checked)}
              />
            </div>

            <details className="adv">
              <summary>{strings.check.moreOptions}</summary>

              <label className="fl" htmlFor="check-proto">
                <span>{strings.check.protocolLabel}</span>
              </label>
              <select
                id="check-proto"
                className="in"
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as ApiProtocol)}
              >
                {SELECTABLE_PROTOCOLS.map((p) => (
                  <option key={p} value={p}>
                    {formatProtocolLabel(p, locale)}
                  </option>
                ))}
              </select>

              {(protocol === "cloudflare" || protocol === "cloudflare-gateway") && (
                <>
                  <label className="fl" htmlFor="check-cf-acc">
                    <span>{strings.check.accountIdLabel}</span>
                  </label>
                  <input
                    id="check-cf-acc"
                    type="text"
                    className="in mono"
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    placeholder={strings.check.accountIdPlaceholder}
                    autoComplete="off"
                  />
                </>
              )}
            </details>

            {running ? (
              <button
                type="button"
                className="btn-run is-stop"
                onClick={() => abortRef.current?.abort()}
              >
                <span>{strings.check.stopBtn}</span>
                <span>ESC</span>
              </button>
            ) : (
              <button type="submit" className="btn-run">
                <span>{strings.check.startBtn}</span>
                <span>
                  {presetCallCount} {locale === "zh-CN" ? "次调用" : "calls"}
                </span>
              </button>
            )}
          </section>
        </form>

        {/* 04 Held-Out Demo Replays */}
        {demos.length > 0 && (
          <section className="rs">
            <h3 className="rs-h">
              <span className="idx">04</span>
              {locale === "zh-CN" ? "回放留出集" : "Held-Out Demos"}
              <em>DEMO</em>
            </h3>
            <div className="demos">
              {demos.map((d) => {
                const vCls =
                  d.expectedVerdict === "match"
                    ? "ok"
                    : d.expectedVerdict === "suspicious"
                      ? "warn"
                      : "bad";
                const shortTitle =
                  locale === "zh-CN"
                    ? DEMO_SHORT_ZH[d.id] ?? d.title["zh-CN"]
                    : DEMO_SHORT_EN[d.id] ?? d.title["en-US"];
                return (
                  <button
                    key={d.id}
                    type="button"
                    className="demo"
                    aria-pressed={activeDemoId === d.id}
                    disabled={running}
                    title={d.description[locale]}
                    onClick={() => void handleRunDemo(d.id, 1)}
                  >
                    <span className={`vdot ${vCls}`} />
                    <span className="t">{shortTitle}</span>
                    <span className="s">
                      {shortModelId(d.claimedModel)} → {shortModelId(d.actualModel)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </aside>

      {/* ================= Right Proof Canvas ================= */}
      <div className="canvas">
        {errorMsg && (
          <div className="notice-bar is-error" role="alert">
            <span>
              {strings.common.errorPrefix}
              {errorMsg}
            </span>
            <button
              type="button"
              className="ibtn"
              onClick={() => setErrorMsg(null)}
              aria-label={strings.common.close}
            >
              ×
            </button>
          </div>
        )}

        <ProofSheet
          mode="verify"
          phase={phase}
          locale={locale}
          strings={strings}
          libraryCount={libraryModels.length}
          samples={samples}
          totalExpected={totalCalls}
          runningHeadline={runningHeadline}
          runningSummary={runningSummary}
          runningFacts={runningFacts}
          onAbort={() => abortRef.current?.abort()}
          verifyReport={result?.report}
          doneFacts={doneFacts}
          canStage2={canStage2}
          stage2ExtraCalls={estimateStage2Calls(result?.samples ?? samples)}
          onStage2={() => void handleStage2()}
          onExportJson={
            result
              ? () =>
                  downloadJson(
                    `hueprint-report-${shortModelId(result.report.claimedModelInput)}.json`,
                    result
                  )
              : undefined
          }
          canSaveBaseline={Boolean(result && !activeDemoId)}
          baselineSaved={baselineSaved}
          onSaveBaseline={() => void handleSaveAsBaseline()}
        />

        <ColorDnaStrip
          variant="verify"
          phase={phase}
          title={strings.results.dnaTitle}
          subtitle={strings.results.dnaSubtitle}
          refLabel={dnaRefLabel}
          candidateLabel={topCandidateId || "—"}
          isCandidateSameAsClaimed={isCandSameAsClaimed}
          referencePointsByCell={dnaRefPoints}
          queryPointsByCell={result?.queryPointsByCell}
          candidatePointsByCell={result?.topCandidatePointsByCell}
          liveSamples={phase === "running" ? samples : result?.samples}
          expectedSlotsPerCell={expectedSlotsPerCell}
          cellDistancesByCell={result?.cellDistancesByCell}
          candidateDistancesByCell={result?.topCandidateCellDistancesByCell}
          selectedCell={selectedCell}
          onSelectCell={handleSelectDnaCell}
          prompts={prompts}
          locale={locale}
          strings={strings}
        />

        {result && !running && (
          <div className="reveal">
            <div className="two">
              <MatchRanking
                candidates={result.report.topCandidates}
                verdict={result.report.verdict}
                claimedModelId={claimedResolvedId || result.report.claimedModelInput}
                attributionTentative={
                  result.report.verdict !== "match" &&
                  result.report.attributionConfirmed === false
                }
                attributionGate={result.report.attributionGate}
                libraryCount={libraryModels.length}
                onInspectModel={onInspectModel}
                locale={locale}
                strings={strings}
              />

              <DistanceReadoutTable
                metrics={
                  result.report.claimedModelResolved?.metrics ??
                  result.report.topCandidate?.metrics
                }
                tauMid={result.report.thresholdUsed.tauMid}
                permutationPValue={result.report.permutationPValue}
                locale={locale}
                strings={strings}
              />
            </div>

            <section className="sec" ref={deepSecRef}>
              <div className="sec-h">
                <div className="tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={deepTab === "space"}
                    onClick={() => setDeepTab("space")}
                  >
                    {locale === "zh-CN" ? "3D RGB100 空间" : "3D RGB100 Space"}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={deepTab === "book"}
                    onClick={() => setDeepTab("book")}
                  >
                    {locale === "zh-CN" ? "原始采样  色卡" : "Swatch Book"}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={deepTab === "log"}
                    onClick={() => setDeepTab("log")}
                  >
                    {locale === "zh-CN" ? "探针明细表" : "Probe Log"}
                  </button>
                </div>

                <span className="cube-hint">
                  {deepTab === "space"
                    ? strings.results.cubeDragHint
                    : deepTab === "book"
                      ? locale === "zh-CN"
                        ? "按回收顺序排列  悬停读值"
                        : "Ordered by arrival  Hover to inspect"
                      : locale === "zh-CN"
                        ? "原始响应文本与解析耗时明细"
                        : "Raw visible responses and per-call latency"}
                </span>
              </div>

              <div hidden={deepTab !== "space"}>
                <RgbCubeCanvas
                  referencePointsByCell={result.referencePointsByCell}
                  queryPointsByCell={result.queryPointsByCell}
                  candidatePointsByCell={
                    isCandSameAsClaimed ? undefined : result.topCandidatePointsByCell
                  }
                  refLabel={
                    locale === "zh-CN"
                      ? `声称 ${shortModelId(dnaRefLabel)}`
                      : `Claimed ${shortModelId(dnaRefLabel)}`
                  }
                  queryLabel={locale === "zh-CN" ? "实测接口" : "Measured"}
                  candidateLabel={
                    !isCandSameAsClaimed && topCandidateId
                      ? locale === "zh-CN"
                        ? `候选 ${shortModelId(topCandidateId)}`
                        : `Top-1 ${shortModelId(topCandidateId)}`
                      : undefined
                  }
                  selectedCell={selectedCell}
                  onSelectCell={setSelectedCell}
                  prompts={prompts}
                  locale={locale}
                  theme={theme}
                  strings={strings}
                />
              </div>

              <div hidden={deepTab !== "book"}>
                <SwatchBook
                  samples={result.samples}
                  prompts={prompts}
                  locale={locale}
                />
              </div>

              <div hidden={deepTab !== "log"}>
                <TechnicalDrawer
                  samples={result.samples}
                  prompts={prompts}
                  locale={locale}
                  strings={strings}
                  onExportJson={() =>
                    downloadJson(
                      `hueprint-report-${shortModelId(result.report.claimedModelInput)}.json`,
                      result
                    )
                  }
                />
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
