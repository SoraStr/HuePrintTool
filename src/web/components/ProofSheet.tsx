import React, { useEffect, useMemo, useState } from "react";
import type {
  CompareReport,
  Locale,
  ProbeSample,
  VerificationReport,
} from "../../core/types.js";
import type { WebStrings } from "../i18n/webI18n.js";
import { renderMidifiedText, rgb255ToHex, safeCssHex } from "../utils/color.js";

export interface FactEntry {
  label: string;
  value: string;
}

interface ProofSheetProps {
  mode: "verify" | "compare";
  phase: "idle" | "running" | "done";
  locale: Locale;
  strings: WebStrings;
  libraryCount: number;
  // Running / live state
  samples: readonly ProbeSample[];
  totalExpected: number;
  runningHeadline?: string;
  runningSummary?: string;
  runningFacts?: readonly FactEntry[];
  onAbort?: () => void;
  // Done state (verify or compare)
  verifyReport?: VerificationReport | null;
  compareReport?: CompareReport | null;
  doneFacts?: readonly FactEntry[];
  // Actions
  canStage2?: boolean;
  stage2ExtraCalls?: number;
  onStage2?: () => void;
  onExportJson?: () => void;
  canSaveBaseline?: boolean;
  baselineSaved?: boolean;
  onSaveBaseline?: () => void;
}

function niceStep(maxVal: number): number {
  if (maxVal <= 0.12) return 0.02;
  if (maxVal <= 0.4) return 0.05;
  return 0.1;
}

function resolveSampleHex(sample: ProbeSample | undefined): string | null {
  if (!sample || sample.parsed?.status !== "valid" || !sample.parsed.rgb) return null;
  return sample.parsed.canonical_hex ?? rgb255ToHex(sample.parsed.rgb);
}

export const ProofSheet: React.FC<ProofSheetProps> = ({
  mode,
  phase,
  locale,
  strings,
  libraryCount,
  samples,
  totalExpected,
  runningHeadline,
  runningSummary,
  runningFacts,
  onAbort,
  verifyReport,
  compareReport,
  doneFacts,
  canStage2 = false,
  stage2ExtraCalls = 30,
  onStage2,
  onExportJson,
  canSaveBaseline = false,
  baselineSaved = false,
  onSaveBaseline,
}) => {
  const [animatedScore, setAnimatedScore] = useState<number>(0);
  const [pinReady, setPinReady] = useState(false);

  const targetScore = useMemo(() => {
    if (phase !== "done") return 0;
    if (mode === "verify" && verifyReport) return verifyReport.matchScore;
    if (mode === "compare" && compareReport) return compareReport.similarityScore;
    return 0;
  }, [phase, mode, verifyReport, compareReport]);

  useEffect(() => {
    if (phase !== "done") {
      setAnimatedScore(0);
      setPinReady(false);
      return;
    }
    const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
    if (reduced) {
      setAnimatedScore(targetScore);
      setPinReady(true);
      return;
    }
    setPinReady(false);
    const rafPin = requestAnimationFrame(() => {
      requestAnimationFrame(() => setPinReady(true));
    });

    const t0 = performance.now();
    const dur = 640;
    let rafScore = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - p, 3);
      setAnimatedScore(Math.round(targetScore * ease));
      if (p < 1) rafScore = requestAnimationFrame(tick);
    };
    rafScore = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafPin);
      cancelAnimationFrame(rafScore);
    };
  }, [phase, targetScore, verifyReport, compareReport]);

  // Verdict stamp metadata
  const stampMeta = useMemo((): { text: string; cls: string } => {
    if (phase === "idle") {
      return {
        text: locale === "zh-CN" ? "待采样  IDLE" : "IDLE",
        cls: "",
      };
    }
    if (phase === "running") {
      return {
        text: locale === "zh-CN" ? "采样中  SAMPLING" : "SAMPLING",
        cls: "live",
      };
    }
    if (mode === "verify" && verifyReport) {
      const map: Record<VerificationReport["verdict"], { text: string; cls: string }> =
        locale === "zh-CN"
          ? {
              match: { text: "MATCH  一致", cls: "ok stamped" },
              suspicious: { text: "SUSPICIOUS  可疑", cls: "warn stamped" },
              mismatch: { text: "MISMATCH  不符", cls: "bad stamped" },
              unknown: { text: "UNKNOWN  未收录", cls: "stamped" },
            }
          : {
              match: { text: "MATCH", cls: "ok stamped" },
              suspicious: { text: "SUSPICIOUS", cls: "warn stamped" },
              mismatch: { text: "MISMATCH", cls: "bad stamped" },
              unknown: { text: "UNKNOWN", cls: "stamped" },
            };
      return map[verifyReport.verdict];
    }
    if (mode === "compare" && compareReport) {
      const map: Record<CompareReport["verdict"], { text: string; cls: string }> =
        locale === "zh-CN"
          ? {
              same_model: { text: "SAME  同源一致", cls: "ok stamped" },
              drifted: { text: "DRIFTED  轻微漂移", cls: "warn stamped" },
              different_model: { text: "DIFFERENT  显著不同", cls: "bad stamped" },
              insufficient_data: { text: "INSUFFICIENT  数据不足", cls: "stamped" },
            }
          : {
              same_model: { text: "SAME MODEL", cls: "ok stamped" },
              drifted: { text: "DRIFTED", cls: "warn stamped" },
              different_model: { text: "DIFFERENT", cls: "bad stamped" },
              insufficient_data: { text: "INSUFFICIENT", cls: "stamped" },
            };
      return map[compareReport.verdict];
    }
    return { text: "IDLE", cls: "" };
  }, [phase, mode, locale, verifyReport, compareReport]);

  // Distance & cutoff for linear ruler
  const rulerData = useMemo(() => {
    if (phase !== "done") return null;
    if (mode === "verify" && verifyReport) {
      const cand = verifyReport.claimedModelResolved;
      if (!cand) return null;
      const metric = verifyReport.thresholdUsed.metric;
      const d =
        metric === "u_reg_clipped" && cand.metrics.u_reg_clipped != null
          ? cand.metrics.u_reg_clipped
          : cand.metrics.energy_reg;
      const tau = verifyReport.thresholdUsed.tauMid;
      const colorVar =
        verifyReport.verdict === "match"
          ? "ok"
          : verifyReport.verdict === "suspicious"
            ? "warn"
            : verifyReport.verdict === "mismatch"
              ? "bad"
              : "ink";
      return { d, tau, colorVar };
    }
    if (mode === "compare" && compareReport && compareReport.verdict !== "insufficient_data") {
      const metric = compareReport.thresholdMetric ?? "u_reg_clipped";
      const d =
        metric === "u_reg_clipped" && compareReport.metrics.u_reg_clipped != null
          ? compareReport.metrics.u_reg_clipped
          : compareReport.metrics.energy_reg;
      const tau = compareReport.thresholdTauMid;
      const colorVar =
        compareReport.verdict === "same_model"
          ? "ok"
          : compareReport.verdict === "drifted"
            ? "warn"
            : "bad";
      return { d, tau, colorVar };
    }
    return null;
  }, [phase, mode, verifyReport, compareReport]);

  const countLabel = libraryCount > 0 ? String(libraryCount) : "200";

  const headlineText =
    phase === "idle"
      ? mode === "verify"
        ? locale === "zh-CN"
          ? "填写左侧端点后开始验真，或回放一个留出集示例"
          : "Configure an endpoint on the left to verify, or replay a held-out scenario"
        : strings.compare.heroTitle
      : phase === "running"
        ? runningHeadline ?? strings.probing.running
        : mode === "verify"
          ? verifyReport?.headline ?? ""
          : compareReport?.headline ?? "";

  const summaryText =
    phase === "idle"
      ? mode === "verify"
        ? locale === "zh-CN"
          ? `影色舞向目标接口发送 30–60 次轻量色彩探针，将回答投影至 RGB100 空间，并与内置 ${countLabel} 个参考模型的色彩分布比对能量距离。`
          : `HuePrint sends 30–60 compact color probes, projects responses into RGB100 space, and measures energy distance against ${countLabel} reference models.`
        : strings.compare.heroDesc
      : phase === "running"
        ? runningSummary ?? ""
        : mode === "verify"
          ? verifyReport?.summary ?? ""
          : compareReport?.summary ?? "";

  const anomalies =
    phase === "done"
      ? mode === "verify"
        ? verifyReport?.anomalies ?? []
        : compareReport?.anomalies ?? []
      : [];

  const facts: readonly FactEntry[] = useMemo(() => {
    if (phase === "idle") {
      return locale === "zh-CN"
        ? [
            { label: "状态", value: "等待输入" },
            { label: "协议", value: "rgb100_v1" },
            { label: "参考库", value: `${countLabel} 模型` },
          ]
        : [
            { label: "Status", value: "Awaiting input" },
            { label: "Protocol", value: "rgb100_v1" },
            { label: "Library", value: `${countLabel} models` },
          ];
    }
    if (phase === "running") {
      return runningFacts ?? [];
    }
    return doneFacts ?? [];
  }, [phase, locale, countLabel, runningFacts, doneFacts]);

  const slotCount = Math.max(12, Math.min(120, totalExpected || 30));

  const renderLinearRuler = () => {
    if (!rulerData) return null;
    const { d, tau, colorVar } = rulerData;
    const step0 = Math.max(tau * 3, d * 1.18, 0.1);
    const step = niceStep(step0);
    const max = Math.ceil(step0 / step) * step;
    const pct = (v: number) => Math.max(0, Math.min(100, (v / max) * 100));
    const b1 = pct(tau);
    const b2 = pct(tau * 1.35);
    const pinLeft = pinReady ? pct(d) : 0;

    const tickValues: number[] = [];
    for (let v = 0; v <= max + 1e-9; v += step) {
      tickValues.push(Number(v.toFixed(4)));
    }

    return (
      <div
        className="ruler"
        role="img"
        aria-label={
          locale === "zh-CN"
            ? `能量距离 ${d.toFixed(4)}，判定阈值 τ ${tau.toFixed(4)}`
            : `Energy distance ${d.toFixed(4)}, threshold tau ${tau.toFixed(4)}`
        }
      >
        <div className="track">
          <span className="z ok" style={{ width: `${b1}%` }} />
          <span className="z warn" style={{ width: `${Math.max(0, b2 - b1)}%` }} />
          <span className="z bad" style={{ width: `${Math.max(0, 100 - b2)}%` }} />
        </div>

        {tickValues.map((tv) => (
          <React.Fragment key={tv}>
            <span className="tick" style={{ left: `${pct(tv)}%` }} />
            <span className="tl" style={{ left: `${pct(tv)}%` }}>
              {tv.toFixed(2)}
            </span>
          </React.Fragment>
        ))}

        <span className="tau" style={{ left: `${b1}%` }} />
        <span className="tau-l" style={{ left: `${b1}%` }}>
          τ {tau.toFixed(4)}
        </span>

        <span
          className="pin"
          style={
            {
              left: `${pinLeft}%`,
              "--c": `var(--${colorVar})`,
            } as React.CSSProperties
          }
        />
        <span
          className="pin-l"
          style={
            {
              left: `${pinLeft}%`,
              "--c": `var(--${colorVar})`,
            } as React.CSSProperties
          }
        >
          d {d.toFixed(4)}
        </span>
      </div>
    );
  };

  const renderTickStrip = () => {
    return (
      <div className="ticks" aria-hidden="true">
        {Array.from({ length: slotCount }).map((_, idx) => {
          const smp = samples[idx];
          if (!smp) {
            return <i key={idx} />;
          }
          const hex = resolveSampleHex(smp);
          if (!hex) {
            return <i key={idx} className="bad" title="INVALID" />;
          }
          return (
            <i
              key={idx}
              className="on"
              style={{ backgroundColor: safeCssHex(hex) }}
              data-hex={hex}
              data-tip={`#${idx + 1} ${smp.task_id}`}
            />
          );
        })}
      </div>
    );
  };

  return (
    <section className="proof" aria-live="polite">
      <svg className="reg tl" aria-hidden="true">
        <use href="#reg" />
      </svg>
      <svg className="reg tr" aria-hidden="true">
        <use href="#reg" />
      </svg>
      <svg className="reg bl" aria-hidden="true">
        <use href="#reg" />
      </svg>
      <svg className="reg br" aria-hidden="true">
        <use href="#reg" />
      </svg>

      <div>
        <div className={`stamp ${stampMeta.cls}`.trim()}>{stampMeta.text}</div>
        <h1 className="headline">{renderMidifiedText(headlineText)}</h1>
        {summaryText && <p className="summary">{renderMidifiedText(summaryText)}</p>}
        {anomalies.length > 0 && (
          <ul className="anomaly-list">
            {anomalies.map((a) => (
              <li key={a.code}>
                <strong>{a.title}</strong> {renderMidifiedText(a.detail)}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="readout">
        <span
          className="big"
          style={
            phase === "idle" || (mode === "verify" && verifyReport?.verdict === "unknown")
              ? { color: "var(--ink-3)" }
              : undefined
          }
        >
          {phase === "idle"
            ? "--"
            : phase === "running"
              ? String(samples.length)
              : mode === "verify" && verifyReport?.verdict === "unknown"
                ? "--"
                : String(animatedScore)}
        </span>
        <span className="unit">
          {phase === "running" ? `/${totalExpected}` : "/100"}
        </span>
        <div className="cap">
          {phase === "running"
            ? locale === "zh-CN"
              ? "已回收样本 SAMPLES"
              : "SAMPLES COLLECTED"
            : mode === "compare"
              ? locale === "zh-CN"
                ? "相似度 SIMILARITY"
                : "SIMILARITY SCORE"
              : locale === "zh-CN"
                ? "匹配度 MATCH SCORE"
                : "MATCH SCORE"}
        </div>
      </div>

      <div className="gauge">
        {phase === "done" && rulerData ? renderLinearRuler() : renderTickStrip()}
      </div>

      {facts.length > 0 && (
        <dl className="facts">
          {facts.map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="actions">
        {phase === "running" && onAbort && (
          <button type="button" className="btn danger" onClick={onAbort}>
            {mode === "compare" ? strings.compare.stopBtn : strings.check.stopBtn}
          </button>
        )}

        {phase === "done" && canStage2 && onStage2 && (
          <button type="button" className="btn primary" onClick={onStage2}>
            {locale === "zh-CN" ? "深度复核" : "Stage-2 Confirm"}{" "}
            <small>+{stage2ExtraCalls}</small>
          </button>
        )}

        {phase === "done" && onExportJson && (
          <button type="button" className="btn" onClick={onExportJson}>
            {strings.results.exportBtn}
          </button>
        )}

        {phase === "done" && mode === "verify" && onSaveBaseline && (
          <button
            type="button"
            className="btn"
            disabled={!canSaveBaseline || baselineSaved}
            title={
              !canSaveBaseline
                ? locale === "zh-CN"
                  ? "回放示例不可存为自定义基线"
                  : "Held-out demo replays cannot be saved as baselines"
                : undefined
            }
            onClick={onSaveBaseline}
          >
            {baselineSaved ? strings.results.savedBaselineDone : strings.results.saveBaselineBtn}
          </button>
        )}
      </div>
    </section>
  );
};
