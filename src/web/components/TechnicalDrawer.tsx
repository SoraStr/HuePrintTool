import React from "react";
import type {
  CellDistanceMetrics,
  Locale,
  ProbeSample,
  PromptsBatteryData,
} from "../../core/types.js";
import type { WebStrings } from "../i18n/webI18n.js";
import { formatCellLabel, rgb255ToHex, safeCssHex } from "../utils/color.js";

export interface TaggedSample {
  sample: ProbeSample;
  side?: "A" | "B";
}

interface TechnicalDrawerProps {
  metrics?: CellDistanceMetrics | null;
  permutationPValue?: number | null;
  samples: readonly ProbeSample[];
  taggedSamples?: readonly TaggedSample[];
  prompts: PromptsBatteryData | null;
  locale: Locale;
  strings: WebStrings;
  onExportJson: () => void;
}

export const TechnicalDrawer: React.FC<TechnicalDrawerProps> = ({
  samples,
  taggedSamples,
  prompts,
  locale,
  strings,
  onExportJson,
}) => {
  const rows: readonly TaggedSample[] =
    taggedSamples && taggedSamples.length > 0
      ? taggedSamples
      : samples.map((sample) => ({ sample }));
  const showSideCol = rows.some((r) => r.side != null);

  return (
    <div style={{ marginTop: "18px" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "12px",
          marginBottom: "10px",
          flexWrap: "wrap",
        }}
      >
        <span className="cube-hint">
          {locale === "zh-CN"
            ? `共 ${rows.length} 条探针记录`
            : `${rows.length} probe records`}
        </span>
        <button type="button" className="btn" onClick={onExportJson}>
          {strings.results.exportBtn}
        </button>
      </div>

      <div
        className="table-region"
        tabIndex={0}
        role="region"
        aria-label={strings.results.techSummary}
      >
        {rows.length === 0 ? (
          <p className="idle-note">{strings.results.noSamples}</p>
        ) : (
          <table className="probe-table">
            <thead>
              <tr>
                {showSideCol && <th>{strings.results.tableHeaders.side}</th>}
                <th>{strings.results.tableHeaders.probe}</th>
                <th>{strings.results.tableHeaders.format}</th>
                <th>{strings.results.tableHeaders.hex}</th>
                <th>{strings.results.tableHeaders.valid}</th>
                <th>{strings.results.tableHeaders.latency}</th>
                <th>{strings.results.tableHeaders.status}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ sample: s, side }, i) => {
                const ck = `${s.task_id}|${s.lang}`;
                const { cleanName, lang, rawLang } = formatCellLabel(ck, prompts, locale);
                const hex =
                  s.parsed?.status === "valid" && s.parsed.rgb
                    ? s.parsed.canonical_hex ?? rgb255ToHex(s.parsed.rgb)
                    : null;
                return (
                  <tr key={`${side ?? "s"}-${s.trial_key}-${i}`}>
                    {showSideCol && <td className="mono">{side ?? "—"}</td>}
                    <td>
                      {cleanName}
                      {rawLang !== "en" && (
                        <span style={{ color: "var(--ink-3)", fontSize: "11px", marginLeft: "6px" }}>
                          {lang}
                        </span>
                      )}
                    </td>
                    <td className="mono" style={{ color: "var(--ink-3)" }}>
                      {s.format}
                    </td>
                    <td>
                      {hex ? (
                        <span className="swatch-inline" data-hex={hex} data-tip={cleanName}>
                          <i style={{ backgroundColor: safeCssHex(hex) }} />
                          <span>{hex}</span>
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td
                      className="mono"
                      style={{ color: "var(--ink-2)" }}
                      title={s.raw_text || undefined}
                    >
                      {s.parsed?.visible_text ? s.parsed.visible_text.slice(0, 36) : "—"}
                    </td>
                    <td className="mono tabular" style={{ color: "var(--ink-2)" }}>
                      {s.latency_ms != null ? `${Math.round(s.latency_ms)} ms` : "—"}
                    </td>
                    <td className="mono" style={{ color: hex ? "var(--ink-2)" : "var(--bad)" }}>
                      {s.parsed?.status ?? "invalid"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
