import readline from "node:readline";
import {
  SELECTABLE_PROTOCOLS,
  autoBindClaimedModel,
  collectProbes,
  compareEndpoints,
  formatBindingLabel,
  formatProtocolLabel,
  getPresetScheduleSpec,
  groupSamplesByCell,
  isTopNeighborsBelowCutoff,
  loadDemoScenarios,
  loadThresholds,
  redactSecrets,
  redactUrlCredentials,
  resolveModelBinding,
  resolveReferenceModel,
  resolveStage2Preset,
  verifyEndpoint,
  type ModelBinding,
} from "../core/index.js";
import type {
  ApiProtocol,
  CompareReport,
  DemoScenario,
  Locale,
  ProbePreset,
  ProbeSample,
  ReferenceLibraryData,
  ReferenceModel,
  VerificationReport,
} from "../core/types.js";
import {
  deleteSavedEndpoint,
  formatDisplayStorePath,
  getAboutInfo,
  getEndpointStorePath,
  getOfflineNoticeText,
  loadEndpointStore,
  maskApiKey,
  setDefaultEndpoint,
  upsertSavedEndpoint,
  type SavedEndpoint,
} from "./endpoints.js";
import {
  getHueprintHome,
  loadMergedLibrary,
  resolveEndpointFromEnv,
  runCompare,
  runDemo,
  saveReportJson,
} from "./runner.js";
import {
  HUEPRINT_PAPER_DOI,
  composeCompareStampColors,
  detectColorMode,
  detectTerminalThemeSync,
  extractRgb100PointsFromCells,
  extractStampColorsFromModel,
  extractStampColorsFromSamples,
  formatModelBindingLine,
  formatThemeTag,
  getPalette,
  modelToCellSummaries,
  packPriorityLine,
  padVisible,
  probeTerminalThemeOsc11,
  renderBanner,
  renderBraille3dCube,
  renderBrailleRgbProjections,
  renderColorDnaStrip,
  renderCompareReport,
  renderLeaderboard,
  renderLiveSwatchStream,
  renderPressColorBar,
  renderScientificMetricsBlock,
  renderSwatchBlock,
  renderSwatchBookGrid,
  styleText,
  truncateAnsi,
  truncateVisible,
  visibleWidth,
  wrapPlainText,
  type ColorMode,
  type LiveProgressInfo,
  type PrioritySegment,
  type TerminalTheme,
} from "./visuals.js";
import {
  computeWindowSlice,
  renderBreadcrumb,
  renderDemoDetailPanel,
  renderEndpointDetailPanel,
  renderFormFields,
  renderMasterDetail,
  renderModelDetailPanel,
  renderSectionHeader,
  renderSelectableList,
  renderTabBar,
  renderVerdictOverviewPanel,
  type FormFieldRow,
  type TabSpec,
  type TuiRenderContext,
} from "./tuiComponents.js";

export type Screen =
  | "home"
  | "check_wizard"
  | "compare_wizard"
  | "demo_picker"
  | "probing"
  | "result"
  | "compare_result"
  | "library"
  | "endpoints"
  | "about"
  | "web";

export interface CheckFormState {
  url: string;
  key: string;
  model: string;
  claimed?: string;
  claimedManual?: boolean;
  protocol: ApiProtocol;
  mode: ProbePreset;
  focusIndex: number; // 0:url, 1:key, 2:model, 3:claimed, 4:protocol, 5:mode, 6:submit
  editing: boolean;
}

export interface CompareFormState {
  aUrl: string;
  aKey: string;
  aModel: string;
  aProtocol: ApiProtocol;
  bUrl: string;
  bKey: string;
  bModel: string;
  bProtocol: ApiProtocol;
  mode: ProbePreset;
  focusIndex: number; // 0:aUrl, 1:aKey, 2:aModel, 3:aProtocol, 4:bUrl, 5:bKey, 6:bModel, 7:bProtocol, 8:mode, 9:submit
  editing: boolean;
}

export interface EndpointEditorState {
  open: boolean;
  editingId: string | null;
  name: string;
  url: string;
  key: string;
  protocol: ApiProtocol;
  defaultModel: string;
  focusIndex: number; // 0:name, 1:url, 2:key, 3:protocol, 4:defaultModel, 5:save
  editing: boolean;
  returnScreen?: "check_wizard" | "compare_wizard" | null;
  compareSide?: "A" | "B";
}

export interface TuiState {
  screen: Screen;
  locale: Locale;
  colorMode: ColorMode;
  theme: TerminalTheme;
  homeIndex: number;
  demoIndex: number;
  demos: DemoScenario[];
  library: ReferenceLibraryData | null;
  libSearch: string;
  libEditingSearch: boolean;
  libIndex: number;
  libDetailOpen?: boolean;
  libDetailTab?: number;
  checkForm: CheckFormState;
  checkPreviewOpen?: boolean;
  checkPreviewTab?: number;
  compareForm: CompareFormState;
  compareSubView?: "menu" | "sideA" | "sideB";
  compareMenuIndex?: number;
  compareSubFocus?: number;
  savedEndpoints: SavedEndpoint[];
  defaultEndpointId: string | null;
  endpointStorePath: string;
  endpointIndex: number;
  endpointDetailOpen?: boolean;
  endpointDeleteConfirmId: string | null;
  endpointEditor: EndpointEditorState;
  demoDetailOpen?: boolean;
  probingTitle: string;
  probingSamples: ProbeSample[];
  probingProgress: LiveProgressInfo;
  activeResult: {
    report: VerificationReport;
    samples: ProbeSample[];
    demoScenario?: DemoScenario;
    stage: 1 | 2;
    targetConfig?: {
      url: string;
      key: string;
      model: string;
      claimed?: string;
      claimedManual?: boolean;
      protocol: ApiProtocol;
    };
  } | null;
  activeCompareResult: {
    report: CompareReport;
    samplesA: ProbeSample[];
    samplesB: ProbeSample[];
    labelA: string;
    labelB: string;
  } | null;
  resultTab: number; // 0..5
  compareTab: number; // 0..4
  cube3d?: { active: boolean; yaw: number; pitch: number; auto: boolean };
  statusMessage: string;
  errorMessage: string;
  webInfo: { url: string; close: () => Promise<void> } | null;
}

const MODES: ProbePreset[] = ["quick", "standard", "deep", "stealth"];
const PROTOCOLS: ApiProtocol[] = [...SELECTABLE_PROTOCOLS];
const THEMES: TerminalTheme[] = ["auto", "light", "dark"];

function computeCheckBinding(
  models: readonly ReferenceModel[],
  model: string,
  claimed?: string,
  claimedManual?: boolean
): ModelBinding {
  if (claimedManual) {
    const trimmed = (claimed ?? "").trim();
    if (!trimmed) {
      return { requestModelId: model.trim(), claimedModelId: null, source: "manual" };
    }
    return resolveModelBinding({
      models,
      requestModelId: model,
      claimedOverride: trimmed,
    });
  }
  return autoBindClaimedModel(models, model);
}

/**
 * Strip secret API credentials before exporting an active TUI verification result to disk.
 */
export function sanitizeActiveResultForExport(
  activeResult: NonNullable<TuiState["activeResult"]>
): Record<string, unknown> {
  const { targetConfig, ...rest } = activeResult;
  return {
    ...rest,
    ...(targetConfig
      ? {
          targetConfig: {
            url: redactUrlCredentials(targetConfig.url),
            model: targetConfig.model,
            ...(targetConfig.claimed !== undefined ? { claimed: targetConfig.claimed } : {}),
            ...(targetConfig.claimedManual !== undefined
              ? { claimedManual: targetConfig.claimedManual }
              : {}),
            protocol: targetConfig.protocol,
          },
        }
      : {}),
  };
}

export function sanitizeCompareResultForExport(
  compareResult: NonNullable<TuiState["activeCompareResult"]>
): Record<string, unknown> {
  return {
    ...compareResult,
    labelA: redactSecrets(compareResult.labelA),
    labelB: redactSecrets(compareResult.labelB),
  };
}

const maskSecret = maskApiKey;

function cycleListOption<T>(items: readonly T[], current: T, delta: number): T {
  if (items.length === 0) return current;
  const curIdx = Math.max(0, items.indexOf(current));
  return items[(curIdx + items.length + delta) % items.length];
}

function cycleSavedEndpoint(
  state: TuiState,
  curUrl: string,
  curKey: string,
  curProto: ApiProtocol
): { ep: SavedEndpoint; index: number } | null {
  if (state.savedEndpoints.length === 0) return null;
  const curIdx = state.savedEndpoints.findIndex(
    (ep) => ep.url === curUrl && ep.key === curKey && ep.protocol === curProto
  );
  const defIdx = state.defaultEndpointId
    ? state.savedEndpoints.findIndex((ep) => ep.id === state.defaultEndpointId)
    : -1;
  const nextIdx = curIdx >= 0 ? (curIdx + 1) % state.savedEndpoints.length : defIdx >= 0 ? defIdx : 0;
  return { ep: state.savedEndpoints[nextIdx], index: nextIdx };
}

function applyTextEditKey(current: string, str: string, key?: readline.Key): string | null {
  if (key?.ctrl && key.name === "u") {
    return "";
  }
  if (key?.ctrl && key.name === "w") {
    return current.replace(/[^\s/.-]+[\s/.-]*$/, "");
  }
  if (key?.name === "backspace") {
    return current.slice(0, -1);
  }
  if (str && !key?.ctrl && !key?.meta) {
    const clean = str.replace(/[\r\n]+/g, "");
    if (clean && !/[\x00-\x1f\x7f]/.test(clean)) {
      return current + clean;
    }
  }
  return null;
}

function computeMedianLatencyMs(samples: readonly ProbeSample[]): number | null {
  const lats = samples
    .map((s) => s.latency_ms)
    .filter((v): v is number => v != null && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (lats.length === 0) return null;
  const mid = Math.floor(lats.length / 2);
  return lats.length % 2 === 1 ? lats[mid] : (lats[mid - 1] + lats[mid]) / 2;
}

function getEnvDefaults(): { url: string; key: string } {
  return {
    url: process.env.HUEPRINT_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
    key:
      process.env.HUEPRINT_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.OPENROUTER_API_KEY ||
      process.env.CF_API_TOKEN ||
      process.env.CLOUDFLARE_API_TOKEN ||
      "",
  };
}

function modeLabel(m: ProbePreset, locale: Locale, short = false): string {
  if (locale === "zh-CN") {
    if (m === "quick") return short ? "极速30次" : "极速 30次 (英文核心)";
    if (m === "standard") return short ? "标准60次" : "标准 60次";
    if (m === "deep") return short ? "深度120次" : "深度 4语 120次";
    if (m === "stealth") return short ? "隐蔽32次" : "隐蔽 CSS/JSON 32次";
    return m;
  }
  if (m === "quick") return short ? "Quick 30" : "Quick 30 calls (EN core)";
  if (m === "standard") return short ? "Std 60" : "Standard 60 calls";
  if (m === "deep") return short ? "Deep 120" : "Deep 4-lang 120 calls";
  if (m === "stealth") return short ? "Stealth 32" : "Stealth CSS/JSON 32 calls";
  return m;
}

function buildFooterSegments(
  state: TuiState,
  loc: Locale,
  theme: TerminalTheme,
  cols = 80
): PrioritySegment[] {
  const themeTag = formatThemeTag(theme, loc);
  const segLang: PrioritySegment = {
    priority: 4,
    optional: true,
    variants: loc === "zh-CN" ? ["l 中/EN", "l 语"] : ["l ZH/EN", "l Lang"],
  };
  const segTheme: PrioritySegment = {
    priority: 4,
    optional: true,
    variants: loc === "zh-CN" ? [`t 主题(${themeTag})`, "t 主题", "t"] : [`t Theme(${themeTag})`, "t Theme", "t"],
  };
  const segBack: PrioritySegment = {
    priority: 2,
    variants: loc === "zh-CN" ? ["Esc/b 返回", "Esc 退", "Esc"] : ["Esc/b back", "Esc"],
  };
  const segBackList: PrioritySegment = {
    priority: 2,
    variants: loc === "zh-CN" ? ["Esc/b 返回列表", "Esc 列表", "Esc"] : ["Esc/b list", "Esc"],
  };
  const segQuit: PrioritySegment = {
    priority: 1,
    variants: loc === "zh-CN" ? ["q 退出", "q"] : ["q quit", "q"],
  };

  if (state.screen === "home") {
    return [
      { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 或 j/k 移动", "↑↓/jk", "↑↓"] : ["↑/↓ or j/k move", "↑↓/jk", "↑↓"] },
      { priority: 1, variants: loc === "zh-CN" ? ["Enter 选择", "↵ 选择", "↵"] : ["Enter select", "↵"] },
      { priority: 5, optional: true, variants: loc === "zh-CN" ? ["1-7 快速进入", "1-7"] : ["1-7 jump", "1-7"] },
      segLang,
      segTheme,
      segQuit,
    ];
  }

  if (state.screen === "check_wizard") {
    if (state.checkPreviewOpen) {
      return [
        { priority: 1, variants: loc === "zh-CN" ? ["Tab / 1-2 切换视图", "Tab/1-2", "Tab"] : ["Tab / 1-2 view", "Tab/1-2", "Tab"] },
        segLang,
        segTheme,
        { priority: 1, variants: loc === "zh-CN" ? ["Esc/b 返回向导", "Esc 返回", "Esc"] : ["Esc/b wizard", "Esc"] },
        segQuit,
      ];
    }
    if (state.checkForm.editing) {
      return [
        { priority: 2, optional: true, variants: loc === "zh-CN" ? ["直接键入文本", "输入"] : ["Type text", "Type"] },
        { priority: 3, optional: true, variants: ["Backspace", "BS"] },
        { priority: 1, variants: loc === "zh-CN" ? ["Enter/Esc 完成编辑", "↵/Esc"] : ["Enter/Esc done", "↵/Esc"] },
      ];
    }
    const checkBinding = computeCheckBinding(
      state.library?.models ?? [],
      state.checkForm.model,
      state.checkForm.claimed,
      state.checkForm.claimedManual
    );
    const matched =
      state.library && checkBinding.claimedModelId
        ? resolveReferenceModel(state.library, checkBinding.claimedModelId)
        : null;
    const segments: PrioritySegment[] = [
      { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 或 j/k 切换字段", "↑↓ 切换", "↑↓"] : ["↑/↓ or j/k move", "↑↓"] },
      { priority: 1, variants: loc === "zh-CN" ? ["Enter 编辑/切换/提交", "↵ 编辑/提交", "↵"] : ["Enter edit/submit", "↵"] },
      { priority: 3, optional: true, variants: loc === "zh-CN" ? ["←/→ 切换协议与模式", "←→ 选项"] : ["←/→ cycle options", "←→"] },
      { priority: 3, optional: true, variants: loc === "zh-CN" ? ["p 载入端点  w 保存", "p 端点"] : ["p load saved  w save", "p load"] },
    ];
    if (state.checkForm.claimedManual || state.checkForm.focusIndex === 3) {
      segments.push({
        priority: 3,
        optional: true,
        variants: loc === "zh-CN" ? ["a 恢复自动绑定", "a 自动绑定"] : ["a auto-bind", "a auto"],
      });
    }
    if (matched) {
      segments.push({ priority: 4, optional: true, variants: loc === "zh-CN" ? ["v 预览基线", "v 预览"] : ["v baseline", "v"] });
    }
    segments.push(segLang, segTheme, segBack);
    return segments;
  }

  if (state.screen === "compare_wizard") {
    if (state.compareForm.editing) {
      return [
        { priority: 2, optional: true, variants: loc === "zh-CN" ? ["键入文本", "输入"] : ["Type text"] },
        { priority: 1, variants: ["Enter/Esc", "↵/Esc"] },
      ];
    }
    if (cols < 92) {
      const subView = state.compareSubView ?? "menu";
      if (subView === "menu") {
        return [
          { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 选择", "↑↓"] : ["↑/↓ select", "↑↓"] },
          { priority: 1, variants: loc === "zh-CN" ? ["Enter 进入/提交", "↵ 进入", "↵"] : ["Enter open/start", "↵"] },
          { priority: 3, optional: true, variants: loc === "zh-CN" ? ["←/→ 强度", "←→"] : ["←/→ mode", "←→"] },
          segLang,
          segTheme,
          segBack,
        ];
      }
      return [
        { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 字段", "↑↓"] : ["↑/↓ field", "↑↓"] },
        { priority: 1, variants: loc === "zh-CN" ? ["Enter 编辑/完成", "↵"] : ["Enter edit/done", "↵"] },
        { priority: 3, optional: true, variants: loc === "zh-CN" ? ["←/→ 协议", "←→"] : ["←/→ proto", "←→"] },
        { priority: 3, optional: true, variants: loc === "zh-CN" ? ["p 载入  w 保存", "p"] : ["p load  w save", "p"] },
        { priority: 2, variants: loc === "zh-CN" ? ["Esc/b 返回上级", "Esc", "b"] : ["Esc/b back", "Esc"] },
      ];
    }
    return [
      { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 切换", "↑↓"] : ["↑/↓ move", "↑↓"] },
      { priority: 1, variants: loc === "zh-CN" ? ["Enter 编辑/提交", "↵"] : ["Enter edit/submit", "↵"] },
      { priority: 3, optional: true, variants: loc === "zh-CN" ? ["←/→ 切换协议与模式", "←→ 选项"] : ["←/→ cycle options", "←→"] },
      { priority: 3, optional: true, variants: loc === "zh-CN" ? ["p 载入  w 保存", "p 端点"] : ["p load  w save", "p load"] },
      segLang,
      segTheme,
      segBack,
    ];
  }

  if (state.screen === "demo_picker") {
    if (cols < 92 && state.demoDetailOpen) {
      return [
        { priority: 1, variants: loc === "zh-CN" ? ["Enter 开始回放", "↵ 回放", "↵"] : ["Enter start replay", "↵"] },
        segLang,
        segTheme,
        segBackList,
        segQuit,
      ];
    }
    return [
      { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 或 j/k 选择", "↑↓"] : ["↑/↓ or j/k select", "↑↓"] },
      {
        priority: 1,
        variants:
          cols < 92
            ? loc === "zh-CN"
              ? ["Enter 详情", "↵ 详情", "↵"]
              : ["Enter detail", "↵"]
            : loc === "zh-CN"
              ? ["Enter 实时流式回放", "Enter 回放", "↵"]
              : ["Enter stream replay", "Enter", "↵"],
      },
      segLang,
      segTheme,
      segBack,
    ];
  }

  if (state.screen === "probing") {
    return [
      { priority: 1, variants: loc === "zh-CN" ? ["按 Esc 或 Ctrl+C 取消探测", "Esc 取消", "Esc"] : ["Press Esc or Ctrl+C to abort", "Esc abort", "Esc"] },
    ];
  }

  if (state.screen === "result") {
    const segments: PrioritySegment[] = [
      { priority: 1, variants: loc === "zh-CN" ? ["Tab / 1-5 切换视图", "Tab/1-5", "Tab"] : ["Tab / 1-5 switch tab", "Tab/1-5", "Tab"] },
    ];
    if (state.activeResult?.stage !== 2) {
      segments.push({
        priority: 2,
        optional: true,
        variants: loc === "zh-CN" ? ["r 执行 Stage-2 深度复核", "r Stage-2", "r"] : ["r Stage-2 deep confirm", "r Stage-2", "r"],
      });
    }
    segments.push(
      { priority: 3, optional: true, variants: loc === "zh-CN" ? ["e 导出 JSON", "e 导出", "e"] : ["e export JSON", "e JSON", "e"] },
      segLang,
      segTheme,
      { ...segBack, priority: 3, optional: true },
      segQuit
    );
    return segments;
  }

  if (state.screen === "compare_result") {
    return [
      { priority: 1, variants: loc === "zh-CN" ? ["Tab / 1-4 切换视图", "Tab/1-4", "Tab"] : ["Tab / 1-4 switch tab", "Tab/1-4", "Tab"] },
      { priority: 2, optional: true, variants: loc === "zh-CN" ? ["e 导出 JSON", "e 导出", "e"] : ["e export JSON", "e JSON", "e"] },
      segLang,
      segTheme,
      { ...segBack, priority: 3, optional: true },
      segQuit,
    ];
  }

  if (state.screen === "library") {
    if (state.libEditingSearch) {
      return [
        { priority: 2, optional: true, variants: loc === "zh-CN" ? ["键入筛选词", "输入"] : ["Type filter"] },
        { priority: 1, variants: loc === "zh-CN" ? ["Enter/Esc 完成", "↵/Esc"] : ["Enter/Esc finish", "↵/Esc"] },
      ];
    }
    if (state.libDetailOpen) {
      return [
        { priority: 1, variants: loc === "zh-CN" ? ["Tab / 1-2 切换视图", "Tab/1-2", "Tab"] : ["Tab / 1-2 view", "Tab/1-2", "Tab"] },
        { priority: 3, optional: true, variants: loc === "zh-CN" ? ["u 填入验证", "u 验证"] : ["u verify", "u"] },
        segLang,
        segTheme,
        segBackList,
        segQuit,
      ];
    }
    return [
      { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 或 j/k 浏览", "↑↓"] : ["↑/↓ or j/k browse", "↑↓"] },
      { priority: 1, variants: loc === "zh-CN" ? ["Enter 详情", "↵ 详情", "↵"] : ["Enter detail", "↵"] },
      { priority: 2, optional: true, variants: loc === "zh-CN" ? ["/ 搜索", "/"] : ["/ search", "/"] },
      segLang,
      segTheme,
      segBack,
      segQuit,
    ];
  }

  if (state.screen === "endpoints") {
    if (state.endpointEditor.open) {
      if (state.endpointEditor.editing) {
        return [
          { priority: 2, optional: true, variants: loc === "zh-CN" ? ["键入文本", "输入"] : ["Type text"] },
          { priority: 1, variants: loc === "zh-CN" ? ["Enter/Esc 完成", "↵/Esc"] : ["Enter/Esc done", "↵/Esc"] },
        ];
      }
      return [
        { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 切换字段", "↑↓"] : ["↑/↓ move", "↑↓"] },
        { priority: 1, variants: loc === "zh-CN" ? ["Enter 编辑/保存", "↵"] : ["Enter edit/save", "↵"] },
        { priority: 2, optional: true, variants: loc === "zh-CN" ? ["←/→ 切换协议", "←→"] : ["←/→ protocol", "←→"] },
        { priority: 2, variants: loc === "zh-CN" ? ["Esc 取消", "Esc"] : ["Esc cancel", "Esc"] },
      ];
    }
    if (cols < 92 && state.endpointDetailOpen) {
      return [
        { priority: 1, variants: loc === "zh-CN" ? ["e/↵ 编辑", "e"] : ["e/↵ edit", "e"] },
        { priority: 2, optional: true, variants: loc === "zh-CN" ? ["1 验证 · 2/3 对照", "1/2/3"] : ["1 verify · 2/3 cmp", "1/2/3"] },
        { priority: 3, optional: true, variants: loc === "zh-CN" ? ["s 默认 · d 删除", "s/d"] : ["s default · d del", "s/d"] },
        segLang,
        segTheme,
        segBackList,
      ];
    }
    if (cols < 92) {
      return [
        { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 选择", "↑↓"] : ["↑/↓ select", "↑↓"] },
        { priority: 1, variants: loc === "zh-CN" ? ["Enter 详情 · n 新建", "↵ 详情", "↵"] : ["Enter detail · n new", "↵", "n"] },
        segLang,
        segTheme,
        segBack,
        segQuit,
      ];
    }
    return [
      { priority: 1, variants: loc === "zh-CN" ? ["↑/↓ 选择", "↑↓"] : ["↑/↓ select", "↑↓"] },
      { priority: 1, variants: loc === "zh-CN" ? ["n 新建 · e/↵ 编辑", "n 新建", "n"] : ["n new · e/↵ edit", "n new", "n"] },
      { priority: 2, optional: true, variants: loc === "zh-CN" ? ["1 验证 · 2/3 对照", "1/2/3"] : ["1 verify · 2/3 cmp", "1/2/3"] },
      { priority: 3, optional: true, variants: loc === "zh-CN" ? ["s 默认 · d 删除", "s/d"] : ["s default · d del", "s/d"] },
      segLang,
      segTheme,
      segBack,
      segQuit,
    ];
  }

  if (state.screen === "about") {
    return [segLang, segTheme, segBack, segQuit];
  }

  return [
    { priority: 1, variants: loc === "zh-CN" ? ["Esc / b 停止服务并返回", "Esc 返回", "Esc"] : ["Esc / b stop server & return", "Esc"] },
    segTheme,
    segQuit,
  ];
}

function getFilteredLibraryModels(state: TuiState): ReferenceModel[] {
  if (!state.library) return [];
  const q = state.libSearch.trim().toLowerCase();
  if (!q) return state.library.models;
  return state.library.models.filter(
    (m) =>
      m.id.toLowerCase().includes(q) ||
      m.vendor.toLowerCase().includes(q) ||
      m.family.toLowerCase().includes(q) ||
      m.aliases.some((a) => a.toLowerCase().includes(q))
  );
}

/**
 * Dynamically recolor the 3x3 banner Color Stamp from active TUI context (library model, demo, probing stream, or report).
 */
function resolveBannerStampColors(state: TuiState): string[] | undefined {
  if (state.screen === "library" && state.library) {
    const filtered = getFilteredLibraryModels(state);
    const idx = Math.min(state.libIndex, Math.max(0, filtered.length - 1));
    const selected = filtered[idx];
    return selected ? extractStampColorsFromModel(selected) : undefined;
  }

  if (state.screen === "check_wizard" && state.library) {
    const binding = computeCheckBinding(
      state.library.models,
      state.checkForm.model,
      state.checkForm.claimed,
      state.checkForm.claimedManual
    );
    const resolved = binding.claimedModelId
      ? resolveReferenceModel(state.library, binding.claimedModelId)
      : null;
    return resolved ? extractStampColorsFromModel(resolved) : undefined;
  }

  if (state.screen === "compare_wizard" && state.library) {
    const modelA = resolveReferenceModel(state.library, state.compareForm.aModel);
    const modelB = resolveReferenceModel(state.library, state.compareForm.bModel);
    if (modelA && modelB) {
      return composeCompareStampColors(
        extractStampColorsFromModel(modelA),
        extractStampColorsFromModel(modelB)
      );
    }
    if (modelA) return extractStampColorsFromModel(modelA);
    if (modelB) return extractStampColorsFromModel(modelB);
    return undefined;
  }

  if (state.screen === "demo_picker") {
    const demo = state.demos[state.demoIndex];
    if (demo?.stage1Samples?.length) {
      const cols = extractStampColorsFromSamples(demo.stage1Samples);
      return cols.length > 0 ? cols : undefined;
    }
    return undefined;
  }

  if (state.screen === "probing") {
    return extractStampColorsFromSamples(state.probingSamples, { preferRecent: true });
  }

  if (state.screen === "result" && state.activeResult) {
    const res = state.activeResult;
    const cols = extractStampColorsFromSamples(res.samples);
    if (cols.length > 0) return cols;
    const targetId = res.report.claimedModelResolved?.modelId ?? res.report.topCandidate?.modelId;
    if (targetId && state.library) {
      const m = state.library.models.find((item) => item.id === targetId);
      if (m) return extractStampColorsFromModel(m);
    }
    return undefined;
  }

  if (state.screen === "compare_result" && state.activeCompareResult) {
    const cr = state.activeCompareResult;
    const cols = composeCompareStampColors(
      extractStampColorsFromSamples(cr.samplesA),
      extractStampColorsFromSamples(cr.samplesB)
    );
    return cols.length > 0 ? cols : undefined;
  }

  if (state.screen === "endpoints" && state.library) {
    const modelName = state.endpointEditor.open
      ? state.endpointEditor.defaultModel.trim()
      : state.savedEndpoints[Math.min(state.endpointIndex, Math.max(0, state.savedEndpoints.length - 1))]?.defaultModel?.trim() ?? "";
    if (modelName) {
      const resolved = resolveReferenceModel(state.library, modelName);
      if (resolved) return extractStampColorsFromModel(resolved);
    }
  }

  return undefined;
}

/**
 * Pure responsive TUI frame renderer that scales width (`cols`) and height (`rows`)
 * independently, supports 2-column split layouts on wide panes, and guarantees
 * `lines.length <= rows` and `visibleWidth(line) <= cols`.
 */
export function renderTuiFrame(
  state: TuiState,
  viewport: { cols: number; rows: number }
): string[] {
  const cols = Math.max(36, Math.floor(viewport.cols || 80));
  const rows = Math.max(12, Math.floor(viewport.rows || 24));
  const loc = state.locale;
  const mode = state.colorMode;
  const theme = state.theme;
  const pal = getPalette(theme);
  const ctx: TuiRenderContext = { locale: loc, colorMode: mode, theme, pal };

  // Darkroom Proof 2-line Header + Press Color Bar (1-line minimal fallback at rows <= 14)
  const isMinimalHeader = rows <= 14;
  const stampColors = resolveBannerStampColors(state);
  let headerLines: string[];
  if (isMinimalHeader) {
    headerLines = renderBanner({
      locale: loc,
      colorMode: mode,
      theme,
      maxWidth: cols,
      minimal: true,
      stampColors,
    }).split("\n");
  } else {
    const brandFull =
      loc === "zh-CN"
        ? `${styleText("⊕", mode, pal.primary)} ${styleText("影色舞", mode, { ...pal.primary, bold: true })} ${styleText("HuePrint", mode, pal.muted)}`
        : `${styleText("⊕", mode, pal.primary)} ${styleText("HuePrint", mode, { ...pal.primary, bold: true })}`;
    const tagline =
      loc === "zh-CN"
        ? "基于色彩偏好的模型一致性检测工具"
        : "Color-Preference Model Consistency Detection Tool";
    const shortTag = loc === "zh-CN" ? "色彩偏好检测" : "Color Proof";
    const sep = styleText(" │ ", mode, pal.axis);
    const topLine =
      "  " +
      packPriorityLine(
        [
          { priority: 1, variants: [brandFull] },
          {
            priority: 2,
            optional: true,
            variants: [
              `${sep}${styleText(tagline, mode, pal.secondary)}`,
              `${sep}${styleText(shortTag, mode, pal.secondary)}`,
            ],
          },
          {
            priority: 3,
            optional: true,
            variants: [
              `${sep}${styleText(`DOI ${HUEPRINT_PAPER_DOI}`, mode, pal.muted)}  ${styleText(formatThemeTag(theme, loc), mode, pal.muted)}`,
              `${sep}${styleText(`DOI ${HUEPRINT_PAPER_DOI}`, mode, pal.muted)}`,
            ],
          },
        ],
        Math.max(18, cols - 4),
        ""
      );
    headerLines = [topLine, renderPressColorBar(cols, stampColors, mode, theme)];
  }

  const alertLines: string[] = [];
  if (state.errorMessage) {
    for (const wl of wrapPlainText(`⚠ ${state.errorMessage}`, Math.max(16, cols - 4), 2)) {
      alertLines.push(styleText(`  ${wl}`, mode, { ...pal.danger, bold: true }));
    }
  }
  if (state.statusMessage) {
    for (const wl of wrapPlainText(`✓ ${state.statusMessage}`, Math.max(16, cols - 4), 2)) {
      alertLines.push(styleText(`  ${wl}`, mode, { ...pal.success, bold: true }));
    }
  }
  if (alertLines.length > 0 && !isMinimalHeader) {
    alertLines.push("");
  }

  // Footer packing depends ONLY on `cols`, NEVER on `rows`.
  const footerRaw = packPriorityLine(buildFooterSegments(state, loc, theme, cols), Math.max(20, cols - 4), "   ");
  const footerStyled =
    mode === "none" || !pal.border.fg
      ? styleText(footerRaw, mode, pal.muted)
      : footerRaw.replace(
          /(^|\s{3})([^\s]+)(\s)/g,
          (_m, pre: string, key: string, sp: string) =>
            `${pre}${styleText(key, mode, { ...pal.primary, bg: pal.border.fg, bold: true })}${styleText(sp, mode, pal.muted)}`
        );
  const footerLines = [`  ${footerStyled}`];

  const spacer = isMinimalHeader ? 0 : 1;
  const bodyBudget = Math.max(3, rows - headerLines.length - alertLines.length - footerLines.length - spacer);
  const bodyLines: string[] = [];
  const narrow = cols < 60;
  const innerCols = Math.max(24, cols - 2);
  const divider = styleText(" │ ", mode, pal.muted);

  if (state.screen === "home") {
    const libCount = state.library ? String(state.library.models.length) : "195+";
    const epCount = state.savedEndpoints.length;
    const items =
      loc === "zh-CN"
        ? narrow
          ? [
              "[1] 验证模型接口",
              "[2] 双接口对照",
              "[3] 演示样本",
              `[4] 指纹库 (${libCount})`,
              `[5] 端点与密钥 (${epCount})`,
              "[6] 启动 WebUI",
              "[7] 关于影色舞",
            ]
          : [
              "[1] 验证模型接口",
              "[2] 双接口对照",
              "[3] 演示样本 (Match / Swap / Downgrade / Drift)",
              `[4] 参考指纹库 (${libCount} 模型)`,
              `[5] 离线端点与密钥库 (${epCount} 个)`,
              "[6] 启动本地 WebUI",
              "[7] 关于影色舞",
            ]
        : narrow
          ? [
              "[1] Verify Endpoint",
              "[2] Compare Endpoints",
              "[3] Demo Scenarios",
              `[4] Library (${libCount})`,
              `[5] Endpoints (${epCount})`,
              "[6] Launch WebUI",
              "[7] About HuePrint",
            ]
          : [
              "[1] Verify API Endpoint",
              "[2] Compare Two Endpoints",
              "[3] Held-Out Demo Scenarios (Match / Swap / Downgrade / Drift)",
              `[4] Fingerprint Library (${libCount} models)`,
              `[5] Offline Endpoints & Keys (${epCount})`,
              "[6] Launch Local WebUI",
              "[7] About HuePrint",
            ];

    const leftMenuLines: string[] = [];
    if (!isMinimalHeader && bodyBudget >= items.length + 2) {
      leftMenuLines.push(
        styleText(loc === "zh-CN" ? "  选择操作：" : "  Select an action:", mode, {
          ...pal.primary,
          bold: true,
        })
      );
      leftMenuLines.push("");
    }
    leftMenuLines.push(
      ...renderSelectableList({
        items,
        selectedIndex: state.homeIndex,
        budget: bodyBudget - leftMenuLines.length,
        ctx,
        renderRow: (item, _idx, sel) => styleText(item, mode, sel ? pal.selected : pal.secondary),
      })
    );

    bodyLines.push(
      ...renderMasterDetail({
        cols,
        innerCols,
        splitMinCols: 92,
        leftRatio: 0.52,
        budget: bodyBudget,
        detailOpen: false,
        divider,
        renderMaster: () => leftMenuLines,
        renderDetail: (rightW) => {
          const rightLines: string[] = [];
          if (state.homeIndex === 0) {
            rightLines.push(renderSectionHeader(loc === "zh-CN" ? "验证模型接口" : "Verify API Endpoint", ctx, true));
            rightLines.push(
              ...wrapPlainText(
                loc === "zh-CN"
                  ? "向接口发送 30~120 次色彩分布探针，定量检测模型替换、同家族降级与异常输出。"
                  : "Probe any endpoint with 30–120 RGB/Hex prompts to detect model swaps, tier downgrades, caching, and output anomalies.",
                rightW,
                3
              ).map((l) => styleText(l, mode, pal.secondary))
            );
            rightLines.push("");
            rightLines.push(styleText(`URL: ${truncateVisible(state.checkForm.url, rightW - 5)}`, mode, pal.muted));
            rightLines.push(
              styleText(
                `Key: ${state.checkForm.key ? maskSecret(state.checkForm.key) : loc === "zh-CN" ? "(未检测到环境变量)" : "(no env key)"}`,
                mode,
                pal.muted
              )
            );
          } else if (state.homeIndex === 1) {
            rightLines.push(renderSectionHeader(loc === "zh-CN" ? "双接口对照" : "Compare Two Endpoints", ctx, true));
            rightLines.push(
              ...wrapPlainText(
                loc === "zh-CN"
                  ? "并发探测接口 A 与接口 B，计算 RGB100 能量距离与 999 次分层置换检验 p 值，判定是否为同一模型或发生漂移。"
                  : "Concurrently probe Endpoint A and B with 999 stratified permutations to detect checkpoint drift or weight swap.",
                rightW,
                4
              ).map((l) => styleText(l, mode, pal.secondary))
            );
          } else if (state.homeIndex === 2) {
            rightLines.push(renderSectionHeader(loc === "zh-CN" ? "离线演示样本" : "Held-Out Demo Scenarios", ctx, true));
            for (const d of state.demos.slice(0, Math.max(2, bodyBudget - 2))) {
              const t = d.title[loc] ?? d.title["en-US"];
              rightLines.push(styleText(`• [${d.kind}] ${truncateVisible(t, rightW - 14)}`, mode, pal.secondary));
            }
          } else if (state.homeIndex === 3 && state.library) {
            rightLines.push(
              renderSectionHeader(
                loc === "zh-CN" ? `参考指纹库 (${state.library.models.length} 模型)` : `Fingerprint Library (${state.library.models.length} models)`,
                ctx,
                true
              )
            );
            const preferredIds = ["openai/gpt-6.2-astra", "anthropic/claude-sonnet-5.5", "minimax/minimax-m3", "deepseek/deepseek-v4.1-flash"];
            const featured = preferredIds
              .map((id) => state.library!.models.find((m) => m.id === id))
              .filter((m): m is ReferenceModel => Boolean(m));
            const previewModels = featured.length >= 3 ? featured : state.library.models.slice(0, 4);
            for (const m of previewModels.slice(0, Math.max(2, bodyBudget - 2))) {
              const sw = m.signatureSwatches.slice(0, 6).map((hx) => renderSwatchBlock(hx, mode)).join("");
              const nameW = Math.max(14, rightW - 15);
              rightLines.push(`${padVisible(styleText(truncateVisible(m.id, nameW - 1), mode, pal.secondary), nameW)} ${sw}`);
            }
          } else if (state.homeIndex === 4) {
            const defEp = state.savedEndpoints.find((ep) => ep.id === state.defaultEndpointId) ?? state.savedEndpoints[0];
            rightLines.push(
              renderSectionHeader(
                loc === "zh-CN" ? `离线端点与密钥库 (${epCount})` : `Offline Endpoints & Keys (${epCount})`,
                ctx,
                true
              )
            );
            rightLines.push(
              ...wrapPlainText(getOfflineNoticeText(loc), rightW, 3).map((l) => styleText(l, mode, pal.secondary))
            );
            rightLines.push("");
            rightLines.push(
              styleText(
                `${loc === "zh-CN" ? "本地文件" : "Local DB"}: ${truncateVisible(formatDisplayStorePath(state.endpointStorePath), rightW - 11)}`,
                mode,
                pal.muted
              )
            );
            if (defEp) {
              rightLines.push(
                styleText(
                  `${loc === "zh-CN" ? "默认端点" : "Default"}: ${defEp.name} (${formatProtocolLabel(defEp.protocol, loc)})`,
                  mode,
                  pal.muted
                )
              );
            }
          } else if (state.homeIndex === 5) {
            rightLines.push(renderSectionHeader(loc === "zh-CN" ? "本地 WebUI" : "Local WebUI", ctx, true));
            rightLines.push(
              ...wrapPlainText(
                loc === "zh-CN"
                  ? "在 127.0.0.1:4173 启动零依赖 HTTP/SSE 本地工作台，支持交互式 3D RGB100 点云立方体与实时色彩流。"
                  : "Launch local HTTP/SSE workbench at 127.0.0.1:4173 with interactive 3D RGB100 point-cloud cube and live swatch stream.",
                rightW,
                4
              ).map((l) => styleText(l, mode, pal.secondary))
            );
          } else {
            const about = getAboutInfo(loc);
            rightLines.push(renderSectionHeader(about.title, ctx, true));
            for (const row of [about.authorLine, about.doiLine, about.licenseLine]) {
              rightLines.push(...wrapPlainText(row, rightW, 2).map((l) => styleText(l, mode, pal.secondary)));
            }
          }
          return rightLines;
        },
      })
    );
  } else if (state.screen === "check_wizard") {
    const f = state.checkForm;
    const binding = computeCheckBinding(
      state.library?.models ?? [],
      f.model,
      f.claimed,
      f.claimedManual
    );
    const matched =
      state.library && binding.claimedModelId
        ? resolveReferenceModel(state.library, binding.claimedModelId)
        : null;

    if (state.checkPreviewOpen && matched) {
      const hdr = renderBreadcrumb(
        [loc === "zh-CN" ? "验证模型接口" : "Verify Endpoint", matched.id],
        ctx,
        innerCols
      );
      bodyLines.push(
        ...renderModelDetailPanel({
          model: matched,
          width: innerCols,
          budget: bodyBudget,
          ctx,
          tabbed: true,
          activeTab: state.checkPreviewTab ?? 0,
          headerLine: hdr,
        })
      );
    } else {
      bodyLines.push(
        ...renderMasterDetail({
          cols,
          innerCols,
          splitMinCols: 92,
          leftRatio: 0.54,
          budget: bodyBudget,
          detailOpen: false,
          divider,
          renderMaster: (w, bud) => {
            const valCap = Math.max(10, w - 16);
            const protoDisplay = formatProtocolLabel(f.protocol, loc);
            const rawClaimed = f.claimedManual ? f.claimed ?? "" : binding.claimedModelId ?? "";
            const effectiveClaimedLabel =
              binding.claimedModelId ??
              (f.claimedManual && (f.claimed ?? "").trim()
                ? (f.claimed ?? "").trim()
                : loc === "zh-CN"
                  ? "(盲测)"
                  : "(blind)");
            const claimedDisplay = `${effectiveClaimedLabel} · ${formatBindingLabel(binding, loc)}`;
            const fields: FormFieldRow[] = [
              { label: "Base URL", raw: f.url, display: f.url ? redactUrlCredentials(f.url) : "(empty)", kind: "text" },
              {
                label: "API Key ",
                raw: f.key,
                display: f.key ? maskSecret(f.key) : "(empty)",
                kind: "text",
              },
              {
                label: loc === "zh-CN" ? "模型 ID " : "Model ID",
                raw: f.model,
                display: f.model || "(empty)",
                kind: "text",
              },
              {
                label: loc === "zh-CN" ? "声称模型" : "Claimed ",
                raw: rawClaimed,
                display: claimedDisplay,
                kind: "text",
              },
              {
                label: loc === "zh-CN" ? "接口协议" : "Protocol",
                raw: protoDisplay,
                display: protoDisplay,
                kind: "cycle",
              },
              {
                label: loc === "zh-CN" ? "探测强度" : "Mode    ",
                raw: f.mode,
                display: modeLabel(f.mode, loc, narrow),
                kind: "cycle",
              },
              {
                label: "",
                raw: "",
                display: loc === "zh-CN" ? "[ 开始验证 ]" : "[ Start Verification ]",
                kind: "action",
              },
            ];
            const out: string[] = [
              renderSectionHeader(loc === "zh-CN" ? "验证模型接口 — 参数" : "Verify Endpoint — Config", ctx),
            ];
            if (bud >= 8) out.push("");
            const showInlineMatch = cols < 92 && Boolean(matched) && bud - out.length >= fields.length + 2;
            const formBud = Math.max(1, bud - out.length - (showInlineMatch ? 2 : 0));
            out.push(
              ...renderFormFields({
                fields,
                focusIndex: f.focusIndex,
                editing: f.editing,
                labelWidth: 10,
                valCap,
                budget: formBud,
                ctx,
              })
            );
            if (showInlineMatch && matched) {
              out.push("");
              out.push(
                styleText(
                  truncateVisible(
                    loc === "zh-CN"
                      ? `  ✓ 已匹配库: ${matched.id} (按 v 预览参考)`
                      : `  ✓ Matched: ${matched.id} (press v to preview)`,
                    w - 2
                  ),
                  mode,
                  pal.success
                )
              );
            }
            return out;
          },
          renderDetail: (rightW, bud) => {
            if (matched) {
              return renderModelDetailPanel({
                model: matched,
                width: rightW,
                budget: bud,
                ctx,
                tabbed: false,
                headerLine: styleText(
                  loc === "zh-CN" ? `✓ 已匹配指纹库: ${matched.id}` : `✓ Matched Baseline: ${matched.id}`,
                  mode,
                  { ...pal.success, bold: true }
                ),
              });
            }
            return [
              styleText(
                loc === "zh-CN" ? "○ 未收录模型（将执行全库盲测匹配）" : "○ Custom Model (Blind Library Match)",
                mode,
                { ...pal.accent, bold: true }
              ),
              ...wrapPlainText(
                loc === "zh-CN"
                  ? `输入库内名称（如 gpt-4o, gpt-6.2-astra, grok-4.7, minimax-m3）可预览参考色带；自定义模型将对比全库 ${state.library ? state.library.models.length : "195+"} 个最近邻。`
                  : `Type a library model (gpt-4o, gpt-6.2-astra, grok-4.7, minimax-m3) to preview its Color Strip, or blind-match against all ${state.library ? state.library.models.length : "195+"} models.`,
                rightW,
                4
              ).map((l) => styleText(l, mode, pal.secondary)),
            ];
          },
        })
      );
    }
  } else if (state.screen === "compare_wizard") {
    const f = state.compareForm;
    if (cols >= 92) {
      const leftW = Math.floor((innerCols - 3) * 0.49);
      const rightW = Math.max(24, innerCols - leftW - 3);
      const valCapA = Math.max(10, leftW - 15);
      const valCapB = Math.max(10, rightW - 15);
      const aProtoText = formatProtocolLabel(f.aProtocol, loc);
      const bProtoText = formatProtocolLabel(f.bProtocol, loc);
      const rowsA: FormFieldRow[] = [
        { label: "A URL", raw: f.aUrl, display: f.aUrl ? redactUrlCredentials(f.aUrl) : "(empty)", kind: "text" },
        { label: "A Key", raw: f.aKey, display: f.aKey ? maskSecret(f.aKey) : "(empty)", kind: "text" },
        { label: "A Model", raw: f.aModel, display: f.aModel || "(empty)", kind: "text" },
        { label: loc === "zh-CN" ? "A 协议" : "A Proto", raw: aProtoText, display: aProtoText, kind: "cycle" },
      ];
      const rowsB: FormFieldRow[] = [
        { label: "B URL", raw: f.bUrl, display: f.bUrl ? redactUrlCredentials(f.bUrl) : "(empty)", kind: "text" },
        { label: "B Key", raw: f.bKey, display: f.bKey ? maskSecret(f.bKey) : "(empty)", kind: "text" },
        { label: "B Model", raw: f.bModel, display: f.bModel || "(empty)", kind: "text" },
        { label: loc === "zh-CN" ? "B 协议" : "B Proto", raw: bProtoText, display: bProtoText, kind: "cycle" },
      ];
      const showSpacer = bodyBudget >= 7;
      const colBudget = Math.max(2, bodyBudget - (showSpacer ? 2 : 1));
      const rowBudget = Math.max(1, colBudget - 1);
      bodyLines.push(
        ...renderMasterDetail({
          cols,
          innerCols,
          splitMinCols: 92,
          leftRatio: 0.49,
          budget: colBudget,
          detailOpen: false,
          divider,
          renderMaster: () => [
            renderSectionHeader(loc === "zh-CN" ? "接口 A (参考)" : "Endpoint A (Ref)", ctx),
            ...renderFormFields({
              fields: rowsA,
              focusIndex: f.focusIndex <= 3 ? f.focusIndex : -1,
              editing: f.editing && f.focusIndex <= 3,
              labelWidth: 9,
              valCap: valCapA,
              budget: rowBudget,
              ctx,
            }),
          ],
          renderDetail: () => [
            renderSectionHeader(loc === "zh-CN" ? "接口 B (待测)" : "Endpoint B (Target)", ctx),
            ...renderFormFields({
              fields: rowsB,
              focusIndex: f.focusIndex >= 4 && f.focusIndex <= 7 ? f.focusIndex - 4 : -1,
              editing: f.editing && f.focusIndex >= 4 && f.focusIndex <= 7,
              labelWidth: 9,
              valCap: valCapB,
              budget: rowBudget,
              ctx,
            }),
          ],
        })
      );
      if (showSpacer) bodyLines.push("");
      const modeFocused = f.focusIndex === 8;
      const subFocused = f.focusIndex === 9;
      const modeTxt = styleText(
        `${modeFocused ? "▶ " : "  "}${loc === "zh-CN" ? "探测强度" : "Mode"}: < ${modeLabel(f.mode, loc, false)} >`,
        mode,
        modeFocused ? { ...pal.accent, bold: true } : pal.secondary
      );
      const subTxt = styleText(
        `${subFocused ? "▶ " : "  "}${loc === "zh-CN" ? "[ 开始对照 ]" : "[ Start Comparison ]"}`,
        mode,
        subFocused ? { ...pal.accent, bold: true } : pal.selected
      );
      bodyLines.push(truncateAnsi(`  ${modeTxt}     ${subTxt}`, innerCols));
    } else {
      const subView = state.compareSubView ?? "menu";
      if (subView === "menu") {
        bodyLines.push(renderSectionHeader(loc === "zh-CN" ? "双接口对照" : "Compare Endpoints", ctx));
        if (bodyBudget >= 7) bodyLines.push("");
        const menuIdx = Math.min(3, Math.max(0, state.compareMenuIndex ?? 0));
        const aSummary = `${f.aModel || "(unset)"} · ${formatProtocolLabel(f.aProtocol, loc)}`;
        const bSummary = `${f.bModel || "(unset)"} · ${formatProtocolLabel(f.bProtocol, loc)}`;
        const menuRows = [
          loc === "zh-CN"
            ? `${narrow ? "[1] 接口 A" : "[1] 接口 A (参考)"}  ${aSummary}`
            : `[1] Endpoint A  ${aSummary}`,
          loc === "zh-CN"
            ? `${narrow ? "[2] 接口 B" : "[2] 接口 B (待测)"}  ${bSummary}`
            : `[2] Endpoint B  ${bSummary}`,
          `${loc === "zh-CN" ? "探测强度" : "Mode"}: < ${modeLabel(f.mode, loc, narrow)} >`,
          loc === "zh-CN" ? "[ 开始对照 ]" : "[ Start Comparison ]",
        ];
        bodyLines.push(
          ...renderSelectableList({
            items: menuRows,
            selectedIndex: menuIdx,
            budget: Math.max(1, bodyBudget - bodyLines.length),
            ctx,
            renderRow: (row, idx, sel) =>
              styleText(
                truncateVisible(row, Math.max(12, innerCols - 5)),
                mode,
                sel ? pal.accent : idx === 3 ? pal.selected : pal.secondary
              ),
          })
        );
      } else {
        const isB = subView === "sideB";
        const sideLabel = isB
          ? loc === "zh-CN" ? "接口 B (待测)" : "Endpoint B (Target)"
          : loc === "zh-CN" ? "接口 A (参考)" : "Endpoint A (Ref)";
        bodyLines.push(
          renderBreadcrumb(
            [loc === "zh-CN" ? "双接口对照" : "Compare", sideLabel],
            ctx,
            innerCols
          )
        );
        if (bodyBudget >= 8) bodyLines.push("");
        const valCap = Math.max(10, cols - 18);
        const protoText = formatProtocolLabel(isB ? f.bProtocol : f.aProtocol, loc);
        const rawUrl = isB ? f.bUrl : f.aUrl;
        const rawKey = isB ? f.bKey : f.aKey;
        const rawModel = isB ? f.bModel : f.aModel;
        const sideFields: FormFieldRow[] = [
          { label: isB ? "B URL  " : "A URL  ", raw: rawUrl, display: rawUrl ? redactUrlCredentials(rawUrl) : "(empty)", kind: "text" },
          { label: isB ? "B Key  " : "A Key  ", raw: rawKey, display: rawKey ? maskSecret(rawKey) : "(empty)", kind: "text" },
          { label: isB ? "B Model" : "A Model", raw: rawModel, display: rawModel || "(empty)", kind: "text" },
          {
            label: isB ? (loc === "zh-CN" ? "B 协议 " : "B Proto") : loc === "zh-CN" ? "A 协议 " : "A Proto",
            raw: protoText,
            display: protoText,
            kind: "cycle",
          },
          { label: "", raw: "", display: loc === "zh-CN" ? "[ 完成并返回 ]" : "[ Done & Back ]", kind: "action" },
        ];
        const subFocus = Math.min(4, Math.max(0, state.compareSubFocus ?? 0));
        bodyLines.push(
          ...renderFormFields({
            fields: sideFields,
            focusIndex: subFocus,
            editing: f.editing,
            labelWidth: 9,
            valCap,
            budget: Math.max(1, bodyBudget - bodyLines.length),
            ctx,
          })
        );
      }
    }
  } else if (state.screen === "demo_picker") {
    const activeDemo = state.demos[Math.min(state.demoIndex, Math.max(0, state.demos.length - 1))];
    bodyLines.push(
      ...renderMasterDetail({
        cols,
        innerCols,
        splitMinCols: 92,
        leftRatio: 0.48,
        budget: bodyBudget,
        detailOpen: Boolean(state.demoDetailOpen) && Boolean(activeDemo),
        divider,
        renderMaster: (w, bud) => {
          const out: string[] = [];
          const showDesc = w >= 92 ? false : bud >= state.demos.length * 2 + 2;
          if (bud >= state.demos.length + 1) {
            out.push(
              renderSectionHeader(
                loc === "zh-CN"
                  ? narrow ? "离线演示样本" : "离线演示样本 (真实网关日志)"
                  : narrow ? "Demo Scenarios" : "Held-Out Demo Scenarios",
                ctx
              )
            );
          }
          if (bud >= 7 && out.length > 0) out.push("");
          if (showDesc) {
            const itemSlots = Math.max(1, Math.floor((bud - out.length) / 2));
            const win = computeWindowSlice(state.demos, state.demoIndex, itemSlots);
            for (let idx = win.start; idx < win.end; idx++) {
              const d = state.demos[idx];
              const sel = idx === state.demoIndex;
              const prefix = sel ? styleText("  ▶ ", mode, { ...pal.accent, bold: true }) : "    ";
              const title = d.title[loc] ?? d.title["en-US"];
              out.push(prefix + styleText(`[${d.kind}] ${truncateVisible(title, Math.max(10, w - 13))}`, mode, sel ? pal.selected : pal.secondary));
              const desc = truncateVisible(d.description[loc] ?? d.description["en-US"], Math.max(14, w - 7));
              out.push(`      ${styleText(desc, mode, pal.muted)}`);
            }
          } else {
            out.push(
              ...renderSelectableList({
                items: state.demos,
                selectedIndex: state.demoIndex,
                budget: Math.max(1, bud - out.length),
                ctx,
                renderRow: (d, _idx, sel) => {
                  const title = d.title[loc] ?? d.title["en-US"];
                  return styleText(`[${d.kind}] ${truncateVisible(title, Math.max(10, w - 14))}`, mode, sel ? pal.selected : pal.secondary);
                },
              })
            );
          }
          return out;
        },
        renderDetail: (w, bud, isDrillDown) => {
          if (!activeDemo) return [];
          const hdr = isDrillDown
            ? renderBreadcrumb(
                [loc === "zh-CN" ? "演示样本" : "Demos", activeDemo.title[loc] ?? activeDemo.title["en-US"]],
                ctx,
                w
              )
            : undefined;
          return renderDemoDetailPanel({
            demo: activeDemo,
            width: w,
            budget: bud,
            ctx,
            headerLine: hdr,
            showStartButton: isDrillDown,
          });
        },
      })
    );
  } else if (state.screen === "probing") {
    bodyLines.push(styleText(`▸ ${truncateVisible(state.probingTitle, innerCols - 2)}`, mode, { ...pal.accent, bold: true }));
    if (bodyBudget >= 8) bodyLines.push("");
    const maxTileRows = Math.max(2, bodyBudget - bodyLines.length);
    bodyLines.push(
      ...renderLiveSwatchStream(state.probingSamples, state.probingProgress, {
        locale: loc,
        colorMode: mode,
        theme,
        maxWidth: innerCols,
        maxRows: maxTileRows,
      }).split("\n")
    );
  } else if (state.screen === "result" && state.activeResult) {
    const { report, samples } = state.activeResult;
    const tabs: TabSpec[] =
      loc === "zh-CN"
        ? [
            { wide: "1:总览" },
            { wide: "2:色带对照", medium: "2:色带" },
            { wide: "3:RGB 投影", medium: "3:RGB" },
            { wide: "4:最近邻 Top-10", medium: "4:Top-10", compact: "4:Top10", narrow: "4:Top" },
            { wide: "5:指标" },
            { wide: "6:色卡", narrow: "6:卡" },
          ]
        : [
            { wide: "1:Overview", compact: "1:Sum" },
            { wide: "2:Color Strip", compact: "2:Strip" },
            { wide: "3:RGB Projection", compact: "3:RGB" },
            { wide: "4:Top-10 Closest", medium: "4:Top-10", compact: "4:Top10", narrow: "4:Top" },
            { wide: "5:Metrics", compact: "5:Stats", narrow: "5:Stat" },
            { wide: "6:Swatch Book", compact: "6:Book", narrow: "6:Sw" },
          ];
    bodyLines.push(renderTabBar(tabs, state.resultTab, cols, ctx));
    if (bodyBudget >= 12) bodyLines.push("");

    const remBudget = Math.max(2, bodyBudget - bodyLines.length);
    const targetCand = report.claimedModelResolved ?? report.topCandidate;
    const queryCells = groupSamplesByCell(samples, 1.0);
    const qKeys = Object.keys(queryCells);
    const hasImplicit = qKeys.some((k) => k.startsWith("imp_"));
    const hasStandard = qKeys.some((k) => !k.startsWith("imp_"));
    const cellMode: "standard" | "implicit" | "both" =
      hasImplicit && hasStandard ? "both" : hasImplicit ? "implicit" : "standard";
    const refModelId = report.claimedModelResolved?.modelId ?? report.topCandidate?.modelId;
    const refModel = refModelId && state.library ? state.library.models.find((m) => m.id === refModelId) ?? null : null;
    const refCells = refModel ? modelToCellSummaries(refModel, cellMode) : undefined;
    const top1Id = report.topCandidate?.modelId;
    const top1Model =
      top1Id && top1Id !== refModelId && state.library
        ? state.library.models.find((m) => m.id === top1Id) ?? null
        : null;
    const candCells = top1Model ? modelToCellSummaries(top1Model, cellMode) : undefined;

    if (state.resultTab === 0) {
      const metricName = report.thresholdUsed.metric;
      const dist = targetCand
        ? metricName === "u_reg_clipped" && targetCand.metrics.u_reg_clipped != null
          ? targetCand.metrics.u_reg_clipped
          : targetCand.metrics.energy_reg
        : undefined;
      const stageLabel =
        report.stageUsed === "stage2"
          ? loc === "zh-CN"
            ? "Stage-2 深度复核 (60次)"
            : "Stage-2 Deep Confirm (60)"
          : loc === "zh-CN"
            ? "Stage-1 快速初筛 (30次)"
            : "Stage-1 Quick Screen (30)";
      const nextActionHint = report.recommendStage2
        ? report.sameModelVariant
          ? loc === "zh-CN"
            ? "按 r 深度复核 (+30 次) 确认变体差异"
            : "Press r for deep confirm (+30 calls) to confirm variant"
          : (report.attributionGate
              ? !report.attributionGate.passed
              : isTopNeighborsBelowCutoff(report.topCandidates, 10))
            ? report.attributionGate &&
              report.attributionGate.reason !== "excess_dispersion" &&
              report.attributionGate.excessDispersion != null &&
              report.attributionGate.excessDispersion <= 0.02
              ? loc === "zh-CN"
                ? "按 r 深度复核 (+30 次) 确认归因"
                : "Press r for deep confirm (+30 calls) to confirm attribution"
              : loc === "zh-CN"
                ? "按 r 深度复核 (+30 次) 复核路由特征"
                : "Press r for deep confirm (+30 calls)"
            : loc === "zh-CN"
              ? "按 r 深度复核 (+30 次) 锁定真实模型"
              : "Press r for deep confirm (+30 calls)"
        : undefined;
      bodyLines.push(
        ...renderMasterDetail({
          cols,
          innerCols,
          splitMinCols: 96,
          leftRatio: 0.50,
          budget: remBudget,
          detailOpen: false,
          divider,
          renderMaster: (w, bud) =>
            renderVerdictOverviewPanel({
              verdict: report.verdict,
              headline: report.headline,
              score: report.matchScore,
              sameModelVariant: report.sameModelVariant,
              alwaysShowIcon: false,
              claimedModel:
                formatModelBindingLine(report.modelBinding, loc) ??
                report.claimedModelResolved?.modelId ??
                report.claimedModelInput,
              stageLabel,
              nextActionHint,
              summary: report.summary,
              anomalies: report.anomalies,
              distance: dist,
              tauMid: report.thresholdUsed.tauMid,
              metricName,
              width: w,
              budget: bud,
              ctx,
            }),
          renderDetail: (rightW, bud) =>
            renderLeaderboard({
              candidates: report.topCandidates,
              verdict: report.verdict,
              claimedModelId: report.claimedModelResolved?.modelId ?? report.claimedModelInput,
              metric: report.thresholdUsed.metric,
              attributionTentative: report.verdict !== "match" && report.attributionConfirmed === false,
              attributionGate: report.attributionGate,
              locale: loc,
              colorMode: mode,
              theme,
              limit: Math.max(3, Math.min(8, bud - 1)),
              maxWidth: rightW,
              maxHeight: bud,
            }).split("\n"),
        })
      );
    } else if (state.resultTab === 1) {
      const prioritizeDivergent = report.verdict === "mismatch" || report.verdict === "suspicious";
      bodyLines.push(
        ...renderColorDnaStrip({
          queryCells,
          refCells,
          candCells,
          refLabel: refModel?.id ?? "REF",
          queryLabel: loc === "zh-CN" ? "实测接口" : "Measured",
          candLabel: top1Model?.id,
          locale: loc,
          colorMode: mode,
          theme,
          maxProbes: 10,
          maxWidth: innerCols,
          maxHeight: remBudget,
          prioritizeDivergent,
          twoColumn: cols >= 106 && remBudget < 12,
          tauMid: report.thresholdUsed.tauMid,
        }).split("\n")
      );
    } else if (state.resultTab === 2) {
      const shared = refCells ? Object.keys(queryCells).filter((k) => k in refCells) : Object.keys(queryCells);
      const refPts = refCells ? extractRgb100PointsFromCells(refCells, "ref", shared.length > 0 ? shared : undefined) : [];
      const qPts = extractRgb100PointsFromCells(queryCells, "query");
      if (state.cube3d?.active) {
        bodyLines.push(
          ...renderBraille3dCube({
            refPoints: refPts,
            queryPoints: qPts,
            refLabel: refModel ? `${loc === "zh-CN" ? "声称参考" : "Ref"} (${refModel.id})` : "Ref",
            queryLabel: loc === "zh-CN" ? "实测接口" : "Measured Endpoint",
            yaw: state.cube3d.yaw,
            pitch: state.cube3d.pitch,
            autoRotate: state.cube3d.auto,
            locale: loc,
            colorMode: mode,
            theme,
            maxWidth: innerCols,
            maxHeight: remBudget,
          }).split("\n")
        );
      } else {
        bodyLines.push(
          ...renderBrailleRgbProjections({
            refPoints: refPts,
            queryPoints: qPts,
            refLabel: refModel ? `${loc === "zh-CN" ? "声称参考" : "Ref"} (${refModel.id})` : "Ref",
            queryLabel: loc === "zh-CN" ? "实测接口" : "Measured Endpoint",
            locale: loc,
            colorMode: mode,
            theme,
            maxWidth: innerCols,
            maxHeight: remBudget,
          }).split("\n")
        );
      }
    } else if (state.resultTab === 3) {
      const limit = Math.max(2, Math.min(10, remBudget));
      bodyLines.push(
        ...renderLeaderboard({
          candidates: report.topCandidates,
          verdict: report.verdict,
          claimedModelId: report.claimedModelResolved?.modelId ?? report.claimedModelInput,
          metric: report.thresholdUsed.metric,
          attributionTentative: report.verdict !== "match" && report.attributionConfirmed === false,
          attributionGate: report.attributionGate,
          locale: loc,
          colorMode: mode,
          theme,
          limit,
          maxWidth: innerCols,
          maxHeight: remBudget,
        }).split("\n")
      );
    } else if (state.resultTab === 4 && targetCand) {
      bodyLines.push(
        ...renderScientificMetricsBlock(
          targetCand.metrics,
          report.permutationPValue,
          report.queryStats,
          loc,
          mode,
          theme,
          innerCols
        ).split("\n")
      );
    } else if (state.resultTab === 5) {
      bodyLines.push(
        ...renderSwatchBookGrid({
          samples,
          locale: loc,
          colorMode: mode,
          theme,
          maxWidth: innerCols,
          maxHeight: remBudget,
        }).split("\n")
      );
    }
  } else if (state.screen === "compare_result" && state.activeCompareResult) {
    const cr = state.activeCompareResult;
    const { report } = cr;
    const cTabs: TabSpec[] =
      loc === "zh-CN"
        ? [
            { wide: "1:总览" },
            { wide: "2:色带对照", medium: "2:色带" },
            { wide: "3:RGB 投影", medium: "3:RGB" },
            { wide: "4:指标" },
          ]
        : [
            { wide: "1:Overview", compact: "1:Sum" },
            { wide: "2:Color Strip", compact: "2:Strip" },
            { wide: "3:RGB Projection", compact: "3:RGB" },
            { wide: "4:Metrics", compact: "4:Stats" },
          ];
    bodyLines.push(renderTabBar(cTabs, state.compareTab, cols, ctx));
    if (bodyBudget >= 12) bodyLines.push("");

    const remBudget = Math.max(2, bodyBudget - bodyLines.length);
    const cellsA = cr.samplesA.length > 0 ? groupSamplesByCell(cr.samplesA, 1.0) : {};
    const cellsB = cr.samplesB.length > 0 ? groupSamplesByCell(cr.samplesB, 1.0) : {};
    const shared = Object.keys(cellsA).filter((k) => k in cellsB);
    const prioritizeDivergent = report.verdict === "different_model" || report.verdict === "drifted";

    if (state.compareTab === 0) {
      const dist = report.metrics.u_reg_clipped ?? report.metrics.energy_reg;
      const metricName = report.metrics.u_reg_clipped != null ? "u_reg_clipped" : "energy_reg";
      bodyLines.push(
        ...renderMasterDetail({
          cols,
          innerCols,
          splitMinCols: 96,
          leftRatio: 0.54,
          budget: remBudget,
          detailOpen: false,
          divider,
          renderMaster: (w, bud) =>
            renderVerdictOverviewPanel({
              verdict: report.verdict,
              headline: report.headline,
              score: report.similarityScore,
              alwaysShowIcon: true,
              summary: report.summary,
              anomalies: report.anomalies,
              distance: dist,
              tauMid: report.thresholdTauMid,
              metricName,
              width: w,
              budget: bud,
              ctx,
            }),
          renderDetail: (rightW, bud) =>
            renderColorDnaStrip({
              refCells: cellsA,
              queryCells: cellsB,
              refLabel: cr.labelA,
              queryLabel: cr.labelB,
              locale: loc,
              colorMode: mode,
              theme,
              maxProbes: Math.max(3, Math.min(8, bud - 2)),
              maxWidth: rightW,
              maxHeight: bud,
              prioritizeDivergent,
              tauMid: report.thresholdTauMid,
            }).split("\n"),
        })
      );
    } else if (state.compareTab === 1) {
      bodyLines.push(
        ...renderColorDnaStrip({
          refCells: cellsA,
          queryCells: cellsB,
          refLabel: cr.labelA,
          queryLabel: cr.labelB,
          locale: loc,
          colorMode: mode,
          theme,
          maxProbes: 10,
          maxWidth: innerCols,
          maxHeight: remBudget,
          prioritizeDivergent,
          twoColumn: cols >= 106 && remBudget < 12,
          tauMid: report.thresholdTauMid,
        }).split("\n")
      );
    } else if (state.compareTab === 2) {
      const ptsA = extractRgb100PointsFromCells(cellsA, "ref", shared.length > 0 ? shared : undefined);
      const ptsB = extractRgb100PointsFromCells(cellsB, "query", shared.length > 0 ? shared : undefined);
      bodyLines.push(
        ...renderBrailleRgbProjections({
          refPoints: ptsA,
          queryPoints: ptsB,
          refLabel: `A (${cr.labelA})`,
          queryLabel: `B (${cr.labelB})`,
          locale: loc,
          colorMode: mode,
          theme,
          maxWidth: innerCols,
          maxHeight: remBudget,
        }).split("\n")
      );
    } else if (state.compareTab === 3) {
      bodyLines.push(
        ...renderScientificMetricsBlock(
          report.metrics,
          report.permutationPValue,
          null,
          loc,
          mode,
          theme,
          innerCols
        ).split("\n")
      );
      if (remBudget - bodyLines.length >= 4) {
        const validA = cr.samplesA.filter((s) => s.parsed?.status === "valid").length;
        const validB = cr.samplesB.filter((s) => s.parsed?.status === "valid").length;
        const pctA = cr.samplesA.length > 0 ? Math.round((validA / cr.samplesA.length) * 100) : 0;
        const pctB = cr.samplesB.length > 0 ? Math.round((validB / cr.samplesB.length) * 100) : 0;
        const latA = computeMedianLatencyMs(cr.samplesA);
        const latB = computeMedianLatencyMs(cr.samplesB);
        const latAStr = latA != null ? `${Math.round(latA)}ms` : "--";
        const latBStr = latB != null ? `${Math.round(latB)}ms` : "--";
        bodyLines.push("");
        bodyLines.push(
          styleText(
            loc === "zh-CN" ? `▸ 双端采样统计 (重合单元=${shared.length})` : `▸ A/B Sampling Summary (SharedCells=${shared.length})`,
            mode,
            { ...pal.primary, bold: true }
          )
        );
        const lineA =
          loc === "zh-CN"
            ? `  接口 A (${cr.labelA}): 有效=${validA}/${cr.samplesA.length} (${pctA}%) · 中位延迟=${latAStr}`
            : `  Endpoint A (${cr.labelA}): valid=${validA}/${cr.samplesA.length} (${pctA}%) · medianLatency=${latAStr}`;
        const lineB =
          loc === "zh-CN"
            ? `  接口 B (${cr.labelB}): 有效=${validB}/${cr.samplesB.length} (${pctB}%) · 中位延迟=${latBStr}`
            : `  Endpoint B (${cr.labelB}): valid=${validB}/${cr.samplesB.length} (${pctB}%) · medianLatency=${latBStr}`;
        for (const wl of wrapPlainText(lineA, Math.max(24, innerCols - 2), 2)) {
          bodyLines.push(styleText(`  ${wl}`, mode, pal.muted));
        }
        for (const wl of wrapPlainText(lineB, Math.max(24, innerCols - 2), 2)) {
          bodyLines.push(styleText(`  ${wl}`, mode, pal.muted));
        }
      }
    }
  } else if (state.screen === "library" && state.library) {
    const filtered = getFilteredLibraryModels(state);
    const clampedIdx = Math.min(state.libIndex, Math.max(0, filtered.length - 1));
    const searchBar = state.libEditingSearch
      ? styleText(`  / ${loc === "zh-CN" ? "搜索" : "Search"}: ${state.libSearch}_`, mode, {
          ...pal.warning,
          bold: true,
        })
      : styleText(
          `  / ${loc === "zh-CN" ? "搜索" : "Search"}: ${state.libSearch || (loc === "zh-CN" ? "(按 / 筛选)" : "(/ filter)")} [${filtered.length}/${state.library.models.length}]`,
          mode,
          pal.muted
        );
    const selectedModel: ReferenceModel | undefined = filtered[clampedIdx];

    bodyLines.push(
      ...renderMasterDetail({
        cols,
        innerCols,
        splitMinCols: 94,
        leftRatio: 0.46,
        budget: bodyBudget,
        detailOpen: Boolean(state.libDetailOpen) && Boolean(selectedModel) && !state.libEditingSearch,
        allowWideDetail: true,
        divider,
        renderMaster: (w, bud) => {
          const out: string[] = [searchBar];
          if (bud >= 10) out.push("");
          const listCap = Math.max(1, bud - out.length);
          const swCount = w >= 80 ? 6 : w >= 48 ? 4 : 3;
          const showVendor = w >= 66;
          const vendorCols = showVendor ? 13 : 0;
          const nameCol = Math.max(14, w - 4 - swCount * 2 - 2 - vendorCols);
          out.push(
            ...renderSelectableList({
              items: filtered,
              selectedIndex: clampedIdx,
              budget: listCap,
              ctx,
              emptyLines: [
                styleText(
                  loc === "zh-CN" ? "  (未匹配到任何指纹模型，按 / 修改搜索词)" : "  (No matching models; press / to edit search)",
                  mode,
                  pal.muted
                ),
              ],
              renderRow: (m, _idx, sel) => {
                const sw = m.signatureSwatches.slice(0, swCount).map((hx) => renderSwatchBlock(hx, mode)).join("");
                const vendorPart = showVendor ? ` ${styleText(truncateVisible(m.vendor, 12), mode, pal.muted)}` : "";
                return `${padVisible(styleText(truncateVisible(m.id, nameCol - 1), mode, sel ? pal.selected : pal.secondary), nameCol)} ${padVisible(sw, swCount * 2 + 1)}${vendorPart}`;
              },
            })
          );
          return out;
        },
        renderDetail: (w, bud, isDrillDown) => {
          if (!selectedModel) return [];
          const hdr = isDrillDown
            ? renderBreadcrumb([loc === "zh-CN" ? "指纹库" : "Library", selectedModel.id], ctx, w)
            : undefined;
          return renderModelDetailPanel({
            model: selectedModel,
            width: w,
            budget: bud,
            ctx,
            tabbed: isDrillDown,
            activeTab: state.libDetailTab ?? 0,
            headerLine: hdr,
          });
        },
      })
    );
  } else if (state.screen === "endpoints") {
    const ed = state.endpointEditor;
    const noticeText = getOfflineNoticeText(loc);
    const dbDisplay = formatDisplayStorePath(state.endpointStorePath);

    if (ed.open) {
      bodyLines.push(
        renderBreadcrumb(
          [
            loc === "zh-CN" ? "端点与密钥库" : "Endpoints",
            ed.editingId
              ? loc === "zh-CN" ? `编辑 (${ed.name || ed.editingId})` : `Edit (${ed.name || ed.editingId})`
              : loc === "zh-CN" ? "新建离线端点" : "New Endpoint",
          ],
          ctx,
          innerCols
        )
      );
      for (const wl of wrapPlainText(`ℹ ${noticeText}`, Math.max(20, innerCols - 2), 4)) {
        bodyLines.push(styleText(`  ${wl}`, mode, pal.accent));
      }
      if (bodyBudget - bodyLines.length >= 8) {
        bodyLines.push(
          styleText(
            `  ${loc === "zh-CN" ? "本地数据库" : "Local DB"}: ${truncateVisible(dbDisplay, Math.max(12, innerCols - 16))}`,
            mode,
            pal.muted
          )
        );
        bodyLines.push("");
      }

      const remBudget = Math.max(2, bodyBudget - bodyLines.length);
      const protoDisplay = formatProtocolLabel(ed.protocol, loc);
      const fields: FormFieldRow[] = [
        { label: loc === "zh-CN" ? "端点名称" : "Name    ", raw: ed.name, display: ed.name || "(empty)", kind: "text" },
        { label: "Base URL", raw: ed.url, display: ed.url ? redactUrlCredentials(ed.url) : "(empty)", kind: "text" },
        { label: "API Key ", raw: ed.key, display: ed.key ? maskSecret(ed.key) : "(empty)", kind: "text" },
        { label: loc === "zh-CN" ? "接口协议" : "Protocol", raw: protoDisplay, display: protoDisplay, kind: "cycle" },
        {
          label: loc === "zh-CN" ? "默认模型" : "Model   ",
          raw: ed.defaultModel,
          display: ed.defaultModel || (loc === "zh-CN" ? "(可选)" : "(optional)"),
          kind: "text",
        },
        { label: "", raw: "", display: loc === "zh-CN" ? "[ 保存到本地数据库 ]" : "[ Save to Local DB ]", kind: "action" },
      ];

      bodyLines.push(
        ...renderMasterDetail({
          cols,
          innerCols,
          splitMinCols: 92,
          leftRatio: 0.56,
          budget: remBudget,
          detailOpen: false,
          divider,
          renderMaster: (w, bud) =>
            renderFormFields({
              fields,
              focusIndex: ed.focusIndex,
              editing: ed.editing,
              labelWidth: 10,
              valCap: Math.max(10, w - 16),
              budget: bud,
              ctx,
            }),
          renderDetail: (rightW, bud) => {
            const matched =
              state.library && ed.defaultModel.trim()
                ? resolveReferenceModel(state.library, ed.defaultModel.trim())
                : null;
            const rightLines: string[] = [];
            if (matched) {
              rightLines.push(
                styleText(
                  loc === "zh-CN" ? `✓ 关联参考模型: ${matched.id}` : `✓ Matched Baseline: ${matched.id}`,
                  mode,
                  { ...pal.success, bold: true }
                )
              );
              const sw = matched.signatureSwatches.slice(0, 6).map((hx) => renderSwatchBlock(hx, mode, hx)).join(" ");
              rightLines.push(truncateAnsi(sw, rightW));
              if (bud >= 7) rightLines.push("");
            } else {
              rightLines.push(renderSectionHeader(loc === "zh-CN" ? "离线存储说明" : "Offline Storage", ctx, true));
            }
            rightLines.push(
              ...wrapPlainText(
                loc === "zh-CN"
                  ? `文件权限限定为当前用户只读可写 (0600)，支持在 check/compare 向导按 p 一键载入，或用 CLI 参数 --endpoint "${ed.name.trim() || "prod"}" 调用。`
                  : `Stored locally with 0600 permissions. Press p in Check/Compare wizards to load, or pass --endpoint "${ed.name.trim() || "prod"}" via CLI.`,
                rightW,
                5
              ).map((l) => styleText(l, mode, pal.secondary))
            );
            return rightLines;
          },
        })
      );
    } else {
      const count = state.savedEndpoints.length;
      const clampedIdx = Math.min(state.endpointIndex, Math.max(0, count - 1));
      const selected = state.savedEndpoints[clampedIdx];
      const showDetail = cols < 92 && Boolean(state.endpointDetailOpen) && Boolean(selected);

      bodyLines.push(
        showDetail && selected
          ? renderBreadcrumb([loc === "zh-CN" ? "离线端点与密钥库" : "Endpoints", selected.name], ctx, innerCols)
          : renderSectionHeader(
              loc === "zh-CN" ? `离线端点与密钥库 (${count})` : `Offline Endpoints & Keys (${count})`,
              ctx
            )
      );
      for (const wl of wrapPlainText(`ℹ ${noticeText}`, Math.max(20, innerCols - 2), 4)) {
        bodyLines.push(styleText(`  ${wl}`, mode, pal.accent));
      }
      if (bodyBudget - bodyLines.length >= 5) {
        bodyLines.push(
          styleText(
            `  ${loc === "zh-CN" ? "本地数据库" : "Local DB"}: ${truncateVisible(dbDisplay, Math.max(12, innerCols - 16))}`,
            mode,
            pal.muted
          )
        );
        if (bodyBudget - bodyLines.length >= 6) bodyLines.push("");
      }

      const remBudget = Math.max(2, bodyBudget - bodyLines.length);
      bodyLines.push(
        ...renderMasterDetail({
          cols,
          innerCols,
          splitMinCols: 92,
          leftRatio: 0.54,
          budget: remBudget,
          detailOpen: showDetail,
          divider,
          renderMaster: (w, bud) => {
            const nameW = w >= 46 ? 18 : 13;
            const showUrl = w >= 44;
            return renderSelectableList({
              items: state.savedEndpoints,
              selectedIndex: clampedIdx,
              budget: bud,
              ctx,
              emptyLines: wrapPlainText(
                loc === "zh-CN"
                  ? "暂无已保存端点。按 n 新建，或在验证/对照向导按 w 快速保存。"
                  : "No saved endpoints yet. Press n to add one, or press w inside Check/Compare wizards.",
                Math.max(16, w - 4),
                3
              ).map((l) => styleText(`  ${l}`, mode, pal.muted)),
              renderRow: (ep, _idx, sel) => {
                const isDef = ep.id === state.defaultEndpointId;
                const star = isDef ? "★ " : "  ";
                const masked = ep.key ? maskSecret(ep.key) : loc === "zh-CN" ? "(空)" : "(none)";
                const safeEpUrl = redactUrlCredentials(ep.url);
                const extra = showUrl
                  ? ` ${styleText(padVisible(truncateVisible(masked, 13), 14), mode, pal.muted)} ${styleText(truncateVisible(safeEpUrl, Math.max(8, w - nameW - 22)), mode, pal.muted)}`
                  : ` ${styleText(truncateVisible(masked, Math.max(8, w - nameW - 10)), mode, pal.muted)}`;
                return `${star}${padVisible(styleText(truncateVisible(ep.name, nameW - 1), mode, sel ? pal.selected : pal.secondary), nameW)}${extra}`;
              },
            });
          },
          renderDetail: (w, bud, isDrillDown) => {
            if (selected) {
              return renderEndpointDetailPanel({
                endpoint: selected,
                isDefault: selected.id === state.defaultEndpointId,
                width: w,
                budget: bud,
                ctx,
                headerLine: isDrillDown
                  ? styleText(
                      `  ${selected.id === state.defaultEndpointId ? (loc === "zh-CN" ? "★ 默认端点" : "★ Default endpoint") : loc === "zh-CN" ? "○ 已保存端点" : "○ Saved endpoint"} · ${selected.name}`,
                      mode,
                      selected.id === state.defaultEndpointId ? { ...pal.success, bold: true } : { ...pal.primary, bold: true }
                    )
                  : undefined,
              });
            }
            return [
              renderSectionHeader(loc === "zh-CN" ? "快速开始" : "Getting Started", ctx, true),
              ...wrapPlainText(
                loc === "zh-CN"
                  ? "按 n 添加常用 API 端点与密钥，后续可直接通过默认预填、w/p 快捷键或 CLI --endpoint 复用。"
                  : "Press n to save your API endpoints and keys locally for one-key prefill in TUI or `--endpoint` in CLI.",
                w,
                4
              ).map((l) => styleText(l, mode, pal.secondary)),
            ];
          },
        })
      );
    }
  } else if (state.screen === "about") {
    const about = getAboutInfo(loc);
    bodyLines.push(styleText(`▸ ${about.title}`, mode, { ...pal.primary, bold: true }));
    if (bodyBudget >= 8) bodyLines.push("");
    for (const row of [about.authorLine, about.doiLine, about.licenseLine]) {
      for (const wl of wrapPlainText(row, Math.max(20, innerCols - 4), 2)) {
        bodyLines.push(`  ${styleText(wl, mode, pal.secondary)}`);
      }
    }
    if (bodyBudget >= 9) {
      bodyLines.push("");
      bodyLines.push(
        `  ${styleText(`${loc === "zh-CN" ? "当前版本" : "Version"}: v1.0.0`, mode, pal.muted)}`
      );
      bodyLines.push(
        `  ${styleText(
          `${loc === "zh-CN" ? "本地数据目录" : "Local Data Dir"}: ${truncateVisible(formatDisplayStorePath(getHueprintHome()), Math.max(12, innerCols - 18))}`,
          mode,
          pal.muted
        )}`
      );
      for (const pl of wrapPlainText(about.privacyLine, Math.max(20, innerCols - 4), 3)) {
        bodyLines.push(`  ${styleText(pl, mode, pal.muted)}`);
      }
    }
  } else if (state.screen === "web") {
    bodyLines.push(
      styleText(
        loc === "zh-CN" ? "▸ WebUI 本地服务运行中" : "▸ Local WebUI Server Running",
        mode,
        { ...pal.success, bold: true }
      )
    );
    if (bodyBudget >= 4) bodyLines.push("");
    bodyLines.push(
      `  URL: ${styleText(state.webInfo?.url ?? "http://127.0.0.1:4173", mode, { ...pal.accent, bold: true })}`
    );
  }

  let finalBody = bodyLines;
  if (finalBody.length > bodyBudget) {
    finalBody = finalBody.slice(0, bodyBudget);
    finalBody[bodyBudget - 1] = styleText("  …", mode, pal.muted);
  }

  const topPart = [...headerLines, ...alertLines, ...finalBody];
  const fillerCount = Math.max(spacer, rows - topPart.length - footerLines.length);
  const frame = [...topPart, ...Array(fillerCount).fill(""), ...footerLines];
  if (frame.length > rows) {
    frame.length = rows;
  }

  return frame.map((line) => truncateAnsi(line, cols));
}

export async function runTui(options: { locale?: Locale; theme?: TerminalTheme } = {}): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write(
      "HuePrint interactive TUI requires a TTY terminal. Run `hueprint --help` for non-interactive CLI commands.\n"
    );
    return;
  }

  const envDef = getEnvDefaults();
  const [demosData, libData, epStore] = await Promise.all([
    loadDemoScenarios(),
    loadMergedLibrary(),
    loadEndpointStore(),
  ]);
  const defaultEp =
    (epStore.defaultEndpointId
      ? epStore.endpoints.find((ep) => ep.id === epStore.defaultEndpointId)
      : undefined) ?? epStore.endpoints[0];
  const hasExplicitEnvUrl = Boolean(process.env.HUEPRINT_BASE_URL || process.env.OPENAI_BASE_URL);
  const initUrl = !hasExplicitEnvUrl && defaultEp ? defaultEp.url : envDef.url;
  const initKey = !envDef.key && defaultEp ? defaultEp.key : envDef.key;
  const initProto: ApiProtocol = !hasExplicitEnvUrl && defaultEp ? defaultEp.protocol : "auto";
  const initModel = !hasExplicitEnvUrl && defaultEp?.defaultModel ? defaultEp.defaultModel : "gpt-4o";

  const state: TuiState = {
    screen: "home",
    locale: options.locale ?? "zh-CN",
    colorMode: detectColorMode(true),
    theme: options.theme ?? detectTerminalThemeSync(),
    homeIndex: 0,
    demoIndex: 0,
    demos: demosData.scenarios,
    library: libData,
    libSearch: "",
    libEditingSearch: false,
    libIndex: 0,
    libDetailOpen: false,
    libDetailTab: 0,
    checkForm: {
      url: initUrl,
      key: initKey,
      model: initModel,
      claimed: "",
      claimedManual: false,
      protocol: initProto,
      mode: "quick",
      focusIndex: 2,
      editing: false,
    },
    checkPreviewOpen: false,
    checkPreviewTab: 0,
    compareForm: {
      aUrl: initUrl,
      aKey: initKey,
      aModel: initModel,
      aProtocol: initProto,
      bUrl: initUrl,
      bKey: initKey,
      bModel: initModel,
      bProtocol: initProto,
      mode: "quick",
      focusIndex: 0,
      editing: false,
    },
    compareSubView: "menu",
    compareMenuIndex: 0,
    compareSubFocus: 0,
    savedEndpoints: epStore.endpoints,
    defaultEndpointId: epStore.defaultEndpointId,
    endpointStorePath: getEndpointStorePath(),
    endpointIndex: 0,
    endpointDetailOpen: false,
    endpointDeleteConfirmId: null,
    endpointEditor: {
      open: false,
      editingId: null,
      name: "",
      url: "https://api.openai.com/v1",
      key: "",
      protocol: "auto",
      defaultModel: "",
      focusIndex: 0,
      editing: false,
      returnScreen: null,
    },
    demoDetailOpen: false,
    probingTitle: "",
    probingSamples: [],
    probingProgress: { completed: 0, total: 30, valid: 0, invalid: 0, failed: 0, elapsedMs: 0 },
    activeResult: null,
    activeCompareResult: null,
    resultTab: 0,
    compareTab: 0,
    cube3d: { active: false, yaw: -0.75, pitch: 0.42, auto: true },
    statusMessage: "",
    errorMessage: "",
    webInfo: null,
  };

  let activeAbort: AbortController | null = null;
  let cleanedUp = false;
  let exitResolver: (() => void) | null = null;
  const cubeTimer = setInterval(() => {
    if (!cleanedUp && state.screen === "result" && state.resultTab === 2 && state.cube3d?.active && state.cube3d.auto) {
      state.cube3d.yaw += 0.06;
      render();
    }
  }, 95);

  const getViewport = () => ({
    cols: process.stdout.columns || 80,
    rows: process.stdout.rows || 24,
  });

  const enterAltScreen = () => {
    process.stdout.write("\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H");
  };

  const render = () => {
    const lines = renderTuiFrame(state, getViewport());
    process.stdout.write("\x1b[H\x1b[2J" + lines.join("\n"));
  };

  const onResize = () => {
    if (!cleanedUp) {
      render();
    }
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(cubeTimer);
    process.stdout.off("resize", onResize);
    try {
      activeAbort?.abort();
    } catch {
      // ignore
    }
    try {
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
      process.stdin.pause();
    } catch {
      // ignore
    }
    process.stdout.write("\x1b[?25h\x1b[?1049l");
  };

  const startDemoRun = async (scenario: DemoScenario) => {
    state.screen = "probing";
    state.errorMessage = "";
    state.statusMessage = "";
    state.probingTitle =
      state.locale === "zh-CN"
        ? `实时回放演示: ${scenario.title["zh-CN"]} (${scenario.claimedModel})`
        : `Streaming Demo: ${scenario.title["en-US"]} (${scenario.claimedModel})`;
    state.probingSamples = [];
    state.probingProgress = {
      completed: 0,
      total: scenario.stage1Samples.length,
      valid: 0,
      invalid: 0,
      failed: 0,
      elapsedMs: 0,
    };
    render();

    const res = await runDemo({
      scenario: scenario.kind,
      stage: 1,
      instant: false,
      locale: state.locale,
      onSample: (s, prog) => {
        state.probingSamples.push(s);
        const lats = state.probingSamples
          .map((x) => x.latency_ms)
          .filter((v): v is number => v != null && Number.isFinite(v));
        const avgLat = lats.length > 0 ? lats.reduce((a, b) => a + b, 0) / lats.length : null;
        state.probingProgress = {
          ...prog,
          avgLatencyMs: avgLat,
        };
        render();
      },
    });

    state.activeResult = {
      report: res.report,
      samples: res.samples,
      demoScenario: res.scenario,
      stage: 1,
    };
    state.resultTab = 0;
    state.screen = "result";
    render();
  };

  const startLiveCheckRun = async () => {
    const f = state.checkForm;
    if (!f.model.trim()) {
      state.errorMessage = state.locale === "zh-CN" ? "请填写模型名称" : "Model name is required";
      render();
      return;
    }
    state.screen = "probing";
    state.errorMessage = "";
    state.statusMessage = "";
    state.probingTitle =
      state.locale === "zh-CN" ? `正在探测 ${f.model} (${f.mode})...` : `Probing ${f.model} (${f.mode})...`;
    state.probingSamples = [];
    state.probingProgress = {
      completed: 0,
      total: getPresetScheduleSpec(f.mode).expectedCalls,
      valid: 0,
      invalid: 0,
      failed: 0,
      elapsedMs: 0,
    };
    render();

    activeAbort = new AbortController();
    let failedCount = 0;
    let firstError: Error | null = null;
    try {
      const target = resolveEndpointFromEnv({
        url: f.url,
        key: f.key,
        model: f.model,
        protocol: f.protocol,
      });
      const collectRes = await collectProbes({
        target,
        preset: f.mode,
        concurrency: 6,
        signal: activeAbort.signal,
        onError: (err) => {
          failedCount++;
          if (!firstError) firstError = err;
        },
        onSample: (s, prog) => {
          state.probingSamples.push(s);
          const lats = state.probingSamples
            .map((x) => x.latency_ms)
            .filter((v): v is number => v != null && Number.isFinite(v));
          const avgLat = lats.length > 0 ? lats.reduce((a, b) => a + b, 0) / lats.length : null;
          state.probingProgress = {
            ...prog,
            failed: failedCount,
            avgLatencyMs: avgLat,
          };
          render();
        },
      });
      if (collectRes.aborted) {
        state.screen = "check_wizard";
        state.statusMessage = state.locale === "zh-CN" ? "已取消探测" : "Probe aborted";
        render();
        return;
      }
      if (collectRes.samples.length === 0 && collectRes.failedCount > 0 && firstError) {
        state.screen = "check_wizard";
        state.errorMessage = redactSecrets((firstError as Error).message, [f.key]);
        render();
        return;
      }
      const [library, thresholds] = await Promise.all([loadMergedLibrary(), loadThresholds()]);
      state.library = library;
      const modelBinding = computeCheckBinding(
        library.models,
        f.model,
        f.claimed,
        f.claimedManual
      );
      const claimedModel = modelBinding.claimedModelId ?? f.model.trim();
      const report = await verifyEndpoint({
        claimedModel,
        modelBinding,
        samples: collectRes.samples,
        locale: state.locale,
        library,
        thresholds,
        topK: 10,
      });
      state.activeResult = {
        report,
        samples: collectRes.samples,
        stage: 1,
        targetConfig: {
          url: f.url,
          key: f.key,
          model: f.model,
          claimed: f.claimed,
          claimedManual: f.claimedManual,
          protocol: f.protocol,
        },
      };
      state.resultTab = 0;
      state.screen = "result";
      render();
    } catch (err) {
      state.screen = "check_wizard";
      state.errorMessage = redactSecrets(err instanceof Error ? err.message : String(err), [f.key]);
      render();
    } finally {
      activeAbort = null;
    }
  };

  const startStage2Confirm = async () => {
    if (!state.activeResult) return;
    const prev = state.activeResult;
    if (prev.stage === 2) {
      state.statusMessage =
        state.locale === "zh-CN" ? "已完成 Stage-2 深度复核" : "Stage-2 confirmation already completed";
      render();
      return;
    }
    if (prev.demoScenario) {
      state.screen = "probing";
      state.probingTitle =
        state.locale === "zh-CN"
          ? `Stage-2 深度复核: ${prev.demoScenario.claimedModel}`
          : `Stage-2 Confirmation: ${prev.demoScenario.claimedModel}`;
      state.probingSamples = [];
      state.probingProgress = {
        completed: 0,
        total: prev.demoScenario.stage2Samples.length || 30,
        valid: 0,
        invalid: 0,
        failed: 0,
        elapsedMs: 0,
      };
      render();

      const res = await runDemo({
        scenario: prev.demoScenario.kind,
        stage: 2,
        instant: false,
        locale: state.locale,
        onSample: (s, prog) => {
          state.probingSamples.push(s);
          state.probingProgress = prog;
          render();
        },
      });
      state.activeResult = {
        report: res.report,
        samples: res.samples,
        demoScenario: res.scenario,
        stage: 2,
      };
      state.screen = "result";
      state.statusMessage = state.locale === "zh-CN" ? "Stage-2 深度复核完成" : "Stage-2 confirmation complete";
      render();
      return;
    }

    if (prev.targetConfig) {
      const cfg = prev.targetConfig;
      const stage2Preset = resolveStage2Preset(undefined, prev.samples);
      const stage2Total = getPresetScheduleSpec(stage2Preset).expectedCalls;
      state.screen = "probing";
      state.probingTitle =
        state.locale === "zh-CN"
          ? `Stage-2 追加探测 (+${stage2Total}次): ${cfg.model}`
          : `Stage-2 Deep Confirm (+${stage2Total} calls): ${cfg.model}`;
      state.probingSamples = [...prev.samples];
      state.probingProgress = {
        completed: 0,
        total: stage2Total,
        valid: 0,
        invalid: 0,
        failed: 0,
        elapsedMs: 0,
      };
      render();
      activeAbort = new AbortController();
      try {
        const target = resolveEndpointFromEnv(cfg);
        const s2 = await collectProbes({
          target,
          preset: stage2Preset,
          concurrency: 6,
          signal: activeAbort.signal,
          onSample: (s, prog) => {
            state.probingSamples.push(s);
            state.probingProgress = prog;
            render();
          },
        });
        if (s2.aborted) {
          state.screen = "result";
          render();
          return;
        }
        const mergedSamples = [...prev.samples, ...s2.samples];
        const [library, thresholds] = await Promise.all([loadMergedLibrary(), loadThresholds()]);
        const modelBinding = computeCheckBinding(
          library.models,
          cfg.model,
          cfg.claimed,
          cfg.claimedManual
        );
        const claimedModel = modelBinding.claimedModelId ?? cfg.model.trim();
        const report = await verifyEndpoint({
          claimedModel,
          modelBinding,
          samples: mergedSamples,
          locale: state.locale,
          library,
          thresholds,
          stage: "stage2",
          topK: 10,
        });
        state.activeResult = {
          report,
          samples: mergedSamples,
          stage: 2,
          targetConfig: cfg,
        };
        state.screen = "result";
        state.statusMessage = state.locale === "zh-CN" ? "Stage-2 深度复核完成" : "Stage-2 confirmation complete";
        render();
      } catch (err) {
        state.screen = "result";
        state.errorMessage = redactSecrets(err instanceof Error ? err.message : String(err), [cfg.key]);
        render();
      } finally {
        activeAbort = null;
      }
    }
  };

  const startLiveCompareRun = async () => {
    const f = state.compareForm;
    if (!f.aModel.trim() || !f.bModel.trim()) {
      state.errorMessage = state.locale === "zh-CN" ? "请填写接口 A 与接口 B 的模型名称" : "Both Model A and Model B are required";
      render();
      return;
    }
    state.screen = "probing";
    state.errorMessage = "";
    state.statusMessage = "";
    state.probingTitle =
      state.locale === "zh-CN"
        ? `双接口并发对比: ${f.aModel} vs ${f.bModel}`
        : `Comparing ${f.aModel} vs ${f.bModel}`;
    state.probingSamples = [];
    const perSide = getPresetScheduleSpec(f.mode).expectedCalls;
    const totalCalls = perSide * 2;
    state.probingProgress = {
      completed: 0,
      total: totalCalls,
      valid: 0,
      invalid: 0,
      failed: 0,
      elapsedMs: 0,
    };
    render();
    const sideStats = {
      A: { completed: 0, total: perSide, valid: 0, invalid: 0, failed: 0, inTok: 0, outTok: 0 },
      B: { completed: 0, total: perSide, valid: 0, invalid: 0, failed: 0, inTok: 0, outTok: 0 },
    };
    const tCompareStart = performance.now();
    let failedCount = 0;
    let firstError: Error | null = null;
    activeAbort = new AbortController();
    try {
      const res = await runCompare({
        aUrl: f.aUrl,
        aKey: f.aKey,
        aModel: f.aModel,
        aProtocol: f.aProtocol,
        bUrl: f.bUrl,
        bKey: f.bKey,
        bModel: f.bModel,
        bProtocol: f.bProtocol,
        mode: f.mode,
        locale: state.locale,
        signal: activeAbort.signal,
        onError: (side, err) => {
          failedCount++;
          if (!firstError) {
            firstError = new Error(`[${side}] ${err.message}`);
          }
        },
        onSample: (side, s, prog) => {
          state.probingSamples.push(s);
          sideStats[side] = {
            completed: prog.completed,
            total: prog.total,
            valid: prog.valid,
            invalid: prog.invalid,
            failed: prog.failed,
            inTok: prog.estimatedInputTokens,
            outTok: prog.estimatedOutputTokens,
          };
          const lats = state.probingSamples
            .map((x) => x.latency_ms)
            .filter((v): v is number => v != null && Number.isFinite(v));
          const avgLat = lats.length > 0 ? lats.reduce((a, b) => a + b, 0) / lats.length : null;
          state.probingProgress = {
            completed: state.probingSamples.length,
            total: sideStats.A.total + sideStats.B.total,
            valid: sideStats.A.valid + sideStats.B.valid,
            invalid: sideStats.A.invalid + sideStats.B.invalid,
            failed: failedCount,
            elapsedMs: Math.round(performance.now() - tCompareStart),
            avgLatencyMs: avgLat,
          };
          render();
        },
      });
      if (res.collectA.aborted || res.collectB.aborted || activeAbort?.signal.aborted) {
        state.screen = "compare_wizard";
        state.statusMessage = state.locale === "zh-CN" ? "已取消对照" : "Comparison aborted";
        render();
        return;
      }
      if (
        (res.samplesA.length === 0 && res.collectA.failedCount > 0) ||
        (res.samplesB.length === 0 && res.collectB.failedCount > 0)
      ) {
        state.screen = "compare_wizard";
        state.errorMessage = redactSecrets(
          (firstError as Error | null)?.message ??
            (state.locale === "zh-CN" ? "对比请求全部失败，请检查接口配置" : "Endpoint probe requests failed"),
          [f.aKey, f.bKey]
        );
        render();
        return;
      }
      state.activeCompareResult = {
        report: res.report,
        samplesA: res.samplesA,
        samplesB: res.samplesB,
        labelA: f.aModel,
        labelB: f.bModel,
      };
      state.compareTab = 0;
      state.screen = "compare_result";
      render();
    } catch (err) {
      state.screen = "compare_wizard";
      state.errorMessage = redactSecrets(
        err instanceof Error ? err.message : String(err),
        [f.aKey, f.bKey]
      );
      render();
    } finally {
      activeAbort = null;
    }
  };

  const launchWebFromTui = async () => {
    try {
      const { startServer } = await import("../server/index.js");
      const handle = await startServer({
        port: 4173,
        host: "127.0.0.1",
        open: true,
        locale: state.locale,
      });
      const closeFn = async () => {
        await new Promise<void>((resolve) => handle.server.close(() => resolve()));
      };
      state.webInfo = { url: handle.url, close: closeFn };
      state.screen = "web";
      render();
    } catch (err) {
      state.errorMessage =
        state.locale === "zh-CN"
          ? `启动 WebUI 失败: ${err instanceof Error ? err.message : String(err)}`
          : `Failed to start WebUI: ${err instanceof Error ? err.message : String(err)}`;
      render();
    }
  };

  const toggleLocale = async () => {
    state.locale = state.locale === "zh-CN" ? "en-US" : "zh-CN";
    if (state.activeResult) {
      const [library, thresholds] = await Promise.all([loadMergedLibrary(), loadThresholds()]);
      state.activeResult.report = await verifyEndpoint({
        claimedModel: state.activeResult.report.claimedModelInput,
        modelBinding: state.activeResult.report.modelBinding,
        samples: state.activeResult.samples,
        locale: state.locale,
        library,
        thresholds,
        stage: state.activeResult.stage === 2 ? "stage2" : "auto",
        topK: 10,
      });
    }
    if (state.activeCompareResult) {
      const thresholds = await loadThresholds();
      state.activeCompareResult.report = await compareEndpoints({
        samplesA: state.activeCompareResult.samplesA,
        samplesB: state.activeCompareResult.samplesB,
        locale: state.locale,
        thresholds,
      });
    }
    render();
  };

  const cycleTheme = () => {
    state.theme = cycleListOption(THEMES, state.theme, 1);
    state.statusMessage =
      state.locale === "zh-CN"
        ? `已切换终端主题: ${formatThemeTag(state.theme, state.locale)}`
        : `Terminal theme: ${formatThemeTag(state.theme, state.locale)}`;
    render();
  };

  const quit = async () => {
    if (state.webInfo) {
      try {
        await state.webInfo.close();
      } catch {
        // ignore
      }
    }
    cleanup();
    exitResolver?.();
  };

  const onSig = () => {
    void quit();
  };

  const onKeypress = async (str: string, key: readline.Key) => {
    if (key?.sequence?.startsWith("\x1b]") || (!key?.name && typeof str === "string" && str.includes("\x1b]11;"))) {
      return;
    }

    if (key?.ctrl && key.name === "c") {
      await quit();
      return;
    }

    if (state.screen === "probing") {
      if (key?.name === "escape") {
        activeAbort?.abort();
      }
      return;
    }

    if (state.screen === "check_wizard" && state.checkForm.editing) {
      const f = state.checkForm;
      const keyName: "url" | "key" | "model" | "claimed" =
        f.focusIndex === 0
          ? "url"
          : f.focusIndex === 1
            ? "key"
            : f.focusIndex === 2
              ? "model"
              : "claimed";
      if (key?.name === "tab") {
        f.editing = false;
        f.focusIndex = key.shift ? (f.focusIndex + 6) % 7 : (f.focusIndex + 1) % 7;
        render();
        return;
      }
      if (key?.name === "escape" || key?.name === "return") {
        f.editing = false;
        render();
        return;
      }
      const curVal =
        keyName === "claimed"
          ? f.claimedManual
            ? f.claimed ?? ""
            : computeCheckBinding(state.library?.models ?? [], f.model, f.claimed, f.claimedManual)
                .claimedModelId ?? ""
          : f[keyName];
      const nextVal = applyTextEditKey(curVal, str, key);
      if (nextVal !== null) {
        if (keyName === "claimed") {
          f.claimed = nextVal;
          f.claimedManual = true;
        } else {
          f[keyName] = nextVal;
        }
        render();
      }
      return;
    }

    if (state.screen === "compare_wizard" && state.compareForm.editing) {
      const f = state.compareForm;
      const isNarrow = getViewport().cols < 92;
      if (isNarrow && (state.compareSubView === "sideA" || state.compareSubView === "sideB")) {
        const subFocus = Math.min(4, Math.max(0, state.compareSubFocus ?? 0));
        const isB = state.compareSubView === "sideB";
        const field: "aUrl" | "aKey" | "aModel" | "bUrl" | "bKey" | "bModel" | undefined =
          subFocus === 0
            ? isB ? "bUrl" : "aUrl"
            : subFocus === 1
              ? isB ? "bKey" : "aKey"
              : subFocus === 2
                ? isB ? "bModel" : "aModel"
                : undefined;
        if (!field) {
          f.editing = false;
          render();
          return;
        }
        if (key?.name === "tab") {
          f.editing = false;
          state.compareSubFocus = key.shift ? (subFocus + 4) % 5 : (subFocus + 1) % 5;
          render();
          return;
        }
        if (key?.name === "escape" || key?.name === "return") {
          f.editing = false;
          render();
          return;
        }
        const nextVal = applyTextEditKey(f[field], str, key);
        if (nextVal !== null) {
          f[field] = nextVal;
          render();
        }
        return;
      }

      const map: Record<number, "aUrl" | "aKey" | "aModel" | "bUrl" | "bKey" | "bModel"> = {
        0: "aUrl",
        1: "aKey",
        2: "aModel",
        4: "bUrl",
        5: "bKey",
        6: "bModel",
      };
      const field = map[f.focusIndex];
      if (!field) {
        f.editing = false;
        render();
        return;
      }
      if (key?.name === "tab") {
        f.editing = false;
        f.focusIndex = key.shift ? (f.focusIndex + 9) % 10 : (f.focusIndex + 1) % 10;
        render();
        return;
      }
      if (key?.name === "escape" || key?.name === "return") {
        f.editing = false;
        render();
        return;
      }
      const nextVal = applyTextEditKey(f[field], str, key);
      if (nextVal !== null) {
        f[field] = nextVal;
        render();
      }
      return;
    }

    if (state.screen === "library" && state.libEditingSearch) {
      if (key?.name === "escape" || key?.name === "return") {
        state.libEditingSearch = false;
        render();
        return;
      }
      const nextVal = applyTextEditKey(state.libSearch, str, key);
      if (nextVal !== null) {
        state.libSearch = nextVal;
        state.libIndex = 0;
        render();
      }
      return;
    }

    if (state.screen === "endpoints" && state.endpointEditor.open && state.endpointEditor.editing) {
      const ed = state.endpointEditor;
      const fieldMap: Record<number, "name" | "url" | "key" | "defaultModel"> = {
        0: "name",
        1: "url",
        2: "key",
        4: "defaultModel",
      };
      const field = fieldMap[ed.focusIndex];
      if (!field) {
        ed.editing = false;
        render();
        return;
      }
      if (key?.name === "tab") {
        ed.editing = false;
        ed.focusIndex = key.shift ? (ed.focusIndex + 5) % 6 : (ed.focusIndex + 1) % 6;
        render();
        return;
      }
      if (key?.name === "escape" || key?.name === "return") {
        ed.editing = false;
        render();
        return;
      }
      const nextVal = applyTextEditKey(ed[field], str, key);
      if (nextVal !== null) {
        ed[field] = nextVal;
        render();
      }
      return;
    }

    if (str === "q") {
      await quit();
      return;
    }
    if (
      str === "L" ||
      (str === "l" && !(state.screen === "result" && state.resultTab === 2 && state.cube3d?.active))
    ) {
      await toggleLocale();
      return;
    }
    if (str === "t") {
      cycleTheme();
      return;
    }

    const suggestEndpointName = (rawUrl: string): string => {
      try {
        const u = new URL(rawUrl.trim());
        const parts = u.hostname.split(".").filter(Boolean);
        if (parts.length >= 2 && parts[0] === "api") return parts[1];
        if (parts.length >= 2) return parts[parts.length - 2];
        return u.hostname || "";
      } catch {
        return "";
      }
    };

    const applyEndpointToTarget = (
      ep: SavedEndpoint,
      dest: "check" | "compareA" | "compareB"
    ) => {
      if (dest === "check") {
        state.checkForm.url = ep.url;
        state.checkForm.key = ep.key;
        state.checkForm.protocol = ep.protocol;
        if (ep.defaultModel) state.checkForm.model = ep.defaultModel;
      } else if (dest === "compareA") {
        state.compareForm.aUrl = ep.url;
        state.compareForm.aKey = ep.key;
        state.compareForm.aProtocol = ep.protocol;
        if (ep.defaultModel) state.compareForm.aModel = ep.defaultModel;
      } else {
        state.compareForm.bUrl = ep.url;
        state.compareForm.bKey = ep.key;
        state.compareForm.bProtocol = ep.protocol;
        if (ep.defaultModel) state.compareForm.bModel = ep.defaultModel;
      }
    };

    const goBack = async () => {
      state.errorMessage = "";
      state.statusMessage = "";
      state.endpointDeleteConfirmId = null;
      if (state.screen === "library" && state.libDetailOpen) {
        state.libDetailOpen = false;
        render();
        return;
      }
      if (state.screen === "endpoints" && state.endpointEditor.open) {
        const ret = state.endpointEditor.returnScreen;
        state.endpointEditor.open = false;
        state.endpointEditor.editing = false;
        state.endpointEditor.returnScreen = null;
        if (ret) state.screen = ret;
        render();
        return;
      }
      if (state.screen === "endpoints" && state.endpointDetailOpen) {
        state.endpointDetailOpen = false;
        render();
        return;
      }
      if (state.screen === "demo_picker" && state.demoDetailOpen) {
        state.demoDetailOpen = false;
        render();
        return;
      }
      if (state.screen === "check_wizard" && state.checkPreviewOpen) {
        state.checkPreviewOpen = false;
        render();
        return;
      }
      if (
        state.screen === "compare_wizard" &&
        getViewport().cols < 92 &&
        state.compareSubView &&
        state.compareSubView !== "menu"
      ) {
        state.compareSubView = "menu";
        render();
        return;
      }
      if (state.screen === "result") {
        state.screen = state.activeResult?.demoScenario ? "demo_picker" : "check_wizard";
        render();
        return;
      }
      if (state.screen === "compare_result") {
        state.screen = "compare_wizard";
        render();
        return;
      }
      if (state.screen === "web" && state.webInfo) {
        await state.webInfo.close();
        state.webInfo = null;
      }
      state.screen = "home";
      render();
    };

    if (key?.name === "escape" || str === "b") {
      if (state.screen !== "home") {
        await goBack();
      }
      return;
    }

    if (state.screen === "home") {
      if (key?.name === "up" || str === "k") {
        state.homeIndex = (state.homeIndex + 6) % 7;
        render();
      } else if (key?.name === "down" || str === "j") {
        state.homeIndex = (state.homeIndex + 1) % 7;
        render();
      } else if (str >= "1" && str <= "7") {
        state.homeIndex = Number(str) - 1;
        await activateHomeChoice(state.homeIndex);
      } else if (key?.name === "return") {
        await activateHomeChoice(state.homeIndex);
      }
      return;
    }

    if (state.screen === "demo_picker") {
      const len = Math.max(1, state.demos.length);
      const isNarrow = getViewport().cols < 92;
      if (isNarrow && state.demoDetailOpen) {
        if (key?.name === "return" && state.demos[state.demoIndex]) {
          state.demoDetailOpen = false;
          await startDemoRun(state.demos[state.demoIndex]);
        }
        return;
      }
      if (key?.name === "up" || str === "k") {
        state.demoIndex = (state.demoIndex + len - 1) % len;
        render();
      } else if (key?.name === "down" || str === "j") {
        state.demoIndex = (state.demoIndex + 1) % len;
        render();
      } else if (key?.name === "return" && state.demos[state.demoIndex]) {
        if (isNarrow) {
          state.demoDetailOpen = true;
          render();
        } else {
          await startDemoRun(state.demos[state.demoIndex]);
        }
      }
      return;
    }

    if (state.screen === "check_wizard") {
      const f = state.checkForm;
      if (state.checkPreviewOpen) {
        if (key?.name === "tab" || key?.name === "left" || key?.name === "right") {
          state.checkPreviewTab = ((state.checkPreviewTab ?? 0) + 1) % 2;
          render();
        } else if (str === "1" || str === "2") {
          state.checkPreviewTab = Number(str) - 1;
          render();
        }
        return;
      }
      if (str === "v") {
        const binding = computeCheckBinding(
          state.library?.models ?? [],
          f.model,
          f.claimed,
          f.claimedManual
        );
        const matched =
          state.library && binding.claimedModelId
            ? resolveReferenceModel(state.library, binding.claimedModelId)
            : null;
        if (matched) {
          state.errorMessage = "";
          state.statusMessage = "";
          state.checkPreviewOpen = true;
          state.checkPreviewTab = 0;
          render();
        }
        return;
      }
      if (str === "a") {
        f.claimedManual = false;
        f.claimed = "";
        state.errorMessage = "";
        state.statusMessage =
          state.locale === "zh-CN"
            ? "已恢复声称模型自动绑定"
            : "Restored automatic claimed-model binding";
        render();
        return;
      }
      if (str === "p") {
        state.errorMessage = "";
        const picked = cycleSavedEndpoint(state, f.url, f.key, f.protocol);
        if (!picked) {
          state.statusMessage =
            state.locale === "zh-CN"
              ? "暂无已保存端点；按 w 保存当前配置到离线库"
              : "No saved endpoints; press w to save current config offline";
          render();
          return;
        }
        state.endpointIndex = picked.index;
        applyEndpointToTarget(picked.ep, "check");
        state.statusMessage =
          state.locale === "zh-CN" ? `已载入离线端点: ${picked.ep.name}` : `Loaded endpoint: ${picked.ep.name}`;
        render();
        return;
      }
      if (str === "w") {
        state.errorMessage = "";
        state.statusMessage = "";
        state.endpointEditor = {
          open: true,
          editingId: null,
          name: suggestEndpointName(f.url),
          url: f.url,
          key: f.key,
          protocol: f.protocol,
          defaultModel: f.model,
          focusIndex: 0,
          editing: false,
          returnScreen: "check_wizard",
        };
        state.screen = "endpoints";
        render();
        return;
      }
      if (key?.name === "up" || str === "k" || (key?.name === "tab" && key.shift)) {
        f.focusIndex = (f.focusIndex + 6) % 7;
        render();
      } else if (key?.name === "down" || str === "j" || key?.name === "tab") {
        f.focusIndex = (f.focusIndex + 1) % 7;
        render();
      } else if (key?.name === "left" || key?.name === "right") {
        const delta = key.name === "right" ? 1 : -1;
        if (f.focusIndex === 4) {
          f.protocol = cycleListOption(PROTOCOLS, f.protocol, delta);
          render();
        } else if (f.focusIndex === 5) {
          f.mode = cycleListOption(MODES, f.mode, delta);
          render();
        }
      } else if (key?.name === "return") {
        if (f.focusIndex <= 3) {
          if (f.focusIndex === 3 && !f.claimedManual) {
            const curBound = computeCheckBinding(
              state.library?.models ?? [],
              f.model,
              f.claimed,
              f.claimedManual
            ).claimedModelId;
            f.claimed = curBound ?? "";
          }
          f.editing = true;
          render();
        } else if (f.focusIndex === 4) {
          f.protocol = cycleListOption(PROTOCOLS, f.protocol, 1);
          render();
        } else if (f.focusIndex === 5) {
          f.mode = cycleListOption(MODES, f.mode, 1);
          render();
        } else if (f.focusIndex === 6) {
          await startLiveCheckRun();
        }
      }
      return;
    }

    if (state.screen === "compare_wizard") {
      const f = state.compareForm;
      const isNarrow = getViewport().cols < 92;

      if (isNarrow) {
        const subView = state.compareSubView ?? "menu";
        if (subView === "menu") {
          const curIdx = Math.min(3, Math.max(0, state.compareMenuIndex ?? 0));
          if (key?.name === "up" || str === "k" || (key?.name === "tab" && key.shift)) {
            state.compareMenuIndex = (curIdx + 3) % 4;
            render();
          } else if (key?.name === "down" || str === "j" || key?.name === "tab") {
            state.compareMenuIndex = (curIdx + 1) % 4;
            render();
          } else if ((key?.name === "left" || key?.name === "right") && curIdx === 2) {
            f.mode = cycleListOption(MODES, f.mode, key.name === "right" ? 1 : -1);
            render();
          } else if (str === "1") {
            state.compareMenuIndex = 0;
            state.compareSubView = "sideA";
            state.compareSubFocus = 0;
            render();
          } else if (str === "2") {
            state.compareMenuIndex = 1;
            state.compareSubView = "sideB";
            state.compareSubFocus = 0;
            render();
          } else if (key?.name === "return") {
            if (curIdx === 0) {
              state.compareSubView = "sideA";
              state.compareSubFocus = 0;
              render();
            } else if (curIdx === 1) {
              state.compareSubView = "sideB";
              state.compareSubFocus = 0;
              render();
            } else if (curIdx === 2) {
              f.mode = cycleListOption(MODES, f.mode, 1);
              render();
            } else {
              await startLiveCompareRun();
            }
          }
          return;
        }

        const isB = subView === "sideB";
        const side: "A" | "B" = isB ? "B" : "A";
        const subFocus = Math.min(4, Math.max(0, state.compareSubFocus ?? 0));
        if (str === "p") {
          state.errorMessage = "";
          const curUrl = isB ? f.bUrl : f.aUrl;
          const curKey = isB ? f.bKey : f.aKey;
          const curProto = isB ? f.bProtocol : f.aProtocol;
          const picked = cycleSavedEndpoint(state, curUrl, curKey, curProto);
          if (!picked) {
            state.statusMessage =
              state.locale === "zh-CN"
                ? "暂无已保存端点；按 w 保存当前配置到离线库"
                : "No saved endpoints; press w to save current config offline";
            render();
            return;
          }
          state.endpointIndex = picked.index;
          applyEndpointToTarget(picked.ep, isB ? "compareB" : "compareA");
          state.statusMessage =
            state.locale === "zh-CN"
              ? `已为接口 ${side} 载入端点: ${picked.ep.name}`
              : `Loaded endpoint for Side ${side}: ${picked.ep.name}`;
          render();
          return;
        }
        if (str === "w") {
          state.errorMessage = "";
          state.statusMessage = "";
          const rawUrl = isB ? f.bUrl : f.aUrl;
          state.endpointEditor = {
            open: true,
            editingId: null,
            name: suggestEndpointName(rawUrl),
            url: rawUrl,
            key: isB ? f.bKey : f.aKey,
            protocol: isB ? f.bProtocol : f.aProtocol,
            defaultModel: isB ? f.bModel : f.aModel,
            focusIndex: 0,
            editing: false,
            returnScreen: "compare_wizard",
            compareSide: side,
          };
          state.screen = "endpoints";
          render();
          return;
        }
        if (key?.name === "up" || str === "k" || (key?.name === "tab" && key.shift)) {
          state.compareSubFocus = (subFocus + 4) % 5;
          render();
        } else if (key?.name === "down" || str === "j" || key?.name === "tab") {
          state.compareSubFocus = (subFocus + 1) % 5;
          render();
        } else if ((key?.name === "left" || key?.name === "right") && subFocus === 3) {
          const delta = key.name === "right" ? 1 : -1;
          if (isB) f.bProtocol = cycleListOption(PROTOCOLS, f.bProtocol, delta);
          else f.aProtocol = cycleListOption(PROTOCOLS, f.aProtocol, delta);
          render();
        } else if (key?.name === "return") {
          if (subFocus <= 2) {
            f.editing = true;
            render();
          } else if (subFocus === 3) {
            if (isB) f.bProtocol = cycleListOption(PROTOCOLS, f.bProtocol, 1);
            else f.aProtocol = cycleListOption(PROTOCOLS, f.aProtocol, 1);
            render();
          } else {
            state.compareSubView = "menu";
            render();
          }
        }
        return;
      }

      const side: "A" | "B" = f.focusIndex >= 4 && f.focusIndex <= 7 ? "B" : "A";
      if (str === "p") {
        state.errorMessage = "";
        const curUrl = side === "B" ? f.bUrl : f.aUrl;
        const curKey = side === "B" ? f.bKey : f.aKey;
        const curProto = side === "B" ? f.bProtocol : f.aProtocol;
        const picked = cycleSavedEndpoint(state, curUrl, curKey, curProto);
        if (!picked) {
          state.statusMessage =
            state.locale === "zh-CN"
              ? "暂无已保存端点；按 w 保存当前配置到离线库"
              : "No saved endpoints; press w to save current config offline";
          render();
          return;
        }
        state.endpointIndex = picked.index;
        applyEndpointToTarget(picked.ep, side === "B" ? "compareB" : "compareA");
        state.statusMessage =
          state.locale === "zh-CN"
            ? `已为接口 ${side} 载入端点: ${picked.ep.name}`
            : `Loaded endpoint for Side ${side}: ${picked.ep.name}`;
        render();
        return;
      }
      if (str === "w") {
        state.errorMessage = "";
        state.statusMessage = "";
        const rawUrl = side === "B" ? f.bUrl : f.aUrl;
        state.endpointEditor = {
          open: true,
          editingId: null,
          name: suggestEndpointName(rawUrl),
          url: rawUrl,
          key: side === "B" ? f.bKey : f.aKey,
          protocol: side === "B" ? f.bProtocol : f.aProtocol,
          defaultModel: side === "B" ? f.bModel : f.aModel,
          focusIndex: 0,
          editing: false,
          returnScreen: "compare_wizard",
          compareSide: side,
        };
        state.screen = "endpoints";
        render();
        return;
      }
      if (key?.name === "up" || str === "k" || (key?.name === "tab" && key.shift)) {
        f.focusIndex = (f.focusIndex + 9) % 10;
        render();
      } else if (key?.name === "down" || str === "j" || key?.name === "tab") {
        f.focusIndex = (f.focusIndex + 1) % 10;
        render();
      } else if (key?.name === "left" || key?.name === "right") {
        const delta = key.name === "right" ? 1 : -1;
        if (f.focusIndex === 3) {
          f.aProtocol = cycleListOption(PROTOCOLS, f.aProtocol, delta);
          render();
        } else if (f.focusIndex === 7) {
          f.bProtocol = cycleListOption(PROTOCOLS, f.bProtocol, delta);
          render();
        } else if (f.focusIndex === 8) {
          f.mode = cycleListOption(MODES, f.mode, delta);
          render();
        } else if (key.name === "right" && f.focusIndex <= 2) {
          f.focusIndex += 4;
          render();
        } else if (key.name === "left" && f.focusIndex >= 4 && f.focusIndex <= 6) {
          f.focusIndex -= 4;
          render();
        }
      } else if (key?.name === "return") {
        if (f.focusIndex === 0 || f.focusIndex === 1 || f.focusIndex === 2 || f.focusIndex === 4 || f.focusIndex === 5 || f.focusIndex === 6) {
          f.editing = true;
          render();
        } else if (f.focusIndex === 3) {
          f.aProtocol = cycleListOption(PROTOCOLS, f.aProtocol, 1);
          render();
        } else if (f.focusIndex === 7) {
          f.bProtocol = cycleListOption(PROTOCOLS, f.bProtocol, 1);
          render();
        } else if (f.focusIndex === 8) {
          f.mode = cycleListOption(MODES, f.mode, 1);
          render();
        } else if (f.focusIndex === 9) {
          await startLiveCompareRun();
        }
      }
      return;
    }

    if (state.screen === "result") {
      if (!state.cube3d) {
        state.cube3d = { active: false, yaw: -0.75, pitch: 0.42, auto: true };
      }
      if (key?.name === "tab" || key?.name === "right") {
        state.resultTab = (state.resultTab + 1) % 6;
        render();
      } else if (key?.name === "left") {
        state.resultTab = (state.resultTab + 5) % 6;
        render();
      } else if (str >= "1" && str <= "6") {
        state.resultTab = Number(str) - 1;
        render();
      } else if (str === "c" && state.resultTab === 2) {
        state.cube3d.active = !state.cube3d.active;
        render();
      } else if (state.resultTab === 2 && state.cube3d.active && (str === "h" || str === "l" || str === "u" || str === "i" || str === "a")) {
        if (str === "h") state.cube3d.yaw -= 0.15;
        if (str === "l") state.cube3d.yaw += 0.15;
        if (str === "u") state.cube3d.pitch = Math.max(-1.3, state.cube3d.pitch - 0.12);
        if (str === "i") state.cube3d.pitch = Math.min(1.3, state.cube3d.pitch + 0.12);
        if (str === "a") state.cube3d.auto = !state.cube3d.auto;
        render();
      } else if (str === "r") {
        await startStage2Confirm();
      } else if (str === "e" && state.activeResult) {
        const fname = `hueprint-report-${Date.now()}.json`;
        const saved = await saveReportJson(fname, sanitizeActiveResultForExport(state.activeResult));
        state.statusMessage =
          state.locale === "zh-CN" ? `已导出报告到 ${saved}` : `Report exported to ${saved}`;
        render();
      }
      return;
    }

    if (state.screen === "compare_result" && state.activeCompareResult) {
      if (key?.name === "tab" || key?.name === "right") {
        state.compareTab = (state.compareTab + 1) % 4;
        render();
      } else if (key?.name === "left") {
        state.compareTab = (state.compareTab + 3) % 4;
        render();
      } else if (str >= "1" && str <= "4") {
        state.compareTab = Number(str) - 1;
        render();
      } else if (str === "e") {
        const fname = `hueprint-compare-${Date.now()}.json`;
        const saved = await saveReportJson(fname, sanitizeCompareResultForExport(state.activeCompareResult));
        state.statusMessage =
          state.locale === "zh-CN" ? `已导出对比报告到 ${saved}` : `Compare report exported to ${saved}`;
        render();
      }
      return;
    }

    if (state.screen === "library" && state.library) {
      const filtered = getFilteredLibraryModels(state);
      const len = Math.max(1, filtered.length);
      const clampedIdx = Math.min(state.libIndex, Math.max(0, filtered.length - 1));
      const selectedModel = filtered[clampedIdx];

      if (state.libDetailOpen && selectedModel) {
        if (key?.name === "tab" || key?.name === "left" || key?.name === "right") {
          state.libDetailTab = ((state.libDetailTab ?? 0) + 1) % 2;
          render();
        } else if (str === "1" || str === "2") {
          state.libDetailTab = Number(str) - 1;
          render();
        } else if (str === "u") {
          const bareId = selectedModel.id.startsWith("@cf/")
            ? selectedModel.id
            : selectedModel.id.split("/").pop() ?? selectedModel.id;
          state.checkForm.model = bareId;
          state.checkForm.claimed = "";
          state.checkForm.claimedManual = false;
          state.libDetailOpen = false;
          state.checkPreviewOpen = false;
          state.screen = "check_wizard";
          state.statusMessage =
            state.locale === "zh-CN"
              ? `已填入待测模型: ${selectedModel.id}`
              : `Filled target model: ${selectedModel.id}`;
          render();
        }
        return;
      }

      if (str === "/") {
        state.libEditingSearch = true;
        render();
      } else if (key?.name === "return" && selectedModel) {
        state.libDetailOpen = true;
        state.libDetailTab = 0;
        render();
      } else if (key?.name === "up" || str === "k") {
        state.libIndex = (clampedIdx + len - 1) % len;
        render();
      } else if (key?.name === "down" || str === "j") {
        state.libIndex = (clampedIdx + 1) % len;
        render();
      } else if (key?.name === "pageup") {
        state.libIndex = Math.max(0, clampedIdx - 10);
        render();
      } else if (key?.name === "pagedown") {
        state.libIndex = Math.min(len - 1, clampedIdx + 10);
        render();
      } else if (key?.name === "home") {
        state.libIndex = 0;
        render();
      } else if (key?.name === "end") {
        state.libIndex = len - 1;
        render();
      }
      return;
    }

    if (state.screen === "endpoints") {
      const ed = state.endpointEditor;
      if (ed.open) {
        if (key?.name === "up" || str === "k" || (key?.name === "tab" && key.shift)) {
          ed.focusIndex = (ed.focusIndex + 5) % 6;
          render();
        } else if (key?.name === "down" || str === "j" || key?.name === "tab") {
          ed.focusIndex = (ed.focusIndex + 1) % 6;
          render();
        } else if ((key?.name === "left" || key?.name === "right") && ed.focusIndex === 3) {
          ed.protocol = cycleListOption(PROTOCOLS, ed.protocol, key.name === "right" ? 1 : -1);
          render();
        } else if (key?.name === "return") {
          if (ed.focusIndex === 3) {
            ed.protocol = cycleListOption(PROTOCOLS, ed.protocol, 1);
            render();
          } else if (ed.focusIndex === 5) {
            if (!ed.name.trim()) {
              state.errorMessage = state.locale === "zh-CN" ? "请填写端点名称" : "Endpoint name is required";
              render();
              return;
            }
            if (!ed.url.trim()) {
              state.errorMessage = state.locale === "zh-CN" ? "请填写 Base URL" : "Base URL is required";
              render();
              return;
            }
            const res = await upsertSavedEndpoint(
              {
                id: ed.editingId ?? undefined,
                name: ed.name,
                url: ed.url,
                key: ed.key,
                protocol: ed.protocol,
                defaultModel: ed.defaultModel || undefined,
              },
              state.endpointStorePath
            );
            state.savedEndpoints = res.store.endpoints;
            state.defaultEndpointId = res.store.defaultEndpointId;
            state.endpointIndex = Math.max(
              0,
              res.store.endpoints.findIndex((ep) => ep.id === res.endpoint.id)
            );
            state.errorMessage = "";
            const ret = ed.returnScreen;
            const cmpSide = ed.compareSide;
            ed.open = false;
            ed.editing = false;
            ed.returnScreen = null;
            if (ret === "check_wizard") {
              applyEndpointToTarget(res.endpoint, "check");
              state.screen = "check_wizard";
            } else if (ret === "compare_wizard") {
              applyEndpointToTarget(res.endpoint, cmpSide === "B" ? "compareB" : "compareA");
              state.screen = "compare_wizard";
            }
            state.statusMessage =
              state.locale === "zh-CN"
                ? `已离线保存端点 "${res.endpoint.name}"`
                : `Saved endpoint "${res.endpoint.name}" locally`;
            render();
          } else {
            ed.editing = true;
            render();
          }
        }
        return;
      }

      const count = state.savedEndpoints.length;
      const len = Math.max(1, count);
      const clampedIdx = Math.min(state.endpointIndex, Math.max(0, count - 1));
      const selected = state.savedEndpoints[clampedIdx];
      const isNarrow = getViewport().cols < 92;
      const inDetail = isNarrow && Boolean(state.endpointDetailOpen) && Boolean(selected);

      const openEditorForSelected = () => {
        if (!selected) return;
        state.errorMessage = "";
        state.statusMessage = "";
        state.endpointDeleteConfirmId = null;
        state.endpointEditor = {
          open: true,
          editingId: selected.id,
          name: selected.name,
          url: selected.url,
          key: selected.key,
          protocol: selected.protocol,
          defaultModel: selected.defaultModel ?? "",
          focusIndex: 0,
          editing: false,
          returnScreen: null,
        };
        render();
      };

      if (!inDetail && (key?.name === "up" || str === "k")) {
        state.endpointDeleteConfirmId = null;
        if (count > 0) state.endpointIndex = (clampedIdx + len - 1) % len;
        render();
      } else if (!inDetail && (key?.name === "down" || str === "j")) {
        state.endpointDeleteConfirmId = null;
        if (count > 0) state.endpointIndex = (clampedIdx + 1) % len;
        render();
      } else if (str === "n") {
        state.errorMessage = "";
        state.statusMessage = "";
        state.endpointDeleteConfirmId = null;
        state.endpointDetailOpen = false;
        state.endpointEditor = {
          open: true,
          editingId: null,
          name: "",
          url: "https://api.openai.com/v1",
          key: "",
          protocol: "auto",
          defaultModel: "",
          focusIndex: 0,
          editing: false,
          returnScreen: null,
        };
        render();
      } else if (key?.name === "return" && selected) {
        if (isNarrow && !inDetail) {
          state.endpointDeleteConfirmId = null;
          state.endpointDetailOpen = true;
          render();
        } else {
          openEditorForSelected();
        }
      } else if (str === "e" && selected) {
        openEditorForSelected();
      } else if (str === "s" && selected) {
        state.endpointDeleteConfirmId = null;
        const res = await setDefaultEndpoint(selected.id, state.endpointStorePath);
        state.savedEndpoints = res.store.endpoints;
        state.defaultEndpointId = res.store.defaultEndpointId;
        state.statusMessage =
          state.locale === "zh-CN"
            ? `已设为默认端点: ${selected.name}`
            : `Set default endpoint: ${selected.name}`;
        render();
      } else if (str === "d" && selected) {
        if (state.endpointDeleteConfirmId === selected.id) {
          const res = await deleteSavedEndpoint(selected.id, state.endpointStorePath);
          state.savedEndpoints = res.store.endpoints;
          state.defaultEndpointId = res.store.defaultEndpointId;
          state.endpointIndex = Math.min(state.endpointIndex, Math.max(0, res.store.endpoints.length - 1));
          state.endpointDeleteConfirmId = null;
          state.endpointDetailOpen = false;
          state.statusMessage =
            state.locale === "zh-CN" ? `已删除端点: ${selected.name}` : `Deleted endpoint: ${selected.name}`;
        } else {
          state.endpointDeleteConfirmId = selected.id;
          state.statusMessage =
            state.locale === "zh-CN"
              ? `再按一次 d 确认删除 "${selected.name}"`
              : `Press d again to confirm deleting "${selected.name}"`;
        }
        render();
      } else if (str === "1" && selected) {
        state.endpointDeleteConfirmId = null;
        state.endpointDetailOpen = false;
        applyEndpointToTarget(selected, "check");
        state.screen = "check_wizard";
        state.statusMessage =
          state.locale === "zh-CN" ? `已载入端点: ${selected.name}` : `Loaded endpoint: ${selected.name}`;
        render();
      } else if (str === "2" && selected) {
        state.endpointDeleteConfirmId = null;
        state.endpointDetailOpen = false;
        applyEndpointToTarget(selected, "compareA");
        state.compareSubView = "menu";
        state.screen = "compare_wizard";
        state.statusMessage =
          state.locale === "zh-CN" ? `已载入接口 A: ${selected.name}` : `Loaded Endpoint A: ${selected.name}`;
        render();
      } else if (str === "3" && selected) {
        state.endpointDeleteConfirmId = null;
        state.endpointDetailOpen = false;
        applyEndpointToTarget(selected, "compareB");
        state.compareSubView = "menu";
        state.screen = "compare_wizard";
        state.statusMessage =
          state.locale === "zh-CN" ? `已载入接口 B: ${selected.name}` : `Loaded Endpoint B: ${selected.name}`;
        render();
      }
      return;
    }
  };

  const activateHomeChoice = async (idx: number) => {
    state.errorMessage = "";
    state.statusMessage = "";
    state.libDetailOpen = false;
    state.endpointDetailOpen = false;
    state.demoDetailOpen = false;
    state.checkPreviewOpen = false;
    state.compareSubView = "menu";
    state.compareMenuIndex = 0;
    state.compareSubFocus = 0;
    if (idx === 0) {
      state.screen = "check_wizard";
      render();
    } else if (idx === 1) {
      state.screen = "compare_wizard";
      render();
    } else if (idx === 2) {
      state.screen = "demo_picker";
      render();
    } else if (idx === 3) {
      state.library = await loadMergedLibrary();
      state.screen = "library";
      render();
    } else if (idx === 4) {
      const store = await loadEndpointStore(state.endpointStorePath);
      state.savedEndpoints = store.endpoints;
      state.defaultEndpointId = store.defaultEndpointId;
      state.endpointIndex = Math.min(state.endpointIndex, Math.max(0, store.endpoints.length - 1));
      state.endpointEditor.open = false;
      state.endpointEditor.editing = false;
      state.endpointDeleteConfirmId = null;
      state.screen = "endpoints";
      render();
    } else if (idx === 5) {
      await launchWebFromTui();
    } else if (idx === 6) {
      state.screen = "about";
      render();
    }
  };

  const keypressHandler = (str: string, key: readline.Key) => {
    void onKeypress(str, key).catch((err) => {
      state.errorMessage = err instanceof Error ? err.message : String(err);
      render();
    });
  };

  try {
    enterAltScreen();
    process.stdin.setRawMode(true);
    process.stdin.resume();

    if (state.theme === "auto") {
      const probed = await probeTerminalThemeOsc11(70);
      if (probed) {
        state.theme = probed;
      }
    }

    readline.emitKeypressEvents(process.stdin);
    process.on("SIGINT", onSig);
    process.on("SIGTERM", onSig);
    process.stdout.on("resize", onResize);
    process.stdin.on("keypress", keypressHandler);

    render();

    await new Promise<void>((resolve) => {
      exitResolver = resolve;
    });
  } finally {
    process.stdin.off("keypress", keypressHandler);
    process.off("SIGINT", onSig);
    process.off("SIGTERM", onSig);
    cleanup();
  }
}
