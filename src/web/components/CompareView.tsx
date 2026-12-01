import React, { useEffect, useMemo, useRef, useState } from "react";
import { SELECTABLE_PROTOCOLS, formatProtocolLabel } from "../../core/i18n.js";
import type {
  ApiProtocol,
  Locale,
  ProbePreset,
  ProbeSample,
  PromptsBatteryData,
} from "../../core/types.js";
import { reanalyzeCompare, runCompareStream } from "../api.js";
import type { WebStrings } from "../i18n/webI18n.js";
import type {
  CompareResultPayload,
  LibraryModelSummary,
  SavedEndpointSummary,
  ThemePreference,
} from "../types.js";
import { rgb255ToHex } from "../utils/color.js";
import { ColorDnaStrip } from "./ColorDnaStrip.js";
import { ProofSheet, type FactEntry } from "./ProofSheet.js";
import { RgbCubeCanvas } from "./RgbCubeCanvas.js";
import { DistanceReadoutTable, SwatchBook } from "./SwatchBook.js";
import { TechnicalDrawer, type TaggedSample } from "./TechnicalDrawer.js";

interface CompareViewProps {
  libraryModels: readonly LibraryModelSummary[];
  prompts: PromptsBatteryData | null;
  locale: Locale;
  theme: ThemePreference;
  concurrency: number;
  savedEndpoints: readonly SavedEndpointSummary[];
  onActiveSwatchesChange?: (swatches: string[]) => void;
  strings: WebStrings;
  onAnnounce: (msg: string) => void;
}

type ProviderKey = "openai" | "anthropic" | "openrouter" | "deepseek" | "custom";
type DeepTab = "space" | "book" | "log";

const COMPARE_PROVIDERS: Record<
  ProviderKey,
  { baseUrl: string; protocol: ApiProtocol; defaultModel: string }
> = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
    protocol: "openai-chat",
    defaultModel: "gpt-4o",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    protocol: "anthropic-messages",
    defaultModel: "claude-sonnet-5",
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai-chat",
    defaultModel: "gpt-4o",
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    protocol: "openai-chat",
    defaultModel: "deepseek-chat",
  },
  custom: {
    baseUrl: "",
    protocol: "auto",
    defaultModel: "",
  },
};

interface EndpointFieldsState {
  endpointId: string;
  provider: ProviderKey;
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol: ApiProtocol;
  accountId: string;
  showKey: boolean;
  urlInvalid: boolean;
  modelInvalid: boolean;
}

function shortModelId(id: string): string {
  return id.includes("/") ? id.split("/").pop()! : id;
}

export const CompareView: React.FC<CompareViewProps> = ({
  libraryModels,
  prompts,
  locale,
  theme,
  concurrency,
  savedEndpoints,
  onActiveSwatchesChange,
  strings,
  onAnnounce,
}) => {
  const [sideA, setSideA] = useState<EndpointFieldsState>({
    endpointId: "",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-4o",
    protocol: "auto",
    accountId: "",
    showKey: false,
    urlInvalid: false,
    modelInvalid: false,
  });

  const [sideB, setSideB] = useState<EndpointFieldsState>({
    endpointId: "",
    provider: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "",
    model: "gpt-4o",
    protocol: "auto",
    accountId: "",
    showKey: false,
    urlInvalid: false,
    modelInvalid: false,
  });

  const [preset, setPreset] = useState<ProbePreset>("quick");
  const [running, setRunning] = useState(false);
  const [samplesA, setSamplesA] = useState<ProbeSample[]>([]);
  const [samplesB, setSamplesB] = useState<ProbeSample[]>([]);
  const [totalPerSide, setTotalPerSide] = useState(30);
  const [comparedLabels, setComparedLabels] = useState<{ a: string; b: string } | null>(null);
  const [result, setResult] = useState<CompareResultPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedCell, setSelectedCell] = useState<string | null>(null);
  const [deepTab, setDeepTab] = useState<DeepTab>("space");

  const abortRef = useRef<AbortController | null>(null);
  const deepSecRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!result || running) return;
    if (result.report.locale === locale) return;
    let cancelled = false;
    (async () => {
      try {
        const { report: nextReport } = await reanalyzeCompare({
          kind: "compare",
          samplesA: result.samplesA,
          samplesB: result.samplesB,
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
  }, [locale, result, running]);

  // Sync top Press Color Bar with live A + B samples
  useEffect(() => {
    const all = [...samplesA, ...samplesB];
    if (all.length === 0) return;
    const hexes = all
      .map((s) =>
        s.parsed?.status === "valid" && s.parsed.rgb
          ? s.parsed.canonical_hex ?? rgb255ToHex(s.parsed.rgb)
          : null
      )
      .filter((h): h is string => Boolean(h));
    if (hexes.length > 0) {
      onActiveSwatchesChange?.(hexes);
    }
  }, [samplesA, samplesB, onActiveSwatchesChange]);

  const handleSwapSides = () => {
    setSideA(sideB);
    setSideB(sideA);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const perSide =
      preset === "quick" ? 30 : preset === "standard" ? 60 : preset === "deep" ? 120 : 32;
    setTotalPerSide(perSide);
    setComparedLabels({ a: sideA.model.trim(), b: sideB.model.trim() });
    setSamplesA([]);
    setSamplesB([]);
    setResult(null);
    setErrorMsg(null);
    setSelectedCell(null);
    setRunning(true);
    onActiveSwatchesChange?.([]);
    onAnnounce(strings.probing.running);

    try {
      await runCompareStream(
        {
          endpointA: {
            endpointId: sideA.endpointId || undefined,
            baseUrl: sideA.baseUrl.trim(),
            apiKey: sideA.apiKey.trim() || undefined,
            model: sideA.model.trim(),
            protocol: sideA.protocol,
            accountId: sideA.accountId.trim() || undefined,
          },
          endpointB: {
            endpointId: sideB.endpointId || undefined,
            baseUrl: sideB.baseUrl.trim(),
            apiKey: sideB.apiKey.trim() || undefined,
            model: sideB.model.trim(),
            protocol: sideB.protocol,
            accountId: sideB.accountId.trim() || undefined,
          },
          preset,
          locale,
          concurrency,
        },
        {
          onStart: (d) => {
            if (typeof d.totalPerSide === "number" && d.totalPerSide > 0) {
              setTotalPerSide(d.totalPerSide);
            } else if (typeof d.total === "number" && d.total > 0) {
              setTotalPerSide(Math.round(d.total / 2));
            }
          },
          onSample: (d) => {
            if (d.side === "A") setSamplesA((prev) => [...prev, d.sample]);
            else if (d.side === "B") setSamplesB((prev) => [...prev, d.sample]);
          },
          onResult: (payload) => {
            setResult(payload);
            setSamplesA(payload.samplesA);
            setSamplesB(payload.samplesB);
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

  const renderSpecimenSection = (
    idx: string,
    title: string,
    enTag: string,
    prefix: string,
    state: EndpointFieldsState,
    setState: React.Dispatch<React.SetStateAction<EndpointFieldsState>>,
    extraHeaderAction?: React.ReactNode
  ) => {
    const savedEp = savedEndpoints.find((ep) => ep.id === state.endpointId) ?? null;

    return (
      <section className="rs">
        <h3 className="rs-h">
          <span className="idx">{idx}</span>
          {title}
          <em>{enTag}</em>
        </h3>

        {savedEndpoints.length > 0 && (
          <>
            <div className="fl">
              <label htmlFor={`${prefix}-saved`}>{strings.check.savedEndpointsLabel}</label>
              {extraHeaderAction}
            </div>
            <select
              id={`${prefix}-saved`}
              className="in"
              value={state.endpointId}
              onChange={(e) => {
                const epId = e.target.value;
                const ep = savedEndpoints.find((x) => x.id === epId);
                setState((s) => ({
                  ...s,
                  endpointId: epId,
                  provider: "custom",
                  ...(ep
                    ? {
                        baseUrl: ep.url,
                        apiKey: "",
                        protocol: ep.protocol,
                        model: ep.defaultModel || s.model,
                        urlInvalid: false,
                      }
                    : {}),
                }));
              }}
            >
              <option value="">{strings.check.savedEndpointNone}</option>
              {savedEndpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.name} ({ep.url}){ep.isDefault ? " ★" : ""}
                </option>
              ))}
            </select>
          </>
        )}

        <div className="fl">
          <span>{locale === "zh-CN" ? "快速填充" : "Quick Preset"}</span>
          {savedEndpoints.length === 0 && extraHeaderAction}
        </div>
        <div className="seg" role="group" aria-label={`${title} presets`}>
          {(["openai", "anthropic", "openrouter", "deepseek", "custom"] as ProviderKey[]).map(
            (key) => (
              <button
                key={key}
                type="button"
                aria-pressed={state.provider === key && !state.endpointId}
                onClick={() => {
                  const p = COMPARE_PROVIDERS[key];
                  setState((s) => ({
                    ...s,
                    endpointId: "",
                    provider: key,
                    baseUrl: p.baseUrl || (key === "custom" ? "" : s.baseUrl),
                    protocol: p.protocol,
                    model: p.defaultModel || s.model,
                    urlInvalid: false,
                  }));
                }}
              >
                {strings.check.providers[key]}
              </button>
            )
          )}
        </div>

        <label className="fl" htmlFor={`${prefix}-url`}>
          <span>{strings.check.baseUrlLabel}</span>
        </label>
        <input
          id={`${prefix}-url`}
          type="url"
          required
          className="in mono"
          value={state.baseUrl}
          aria-invalid={state.urlInvalid || undefined}
          onBlur={(e) =>
            setState((s) => ({ ...s, urlInvalid: !e.currentTarget.validity.valid }))
          }
          onInvalid={() => setState((s) => ({ ...s, urlInvalid: true }))}
          onInput={(e) => {
            const v = e.currentTarget.value;
            const ok = e.currentTarget.validity.valid;
            setState((s) => ({
              ...s,
              baseUrl: v,
              endpointId:
                savedEp && v.trim().replace(/\/+$/, "") !== savedEp.url.trim().replace(/\/+$/, "")
                  ? ""
                  : s.endpointId,
              urlInvalid: ok ? false : s.urlInvalid,
            }));
          }}
        />

        <label className="fl" htmlFor={`${prefix}-key`}>
          <span>{strings.check.apiKeyLabel}</span>
          {savedEp?.hasKey && !state.apiKey && (
            <span className="hint">
              {strings.check.endpointUsingStoredKey(savedEp.keyMasked)}
            </span>
          )}
        </label>
        <div className="in-wrap">
          <input
            id={`${prefix}-key`}
            type={state.showKey ? "text" : "password"}
            className="in mono"
            value={state.apiKey}
            onChange={(e) => setState((s) => ({ ...s, apiKey: e.target.value }))}
            placeholder={
              savedEp?.hasKey ? savedEp.keyMasked : strings.check.apiKeyPlaceholder
            }
            autoComplete="off"
          />
          <button
            type="button"
            className="ibtn"
            aria-label={state.showKey ? strings.check.hideKey : strings.check.showKey}
            aria-pressed={state.showKey}
            onClick={() => setState((s) => ({ ...s, showKey: !s.showKey }))}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
              <path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" />
              <circle cx="8" cy="8" r="2" />
            </svg>
          </button>
        </div>

        <label className="fl" htmlFor={`${prefix}-model`}>
          <span>{strings.check.modelLabel}</span>
        </label>
        <input
          id={`${prefix}-model`}
          type="text"
          required
          autoComplete="off"
          className="in mono"
          value={state.model}
          aria-invalid={state.modelInvalid || undefined}
          spellCheck={false}
          onBlur={(e) =>
            setState((s) => ({ ...s, modelInvalid: !e.currentTarget.validity.valid }))
          }
          onInvalid={() => setState((s) => ({ ...s, modelInvalid: true }))}
          onInput={(e) => {
            const v = e.currentTarget.value;
            const ok = e.currentTarget.validity.valid;
            setState((s) => ({
              ...s,
              model: v,
              modelInvalid: ok ? false : s.modelInvalid,
            }));
          }}
        />

        <details className="adv">
          <summary>{strings.check.protocolLabel}</summary>
          <select
            className="in"
            style={{ marginTop: "8px" }}
            value={state.protocol}
            aria-label={`${title} ${strings.check.protocolLabel}`}
            onChange={(e) =>
              setState((s) => ({ ...s, protocol: e.target.value as ApiProtocol }))
            }
          >
            {SELECTABLE_PROTOCOLS.map((p) => (
              <option key={p} value={p}>
                {formatProtocolLabel(p, locale)}
              </option>
            ))}
          </select>

          {(state.protocol === "cloudflare" || state.protocol === "cloudflare-gateway") && (
            <>
              <label className="fl" htmlFor={`${prefix}-cf`}>
                <span>{strings.check.accountIdLabel}</span>
              </label>
              <input
                id={`${prefix}-cf`}
                type="text"
                className="in mono"
                value={state.accountId}
                onChange={(e) => setState((s) => ({ ...s, accountId: e.target.value }))}
                placeholder={strings.check.accountIdPlaceholder}
                autoComplete="off"
              />
            </>
          )}
        </details>
      </section>
    );
  };

  const phase: "idle" | "running" | "done" = running
    ? "running"
    : result
      ? "done"
      : "idle";

  const displayLabelA = comparedLabels?.a || sideA.model.trim() || "A";
  const displayLabelB = comparedLabels?.b || sideB.model.trim() || "B";
  const perSideCalls =
    preset === "quick" ? 30 : preset === "standard" ? 60 : preset === "deep" ? 120 : 32;
  const expectedSlotsPerCell = preset === "stealth" ? 2 : 3;

  const combinedSamples = useMemo(
    () => [...samplesA, ...samplesB],
    [samplesA, samplesB]
  );

  const taggedCompareSamples = useMemo<TaggedSample[]>(() => {
    const srcA = result ? result.samplesA : samplesA;
    const srcB = result ? result.samplesB : samplesB;
    return [
      ...srcA.map((sample) => ({ sample, side: "A" as const })),
      ...srcB.map((sample) => ({ sample, side: "B" as const })),
    ];
  }, [result, samplesA, samplesB]);

  const runningFacts = useMemo<FactEntry[]>(
    () => [
      { label: "A", value: `${samplesA.length}/${totalPerSide}` },
      { label: "B", value: `${samplesB.length}/${totalPerSide}` },
      { label: locale === "zh-CN" ? "并发" : "Concurrency", value: String(concurrency) },
    ],
    [samplesA.length, samplesB.length, totalPerSide, locale, concurrency]
  );

  const doneFacts = useMemo<FactEntry[]>(() => {
    if (!result) return [];
    const rep = result.report;
    const metric = rep.thresholdMetric ?? "u_reg_clipped";
    const dVal =
      metric === "u_reg_clipped" && rep.metrics.u_reg_clipped != null
        ? rep.metrics.u_reg_clipped
        : rep.metrics.energy_reg;
    const validA = result.samplesA.filter((s) => s.parsed?.status === "valid").length;
    const validB = result.samplesB.filter((s) => s.parsed?.status === "valid").length;
    return [
      { label: locale === "zh-CN" ? "统计量" : "Statistic", value: metric },
      { label: "d", value: dVal.toFixed(4) },
      { label: "τ", value: rep.thresholdTauMid.toFixed(4) },
      {
        label: locale === "zh-CN" ? "置换 p" : "Perm p",
        value: rep.permutationPValue != null ? rep.permutationPValue.toFixed(3) : "—",
      },
      { label: "A", value: `${validA}/${result.samplesA.length}` },
      { label: "B", value: `${validB}/${result.samplesB.length}` },
    ];
  }, [result, locale]);

  const handleExportCompareJson = () => {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hueprint-compare-${shortModelId(displayLabelA)}-vs-${shortModelId(displayLabelB)}.json`.replace(
      /[^A-Za-z0-9._-]+/g,
      "-"
    );
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSelectDnaCell = (cellKey: string | null) => {
    setSelectedCell(cellKey);
    if (cellKey && result) {
      setDeepTab("space");
      const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
      deepSecRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    }
  };

  return (
    <div className="shell">
      {/* ================= Left Specimen A / B Rail ================= */}
      <aside className="rail" aria-label={strings.compare.heroTitle}>
        <form onSubmit={handleSubmit} noValidate>
          {renderSpecimenSection(
            "01",
            locale === "zh-CN" ? "端点 A" : "Endpoint A",
            "SPECIMEN A",
            "cmp-a",
            sideA,
            setSideA
          )}

          {renderSpecimenSection(
            "02",
            locale === "zh-CN" ? "端点 B" : "Endpoint B",
            "SPECIMEN B",
            "cmp-b",
            sideB,
            setSideB,
            <button
              type="button"
              className="fl-link"
              disabled={running}
              onClick={handleSwapSides}
            >
              {strings.compare.swapSides}
            </button>
          )}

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
                    name="cmp-preset"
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

            {running ? (
              <button
                type="button"
                className="btn-run is-stop"
                onClick={() => abortRef.current?.abort()}
              >
                <span>{strings.compare.stopBtn}</span>
                <span>ESC</span>
              </button>
            ) : (
              <button type="submit" className="btn-run">
                <span>{strings.compare.startBtn}</span>
                <span>
                  {perSideCalls * 2} {locale === "zh-CN" ? "次调用" : "calls"}
                </span>
              </button>
            )}
          </section>
        </form>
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
          mode="compare"
          phase={phase}
          locale={locale}
          strings={strings}
          libraryCount={libraryModels.length}
          samples={combinedSamples}
          totalExpected={totalPerSide * 2}
          runningHeadline={
            locale === "zh-CN"
              ? `正在并发采样 ${displayLabelA} 与 ${displayLabelB}`
              : `Concurrently sampling ${displayLabelA} and ${displayLabelB}`
          }
          runningSummary={
            locale === "zh-CN"
              ? "双端回答实时落入下方探针对照槽位，完成后计算 RGB100 分布能量距离与置换检验 p 值。"
              : "Responses from both endpoints populate probe slots in real time before computing RGB100 energy distance."
          }
          runningFacts={runningFacts}
          onAbort={() => abortRef.current?.abort()}
          compareReport={result?.report}
          doneFacts={doneFacts}
          onExportJson={result ? handleExportCompareJson : undefined}
        />

        <ColorDnaStrip
          variant="compare"
          phase={phase}
          title={strings.compare.dnaTitle}
          subtitle={strings.compare.dnaSubtitle}
          refLabel={displayLabelA}
          queryLabel={displayLabelB}
          referencePointsByCell={result?.pointsAByCell ?? {}}
          queryPointsByCell={result?.pointsBByCell ?? {}}
          liveSamples={phase === "running" ? samplesA : result?.samplesA}
          liveSamplesB={phase === "running" ? samplesB : result?.samplesB}
          expectedSlotsPerCell={expectedSlotsPerCell}
          cellDistancesByCell={result?.cellDistancesByCell}
          selectedCell={selectedCell}
          onSelectCell={handleSelectDnaCell}
          prompts={prompts}
          locale={locale}
          strings={strings}
        />

        {result && !running && (
          <div className="reveal">
            <DistanceReadoutTable
              metrics={result.report.metrics}
              tauMid={result.report.thresholdTauMid}
              permutationPValue={result.report.permutationPValue}
              locale={locale}
              strings={strings}
            />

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

                <span className="cube-hint">{strings.results.cubeDragHint}</span>
              </div>

              <div hidden={deepTab !== "space"}>
                <RgbCubeCanvas
                  referencePointsByCell={result.pointsAByCell}
                  queryPointsByCell={result.pointsBByCell}
                  refLabel={`A ${shortModelId(displayLabelA)}`}
                  queryLabel={`B ${shortModelId(displayLabelB)}`}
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
                  samples={[]}
                  taggedSamples={taggedCompareSamples}
                  prompts={prompts}
                  locale={locale}
                />
              </div>

              <div hidden={deepTab !== "log"}>
                <TechnicalDrawer
                  samples={[]}
                  taggedSamples={taggedCompareSamples}
                  prompts={prompts}
                  locale={locale}
                  strings={strings}
                  onExportJson={handleExportCompareJson}
                />
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
