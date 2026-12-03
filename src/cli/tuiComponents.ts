import { formatProtocolLabel, redactUrlCredentials } from "../core/index.js";
import type {
  AnomalyItem,
  CompareReport,
  DemoScenario,
  Locale,
  ProbeSample,
  ReferenceModel,
  VerificationReport,
} from "../core/types.js";
import { maskApiKey, type SavedEndpoint } from "./endpoints.js";
import {
  composeTwoColumns,
  extractRgb100PointsFromCells,
  extractStampColorsFromSamples,
  modelToCellSummaries,
  padVisible,
  renderBrailleRgbProjections,
  renderColorDnaStrip,
  renderSwatchBlock,
  renderThresholdGauge,
  styleText,
  truncateAnsi,
  truncateVisible,
  verdictStyle,
  visibleWidth,
  wrapPlainText,
  type ColorMode,
  type TerminalPalette,
  type TerminalTheme,
} from "./visuals.js";

export interface TuiRenderContext {
  locale: Locale;
  colorMode: ColorMode;
  theme: TerminalTheme;
  pal: TerminalPalette;
}

export interface TabSpec {
  wide: string;
  medium?: string;
  compact?: string;
  narrow?: string;
}

export interface FormFieldRow {
  label: string;
  raw: string;
  display: string;
  kind?: "text" | "cycle" | "action";
}

export function computeWindowSlice<T>(
  items: readonly T[],
  focusIndex: number,
  budget: number
): { start: number; end: number } {
  const cap = Math.max(1, budget);
  if (items.length <= cap) return { start: 0, end: items.length };
  const half = Math.floor(cap / 2);
  const start = Math.max(0, Math.min(focusIndex - half, items.length - cap));
  return { start, end: start + cap };
}

export function tailFit(text: string, maxCols: number): string {
  const cap = Math.max(8, maxCols);
  if (text.length <= cap) return text;
  return "…" + text.slice(-(cap - 1));
}

const PROOF_DIGITS: Record<string, readonly [string, string, string]> = {
  "0": ["┌───┐", "│   │", "└───┘"],
  "1": [" ╶┐  ", "  │  ", " ╶┴╴ "],
  "2": ["╶───┐", "┌───┘", "└───╴"],
  "3": ["╶───┐", " ───┤", "╶───┘"],
  "4": ["╷   ╷", "└───┤", "    ╵"],
  "5": ["┌───╴", "└───┐", "╶───┘"],
  "6": ["┌───╴", "├───┐", "└───┘"],
  "7": ["╶───┐", "    │", "    ╵"],
  "8": ["┌───┐", "├───┤", "└───┘"],
  "9": ["┌───┐", "└───┤", "╶───┘"],
  "—": ["     ", "╶───╴", "     "],
};

function renderBigDigits(value: string): [string, string, string] {
  const rows: [string, string, string] = ["", "", ""];
  [...value].forEach((ch, idx) => {
    const g = PROOF_DIGITS[ch] ?? PROOF_DIGITS["—"];
    for (let r = 0; r < 3; r++) {
      rows[r] += (idx ? " " : "") + g[r];
    }
  });
  return rows;
}

export function renderSectionHeader(title: string, ctx: TuiRenderContext, accent = false): string {
  return styleText(`⊕ ${title}`, ctx.colorMode, { ...(accent ? ctx.pal.accent : ctx.pal.primary), bold: true });
}

export function renderBreadcrumb(
  segments: readonly string[],
  ctx: TuiRenderContext,
  maxWidth?: number
): string {
  if (segments.length === 0) return "";
  const lastIdx = segments.length - 1;
  const rendered = segments.map((seg, idx) =>
    styleText(seg, ctx.colorMode, idx === lastIdx ? { ...ctx.pal.primary, bold: true } : ctx.pal.muted)
  );
  const sep = styleText(" › ", ctx.colorMode, ctx.pal.muted);
  const line = `${styleText("▸ ", ctx.colorMode, { ...ctx.pal.accent, bold: true })}${rendered.join(sep)}`;
  return maxWidth !== undefined ? truncateAnsi(line, maxWidth) : line;
}

export function renderSelectableList<T>(options: {
  items: readonly T[];
  selectedIndex: number;
  budget: number;
  ctx: TuiRenderContext;
  renderRow: (item: T, index: number, selected: boolean) => string;
  emptyLines?: readonly string[];
}): string[] {
  const { items, selectedIndex, budget, ctx, renderRow, emptyLines } = options;
  if (items.length === 0) {
    return emptyLines ? [...emptyLines.slice(0, Math.max(1, budget))] : [];
  }
  const clampedIdx = Math.min(Math.max(0, selectedIndex), items.length - 1);
  const win = computeWindowSlice(items, clampedIdx, budget);
  const lines: string[] = [];
  for (let idx = win.start; idx < win.end; idx++) {
    const selected = idx === clampedIdx;
    const prefix = selected ? styleText("  ▌ ", ctx.colorMode, { ...ctx.pal.primary, bold: true }) : "    ";
    lines.push(`${prefix}${renderRow(items[idx], idx, selected)}`);
  }
  return lines;
}

export function renderTabBar(
  tabs: readonly TabSpec[],
  activeIndex: number,
  cols: number,
  ctx: TuiRenderContext
): string {
  const tier: 1 | 2 | 3 | 4 | 5 =
    cols >= 92 ? 1 : cols >= 74 ? 2 : cols >= 58 ? 3 : cols >= 46 ? 4 : 5;
  const rendered = tabs
    .map((spec, idx) => {
      const label =
        tier === 1
          ? spec.wide
          : tier === 2
            ? spec.medium ?? spec.wide
            : tier === 3
              ? spec.compact ?? spec.medium ?? spec.wide
              : spec.narrow ?? spec.compact ?? spec.medium ?? spec.wide;
      if (idx === activeIndex) {
        return styleText(`[${label}]`, ctx.colorMode, { ...ctx.pal.accent, bold: true });
      }
      const inactiveLabel = tier === 5 ? String(idx + 1) : tier >= 3 ? label : ` ${label} `;
      return styleText(inactiveLabel, ctx.colorMode, ctx.pal.muted);
    })
    .join(" ");
  return truncateAnsi(`  ${rendered}`, cols);
}

export function renderFormFields(options: {
  fields: readonly FormFieldRow[];
  focusIndex: number;
  editing: boolean;
  labelWidth: number;
  valCap: number;
  budget: number;
  ctx: TuiRenderContext;
}): string[] {
  const { fields, focusIndex, editing, labelWidth, valCap, budget, ctx } = options;
  const win = computeWindowSlice(fields, focusIndex, budget);
  const out: string[] = [];
  for (let idx = win.start; idx < win.end; idx++) {
    const row = fields[idx];
    const focused = focusIndex === idx;
    const isTextEdit = focused && editing && row.kind !== "cycle" && row.kind !== "action";
    const cursor = focused ? (isTextEdit ? "✎ " : "▶ ") : "  ";
    let valText: string;
    if (isTextEdit) {
      valText = `${tailFit(row.raw, Math.max(8, valCap - 1))}_`;
    } else if (row.kind === "cycle") {
      valText = `< ${truncateVisible(row.display, Math.max(6, valCap - 4))} >`;
    } else if (row.kind === "action") {
      valText = row.display;
    } else {
      valText = truncateVisible(row.display || "(empty)", valCap);
    }
    const line = row.label
      ? `  ${cursor}${padVisible(row.label, labelWidth)}: ${valText}`
      : `  ${cursor}${valText}`;
    out.push(
      styleText(
        line,
        ctx.colorMode,
        focused
          ? isTextEdit
            ? { ...ctx.pal.warning, bold: true }
            : { ...ctx.pal.accent, bold: true }
          : row.kind === "action"
            ? ctx.pal.selected
            : ctx.pal.secondary
      )
    );
  }
  return out;
}

export function renderMasterDetail(options: {
  cols: number;
  innerCols: number;
  splitMinCols: number;
  leftRatio: number;
  budget: number;
  detailOpen: boolean;
  allowWideDetail?: boolean;
  divider: string;
  renderMaster: (width: number, budget: number) => string[];
  renderDetail: (width: number, budget: number, isDrillDown: boolean) => string[];
}): string[] {
  const {
    cols,
    innerCols,
    splitMinCols,
    leftRatio,
    budget,
    detailOpen,
    allowWideDetail,
    divider,
    renderMaster,
    renderDetail,
  } = options;

  if (detailOpen && (allowWideDetail || cols < splitMinCols)) {
    return renderDetail(innerCols, budget, true);
  }
  if (cols >= splitMinCols) {
    const leftW = Math.floor((innerCols - 3) * leftRatio);
    const rightW = Math.max(24, innerCols - leftW - 3);
    return composeTwoColumns(
      renderMaster(leftW, budget),
      renderDetail(rightW, budget, false),
      leftW,
      rightW,
      divider,
      budget
    );
  }
  return renderMaster(innerCols, budget);
}

export function renderModelDetailPanel(options: {
  model: ReferenceModel;
  width: number;
  budget: number;
  ctx: TuiRenderContext;
  tabbed?: boolean;
  activeTab?: number;
  headerLine?: string;
}): string[] {
  const { model, width, budget, ctx, tabbed, activeTab = 0, headerLine } = options;
  const loc = ctx.locale;
  const lines: string[] = [];
  const cells = modelToCellSummaries(model, false);

  lines.push(headerLine ?? renderSectionHeader(`${model.displayName} (${model.id})`, ctx));

  if (tabbed) {
    const tabs: TabSpec[] =
      loc === "zh-CN"
        ? [
            { wide: "1:色带与信息", compact: "1:色带", narrow: "1:信息" },
            { wide: "2:RGB 投影", compact: "2:RGB", narrow: "2:RGB" },
          ]
        : [
            { wide: "1:Strip & Info", compact: "1:Strip", narrow: "1:Info" },
            { wide: "2:RGB Projection", compact: "2:RGB", narrow: "2:RGB" },
          ];
    lines.push(renderTabBar(tabs, activeTab, width, ctx));
    if (budget >= 13) lines.push("");

    const remBudget = Math.max(2, budget - lines.length);
    if (activeTab === 1) {
      const pts = extractRgb100PointsFromCells(cells, "ref");
      if (pts.length > 0) {
        lines.push(
          ...renderBrailleRgbProjections({
            refPoints: pts,
            refLabel: model.id,
            locale: loc,
            colorMode: ctx.colorMode,
            theme: ctx.theme,
            maxWidth: width,
            maxHeight: remBudget,
          }).split("\n")
        );
      } else {
        lines.push(
          styleText(loc === "zh-CN" ? "  (暂无 RGB100 点云数据)" : "  (No RGB100 point data)", ctx.colorMode, ctx.pal.muted)
        );
      }
      return lines.slice(0, budget);
    }

    lines.push(
      styleText(
        truncateVisible(
          `  ${loc === "zh-CN" ? "厂商" : "Vendor"}: ${model.vendor} · ${loc === "zh-CN" ? "家族" : "Family"}: ${model.family} · ${model.cellCount}c`,
          width
        ),
        ctx.colorMode,
        ctx.pal.muted
      )
    );
    if (model.aliases.length > 0 && remBudget >= 9) {
      lines.push(
        styleText(
          truncateVisible(`  ${loc === "zh-CN" ? "别名" : "Aliases"}: ${model.aliases.join(", ")}`, width),
          ctx.colorMode,
          ctx.pal.muted
        )
      );
    }
    if (remBudget >= 7 && model.signatureSwatches.length > 0) {
      const sw = model.signatureSwatches
        .slice(0, width >= 54 ? 6 : 4)
        .map((hx) => renderSwatchBlock(hx, ctx.colorMode, hx))
        .join(" ");
      lines.push(truncateAnsi(`  ${sw}`, width));
    }
    const stripRem = Math.max(2, budget - lines.length);
    if (stripRem >= 3) {
      if (stripRem >= 7) lines.push("");
      const dnaMaxH = Math.max(3, budget - lines.length);
      lines.push(
        ...renderColorDnaStrip({
          refCells: cells,
          refLabel: model.id,
          locale: loc,
          colorMode: ctx.colorMode,
          theme: ctx.theme,
          maxProbes: Math.max(2, Math.min(8, dnaMaxH - 1)),
          maxWidth: width,
          maxHeight: dnaMaxH,
        }).split("\n")
      );
    }
    return lines.slice(0, budget);
  }

  lines.push(
    styleText(
      truncateVisible(
        `${loc === "zh-CN" ? "厂商" : "Vendor"}: ${model.vendor} · ${loc === "zh-CN" ? "家族" : "Family"}: ${model.family} · ${model.cellCount}c`,
        width
      ),
      ctx.colorMode,
      ctx.pal.muted
    )
  );
  const dnaMaxH = budget >= 15 ? Math.max(4, Math.floor(budget * 0.45)) : Math.max(3, budget - 2);
  lines.push(
    ...renderColorDnaStrip({
      refCells: cells,
      refLabel: model.id,
      locale: loc,
      colorMode: ctx.colorMode,
      theme: ctx.theme,
      maxProbes: Math.max(2, dnaMaxH - 1),
      maxWidth: width,
      maxHeight: dnaMaxH,
    }).split("\n")
  );
  const brailleSpace = budget - lines.length;
  if (brailleSpace >= 8) {
    const pts = extractRgb100PointsFromCells(cells, "ref");
    if (pts.length > 0) {
      lines.push(
        ...renderBrailleRgbProjections({
          refPoints: pts,
          refLabel: model.id,
          locale: loc,
          colorMode: ctx.colorMode,
          theme: ctx.theme,
          maxWidth: width,
          maxHeight: brailleSpace,
        }).split("\n")
      );
    }
  }
  return lines.slice(0, budget);
}

export function renderEndpointDetailPanel(options: {
  endpoint: SavedEndpoint;
  isDefault: boolean;
  width: number;
  budget: number;
  ctx: TuiRenderContext;
  headerLine?: string;
}): string[] {
  const { endpoint, isDefault, width, budget, ctx, headerLine } = options;
  const loc = ctx.locale;
  const ind = headerLine ? "  " : "";
  const lines: string[] = [];

  lines.push(
    headerLine ??
      renderSectionHeader(
        `${endpoint.name}${isDefault ? (loc === "zh-CN" ? " [默认]" : " [default]") : ""}`,
        ctx
      )
  );
  const safeUrl = redactUrlCredentials(endpoint.url);
  lines.push(styleText(`${ind}URL     : ${truncateVisible(safeUrl, Math.max(10, width - 13))}`, ctx.colorMode, ctx.pal.secondary));
  lines.push(
    styleText(
      `${ind}Key     : ${endpoint.key ? maskApiKey(endpoint.key) : loc === "zh-CN" ? "(空密钥)" : "(empty)"}`,
      ctx.colorMode,
      ctx.pal.secondary
    )
  );
  lines.push(
    styleText(
      `${ind}${loc === "zh-CN" ? "协议    " : "Protocol"}: ${truncateVisible(formatProtocolLabel(endpoint.protocol, loc), Math.max(10, width - 13))}`,
      ctx.colorMode,
      ctx.pal.accent
    )
  );
  lines.push(
    styleText(
      `${ind}${loc === "zh-CN" ? "默认模型" : "Model   "}: ${endpoint.defaultModel || (loc === "zh-CN" ? "(未指定)" : "(none)")}`,
      ctx.colorMode,
      ctx.pal.muted
    )
  );
  lines.push(styleText(`${ind}CLI     : --endpoint ${endpoint.id}`, ctx.colorMode, ctx.pal.muted));
  if (budget >= 8) {
    lines.push("");
    const guide =
      loc === "zh-CN"
        ? headerLine
          ? "快捷操作: e/↵ 编辑 · s 默认 · d 删除 · 1 载入验证 · 2/3 对照"
          : "快捷操作: n 新建 · e/↵ 编辑 · s 设为默认 · d 删除 · 1 载入验证 · 2/3 载入对照 A/B"
        : headerLine
          ? "Actions: e/↵ edit · s default · d del · 1 -> Verify · 2/3 -> Cmp"
          : "Actions: n new · e/↵ edit · s set default · d delete · 1 -> Verify · 2/3 -> Compare A/B";
    for (const l of wrapPlainText(guide, Math.max(20, width - ind.length), 3)) {
      lines.push(styleText(`${ind}${l}`, ctx.colorMode, ctx.pal.muted));
    }
  }
  return lines.slice(0, budget);
}

export function renderDemoDetailPanel(options: {
  demo: DemoScenario;
  width: number;
  budget: number;
  ctx: TuiRenderContext;
  headerLine?: string;
  showStartButton?: boolean;
}): string[] {
  const { demo, width, budget, ctx, headerLine, showStartButton } = options;
  const loc = ctx.locale;
  const ind = headerLine ? "  " : "";
  const title = demo.title[loc] ?? demo.title["en-US"];
  const lines: string[] = [];

  lines.push(headerLine ?? styleText(title, ctx.colorMode, { ...ctx.pal.accent, bold: true }));
  lines.push(
    ...wrapPlainText(demo.description[loc] ?? demo.description["en-US"], Math.max(18, width - ind.length), 3).map((l) =>
      styleText(`${ind}${l}`, ctx.colorMode, ctx.pal.secondary)
    )
  );
  if (budget >= 8) lines.push("");
  lines.push(styleText(`${ind}Claimed : ${truncateVisible(demo.claimedModel, Math.max(10, width - 13))}`, ctx.colorMode, ctx.pal.muted));
  lines.push(styleText(`${ind}Actual  : ${truncateVisible(demo.actualModel, Math.max(10, width - 13))}`, ctx.colorMode, ctx.pal.muted));
  lines.push(
    styleText(
      `${ind}Cohort  : ${demo.sourceCohort} (${demo.stage1Samples.length} calls)`,
      ctx.colorMode,
      ctx.pal.muted
    )
  );

  const swColors = extractStampColorsFromSamples(demo.stage1Samples).slice(0, 6);
  if (swColors.length > 0 && budget - lines.length >= 3) {
    const sw = swColors.map((hx) => renderSwatchBlock(hx, ctx.colorMode)).join("");
    lines.push(`${ind}Swatches: ${sw}`);
  }
  if (showStartButton && budget - lines.length >= 1) {
    if (budget - lines.length >= 2) lines.push("");
    lines.push(
      styleText(
        loc === "zh-CN" ? `${ind}▶ [ Enter 开始实时流式回放 ]` : `${ind}▶ [ Enter: Start Streaming Replay ]`,
        ctx.colorMode,
        { ...ctx.pal.accent, bold: true }
      )
    );
  }
  return lines.slice(0, budget);
}

export function renderVerdictOverviewPanel(options: {
  verdict: VerificationReport["verdict"] | CompareReport["verdict"];
  headline: string;
  score: number;
  sameModelVariant?: boolean;
  alwaysShowIcon?: boolean;
  claimedModel?: string;
  stageLabel?: string;
  nextActionHint?: string;
  summary: string;
  anomalies: readonly AnomalyItem[];
  distance?: number;
  tauMid: number;
  metricName: string;
  width: number;
  budget: number;
  ctx: TuiRenderContext;
}): string[] {
  const {
    verdict,
    headline,
    score,
    sameModelVariant,
    alwaysShowIcon,
    claimedModel,
    stageLabel,
    nextActionHint,
    summary,
    anomalies,
    distance,
    tauMid,
    metricName,
    width,
    budget,
    ctx,
  } = options;
  const vs = verdictStyle(verdict, ctx.pal);
  const loc = ctx.locale;
  const wrapW = Math.max(20, width - 3);
  const tightMode = budget <= 9;
  const vIcon =
    verdict === "match" || verdict === "same_model"
      ? "✓"
      : verdict === "suspicious" || verdict === "drifted"
        ? "!"
        : verdict === "mismatch" || verdict === "different_model"
          ? "✕"
          : "?";

  const shortStatus = sameModelVariant
    ? loc === "zh-CN"
      ? "同模型（疑似变体）"
      : "Same Model (Suspected Variant)"
    : loc === "zh-CN"
      ? verdict === "match"
        ? "验证一致"
        : verdict === "same_model"
          ? "同一模型"
          : verdict === "suspicious"
            ? "差异临界"
            : verdict === "drifted"
              ? "行为漂移"
              : verdict === "mismatch"
                ? "模型不符"
                : verdict === "different_model"
                  ? "不同模型"
                  : "未知模型"
      : verdict === "match"
        ? "Verified Match"
        : verdict === "same_model"
          ? "Same Model"
          : verdict === "suspicious"
            ? "Borderline"
            : verdict === "drifted"
              ? "Drifted"
              : verdict === "mismatch"
                ? "Mismatch"
                : verdict === "different_model"
                  ? "Different Model"
                  : "Unknown";

  const lines: string[] = [];
  const headHasScore = headline.includes(`${score}/100`);
  const useProofStampBox = !tightMode && budget >= 17 && width >= 48;

  if (tightMode) {
    const headRaw = `${vIcon} ${headHasScore ? headline : `[${score}/100] ${headline}`}`;
    for (const hl of wrapPlainText(headRaw, wrapW, 2)) {
      lines.push(styleText(`  ${hl}`, ctx.colorMode, { ...vs, bold: true }));
    }
  } else if (useProofStampBox) {
    const stampInner = ` ${vIcon} ${shortStatus} `;
    const sw = visibleWidth(stampInner);
    const stampBox = [
      styleText(`┌${"─".repeat(sw)}┐`, ctx.colorMode, vs),
      `${styleText("│", ctx.colorMode, vs)}${styleText(stampInner, ctx.colorMode, { ...vs, bold: true })}${styleText("│", ctx.colorMode, vs)}`,
      styleText(`└${"─".repeat(sw)}┘`, ctx.colorMode, vs),
    ];
    const big = renderBigDigits(verdict === "unknown" ? "—" : String(score));
    const scoreCap = `${score}/100`;
    const dW = Math.max(visibleWidth(big[0]), visibleWidth(scoreCap), 8);
    const leftW = Math.max(sw + 2, wrapW - dW - 2);
    for (let r = 0; r < 3; r++) {
      lines.push(
        `  ${padVisible(stampBox[r], leftW)}  ${padVisible(styleText(big[r], ctx.colorMode, ctx.pal.primary), dW, "right")}`
      );
    }
    const headWrapped = wrapPlainText(headline, leftW, 2);
    lines.push(
      `  ${padVisible(styleText(headWrapped[0] ?? "", ctx.colorMode, { ...ctx.pal.primary, bold: true }), leftW)}  ${padVisible(styleText(scoreCap, ctx.colorMode, ctx.pal.muted), dW, "right")}`
    );
    if (headWrapped[1]) {
      lines.push(`  ${styleText(headWrapped[1], ctx.colorMode, { ...ctx.pal.primary, bold: true })}`);
    }

    if (claimedModel && !headline.includes(claimedModel) && budget >= 19) {
      lines.push(
        styleText(
          truncateVisible(`  ${loc === "zh-CN" ? "声称" : "Claimed"}: ${claimedModel}`, width),
          ctx.colorMode,
          ctx.pal.muted
        )
      );
    }
    if (nextActionHint) {
      const prefix = loc === "zh-CN" ? "建议: " : "Next: ";
      for (const hl of wrapPlainText(`${prefix}${nextActionHint}`, wrapW, 2)) {
        lines.push(styleText(`  ${hl}`, ctx.colorMode, { ...ctx.pal.warning, bold: true }));
      }
    }

    const gaugeReserve = distance != null ? 4 : 0;
    const anomReserve = anomalies.length > 0 ? Math.min(3, anomalies.length * 2) : 0;
    const availForSummary = Math.max(1, budget - lines.length - gaugeReserve - anomReserve - 1);
    for (const sl of wrapPlainText(summary, wrapW, Math.min(4, availForSummary))) {
      lines.push(`  ${styleText(sl, ctx.colorMode, ctx.pal.secondary)}`);
    }
  } else {
    const singleLine = headHasScore
      ? `${alwaysShowIcon || !/^[✓✕!?⇄]/.test(headline) ? `${vIcon} ` : ""}${headline}`
      : `${alwaysShowIcon || !/^[✓✕!?⇄]/.test(headline) ? `${vIcon} ` : ""}${headline}  [${score}/100]`;
    if (visibleWidth(singleLine) <= wrapW) {
      lines.push(styleText(`  ${singleLine}`, ctx.colorMode, { ...vs, bold: true }));
    } else {
      lines.push(styleText(`  ${vIcon} ${shortStatus}  [${score}/100]`, ctx.colorMode, { ...vs, bold: true }));
      for (const hl of wrapPlainText(headline, wrapW, 2)) {
        lines.push(styleText(`  ${hl}`, ctx.colorMode, { ...ctx.pal.primary, bold: true }));
      }
    }

    if (claimedModel && !headline.includes(claimedModel) && budget >= 13) {
      lines.push(
        styleText(
          truncateVisible(`  ${loc === "zh-CN" ? "声称" : "Claimed"}: ${claimedModel}`, width),
          ctx.colorMode,
          ctx.pal.muted
        )
      );
    }
    if (stageLabel && budget >= 15) {
      lines.push(
        styleText(
          truncateVisible(`  ${loc === "zh-CN" ? "阶段" : "Stage"}:   ${stageLabel}`, width),
          ctx.colorMode,
          ctx.pal.muted
        )
      );
    }
    if (nextActionHint && budget >= 11) {
      const prefix = loc === "zh-CN" ? "建议: " : "Next: ";
      const hintWrapped = wrapPlainText(`${prefix}${nextActionHint}`, wrapW, 2);
      hintWrapped.forEach((hl) => {
        lines.push(styleText(`  ${hl}`, ctx.colorMode, { ...ctx.pal.warning, bold: true }));
      });
    }

    const gaugeReserve = distance != null ? 3 : 0;
    const anomReserve = anomalies.length > 0 ? Math.min(3, anomalies.length * 2) : 0;
    const availForSummary = Math.max(2, budget - lines.length - gaugeReserve - anomReserve - 1);
    lines.push("");
    for (const sl of wrapPlainText(summary, wrapW, Math.min(5, availForSummary))) {
      lines.push(`  ${styleText(sl, ctx.colorMode, ctx.pal.secondary)}`);
    }
  }

  if (anomalies.length > 0 && budget - lines.length >= 4) {
    const minPostAnom = distance != null ? 3 : 0;
    const compactAnom = budget <= 16 || wrapW < 56;
    if (!tightMode && budget - lines.length >= minPostAnom + 3) lines.push("");
    const anomCap = tightMode ? 1 : 3;
    for (const a of anomalies.slice(0, anomCap)) {
      const remaining = budget - lines.length - minPostAnom;
      if (remaining <= 0) break;
      const aStyle = a.severity === "critical" ? ctx.pal.danger : a.severity === "warning" ? ctx.pal.warning : ctx.pal.accent;
      const pct = a.share != null ? ` (${(a.share * 100).toFixed(1)}%)` : "";
      if (tightMode) {
        lines.push(`  ${styleText(truncateVisible(`⚠ ${a.title}${pct}`, wrapW), ctx.colorMode, aStyle)}`);
      } else if (compactAnom) {
        for (const al of wrapPlainText(`⚠ ${a.title}${pct}`, wrapW, Math.min(2, remaining))) {
          lines.push(`  ${styleText(al, ctx.colorMode, aStyle)}`);
        }
      } else {
        for (const al of wrapPlainText(`• ${a.title}: ${a.detail}`, wrapW, Math.min(2, remaining))) {
          lines.push(`  ${styleText(al, ctx.colorMode, aStyle)}`);
        }
      }
    }
  }

  if (distance != null && budget - lines.length >= 2) {
    const gaugeAvail = budget - lines.length;
    if (!tightMode && gaugeAvail >= 5) lines.push("");
    lines.push(
      ...renderThresholdGauge({
        distance,
        tauMid,
        metricName,
        locale: ctx.locale,
        colorMode: ctx.colorMode,
        theme: ctx.theme,
        maxWidth: width,
        compact: tightMode || budget - lines.length <= 5,
        maxHeight: Math.min(3, Math.max(2, budget - lines.length)),
      }).split("\n")
    );
  }
  return lines.slice(0, budget);
}
