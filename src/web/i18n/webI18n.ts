import type { Locale } from "../../core/types.js";

export interface WebStrings {
  brandSubtitle: string;
  tabs: {
    check: string;
    compare: string;
    library: string;
  };
  langToggle: string;
  settingsTitle: string;
  check: {
    heroTitle: string;
    heroDesc: string;
    demoLabel: string;
    demoPills: {
      match: string;
      swap: string;
      downgrade: string;
      drift: string;
    };
    providers: {
      openai: string;
      anthropic: string;
      openrouter: string;
      deepseek: string;
      custom: string;
    };
    baseUrlLabel: string;
    baseUrlHint: string;
    baseUrlPlaceholder: string;
    apiKeyLabel: string;
    apiKeyHint: string;
    apiKeyPlaceholder: string;
    showKey: string;
    hideKey: string;
    modelLabel: string;
    modelHint: (countLabel: string) => string;
    modelPlaceholder: string;
    claimedLabel: string;
    rebindAuto: string;
    blindOption: string;
    matchedLibraryBadge: string;
    blindTestBadge: string;
    stealthMissingWarn: (modelId: string) => string;
    savedEndpointsLabel: string;
    savedEndpointNone: string;
    saveCurrentEndpoint: string;
    saveEndpointNamePlaceholder: string;
    saveEndpointConfirm: string;
    endpointUsingStoredKey: (masked: string) => string;
    endpointSavedToast: (name: string) => string;
    moreOptions: string;
    protocolLabel: string;
    modeLabel: string;
    refModelLabel: string;
    refAutoOption: string;
    accountIdLabel: string;
    accountIdPlaceholder: string;
    modes: {
      quick: string;
      standard: string;
      deep: string;
      stealth: string;
    };
    startBtn: string;
    stopBtn: string;
    validationUrl: string;
    validationModel: string;
  };
  probing: {
    running: string;
    completed: string;
    progressLabel: string;
    validRate: string;
    avgLatency: string;
    estTokens: string;
    expandSwatches: string;
    collapseSwatches: string;
  };
  results: {
    matchScoreLabel: string;
    similarityScoreLabel: string;
    stage2Btn: (extraCalls: number) => string;
    saveBaselineBtn: string;
    savedBaselineDone: string;
    saveBaselineOverwriteConfirm: (id: string) => string;
    exportBtn: string;
    subtabs: {
      overview: string;
      colorSpace: string;
      insights: string;
    };
    overlayLabel: string;
    overlayClaimed: (id: string) => string;
    overlayTop1: (id: string) => string;
    dnaTitle: string;
    dnaSubtitle: string;
    dnaRefCol: string;
    dnaQueryCol: string;
    dnaProbeCol: string;
    dnaClosenessCol: string;
    closenessMatch: string;
    closenessNear: string;
    closenessFar: string;
    cubeTitle: string;
    cubeSubtitle: string;
    cubeAllProbes: string;
    cubeResetView: string;
    cubePresets: {
      iso: string;
      rg: string;
      bg: string;
      rb: string;
    };
    cubeLegendRef: string;
    cubeLegendQuery: string;
    cubeLegendDrift: string;
    cubeDragHint: string;
    gaugeTitle: string;
    gaugeSubtitle: string;
    gaugeLeftHint: string;
    gaugeRightHint: (maxVal: string) => string;
    gaugeCutoff: string;
    gaugeSafe: string;
    gaugeBorderline: string;
    gaugeMismatch: string;
    rankingTitle: string;
    rankingSubtitle: (countLabel: string) => string;
    rankingClickHint: string;
    tagClaimed: string;
    tagClosest: string;
    tagTentative: string;
    tagSameFamily: string;
    tagSameModelVariant: string;
    tagQuantTwin: string;
    techSummary: string;
    permPValue: string;
    permPNote: string;
    tableHeaders: {
      side: string;
      probe: string;
      format: string;
      temp: string;
      valid: string;
      hex: string;
      latency: string;
      status: string;
    };
    noSamples: string;
  };
  compare: {
    heroTitle: string;
    heroDesc: string;
    sideALabel: string;
    sideBLabel: string;
    swapSides: string;
    startBtn: string;
    stopBtn: string;
    sideAProgress: string;
    sideBProgress: string;
    dnaTitle: string;
    dnaSubtitle: string;
    cubeSubtitle: string;
    permLabel: string;
  };
  library: {
    heroTitle: (countLabel: string) => string;
    heroDesc: string;
    searchPlaceholder: string;
    enrollBtn: string;
    allVendors: string;
    otherVendors: string;
    myBaselines: string;
    stealthOnly: string;
    sortLabel: string;
    sortName: string;
    sortCells: string;
    sortPoints: string;
    cellsUnit: string;
    pointsUnit: string;
    customBadge: string;
    canaryBadge: string;
    emptyState: string;
    inspectorTitle: string;
    inspectorSwatches: string;
    inspectorProbes: string;
    inspectorStandardTab: string;
    inspectorStealthTab: string;
    inspectorVerifyBtn: string;
    inspectorDelete: string;
    inspectorDeleteConfirm: string;
    inspectorDeleteCancel: string;
    enrollTitle: string;
    enrollDesc: string;
    enrollIdLabel: string;
    enrollDisplayNameLabel: string;
    enrollVendorLabel: string;
    enrollFamilyLabel: string;
    enrollSubmitBtn: string;
  };
  settings: {
    appearanceLabel: string;
    appearanceSystem: string;
    appearanceLight: string;
    appearanceDark: string;
    languageLabel: string;
    concurrencyLabel: string;
    concurrencyHint: string;
    endpointsTitle: string;
    endpointsEmpty: string;
    endpointsDefaultBadge: string;
    endpointsSetDefault: string;
    endpointsDelete: string;
    aboutTitle: string;
    aboutDesc: string;
    closeBtn: string;
  };
  common: {
    close: string;
    loading: string;
    errorPrefix: string;
    aborted: string;
  };
}

const ZH_CN: WebStrings = {
  brandSubtitle: "基于色彩偏好的模型一致性检测工具",
  tabs: {
    check: "验真",
    compare: "对比",
    library: "指纹库",
  },
  langToggle: "中 / EN",
  settingsTitle: "设置",
  check: {
    heroTitle: "检验接口背后的真实模型",
    heroDesc: "通过 RGB 色彩分布采样识别模型身份，检测跨模型替换、同家族降级与网关漂移。",
    demoLabel: "示例",
    demoPills: {
      match: "一致 GPT-4o",
      swap: "替换 Claude → DeepSeek",
      downgrade: "降级 Sonnet → Haiku",
      drift: "漂移 GPT-4.1",
    },
    providers: {
      openai: "OpenAI",
      anthropic: "Anthropic",
      openrouter: "OpenRouter",
      deepseek: "DeepSeek",
      custom: "自定义",
    },
    baseUrlLabel: "Base URL",
    baseUrlHint: "OpenAI / Anthropic / 兼容中转接口",
    baseUrlPlaceholder: "https://openrouter.ai/api/v1",
    apiKeyLabel: "API Key",
    apiKeyHint: "仅本次请求使用，不落盘",
    apiKeyPlaceholder: "sk-...",
    showKey: "显示密钥",
    hideKey: "隐藏密钥",
    modelLabel: "模型 ID",
    modelHint: (countLabel) => `输入接口 model 参数，自动匹配 ${countLabel} 个参考基线`,
    modelPlaceholder: "例如 gpt-6.2-astra、gw-gpt-6-astra 或 claude-sonnet-5",
    claimedLabel: "声称模型",
    rebindAuto: "↺ 重新自动绑定",
    blindOption: "未收录 · 盲测",
    matchedLibraryBadge: "已收录",
    blindTestBadge: "未收录  将进行全库盲比",
    stealthMissingWarn: (modelId) =>
      `提示：${modelId} 暂无隐蔽（Stealth CSS/JSON）基线，当前模式无法做 1:1 校验，建议切换为快速 / 标准 / 深度模式。`,
    savedEndpointsLabel: "已保存端点",
    savedEndpointNone: "手动输入",
    saveCurrentEndpoint: "保存当前端点",
    saveEndpointNamePlaceholder: "端点名称，如 OpenRouter 主力",
    saveEndpointConfirm: "保存",
    endpointUsingStoredKey: (masked) => `沿用本地密钥 ${masked}`,
    endpointSavedToast: (name) => `已保存离线端点「${name}」至 ~/.hueprint/endpoints.json`,
    moreOptions: "高级：接口协议",
    protocolLabel: "接口协议",
    modeLabel: "采样强度",
    refModelLabel: "对比参考基线",
    refAutoOption: "自动（按声称模型）",
    accountIdLabel: "Cloudflare Account ID",
    accountIdPlaceholder: "仅 Cloudflare 协议需要",
    modes: {
      quick: "快速 30 次（英文核心）",
      standard: "标准 60 次（中英双语）",
      deep: "深度 120 次（四语全量）",
      stealth: "隐蔽 32 次（CSS/JSON）",
    },
    startBtn: "开始验真",
    stopBtn: "中止采样",
    validationUrl: "请填写有效的接口地址（需以 http:// 或 https:// 开头）。",
    validationModel: "请填写要检测的模型 ID。",
  },
  probing: {
    running: "正在采样…",
    completed: "采样完成",
    progressLabel: "进度",
    validRate: "有效解析",
    avgLatency: "平均耗时",
    estTokens: "Token 用量",
    expandSwatches: "展开色块明细",
    collapseSwatches: "收起色块",
  },
  results: {
    matchScoreLabel: "匹配度",
    similarityScoreLabel: "相似度",
    stage2Btn: (extraCalls) => `深度复核 (+${extraCalls}次)`,
    saveBaselineBtn: "保存为我的基准",
    savedBaselineDone: "已存入我的基准",
    saveBaselineOverwriteConfirm: (id) =>
      `将把本次采样存入本地自定义基线「${id}」（如与内置模型同名将覆盖本地校验时的基线）。可修改自定义 ID：`,
    exportBtn: "导出报告",
    subtabs: {
      overview: "结论与对照",
      colorSpace: "3D 色彩空间",
      insights: "原始采样与指标",
    },
    overlayLabel: "空间叠加对象",
    overlayClaimed: (id) => `声称基线 ${id}`,
    overlayTop1: (id) => `最近候选 ${id}`,
    dnaTitle: "色彩 DNA 对照",
    dnaSubtitle: "每行一条探针。条带宽度对应该颜色在参考分布中出现的频次，实测接口每个样本占一格。点击任意一行可在 3D 空间单独查看。",
    dnaProbeCol: "探针",
    dnaRefCol: "声称参考",
    dnaQueryCol: "实测接口",
    dnaClosenessCol: "能量距离",
    closenessMatch: "吻合",
    closenessNear: "微偏",
    closenessFar: "偏离",
    cubeTitle: "3D RGB100 空间",
    cubeSubtitle: "拖拽或方向键旋转视角，悬停点位查看坐标",
    cubeAllProbes: "全部探针",
    cubeResetView: "重置视角",
    cubePresets: {
      iso: "等轴",
      rg: "RG",
      bg: "BG",
      rb: "RB",
    },
    cubeLegendRef: "声称参考",
    cubeLegendQuery: "实测接口",
    cubeLegendDrift: "质心漂移",
    cubeDragHint: "拖拽旋转  方向键微调  悬停读值",
    gaugeTitle: "距离阈值标尺",
    gaugeSubtitle: "距离越小越接近基线；竖线 τ 为论文冻结判定阈值",
    gaugeLeftHint: "0.00 接近基线",
    gaugeRightHint: (maxVal) => `${maxVal}+ 显著偏离`,
    gaugeCutoff: "阈值 τ",
    gaugeSafe: "一致",
    gaugeBorderline: "临界",
    gaugeMismatch: "偏离",
    rankingTitle: "最近邻 Top-5",
    rankingSubtitle: (countLabel) => `与内置 ${countLabel} 个参考模型按 energy_hybrid 距离排序（点击任一行查看指纹详情）`,
    rankingClickHint: "点击查看指纹详情",
    tagClaimed: "声称",
    tagClosest: "最近",
    tagTentative: "待复核",
    tagSameFamily: "同家族",
    tagSameModelVariant: "同模型变体",
    tagQuantTwin: "量化同源",
    techSummary: "详细指标与原始采样 (RGB100)",
    permPValue: "置换检验 p 值",
    permPNote: "提示：跨网关路由即使同一模型也可能呈现偏小 p 值；同网关场景下对混流路由敏感。",
    tableHeaders: {
      side: "端点",
      probe: "探针",
      format: "格式",
      temp: "温度",
      valid: "解析结果",
      hex: "颜色",
      latency: "耗时",
      status: "状态",
    },
    noSamples: "暂无样本数据",
  },
  compare: {
    heroTitle: "双接口对照",
    heroDesc: "并发采样两个接口，对比二者在 RGB100 空间中的分布一致性。",
    sideALabel: "接口 A 参考基准",
    sideBLabel: "接口 B 待测接口",
    swapSides: "互换 A / B",
    startBtn: "开始对照",
    stopBtn: "停止对照",
    sideAProgress: "接口 A 采样",
    sideBProgress: "接口 B 采样",
    dnaTitle: "接口 A / B 色彩条带对照",
    dnaSubtitle: "按探针对比两个接口的颜色分布（基于能量距离判定）",
    cubeSubtitle: "叠加对比接口 A（◎ 圆点）与接口 B（◆ 菱形）在 RGB100 空间的重合度",
    permLabel: "双端置换检验 p 值",
  },
  library: {
    heroTitle: (countLabel) => `参考指纹库（${countLabel} 模型）`,
    heroDesc: "浏览内置主流模型的代表色带与探针分布，或录入自定义接口基线。",
    searchPlaceholder: "搜索模型名、别名或家族，如 gpt-6.2 / grok / minimax / deepseek...",
    enrollBtn: "+ 录入新基准",
    allVendors: "全部",
    otherVendors: "其他厂商",
    myBaselines: "我的基准",
    stealthOnly: "仅含隐蔽基线",
    sortLabel: "排序",
    sortName: "按名称",
    sortCells: "按单元数",
    sortPoints: "按样本点数",
    cellsUnit: "单元",
    pointsUnit: "样本点",
    customBadge: "自定义",
    canaryBadge: "含隐蔽金丝雀",
    emptyState: "没有找到匹配的模型指纹。",
    inspectorTitle: "模型指纹详情",
    inspectorSwatches: "代表色带",
    inspectorProbes: "探针颜色分布",
    inspectorStandardTab: "标准探针",
    inspectorStealthTab: "隐蔽探针 (CSS/JSON)",
    inspectorVerifyBtn: "用此模型去验真",
    inspectorDelete: "删除自定义基准",
    inspectorDeleteConfirm: "确认永久删除？",
    inspectorDeleteCancel: "取消",
    enrollTitle: "录入新自定义基准",
    enrollDesc: "执行一轮完整色彩采样，将指纹保存到本地 ~/.hueprint/baselines.json。",
    enrollIdLabel: "基准 ID (唯一标识)",
    enrollDisplayNameLabel: "显示名称",
    enrollVendorLabel: "厂商 / 分类",
    enrollFamilyLabel: "模型家族",
    enrollSubmitBtn: "开始采样并保存",
  },
  settings: {
    appearanceLabel: "外观主题",
    appearanceSystem: "跟随系统",
    appearanceLight: "样张纸",
    appearanceDark: "暗房",
    languageLabel: "界面语言",
    concurrencyLabel: "默认并发请求数",
    concurrencyHint: "同时发送的探针请求数（1–12，推荐 6）",
    endpointsTitle: "本地离线端点库（与 CLI / TUI 共享）",
    endpointsEmpty: "暂未保存离线端点。可在「验真」页填写后一键保存，或用 hueprint endpoints add 添加。",
    endpointsDefaultBadge: "默认",
    endpointsSetDefault: "设为默认",
    endpointsDelete: "删除",
    aboutTitle: "关于影色舞 HuePrint",
    aboutDesc:
      "基于色彩偏好的模型一致性检测工具，结合 RGB100 正则化能量距离、分层置换检验与隐蔽 CSS/JSON 探针完成黑盒校验。",
    closeBtn: "完成",
  },
  common: {
    close: "关闭",
    loading: "加载中…",
    errorPrefix: "请求出错：",
    aborted: "已手动停止当前检测。",
  },
};

const EN_US: WebStrings = {
  brandSubtitle: "Color-Preference Model Consistency Detection Tool",
  tabs: {
    check: "Verify",
    compare: "Compare",
    library: "Library",
  },
  langToggle: "中 / EN",
  settingsTitle: "Settings",
  check: {
    heroTitle: "Verify what's behind your API",
    heroDesc:
      "Black-box identity verification via RGB100 color geometry — detect model swaps, tier downgrades, and gateway drift in 30 calls.",
    demoLabel: "Samples",
    demoPills: {
      match: "Match GPT-4o",
      swap: "Swap Claude → DeepSeek",
      downgrade: "Downgrade Sonnet → Haiku",
      drift: "Drift GPT-4.1",
    },
    providers: {
      openai: "OpenAI",
      anthropic: "Anthropic",
      openrouter: "OpenRouter",
      deepseek: "DeepSeek",
      custom: "Custom / Proxy",
    },
    baseUrlLabel: "Base URL",
    baseUrlHint: "OpenAI / Anthropic / Proxy endpoints",
    baseUrlPlaceholder: "https://api.openai.com/v1",
    apiKeyLabel: "API Key",
    apiKeyHint: "Memory-only forwarding; never written to disk or logs",
    apiKeyPlaceholder: "sk-...",
    showKey: "Show key",
    hideKey: "Hide key",
    modelLabel: "Model ID",
    modelHint: (countLabel) => `Literal endpoint model parameter, auto-bound to ${countLabel} baselines`,
    modelPlaceholder: "e.g. gpt-6.2-astra, gw-gpt-6-astra, or claude-sonnet-5",
    claimedLabel: "Claimed Model",
    rebindAuto: "↺ Auto-bind",
    blindOption: "Unlisted · Blind Attribution",
    matchedLibraryBadge: "Matched baseline",
    blindTestBadge: "Custom model (full-library match)",
    stealthMissingWarn: (modelId) =>
      `Heads-up: ${modelId} has no Stealth (CSS/JSON) baseline yet. Switch to Quick/Standard/Deep for 1:1 verification.`,
    savedEndpointsLabel: "Saved Offline Endpoints",
    savedEndpointNone: "Manual entry (no saved endpoint)",
    saveCurrentEndpoint: "Save endpoint locally",
    saveEndpointNamePlaceholder: "Endpoint name, e.g. OpenRouter Main",
    saveEndpointConfirm: "Save",
    endpointUsingStoredKey: (masked) => `Using local stored key (${masked}); leave blank to reuse`,
    endpointSavedToast: (name) => `Saved offline endpoint "${name}" to ~/.hueprint/endpoints.json`,
    moreOptions: "More options (Protocol)",
    protocolLabel: "Protocol",
    modeLabel: "Probe Mode",
    refModelLabel: "Reference Baseline",
    refAutoOption: "Auto-match claimed model (recommended)",
    accountIdLabel: "Cloudflare Account ID",
    accountIdPlaceholder: "Required for Cloudflare REST",
    modes: {
      quick: "Quick 30 calls (EN core)",
      standard: "Standard 60 calls (EN+ZH)",
      deep: "Deep 120 calls (4 languages)",
      stealth: "Stealth 32 calls (CSS/JSON)",
    },
    startBtn: "Verify Model",
    stopBtn: "Stop Probe",
    validationUrl: "Enter a valid http:// or https:// Base URL.",
    validationModel: "Enter the request Model ID.",
  },
  probing: {
    running: "Sampling probes…",
    completed: "Sampling complete",
    progressLabel: "Progress",
    validRate: "Valid Rate",
    avgLatency: "Avg Latency",
    estTokens: "Tokens",
    expandSwatches: "Show swatches",
    collapseSwatches: "Collapse swatches",
  },
  results: {
    matchScoreLabel: "Match Score",
    similarityScoreLabel: "Similarity",
    stage2Btn: (extraCalls) => `Deep Confirm (+${extraCalls} calls)`,
    saveBaselineBtn: "Save as My Baseline",
    savedBaselineDone: "Saved to Baselines",
    saveBaselineOverwriteConfirm: (id) =>
      `Save these samples as local custom baseline "${id}" (matching a built-in ID overrides it locally). Edit baseline ID:`,
    exportBtn: "Export Report",
    subtabs: {
      overview: "Summary & Strip",
      colorSpace: "3D Color Space",
      insights: "Raw Samples & Metrics",
    },
    overlayLabel: "Compare overlay",
    overlayClaimed: (id) => `Claimed ${id}`,
    overlayTop1: (id) => `Top-1 ${id}`,
    dnaTitle: "Color Strip Comparison",
    dnaSubtitle:
      "Side-by-side probe color distributions (scored via regularized energy distance). Click a row to filter the 3D RGB cube.",
    dnaProbeCol: "Probe",
    dnaRefCol: "Reference",
    dnaQueryCol: "Endpoint",
    dnaClosenessCol: "Closeness",
    closenessMatch: "Aligned",
    closenessNear: "Slight Shift",
    closenessFar: "Divergent",
    cubeTitle: "3D RGB100 Color Point Cloud",
    cubeSubtitle: "Drag or use arrow keys to orbit; hover points for exact RGB100 coordinates",
    cubeAllProbes: "All Probes",
    cubeResetView: "Reset view",
    cubePresets: {
      iso: "3D Iso",
      rg: "R–G Plane",
      bg: "B–G Plane",
      rb: "R–B Plane",
    },
    cubeLegendRef: "◎ Reference cloud / centroid",
    cubeLegendQuery: "◆ Endpoint cloud / centroid",
    cubeLegendDrift: "┄ Centroid drift vector",
    cubeDragHint: "Drag or arrow keys to orbit, hover point for coords",
    gaugeTitle: "Distance Threshold Gauge",
    gaugeSubtitle: "Lower distance indicates closer alignment; vertical tick τ marks the frozen decision cutoff",
    gaugeLeftHint: "0.00 Aligned",
    gaugeRightHint: (maxVal) => `${maxVal}+ Divergent`,
    gaugeCutoff: "Cutoff τ",
    gaugeSafe: "Match",
    gaugeBorderline: "Borderline",
    gaugeMismatch: "Divergent",
    rankingTitle: "Top-5 Closest Models",
    rankingSubtitle: (countLabel) => `Closest matches across ${countLabel} reference baselines (click to inspect)`,
    rankingClickHint: "Click to inspect baseline",
    tagClaimed: "Claimed",
    tagClosest: "Closest",
    tagTentative: "Tentative",
    tagSameFamily: "Same Family",
    tagSameModelVariant: "Same-Model Variant",
    tagQuantTwin: "Quant twin",
    techSummary: "Metrics & Raw Samples (RGB100)",
    permPValue: "Permutation p-value",
    permPNote: "Note: Cross-gateway routing can produce small p-values even for identical models; most sensitive under same-gateway A/B checks.",
    tableHeaders: {
      side: "Side",
      probe: "Probe",
      format: "Format",
      temp: "Temp",
      valid: "Parsed",
      hex: "Color",
      latency: "Latency",
      status: "Status",
    },
    noSamples: "No samples recorded yet",
  },
  compare: {
    heroTitle: "Endpoint Comparison",
    heroDesc:
      "Probe two endpoints concurrently and overlay their color distributions in [0, 100]³ RGB space.",
    sideALabel: "Endpoint A Reference",
    sideBLabel: "Endpoint B Candidate",
    swapSides: "Swap A ⇄ B",
    startBtn: "Start Comparison",
    stopBtn: "Stop",
    sideAProgress: "Endpoint A",
    sideBProgress: "Endpoint B",
    dnaTitle: "Endpoint A / B Color Strip Comparison",
    dnaSubtitle: "Compare probe color distributions between both endpoints (regularized energy distance)",
    cubeSubtitle: "Overlaid RGB100 point clouds for Endpoint A (◎ circles) and Endpoint B (◆ diamonds)",
    permLabel: "Two-sample permutation p-value",
  },
  library: {
    heroTitle: (countLabel) => `Fingerprint Library (${countLabel} Models)`,
    heroDesc:
      "Browse signature swatches and probe distributions across built-in models, or enroll a custom baseline.",
    searchPlaceholder: "Search model ID, alias, or family (e.g. gpt-6.2, grok, minimax, deepseek)...",
    enrollBtn: "+ Enroll Baseline",
    allVendors: "All",
    otherVendors: "Other",
    myBaselines: "My Baselines",
    stealthOnly: "Stealth Canary only",
    sortLabel: "Sort",
    sortName: "Name",
    sortCells: "Cells",
    sortPoints: "Samples",
    cellsUnit: "cells",
    pointsUnit: "pts",
    customBadge: "Custom",
    canaryBadge: "Stealth Canary",
    emptyState: "No matching fingerprints found.",
    inspectorTitle: "Fingerprint Inspector",
    inspectorSwatches: "Signature Swatches",
    inspectorProbes: "Per-Probe Color Distribution",
    inspectorStandardTab: "Standard Probes",
    inspectorStealthTab: "Stealth Probes (CSS/JSON)",
    inspectorVerifyBtn: "Verify this model",
    inspectorDelete: "Delete Custom Baseline",
    inspectorDeleteConfirm: "Confirm delete?",
    inspectorDeleteCancel: "Cancel",
    enrollTitle: "Enroll New Baseline",
    enrollDesc:
      "Run a full probe sweep against your endpoint and save its fingerprint locally to ~/.hueprint/baselines.json.",
    enrollIdLabel: "Baseline ID",
    enrollDisplayNameLabel: "Display Name",
    enrollVendorLabel: "Vendor",
    enrollFamilyLabel: "Model Family",
    enrollSubmitBtn: "Sample & Save Baseline",
  },
  settings: {
    appearanceLabel: "Appearance",
    appearanceSystem: "System",
    appearanceLight: "Proof Paper",
    appearanceDark: "Darkroom",
    languageLabel: "Language",
    concurrencyLabel: "Default Concurrency",
    concurrencyHint: "Parallel probe calls (1–12, recommended 6)",
    endpointsTitle: "Saved Offline Endpoints (Shared with CLI / TUI)",
    endpointsEmpty: "No saved offline endpoints yet. Save one from the Verify form or via `hueprint endpoints add`.",
    endpointsDefaultBadge: "Default",
    endpointsSetDefault: "Set Default",
    endpointsDelete: "Delete",
    aboutTitle: "About HuePrint",
    aboutDesc:
      "Black-box LLM identity verification using RGB100 color geometry, regularized energy distance, permutation tests, and implicit CSS/JSON probes.",
    closeBtn: "Done",
  },
  common: {
    close: "Close",
    loading: "Loading…",
    errorPrefix: "Error: ",
    aborted: "Detection stopped by user.",
  },
};

export function getWebStrings(locale: Locale): WebStrings {
  return locale === "zh-CN" ? ZH_CN : EN_US;
}
