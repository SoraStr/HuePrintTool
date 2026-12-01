import React from "react";
import { getDictionary } from "../../core/i18n.js";
import type {
  CellDistanceMetrics,
  Locale,
  ProbeSample,
  PromptsBatteryData,
} from "../../core/types.js";
import type { WebStrings } from "../i18n/webI18n.js";
import { formatCellLabel, rgb255ToHex, safeCssHex } from "../utils/color.js";
import type { TaggedSample } from "./TechnicalDrawer.js";

interface SwatchBookProps {
  samples: readonly ProbeSample[];
  taggedSamples?: readonly TaggedSample[];
  prompts: PromptsBatteryData | null;
  locale: Locale;
}

export const SwatchBook: React.FC<SwatchBookProps> = ({
  samples,
  taggedSamples,
  prompts,
  locale,
}) => {
  const items: readonly TaggedSample[] =
    taggedSamples && taggedSamples.length > 0
      ? taggedSamples
      : samples.map((sample) => ({ sample }));

  if (items.length === 0) return null;

  return (
    <div className="book">
      {items.map(({ sample: s, side }, idx) => {
        const ck = `${s.task_id}|${s.lang}`;
        const { cleanName, formatTag, rawLang, lang } = formatCellLabel(ck, prompts, locale);
        const hex =
          s.parsed?.status === "valid" && s.parsed.rgb
            ? s.parsed.canonical_hex ?? rgb255ToHex(s.parsed.rgb)
            : null;
        const latSec = s.latency_ms != null ? `${(s.latency_ms / 1000).toFixed(1)} s` : "—";

        return (
          <figure key={`${side ?? "s"}-${s.trial_key}-${idx}`} className="chip">
            <div
              className="c"
              style={hex ? { backgroundColor: safeCssHex(hex) } : undefined}
              data-hex={hex ?? undefined}
              data-tip={hex ? `${side ? `${side} ` : ""}${cleanName} ${formatTag}` : undefined}
            />
            <figcaption className="l">
              <b>{hex ?? "INVALID"}</b>
              <span>
                {side ? `${side} ` : ""}
                {cleanName} {formatTag}
                {rawLang !== "en" ? ` ${lang}` : ""}
              </span>
              <small>{latSec}</small>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
};

interface DistanceReadoutTableProps {
  metrics: CellDistanceMetrics | null | undefined;
  tauMid?: number | null;
  permutationPValue: number | null;
  locale: Locale;
  strings: WebStrings;
}

export const DistanceReadoutTable: React.FC<DistanceReadoutTableProps> = ({
  metrics,
  tauMid,
  permutationPValue,
  locale,
  strings,
}) => {
  const dict = getDictionary(locale);
  if (!metrics) return null;

  const rows: Array<{ key: string; code: string; label: string; value: string; primary?: boolean }> = [
    {
      key: "u_reg_clipped",
      code:
        tauMid != null
          ? `u_reg_clipped  ${locale === "zh-CN" ? "阈值 τ" : "tau"} ${tauMid.toFixed(4)}`
          : "u_reg_clipped",
      label: dict.ui.metrics.u_reg_clipped,
      value: metrics.u_reg_clipped != null ? metrics.u_reg_clipped.toFixed(4) : "—",
      primary: true,
    },
    {
      key: "energy_reg",
      code: "energy_reg",
      label: dict.ui.metrics.energy_reg,
      value: metrics.energy_reg.toFixed(4),
    },
    {
      key: "hybrid_reg",
      code: "hybrid_reg",
      label: locale === "zh-CN" ? "正则化混合距离" : "Regularized Hybrid",
      value: (metrics.hybrid_reg ?? metrics.hybrid).toFixed(4),
    },
    {
      key: "robust_manifold",
      code: "robust_manifold",
      label: dict.ui.metrics.robust_manifold,
      value: metrics.robust_manifold.toFixed(4),
    },
    {
      key: "soft_voxel_jsd",
      code: "soft_voxel_jsd  6^3",
      label: locale === "zh-CN" ? "软体素分布散度 (6×6×6)" : "Soft Voxel JSD (6×6×6)",
      value: (metrics.soft_voxel_jsd ?? metrics.voxel_jsd).toFixed(4),
    },
    {
      key: "hex_jsd",
      code: "hex_jsd",
      label: dict.ui.metrics.hex_jsd,
      value: metrics.hex_jsd.toFixed(4),
    },
    {
      key: "w2_raw",
      code: "w2_raw",
      label: dict.ui.metrics.w2_raw,
      value: metrics.w2_raw.toFixed(2),
    },
    {
      key: "side_jsd",
      code: "side_jsd",
      label: dict.ui.metrics.side_jsd,
      value: metrics.side_jsd.toFixed(4),
    },
  ];

  return (
    <section className="sec">
      <div className="sec-h">
        <div>
          <h2>
            {locale === "zh-CN" ? "距离读数" : "Distance Readout"} <small>READOUT</small>
          </h2>
          <p>
            {locale === "zh-CN"
              ? "各项几何与分布距离读数（数值越小表示越接近）"
              : "Geometric and distributional distance metrics (smaller means closer)"}
          </p>
        </div>
      </div>

      <table className="ro">
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={r.primary ? "key" : undefined}>
              <th>
                {r.label}
                <code>{r.code}</code>
              </th>
              <td>{r.value}</td>
            </tr>
          ))}
          <tr>
            <th>
              {strings.results.permPValue}
              <code>permutation</code>
            </th>
            <td>{permutationPValue != null ? permutationPValue.toFixed(4) : "—"}</td>
          </tr>
        </tbody>
      </table>
    </section>
  );
};
