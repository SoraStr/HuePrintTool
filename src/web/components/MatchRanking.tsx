import React, { useEffect, useState } from "react";
import {
  getLowNeighborNotice,
  getQuantTwinNotice,
  isQuantTwinModel,
} from "../../core/i18n.js";
import type { AttributionGateResult, CandidateMatch, Locale, VerdictLevel } from "../../core/types.js";
import type { WebStrings } from "../i18n/webI18n.js";

interface MatchRankingProps {
  candidates: readonly CandidateMatch[];
  verdict?: VerdictLevel;
  claimedModelId?: string | null;
  attributionTentative?: boolean;
  attributionGate?: AttributionGateResult;
  libraryCount?: number;
  onInspectModel?: (modelId: string) => void;
  locale?: Locale;
  strings: WebStrings;
}

export const MatchRanking: React.FC<MatchRankingProps> = ({
  candidates,
  verdict,
  claimedModelId,
  attributionTentative = false,
  attributionGate,
  libraryCount,
  onInspectModel,
  locale = "zh-CN",
  strings,
}) => {
  const [barsReady, setBarsReady] = useState(false);

  useEffect(() => {
    setBarsReady(false);
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => setBarsReady(true));
    });
    return () => cancelAnimationFrame(id);
  }, [candidates]);

  if (candidates.length === 0) return null;
  const countLabel = libraryCount && libraryCount > 0 ? String(libraryCount) : "200";
  const lowNeighborNotice = getLowNeighborNotice(candidates, locale, {
    verdict,
    topN: 10,
    attributionGate,
  });
  // Top-10 contains GPT-6.1 Sol / GPT-6 Astra → caveat that the two may be indistinguishable
  const quantTwinNotice = getQuantTwinNotice(candidates, locale, 10);

  return (
    <section className="sec">
      <div className="sec-h">
        <div>
          <h2>
            {strings.results.rankingTitle} <small>NEAREST</small>
          </h2>
          <p>{strings.results.rankingSubtitle(countLabel)}</p>
        </div>
      </div>

      <div>
        {candidates.slice(0, 5).map((c, idx) => {
          const isClaimed = claimedModelId ? c.modelId === claimedModelId : false;
          const isTop1 = idx === 0;
          const [vendorPart, ...rest] = c.modelId.split("/");
          const shortPart = rest.length > 0 ? rest.join("/") : vendorPart;
          const hasPrefix = rest.length > 0;

          const tags: string[] = [];
          if (isClaimed) {
            tags.push(strings.results.tagClaimed);
          } else if (c.sameModelVariantAsClaimed) {
            tags.push(strings.results.tagSameModelVariant);
          } else if (c.sameFamilyAsClaimed) {
            tags.push(strings.results.tagSameFamily);
          }
          if (isTop1 && attributionTentative) {
            tags.push(strings.results.tagTentative);
          }
          const isQuantTwin = Boolean(quantTwinNotice) && isQuantTwinModel(c.modelId);

          const content = (
            <>
              <span className="no">{String(idx + 1).padStart(2, "0")}</span>

              <div style={{ minWidth: 0 }}>
                <div className="id">
                  {hasPrefix && <span>{vendorPart}/</span>}
                  {shortPart}
                </div>
                <div className="meta">
                  <span>{c.vendor}</span>
                  {tags.map((t) => (
                    <span key={t} className="tag">
                      {t}
                    </span>
                  ))}
                  {isQuantTwin && (
                    <span className="tag twin">{strings.results.tagQuantTwin}</span>
                  )}
                </div>
              </div>

              <span className="sig" aria-hidden="true">
                {c.signatureSwatches.slice(0, 6).map((hx, si) => {
                  const safeHx = /^#[0-9A-Fa-f]{6}$/.test(hx) ? hx : "#808080";
                  return (
                    <i
                      key={`${c.modelId}-sw-${si}`}
                      style={{ backgroundColor: safeHx }}
                      data-hex={safeHx}
                      data-tip={c.modelId}
                    />
                  );
                })}
              </span>

              <span className="sc">
                {c.matchScore}
                <small>/100</small>
              </span>
            </>
          );

          const barStyle = {
            "--w": barsReady ? c.matchScore / 100 : 0,
          } as React.CSSProperties;

          if (onInspectModel) {
            return (
              <button
                key={c.modelId}
                type="button"
                className={`rk ${isTop1 ? "top" : ""}`.trim()}
                style={barStyle}
                title={strings.results.rankingClickHint}
                onClick={() => onInspectModel(c.modelId)}
              >
                {content}
              </button>
            );
          }

          return (
            <div
              key={c.modelId}
              className={`rk ${isTop1 ? "top" : ""}`.trim()}
              style={barStyle}
            >
              {content}
            </div>
          );
        })}
      </div>

      {lowNeighborNotice && (
        <p className="rk-note" role="note">
          <span className="rk-note-mark" aria-hidden="true">
            ∅
          </span>
          <span>{lowNeighborNotice}</span>
        </p>
      )}

      {quantTwinNotice && (
        <p className="rk-note" role="note">
          <span className="rk-note-mark" aria-hidden="true">
            ≈
          </span>
          <span>
            {quantTwinNotice.map((seg, i) =>
              seg.strong ? <b key={i}>{seg.text}</b> : <React.Fragment key={i}>{seg.text}</React.Fragment>
            )}
          </span>
        </p>
      )}
    </section>
  );
};
