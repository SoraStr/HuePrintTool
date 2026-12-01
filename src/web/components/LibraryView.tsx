import React, { useMemo, useState } from "react";
import type { Locale } from "../../core/types.js";
import type { WebStrings } from "../i18n/webI18n.js";
import type { LibraryModelSummary } from "../types.js";

interface LibraryViewProps {
  models: readonly LibraryModelSummary[];
  locale: Locale;
  strings: WebStrings;
  onSelectModel: (id: string) => void;
  onVerifyModel?: (id: string) => void;
  onOpenEnroll: () => void;
}

type SortKey = "name" | "cells" | "points";

const PRIORITY_VENDORS = [
  "openai",
  "anthropic",
  "google",
  "meta",
  "deepseek",
  "qwen",
  "xai",
  "minimax",
  "zhipu",
  "moonshot",
  "mistral",
  "nvidia",
  "tencent",
  "xiaomi",
  "bytedance",
] as const;

function canonicalVendorKey(m: LibraryModelSummary): string {
  const v = m.vendor.toLowerCase();
  if (
    v === "alibaba" ||
    v === "qwen" ||
    m.family.toLowerCase().includes("qwen") ||
    m.id.toLowerCase().includes("qwen")
  ) {
    return "qwen";
  }
  return v;
}

function vendorDisplayLabel(key: string, locale: Locale): string {
  switch (key) {
    case "openai":
      return "OpenAI";
    case "anthropic":
      return "Anthropic";
    case "google":
      return "Google";
    case "meta":
      return "Meta";
    case "deepseek":
      return "DeepSeek";
    case "qwen":
      return "Qwen";
    case "xai":
      return "xAI";
    case "minimax":
      return "MiniMax";
    case "zhipu":
      return locale === "zh-CN" ? "GLM / 智谱" : "GLM / Zhipu";
    case "moonshot":
      return locale === "zh-CN" ? "Kimi / 月之暗面" : "Kimi / Moonshot";
    case "mistral":
      return "Mistral";
    case "nvidia":
      return "NVIDIA";
    case "tencent":
      return locale === "zh-CN" ? "Tencent 混元" : "Tencent";
    case "xiaomi":
      return "Xiaomi";
    case "bytedance":
      return "ByteDance";
    case "thinkingmachines":
      return "Thinking Machines";
    case "upstage":
      return "Upstage";
    case "inclusionai":
      return "InclusionAI";
    case "nex-agi":
      return "Nex-AGI";
    default:
      return key
        .split("-")
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
        .join(" ");
  }
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  models,
  locale,
  strings,
  onSelectModel,
  onOpenEnroll,
}) => {
  const [search, setSearch] = useState("");
  const [vendor, setVendor] = useState<string>("all");
  const [stealthOnly, setStealthOnly] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>("name");

  const { vendorPills, prominentSet, stealthCount } = useMemo(() => {
    const counts = new Map<string, number>();
    let customCount = 0;
    let canaryCount = 0;

    for (const m of models) {
      if (m.isCustom) customCount += 1;
      if (m.hasImplicitCanary) canaryCount += 1;
      const vk = canonicalVendorKey(m);
      counts.set(vk, (counts.get(vk) ?? 0) + 1);
    }

    const prominent: string[] = [];
    const seen = new Set<string>();

    for (const vk of PRIORITY_VENDORS) {
      if ((counts.get(vk) ?? 0) > 0) {
        prominent.push(vk);
        seen.add(vk);
      }
    }

    const extraVendors = Array.from(counts.entries())
      .filter(([vk, cnt]) => !seen.has(vk) && cnt >= 4)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([vk]) => vk);

    for (const vk of extraVendors) {
      prominent.push(vk);
      seen.add(vk);
    }

    let otherCount = 0;
    for (const [vk, cnt] of counts.entries()) {
      if (!seen.has(vk)) otherCount += cnt;
    }

    const pills: { id: string; label: string }[] = [
      { id: "all", label: `${strings.library.allVendors} (${models.length})` },
      ...prominent.map((vk) => ({
        id: vk,
        label: `${vendorDisplayLabel(vk, locale)} (${counts.get(vk) ?? 0})`,
      })),
    ];

    if (otherCount > 0) {
      pills.push({
        id: "other",
        label: `${strings.library.otherVendors} (${otherCount})`,
      });
    }

    pills.push({
      id: "custom",
      label:
        customCount > 0
          ? `${strings.library.myBaselines} (${customCount})`
          : strings.library.myBaselines,
    });

    return { vendorPills: pills, prominentSet: seen, stealthCount: canaryCount };
  }, [models, locale, strings.library]);

  const groupedVendors = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = models.filter((m) => {
      if (stealthOnly && !m.hasImplicitCanary) return false;
      if (vendor === "custom") {
        if (!m.isCustom) return false;
      } else if (vendor === "other") {
        if (prominentSet.has(canonicalVendorKey(m))) return false;
      } else if (vendor !== "all") {
        if (canonicalVendorKey(m) !== vendor) return false;
      }

      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        m.displayName.toLowerCase().includes(q) ||
        m.family.toLowerCase().includes(q) ||
        m.vendor.toLowerCase().includes(q) ||
        m.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });

    const sortList = (list: LibraryModelSummary[]) => {
      if (sortBy === "cells") {
        return [...list].sort((a, b) => b.cellCount - a.cellCount || a.id.localeCompare(b.id));
      }
      if (sortBy === "points") {
        return [...list].sort(
          (a, b) => (b.totalPoints ?? 0) - (a.totalPoints ?? 0) || a.id.localeCompare(b.id)
        );
      }
      return [...list].sort((a, b) => a.id.localeCompare(b.id));
    };

    const groups = new Map<string, LibraryModelSummary[]>();
    for (const m of filtered) {
      const vk = canonicalVendorKey(m);
      const arr = groups.get(vk) ?? [];
      arr.push(m);
      groups.set(vk, arr);
    }

    return [...groups.entries()]
      .sort((a, b) => {
        const ia = PRIORITY_VENDORS.indexOf(a[0] as (typeof PRIORITY_VENDORS)[number]);
        const ib = PRIORITY_VENDORS.indexOf(b[0] as (typeof PRIORITY_VENDORS)[number]);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return b[1].length - a[1].length || a[0].localeCompare(b[0]);
      })
      .map(([vk, list]) => ({
        vendorKey: vk,
        vendorTitle: vendorDisplayLabel(vk, locale),
        items: sortList(list),
      }));
  }, [models, search, vendor, stealthOnly, sortBy, prominentSet, locale]);

  const countLabel = models.length > 0 ? String(models.length) : "200";

  return (
    <div className="canvas-wide">
      <div className="lib-top">
        <div>
          <h1>
            {locale === "zh-CN" ? "指纹库" : "Fingerprint Library"}
            <small>{countLabel} MODELS</small>
          </h1>
          <p>
            {locale === "zh-CN"
              ? "每行左侧 6 色为该模型的代表签名色（核心探针众数色），◇ 表示包含隐式 CSS/JSON 基线。点击任意一行查看三维点云与探针明细。"
              : "Left 6 swatches show each model's modal signature colors; ◇ indicates Stealth CSS/JSON baseline coverage. Click any row to inspect."}
          </p>
        </div>

        <div className="lib-controls">
          <input
            type="search"
            className="in"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={strings.library.searchPlaceholder}
            aria-label={strings.library.searchPlaceholder}
          />

          <button
            type="button"
            className="btn"
            style={{ height: "36px" }}
            aria-pressed={stealthOnly}
            onClick={() => setStealthOnly((v) => !v)}
          >
            <span>◇ {strings.library.stealthOnly}</span>
            <small>{stealthCount}</small>
          </button>

          <select
            className="in"
            style={{ width: "auto" }}
            value={sortBy}
            aria-label={strings.library.sortLabel}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
          >
            <option value="name">
              {strings.library.sortLabel}: {strings.library.sortName}
            </option>
            <option value="cells">
              {strings.library.sortLabel}: {strings.library.sortCells}
            </option>
            <option value="points">
              {strings.library.sortLabel}: {strings.library.sortPoints}
            </option>
          </select>

          <button
            type="button"
            className="btn primary"
            style={{ height: "36px" }}
            onClick={onOpenEnroll}
          >
            {strings.library.enrollBtn}
          </button>
        </div>
      </div>

      <div className="lib-pills" role="group" aria-label="Vendor filter">
        {vendorPills.map((p) => (
          <button
            key={p.id}
            type="button"
            className="pill-filter"
            aria-pressed={vendor === p.id}
            onClick={() => setVendor(p.id)}
          >
            {p.label}
          </button>
        ))}
      </div>

      {groupedVendors.length === 0 ? (
        <p className="idle-note">{strings.library.emptyState}</p>
      ) : (
        groupedVendors.map((grp) => (
          <section key={grp.vendorKey} className="vg">
            <h3 className="vg-h">
              <span>{grp.vendorTitle}</span>
              <span>{grp.items.length}</span>
            </h3>

            <div className="vg-list">
              {grp.items.map((m) => {
                const [vp, ...rest] = m.id.split("/");
                const hasPrefix = rest.length > 0;
                const shortName = hasPrefix ? rest.join("/") : vp;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className="lm"
                    onClick={() => onSelectModel(m.id)}
                  >
                    <span className="sig" aria-hidden="true">
                      {Array.from({ length: 6 }).map((_, idx) => {
                        const rawHx = m.signatureSwatches[idx];
                        const hx = rawHx && /^#[0-9A-Fa-f]{6}$/.test(rawHx) ? rawHx : undefined;
                        return (
                          <i
                            key={`${m.id}-sw-${idx}`}
                            style={{ backgroundColor: hx ?? "var(--hatch)" }}
                            data-hex={hx}
                            data-tip={m.id}
                          />
                        );
                      })}
                    </span>

                    <span className="id">
                      {hasPrefix && <span className="vp">{vp}/</span>}
                      {shortName}
                    </span>

                    <span className="n">
                      {m.cellCount}c
                      {m.totalPoints ? `  ${m.totalPoints}p` : ""}
                      {m.hasImplicitCanary && (
                        <span
                          className="imp"
                          title={strings.library.canaryBadge}
                        >
                          ◇
                        </span>
                      )}
                      {m.isCustom && (
                        <span
                          className="imp"
                          title={strings.library.customBadge}
                        >
                          ◆
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))
      )}
    </div>
  );
};
