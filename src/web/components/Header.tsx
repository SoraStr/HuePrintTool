import React, { useMemo } from "react";
import type { Locale } from "../../core/types.js";
import type { WebStrings } from "../i18n/webI18n.js";
import type { AppTab } from "../types.js";
import { hexHue, safeCssHex } from "../utils/color.js";

const BAR_CELLS = 16;

interface HeaderProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  locale: Locale;
  onToggleLocale: () => void;
  onQuickToggleTheme: () => void;
  onOpenSettings: () => void;
  stampColors?: readonly string[];
  strings: WebStrings;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  onTabChange,
  locale,
  onToggleLocale,
  onQuickToggleTheme,
  onOpenSettings,
  stampColors,
  strings,
}) => {
  const tabs: { id: AppTab; index: string; label: string }[] = [
    { id: "check", index: "01", label: strings.tabs.check },
    { id: "compare", index: "02", label: strings.tabs.compare },
    { id: "library", index: "03", label: strings.tabs.library },
  ];

  // Press color bar: 16-step Ansel Adams Zone-System achromatic wedge when idle,
  // or hue-sorted measured colors when active data is present.
  const barPalette = useMemo(() => {
    const clean = (stampColors ?? []).filter(Boolean);
    if (clean.length === 0) {
      return Array.from(
        { length: BAR_CELLS },
        (_, i) => `oklch(${(0.12 + (i / (BAR_CELLS - 1)) * 0.84).toFixed(3)} 0 0)`
      );
    }
    const sorted = [...new Set(clean.map((h) => h.toUpperCase()))].sort(
      (a, b) => hexHue(a) - hexHue(b)
    );
    return Array.from(
      { length: BAR_CELLS },
      (_, i) => sorted[Math.floor((i / BAR_CELLS) * sorted.length)]
    );
  }, [stampColors]);

  return (
    <>
      <div className="colorbar" aria-hidden="true">
        {barPalette.map((color, idx) => (
          <i key={idx} style={{ backgroundColor: safeCssHex(color) }} />
        ))}
      </div>

      <header className="top">
        <div className="brand" title={strings.brandSubtitle}>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="10" cy="10" r="2.2" fill="currentColor" />
            <path d="M10 0v20M0 10h20" stroke="currentColor" strokeWidth="1" />
          </svg>
          {locale === "zh-CN" ? (
            <>
              <b>影色舞</b>
              <span>HuePrint</span>
            </>
          ) : (
            <>
              <b>HuePrint</b>
              <span>Color Proof</span>
            </>
          )}
        </div>

        <nav className="nav" aria-label={locale === "zh-CN" ? "主导航" : "Primary navigation"}>
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onTabChange(t.id)}
              >
                <small>{t.index}</small>
                {t.label}
              </button>
            );
          })}
        </nav>

        <div className="top-r">
          <span className="proto">PROTOCOL rgb100_v1</span>

          <button
            type="button"
            className="ibtn"
            onClick={onToggleLocale}
            aria-label={locale === "zh-CN" ? "Switch to English" : "切换为简体中文"}
            title={locale === "zh-CN" ? "Switch to English" : "切换为简体中文"}
          >
            {locale === "zh-CN" ? "EN" : "中"}
          </button>

          <button
            type="button"
            className="ibtn"
            onClick={onQuickToggleTheme}
            aria-label={locale === "zh-CN" ? "切换暗房与样张纸主题" : "Toggle Darkroom / Proof Paper theme"}
            title={locale === "zh-CN" ? "切换暗房 / 样张纸" : "Toggle Darkroom / Proof Paper"}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
              <circle cx="8" cy="8" r="6" />
              <path d="M8 2a6 6 0 0 0 0 12z" fill="currentColor" />
            </svg>
          </button>

          <button
            type="button"
            className="ibtn"
            onClick={onOpenSettings}
            aria-label={strings.settingsTitle}
            title={strings.settingsTitle}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
              <path d="M2 4h7M12 4h2M2 12h2M7 12h7" />
              <circle cx="10.5" cy="4" r="1.6" />
              <circle cx="5.5" cy="12" r="1.6" />
            </svg>
          </button>
        </div>
      </header>
    </>
  );
};
