import type {
  ApiProtocol,
  AttributionGateResult,
  AttributionMode,
  CompareVerdictLevel,
  Locale,
  NormalizedProtocol,
  VerdictLevel,
} from "./types.js";

export interface I18nDictionary {
  locale: Locale;
  verdictLabels: Record<VerdictLevel, string>;
  sameModelVariantLabel: string;
  compareLabels: Record<CompareVerdictLevel, string>;
  verdictHeadlines: {
    match: (claimed: string, score: number) => string;
    matchWithSurfaceDrift: (claimed: string, score: number) => string;
    suspicious: (claimed: string, top: string) => string;
    suspiciousLowNeighbors: (claimed: string) => string;
    sameModelVariant: (claimed: string, top: string) => string;
    mismatchSwap: (claimed: string, top: string) => string;
    mismatchDowngrade: (claimed: string, top: string) => string;
    mismatchNearNeighborClue: (claimed: string, top: string) => string;
    mismatchTightUnlisted: (claimed: string) => string;
    mismatchTentative: (claimed: string) => string;
    mismatchUnknown: (claimed: string) => string;
    mismatchLowNeighbors: (claimed: string) => string;
    suspiciousTightUnlisted: (claimed: string) => string;
    unknownModel: (claimed: string, top: string | null) => string;
    unknownModelLowNeighbors: (claimed: string) => string;
    unknownStealthMissing: (claimed: string) => string;
    insufficientData: () => string;
  };
  verdictSummaries: {
    match: (claimed: string, energy: number, tau: number, pVal: number | null) => string;
    matchWithSurfaceDrift: (claimed: string, energy: number, tau: number, hexJsd: number) => string;
    suspicious: (claimed: string, energy: number, tau: number, top: string, recommendStage2: boolean) => string;
    suspiciousLowNeighbors: (claimed: string, energy: number, tau: number, recommendStage2: boolean, gate?: AttributionGateResult) => string;
    suspiciousTightUnlisted: (claimed: string, energy: number, tau: number, cutoff: number, excessDispersion: number, recommendStage2: boolean) => string;
    sameModelVariant: (claimed: string, top: string, claimedDist: number, tau: number, topEnergy: number, recommendStage2: boolean, unlistedClaimed?: boolean) => string;
    mismatchSwap: (claimed: string, top: string, topScore: number, claimedEnergy: number, topEnergy: number) => string;
    mismatchDowngrade: (claimed: string, top: string, family: string, claimedEnergy: number, topEnergy: number) => string;
    mismatchNearNeighborClue: (claimed: string, claimedEnergy: number, tau: number, top: string, topScore: number, gap12: number, cutoff: number, sameFamily: boolean, recommendStage2: boolean) => string;
    mismatchTightUnlisted: (claimed: string, claimedEnergy: number, tau: number, cutoff: number, excessDispersion: number, recommendStage2: boolean) => string;
    mismatchTentative: (claimed: string, claimedEnergy: number, tau: number, top: string) => string;
    mismatchNoMatch: (claimed: string, claimedEnergy: number, tau: number) => string;
    mismatchLowNeighbors: (claimed: string, claimedEnergy: number, tau: number, recommendStage2: boolean, gate?: AttributionGateResult) => string;
    stealthSmallBaselineHint: (claimed: string, refMedianN: number) => string;
    unknownModel: (claimed: string, top: string | null, topScore: number | null) => string;
    unknownModelLowNeighbors: (claimed: string, gate?: AttributionGateResult) => string;
    unknownStealthMissing: (claimed: string, top: string | null, topScore: number | null, lowNeighbors?: boolean, gate?: AttributionGateResult) => string;
    insufficientData: (validCells: number) => string;
  };
  compareHeadlines: {
    same_model: (score: number) => string;
    drifted: (score: number) => string;
    different_model: (score: number) => string;
    insufficient_data: () => string;
  };
  compareSummaries: {
    same_model: (energy: number, tau: number, pVal: number | null) => string;
    drifted: (energy: number, tau: number, hexJsd: number, pVal: number | null) => string;
    different_model: (energy: number, tau: number, pVal: number | null) => string;
    insufficient_data: (shared: number) => string;
  };
  anomalies: {
    unrequested_reasoning_traces: { title: string; detail: (count: number, pct: string) => string };
    hidden_token_overhead: { title: string; detail: (count: number, pct: string) => string };
    injected_system_prompt: {
      title: string;
      detail: (count: number, pct: string, medTokens: number, medCached: number | null) => string;
    };
    input_token_variance: {
      title: string;
      detail: (cellCount: number, totalCells: number, examples: string[]) => string;
    };
    mixed_upstream_telemetry: { title: string; detail: (reasons: string[]) => string };
    response_caching_suspect: { title: string; detail: (cells: string[]) => string };
    low_entropy_replay_suspect: { title: string; detail: (qEnt: string, rEnt: string) => string };
    t0_non_determinism: { title: string; detail: (cells: number) => string };
    low_validity_rate: { title: string; detail: (pct: string) => string };
    reported_model_mismatch: { title: string; detail: (claimed: string, reported: string[]) => string };
    cross_gateway_surface_drift: { title: string; detail: (hexJsd: string, energyReg: string) => string };
  };
  ui: {
    appName: string;
    tagline: string;
    stage1Label: string;
    stage2Label: string;
    customLabel: string;
    recommendStage2Banner: string;
    metrics: {
      energy_reg: string;
      u_reg_clipped: string;
      hybrid: string;
      robust_manifold: string;
      voxel_jsd: string;
      hex_jsd: string;
      w2_raw: string;
      side_jsd: string;
    };
  };
}

const EN_US: I18nDictionary = {
  locale: "en-US",
  verdictLabels: {
    match: "Verified Match",
    suspicious: "Suspicious / Borderline",
    mismatch: "Mismatch Detected",
    unknown: "Unverified / Unknown",
  },
  sameModelVariantLabel: "Same Model (Suspected Variant)",
  compareLabels: {
    same_model: "Same Model",
    drifted: "Behavioral Drift",
    different_model: "Different Model",
    insufficient_data: "Insufficient Data",
  },
  verdictHeadlines: {
    match: (claimed, score) => `Matches ${claimed} (${score}/100)`,
    matchWithSurfaceDrift: (claimed, score) =>
      `Matches ${claimed} — format drift (${score}/100)`,
    suspicious: (claimed) => `Borderline match for ${claimed}`,
    suspiciousLowNeighbors: (claimed) =>
      `Borderline match for ${claimed} — No close model in library / gateway uses mixed routing`,
    sameModelVariant: (_claimed, top) => `Same model (suspected variant): closer to ${top}`,
    mismatchSwap: (_claimed, top) => `Likely swapped to ${top}`,
    mismatchDowngrade: (_claimed, top) => `Likely substituted with same-family ${top}`,
    mismatchNearNeighborClue: (claimed, top) =>
      `Does not match ${claimed} — Core palette close to ${top} (below hard gate)`,
    mismatchTightUnlisted: (claimed) =>
      `Does not match ${claimed} — No matching baseline in library (single-model distribution)`,
    mismatchTentative: (claimed) => `Does not match ${claimed}`,
    mismatchUnknown: (claimed) => `Does not match ${claimed}`,
    mismatchLowNeighbors: (claimed) =>
      `Does not match ${claimed} — No close model in library / gateway uses mixed routing`,
    suspiciousTightUnlisted: (claimed) =>
      `Borderline match for ${claimed} — No close baseline in library (single-model distribution)`,
    unknownModel: (claimed) => `Unlisted model: ${claimed}`,
    unknownModelLowNeighbors: (claimed) =>
      claimed
        ? `Unlisted model: ${claimed} — No close model in library / gateway uses mixed routing`
        : "No close model in library / gateway uses mixed routing",
    unknownStealthMissing: (claimed) => `No Stealth baseline for ${claimed}`,
    insufficientData: () => "Insufficient valid responses to verify",
  },
  verdictSummaries: {
    match: (claimed, energy, tau, pVal) =>
      `Color distribution aligns with ${claimed} (${energy.toFixed(4)} <= ${tau.toFixed(4)}${pVal != null ? `, p=${pVal.toFixed(3)}` : ""}).`,
    matchWithSurfaceDrift: (claimed, energy, tau, hexJsd) =>
      `Core colors match ${claimed} (${energy.toFixed(4)} <= ${tau.toFixed(4)}), with minor gateway formatting drift (Hex JSD ${hexJsd.toFixed(3)}).`,
    suspicious: (claimed, energy, tau, top, recS2) =>
      `Distance to ${claimed} (${energy.toFixed(4)}) sits near cutoff (${tau.toFixed(4)}); closest candidate is ${top}.${recS2 ? " Run deep confirmation (+30 calls) to verify." : ""}`,
    suspiciousLowNeighbors: (claimed, energy, tau, recS2, gate) =>
      `Distance to ${claimed} (${energy.toFixed(4)}) sits near cutoff (${tau.toFixed(4)}), and ${formatLowNeighborReason("en-US", gate)}.${recS2 ? " Run deep confirmation (+30 calls) to verify." : ""}`,
    suspiciousTightUnlisted: (claimed, energy, tau, cutoff, disp, recS2) =>
      `Distance to ${claimed} (${energy.toFixed(4)}) sits near cutoff (${tau.toFixed(4)}). All Top-10 neighbors scored below ${cutoff} with tight within-cell dispersion (Δ=${disp.toFixed(3)}, non-mixed palette).${recS2 ? " Run deep confirmation (+30 calls) to verify." : ""}`,
    sameModelVariant: (claimed, top, claimedDist, tau, topEnergy, recS2, unlisted) =>
      unlisted
        ? `No dedicated baseline for ${claimed}; probe distribution aligns with its GPT base/Pro counterpart ${top} (${claimedDist.toFixed(4)} vs cutoff ${tau.toFixed(4)}).${recS2 ? " Run deep confirmation (+30 calls) to verify." : ""}`
        : `Aligns more closely with ${top} (${topEnergy.toFixed(4)}) than ${claimed} (${claimedDist.toFixed(4)} vs cutoff ${tau.toFixed(4)}); both share the same GPT base model as base/Pro variants.${recS2 ? " Run deep confirmation (+30 calls) to verify." : ""}`,
    mismatchSwap: (claimed, top, topScore, claimedEnergy, topEnergy) =>
      `Diverges from ${claimed} (${claimedEnergy.toFixed(4)}) and closely aligns with ${top} (${topEnergy.toFixed(4)}, ${topScore}/100).`,
    mismatchDowngrade: (claimed, top, family, claimedEnergy, topEnergy) =>
      `Diverges from ${claimed} (${claimedEnergy.toFixed(4)}), aligning with same-family (${family}) ${top} (${topEnergy.toFixed(4)}).`,
    mismatchNearNeighborClue: (claimed, claimedEnergy, tau, top, topScore, gap12, cutoff, sameFamily, recS2) =>
      `Clearly diverges from ${claimed} (${claimedEnergy.toFixed(4)} > ${tau.toFixed(4)}). Within-cell dispersion stays tight (non-mixed palette) and core colors align closely with ${sameFamily ? "same-family " : ""}${top} (${topScore}/100, +${gap12} ahead of #2), though formatting or system-prompt mutation kept it below the ${cutoff} hard gate.${recS2 ? " Run deep confirmation (+30 calls) to verify." : ""}`,
    mismatchTightUnlisted: (claimed, claimedEnergy, tau, cutoff, disp, recS2) =>
      `Clearly diverges from ${claimed} (${claimedEnergy.toFixed(4)} > ${tau.toFixed(4)}). All Top-10 neighbors scored below ${cutoff}, while within-cell dispersion is tight (Δ=${disp.toFixed(3)}, non-mixed palette), pointing to an unlisted model or checkpoint or prompt-shifted baseline.${recS2 ? " Run deep confirmation (+30 calls) to verify." : ""}`,
    mismatchTentative: (claimed, claimedEnergy, tau) =>
      `Clearly diverges from ${claimed} (${claimedEnergy.toFixed(4)} > ${tau.toFixed(4)}). Quick screen has too few samples to lock the actual model — run deep confirmation (+30 calls).`,
    mismatchNoMatch: (claimed, claimedEnergy, tau) =>
      `Clearly diverges from ${claimed} (${claimedEnergy.toFixed(4)} > ${tau.toFixed(4)}), with no close match in the library.`,
    mismatchLowNeighbors: (claimed, claimedEnergy, tau, recS2, gate) =>
      `Clearly diverges from ${claimed} (${claimedEnergy.toFixed(4)} > ${tau.toFixed(4)}), and ${formatLowNeighborReason("en-US", gate)}.${recS2 ? " Run deep confirmation (+30 calls) to verify." : ""}`,
    stealthSmallBaselineHint: (claimed, refMedianN) =>
      ` Note: ${claimed} has a small Stealth baseline (~${Math.round(refMedianN)} reps/cell); run a Standard or Deep check to cross-verify.`,
    unknownModel: (claimed, top, topScore) =>
      top
        ? `No baseline on file for "${claimed}". Closest known model: ${top} (${topScore}/100).`
        : `No baseline on file for "${claimed}". Save this probe as a custom baseline.`,
    unknownModelLowNeighbors: (claimed, gate) =>
      `No baseline on file for "${claimed}", and ${formatLowNeighborReason("en-US", gate)}.`,
    unknownStealthMissing: (claimed, top, topScore, lowNeighbors, gate) => {
      const reason = formatLowNeighborReason("en-US", gate);
      const capReason = reason.charAt(0).toUpperCase() + reason.slice(1);
      return `"${claimed}" is in the reference library, but has no Stealth (implicit CSS/JSON) baseline yet. Switch to Quick/Standard/Deep mode or enroll a Stealth baseline.${lowNeighbors ? ` ${capReason}.` : top ? ` Closest Stealth-enrolled model: ${top} (${topScore}/100).` : ""}`;
    },
    insufficientData: (validCells) =>
      `Only ${validCells} valid probe cell(s) collected; at least 2 valid cells are required.`,
  },
  compareHeadlines: {
    same_model: (score) => `Consistent behavior — likely the same model (${score}/100)`,
    drifted: (score) => `Moderate drift detected between endpoints (${score}/100)`,
    different_model: (score) => `Different underlying model behavior (${score}/100)`,
    insufficient_data: () => "Insufficient shared valid cells to compare",
  },
  compareSummaries: {
    same_model: (energy, tau, pVal) =>
      `Both snapshots share compatible color geometry (energy ${energy.toFixed(4)} <= ${tau.toFixed(4)}${pVal != null ? `, permutation p=${pVal.toFixed(3)}` : ""}).`,
    drifted: (energy, tau, hexJsd, pVal) =>
      `Color geometry stays near the threshold (energy ${energy.toFixed(4)} vs ${tau.toFixed(4)}), with discrete drift (Hex JSD ${hexJsd.toFixed(3)}${pVal != null ? `, p=${pVal.toFixed(3)}` : ""}), consistent with cross-gateway routing, sampling parameters, or minor checkpoint shifts.`,
    different_model: (energy, tau, pVal) =>
      `Color distributions differ (energy ${energy.toFixed(4)} > ${tau.toFixed(4)}${pVal != null ? `, permutation p=${pVal.toFixed(3)}` : ""}), indicating different model weights or checkpoint changes.`,
    insufficient_data: (shared) =>
      `Only ${shared} overlapping valid cell(s) found between the two snapshots.`,
  },
  anomalies: {
    unrequested_reasoning_traces: {
      title: "Reasoning trace present",
      detail: (count, pct) => `${count} response(s) (${pct}) contained hidden or explicit <think> reasoning tokens.`,
    },
    hidden_token_overhead: {
      title: "High output token overhead",
      detail: (count, pct) => `${count} response(s) (${pct}) emitted >35 output tokens without visible reasoning tags.`,
    },
    injected_system_prompt: {
      title: "Hidden system prompt injection suspected",
      detail: (count, pct, medTokens, medCached) =>
        `${count} response(s) (${pct}) billed ~${medTokens} input tokens${medCached != null ? ` (~${medCached} cached)` : ""} vs. ~60–150 expected for raw HuePrint probes — typical of Codex/IDE OAuth pools prepending fixed instructions, which can skew standard color priors (verify with Stealth mode).`,
    },
    input_token_variance: {
      title: "Inconsistent input_tokens on identical prompts",
      detail: (cellCount, totalCells, examples) =>
        `${cellCount}/${totalCells} identical-prompt cell(s) billed fluctuating input_tokens (${examples.join("; ")}). Because HuePrint sends byte-identical payloads per cell, token drift indicates dynamic system-prompt rewriting or multi-wrapper pool routing.`,
    },
    mixed_upstream_telemetry: {
      title: "Multi-channel mixed routing detected",
      detail: (reasons) =>
        `Request telemetry split across distinct upstream channels within one run (${reasons.join("; ")}), indicating mixed-pool or sticky-hash routing.`,
    },
    response_caching_suspect: {
      title: "Suspected response caching",
      detail: (cells) => `Collapsed to a single hex at T=1.0 with <50% median latency in cell(s): ${cells.join(", ")}.`,
    },
    low_entropy_replay_suspect: {
      title: "Low-entropy replay / collapse",
      detail: (qEnt, rEnt) => `Query hex entropy (${qEnt} bits) collapsed below 25% of reference entropy (${rEnt} bits).`,
    },
    t0_non_determinism: {
      title: "T=0 non-determinism",
      detail: (cells) => `${cells} cell(s) produced multiple distinct colors even at temperature=0.`,
    },
    low_validity_rate: {
      title: "Low format compliance",
      detail: (pct) => `Only ${pct} of responses parsed cleanly into valid hex/RGB colors.`,
    },
    reported_model_mismatch: {
      title: "Reported model header mismatch",
      detail: (claimed, reported) => `Claimed "${claimed}", but API responses reported: ${reported.join(", ")}.`,
    },
    cross_gateway_surface_drift: {
      title: "Surface syntax / gateway drift",
      detail: (hexJsd, energyReg) =>
        `Discrete Hex JSD is elevated (${hexJsd}) while continuous 3D color energy remains low (${energyReg}), typical of cross-gateway routing.`,
    },
  },
  ui: {
    appName: "HuePrint",
    tagline: "Color-Preference Model Consistency Detection Tool",
    stage1Label: "Stage-1 Quick Screen",
    stage2Label: "Stage-2 Confirmation",
    customLabel: "Custom Probe",
    recommendStage2Banner: "Borderline Stage-1 score — Stage-2 confirmation (+30 calls) recommended.",
    metrics: {
      energy_reg: "Regularized Energy",
      u_reg_clipped: "Unbiased U-Energy",
      hybrid: "Hybrid Composite",
      robust_manifold: "Robust Manifold",
      voxel_jsd: "Voxel JSD (8x8x8)",
      hex_jsd: "Exact Hex JSD",
      w2_raw: "Bures-Wasserstein W2",
      side_jsd: "Syntax & CoT JSD",
    },
  },
};

const ZH_CN: I18nDictionary = {
  locale: "zh-CN",
  verdictLabels: {
    match: "验证一致",
    suspicious: "可疑 / 临界",
    mismatch: "检测到模型不符",
    unknown: "未知 / 未收录",
  },
  sameModelVariantLabel: "同模型（疑似变体）",
  compareLabels: {
    same_model: "同一模型",
    drifted: "行为漂移",
    different_model: "不同模型",
    insufficient_data: "数据不足",
  },
  verdictHeadlines: {
    match: (claimed, score) => `与 ${claimed} 一致（${score}/100）`,
    matchWithSurfaceDrift: (claimed, score) =>
      `与 ${claimed} 一致 存在格式漂移（${score}/100）`,
    suspicious: (claimed) => `与 ${claimed} 差异临界`,
    suspiciousLowNeighbors: (claimed) =>
      `与 ${claimed} 差异临界，指纹库无相近模型/该网关采用混合路由`,
    sameModelVariant: (_claimed, top) => `同模型（疑似变体）：更接近 ${top}`,
    mismatchSwap: (_claimed, top) => `疑似替换为 ${top}`,
    mismatchDowngrade: (_claimed, top) => `疑似替换为同家族模型 ${top}`,
    mismatchNearNeighborClue: (claimed, top) =>
      `与 ${claimed} 不符，核心色板接近 ${top}（未达硬归因门槛）`,
    mismatchTightUnlisted: (claimed) =>
      `与 ${claimed} 不符，指纹库无匹配基线（单模型收敛分布）`,
    mismatchTentative: (claimed) => `与 ${claimed} 不符`,
    mismatchUnknown: (claimed) => `与 ${claimed} 不符`,
    mismatchLowNeighbors: (claimed) =>
      `与 ${claimed} 不符，指纹库无相近模型/该网关采用混合路由`,
    suspiciousTightUnlisted: (claimed) =>
      `与 ${claimed} 差异临界，指纹库无匹配基线（单模型收敛分布）`,
    unknownModel: (claimed) => `未收录模型：${claimed}`,
    unknownModelLowNeighbors: (claimed) =>
      claimed
        ? `未收录模型：${claimed}，指纹库无相近模型/该网关采用混合路由`
        : "指纹库无相近模型/该网关采用混合路由",
    unknownStealthMissing: (claimed) => `${claimed} 缺少隐蔽探针基线`,
    insufficientData: () => "有效颜色样本不足，无法完成校验",
  },
  verdictSummaries: {
    match: (claimed, energy, tau, pVal) =>
      `色彩分布与 ${claimed} 基线吻合（距离 ${energy.toFixed(4)} <= 阈值 ${tau.toFixed(4)}${pVal != null ? `，p=${pVal.toFixed(3)}` : ""}）。`,
    matchWithSurfaceDrift: (claimed, energy, tau, hexJsd) =>
      `核心色彩与 ${claimed} 一致（距离 ${energy.toFixed(4)} <= ${tau.toFixed(4)}），仅输出格式有轻微网关差异（Hex JSD ${hexJsd.toFixed(3)}）。`,
    suspicious: (claimed, energy, tau, top, recS2) =>
      `与 ${claimed} 的距离（${energy.toFixed(4)}）接近阈值（${tau.toFixed(4)}），目前最接近 ${top}。${recS2 ? "建议执行深度复核（+30 次）确认。" : ""}`,
    suspiciousLowNeighbors: (claimed, energy, tau, recS2, gate) =>
      `与 ${claimed} 的距离（${energy.toFixed(4)}）接近阈值（${tau.toFixed(4)}），且 ${formatLowNeighborReason("zh-CN", gate)}。${recS2 ? "建议执行深度复核（+30 次）确认。" : ""}`,
    suspiciousTightUnlisted: (claimed, energy, tau, cutoff, disp, recS2) =>
      `与 ${claimed} 的距离（${energy.toFixed(4)}）接近阈值（${tau.toFixed(4)}）。Top-10 最近邻均低于 ${cutoff} 分，但样本内分布收敛（Δ=${disp.toFixed(3)}，非色彩混流）。${recS2 ? "建议执行深度复核（+30 次）确认。" : ""}`,
    sameModelVariant: (claimed, top, claimedDist, tau, topEnergy, recS2, unlisted) =>
      unlisted
        ? `指纹库暂无 ${claimed} 的独立基线，实测分布与同底座 GPT 变体 ${top} 高度接近（距离 ${claimedDist.toFixed(4)} vs 阈值 ${tau.toFixed(4)}）。${recS2 ? "建议执行深度复核（+30 次）进一步确认。" : ""}`
        : `实测更接近 ${top}（距离 ${topEnergy.toFixed(4)}），与声称的 ${claimed}（距离 ${claimedDist.toFixed(4)} vs 阈值 ${tau.toFixed(4)}）属于同一 GPT 底座模型的 Pro/基础变体。${recS2 ? "建议执行深度复核（+30 次）确认。" : ""}`,
    mismatchSwap: (claimed, top, topScore, claimedEnergy, topEnergy) =>
      `明显偏离声称的 ${claimed}（距离 ${claimedEnergy.toFixed(4)}），与 ${top} 高度接近（距离 ${topEnergy.toFixed(4)}，${topScore}/100）。`,
    mismatchDowngrade: (claimed, top, family, claimedEnergy, topEnergy) =>
      `明显偏离声称的 ${claimed}（距离 ${claimedEnergy.toFixed(4)}），更接近同家族（${family}）的 ${top}（距离 ${topEnergy.toFixed(4)}）。`,
    mismatchNearNeighborClue: (claimed, claimedEnergy, tau, top, topScore, gap12, cutoff, sameFamily, recS2) =>
      `实测明显偏离 ${claimed}（距离 ${claimedEnergy.toFixed(4)} > 阈值 ${tau.toFixed(4)}）。样本内分布收敛（非色彩混流），核心色板与${sameFamily ? "同家族 " : ""}${top} 高度接近（${topScore}/100，领先第 2 名 ${gap12} 分），但受表层格式或系统提示词改写影响未达硬归因门槛（${cutoff} 分）。${recS2 ? "建议执行深度复核（+30 次）进一步确认。" : ""}`,
    mismatchTightUnlisted: (claimed, claimedEnergy, tau, cutoff, disp, recS2) =>
      `实测明显偏离 ${claimed}（距离 ${claimedEnergy.toFixed(4)} > 阈值 ${tau.toFixed(4)}）。Top-10 最近邻均低于 ${cutoff} 分，但样本内分布收敛（Δ=${disp.toFixed(3)}，非色彩混流），更可能是未收录模型/新版本或受提示词改写偏移。${recS2 ? "建议执行深度复核（+30 次）进一步确认。" : ""}`,
    mismatchTentative: (claimed, claimedEnergy, tau) =>
      `实测色彩明显偏离 ${claimed}（距离 ${claimedEnergy.toFixed(4)} > 阈值 ${tau.toFixed(4)}）。当前快速初筛样本较少，暂无法锁定真实模型，建议执行深度复核（+30 次）确认。`,
    mismatchNoMatch: (claimed, claimedEnergy, tau) =>
      `实测色彩明显偏离 ${claimed}（距离 ${claimedEnergy.toFixed(4)} > 阈值 ${tau.toFixed(4)}），且指纹库中暂无高度匹配的已知模型。`,
    mismatchLowNeighbors: (claimed, claimedEnergy, tau, recS2, gate) =>
      `实测色彩明显偏离 ${claimed}（距离 ${claimedEnergy.toFixed(4)} > 阈值 ${tau.toFixed(4)}），且 ${formatLowNeighborReason("zh-CN", gate)}。${recS2 ? "建议执行深度复核（+30 次）进一步确认。" : ""}`,
    stealthSmallBaselineHint: (claimed, refMedianN) =>
      ` 此外，${claimed} 当前隐蔽基线样本较少（每格约 ${Math.round(refMedianN)} 次），建议补跑标准或深度常规模式交叉复核。`,
    unknownModel: (claimed, top, topScore) =>
      top
        ? `指纹库暂无 "${claimed}" 的基线，当前最接近 ${top}（${topScore}/100）。`
        : `指纹库暂无 "${claimed}" 的基线，可将其保存为自定义基线。`,
    unknownModelLowNeighbors: (claimed, gate) =>
      `指纹库暂无 "${claimed}" 的基线，且 ${formatLowNeighborReason("zh-CN", gate)}。`,
    unknownStealthMissing: (claimed, top, topScore, lowNeighbors, gate) =>
      `"${claimed}" 已收录在标准指纹库中，但暂无隐蔽（Stealth CSS/JSON）基线。请改用快速/标准/深度模式，或先录入隐蔽基线。${lowNeighbors ? `${formatLowNeighborReason("zh-CN", gate)}。` : top ? `当前最接近的已收录隐蔽模型：${top}（${topScore}/100）。` : ""}`,
    insufficientData: (validCells) =>
      `仅收集到 ${validCells} 个有效探针单元；至少需要 2 个有效单元。`,
  },
  compareHeadlines: {
    same_model: (score) => `两个接口行为一致，为同一模型（${score}/100）`,
    drifted: (score) => `检测到中等程度的行为漂移（${score}/100）`,
    different_model: (score) => `底层模型行为差异明显（${score}/100）`,
    insufficient_data: () => "重合的有效探针单元不足，无法对比",
  },
  compareSummaries: {
    same_model: (energy, tau, pVal) =>
      `两份快照的 3D 色彩几何分布一致（能量距离 ${energy.toFixed(4)} <= ${tau.toFixed(4)}${pVal != null ? `，置换检验 p=${pVal.toFixed(3)}` : ""}）。`,
    drifted: (energy, tau, hexJsd, pVal) =>
      `色彩几何距离处于临界区间（能量距离 ${energy.toFixed(4)} vs 阈值 ${tau.toFixed(4)}），且离散 Hex 分布存在偏移（Hex JSD ${hexJsd.toFixed(3)}${pVal != null ? `，p=${pVal.toFixed(3)}` : ""}），常见于跨网关路由、采样参数或小版本更新变化。`,
    different_model: (energy, tau, pVal) =>
      `两份快照的色彩分布差异明显（能量距离 ${energy.toFixed(4)} > ${tau.toFixed(4)}${pVal != null ? `，置换检验 p=${pVal.toFixed(3)}` : ""}），底层权重或模型版本不同。`,
    insufficient_data: (shared) =>
      `两份快照之间仅存在 ${shared} 个重合的有效探针单元。`,
  },
  anomalies: {
    unrequested_reasoning_traces: {
      title: "包含思考链输出",
      detail: (count, pct) => `共 ${count} 条响应（${pct}）包含隐式或显式 <think> 推理文本。`,
    },
    hidden_token_overhead: {
      title: "输出 Token 偏高",
      detail: (count, pct) => `共 ${count} 条响应（${pct}）在无可见思考标签的情况下输出超过 35 个 Token。`,
    },
    injected_system_prompt: {
      title: "疑似前置注入隐藏系统提示词",
      detail: (count, pct, medTokens, medCached) =>
        `共 ${count} 次请求（${pct}）消耗约 ${medTokens} input tokens${medCached != null ? `（缓存约 ${medCached}）` : ""}，远超 HuePrint 原始探针（~60–150 tokens）—— 常见于 Codex/IDE OAuth 逆向号池强行拼接固定系统指令，可能扭曲标准色彩先验，建议结合隐蔽模式（Stealth）研判。`,
    },
    input_token_variance: {
      title: "同探针输入 Token 账单跳变（疑似改写请求或多套壳混接）",
      detail: (cellCount, totalCells, examples) =>
        `共 ${cellCount}/${totalCells} 个相同请求单元出现 input_tokens 上下波动（如 ${examples.join("；")}）。HuePrint 对同一单元发送逐字节一致的请求体，账单跳变说明网关存在动态改写 system/请求体或多套壳渠道混接。`,
    },
    mixed_upstream_telemetry: {
      title: "遥测实锤多渠道混流",
      detail: (reasons) =>
        `同一次探测内底层遥测特征分裂为多种上游渠道（${reasons.join("；")}），说明该网关存在多号池混流或粘性路由切换。`,
    },
    response_caching_suspect: {
      title: "疑似响应缓存 / 固定返回",
      detail: (cells) => `在 T=1.0 下以下单元仅返回单一颜色且延迟低于中位数 50%：${cells.join(", ")}。`,
    },
    low_entropy_replay_suspect: {
      title: "低熵塌缩 / 重放嫌疑",
      detail: (qEnt, rEnt) => `实测 Hex 熵（${qEnt} bits）跌破参考基线熵（${rEnt} bits）的 25%。`,
    },
    t0_non_determinism: {
      title: "T=0 非确定性输出",
      detail: (cells) => `共有 ${cells} 个探针单元在 temperature=0 下仍输出了多种不同颜色。`,
    },
    low_validity_rate: {
      title: "颜色格式遵循率偏低",
      detail: (pct) => `仅 ${pct} 的响应被成功解析为有效 Hex/RGB 颜色。`,
    },
    reported_model_mismatch: {
      title: "响应头模型名与声称不符",
      detail: (claimed, reported) => `声称模型为 "${claimed}"，但接口实际返回模型字段为：${reported.join(", ")}。`,
    },
    cross_gateway_surface_drift: {
      title: "表层格式 / 跨网关漂移",
      detail: (hexJsd, energyReg) =>
        `离散 Hex JSD 偏高（${hexJsd}），但连续 3D 色彩能量距离仍保持低位（${energyReg}），属于典型的跨网关路由特征。`,
    },
  },
  ui: {
    appName: "影色舞 HuePrint",
    tagline: "基于色彩偏好的模型一致性检测工具",
    stage1Label: "Stage-1 快速初筛",
    stage2Label: "Stage-2 深度复核",
    customLabel: "自定义探测",
    recommendStage2Banner: "Stage-1 处于临界区间，建议追加 30 次调用执行 Stage-2 复核。",
    metrics: {
      energy_reg: "正则化能量距离",
      u_reg_clipped: "无偏 U 统计量",
      hybrid: "混合综合距离",
      robust_manifold: "鲁棒流形距离",
      voxel_jsd: "体素 JSD (8×8×8)",
      hex_jsd: "精确 Hex JSD",
      w2_raw: "Bures-Wasserstein W2",
      side_jsd: "语法与思考链 JSD",
    },
  },
};

export function getDictionary(locale: Locale = "en-US"): I18nDictionary {
  return locale === "zh-CN" ? ZH_CN : EN_US;
}

export function normalizeLocale(input?: string | null): Locale {
  if (!input) return "en-US";
  const lower = input.toLowerCase();
  if (lower.startsWith("zh")) return "zh-CN";
  return "en-US";
}

/**
 * Reference models suspected to be different quantizations of the same checkpoint.
 * Their color fingerprints overlap, so attribution between them is not always reliable.
 */
export const QUANT_TWIN_MODEL_IDS: readonly string[] = ["openai/gpt-6.1-sol", "openai/gpt-6-astra"];

/** Optional leaderboard caveat segments; `strong` segments are the model names to emphasize. */
export interface QuantTwinNoticeSegment {
  text: string;
  strong?: boolean;
}

export function isQuantTwinModel(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  return QUANT_TWIN_MODEL_IDS.includes(modelId.trim().toLowerCase());
}

/**
 * Returns the quantization-twin caveat when GPT-6.1 Sol or GPT-6 Astra appears
 * within the Top-N (default 10) candidates; otherwise `null`.
 */
export function getQuantTwinNotice(
  candidates: readonly { modelId: string }[],
  locale: Locale = "en-US",
  topN = 10
): QuantTwinNoticeSegment[] | null {
  if (!candidates.slice(0, topN).some((c) => isQuantTwinModel(c.modelId))) return null;
  return locale === "zh-CN"
    ? [
        { text: "因 " },
        { text: "GPT-6.1 Sol", strong: true },
        { text: " 和 " },
        { text: "GPT-6 Astra", strong: true },
        { text: " 疑似同属相同 Checkpoint 的不同量化版本，故有时无法区分二者。" },
      ]
    : [
        { text: "" },
        { text: "GPT-6.1 Sol", strong: true },
        { text: " and " },
        { text: "GPT-6 Astra", strong: true },
        { text: " appear to be different quantizations of the same checkpoint, so they sometimes cannot be told apart." },
      ];
}

/**
 * Default legacy score cutoff when evaluating Top-N neighbors without ABG-Core context.
 */
export const LOW_NEIGHBOR_SCORE_CUTOFF = 82;

export const ABG_CORE_MODE_CUTOFFS: Record<AttributionMode, number> = {
  quick: 74,
  stealth: 78,
  standard: 81,
  deep: 84,
};
export const ABG_CORE_SMALL_N_MAX_REF_REPS = 3;
export const ABG_CORE_SMALL_N_MIN_SCORE = 72;
export const ABG_CORE_SMALL_N_MIN_SCORE_U = 80;
export const ABG_CORE_SMALL_N_MIN_GAP12 = 4;
export const ABG_CORE_MAX_EXCESS_DISPERSION = 0.08;

export const LOW_NEIGHBOR_COPY_ZH = "指纹库无相近模型/该网关采用混合路由";
export const LOW_NEIGHBOR_COPY_EN = "No close model in library / gateway uses mixed routing";

function formatLowNeighborReason(locale: Locale, gate?: AttributionGateResult): string {
  if (gate && !gate.passed && gate.reason === "excess_dispersion" && gate.excessDispersion !== null) {
    return locale === "zh-CN"
      ? `样本内超散度偏高（Δ=${gate.excessDispersion.toFixed(3)} > ${ABG_CORE_MAX_EXCESS_DISPERSION.toFixed(3)}）：${LOW_NEIGHBOR_COPY_ZH}`
      : `within-cell excess dispersion is elevated (Δ=${gate.excessDispersion.toFixed(3)} > ${ABG_CORE_MAX_EXCESS_DISPERSION.toFixed(3)}): ${LOW_NEIGHBOR_COPY_EN}`;
  }
  const cutoff = gate?.modeCutoff ?? LOW_NEIGHBOR_SCORE_CUTOFF;
  if (gate && !gate.passed && gate.excessDispersion !== null && gate.excessDispersion <= 0.02) {
    return locale === "zh-CN"
      ? `Top-10 最近邻得分均低于 ${cutoff}，但样本内分布收敛（Δ=${gate.excessDispersion.toFixed(3)}，非色彩混流）：疑似未收录模型或受提示词改写偏移`
      : `all Top-10 nearest neighbors scored below ${cutoff} with tight within-cell dispersion (Δ=${gate.excessDispersion.toFixed(3)}, non-mixed palette): likely an unlisted model or prompt-mutated baseline`;
  }
  return locale === "zh-CN"
    ? `Top-10 最近邻得分均低于 ${cutoff}：${LOW_NEIGHBOR_COPY_ZH}`
    : `all Top-10 nearest neighbors scored below ${cutoff}: ${LOW_NEIGHBOR_COPY_EN}`;
}

/**
 * Returns `true` when every candidate within Top-N (default 10) scored strictly below `cutoff` (default 82).
 */
export function isTopNeighborsBelowCutoff(
  candidates: readonly { matchScore: number }[],
  topN = 10,
  cutoff = LOW_NEIGHBOR_SCORE_CUTOFF
): boolean {
  const slice = candidates.slice(0, topN);
  if (slice.length === 0) return true;
  return slice.every((c) => c.matchScore < cutoff);
}

/**
 * Returns the leaderboard caveat when 1:1 verification did not pass (`verdict !== "match"`)
 * and the ABG-Core gate (or Top-N < cutoff fallback) rejected attribution; otherwise `null`.
 */
export function getLowNeighborNotice(
  candidates: readonly { matchScore: number }[],
  locale: Locale = "en-US",
  options: {
    verdict?: VerdictLevel;
    topN?: number;
    cutoff?: number;
    attributionGate?: AttributionGateResult;
  } = {}
): string | null {
  if (candidates.length === 0) return null;
  if (options.verdict === "match") return null;
  const topN = options.topN ?? 10;
  const shownN = Math.min(topN, candidates.length);
  const gate = options.attributionGate;
  if (gate) {
    if (gate.passed) return null;
    if (gate.reason === "excess_dispersion" && gate.excessDispersion !== null) {
      return locale === "zh-CN"
        ? `样本内超散度偏高（Δ=${gate.excessDispersion.toFixed(3)} > ${ABG_CORE_MAX_EXCESS_DISPERSION.toFixed(3)}）：${LOW_NEIGHBOR_COPY_ZH}。`
        : `Elevated within-cell dispersion (Δ=${gate.excessDispersion.toFixed(3)} > ${ABG_CORE_MAX_EXCESS_DISPERSION.toFixed(3)}): ${LOW_NEIGHBOR_COPY_EN}.`;
    }
    if (gate.excessDispersion !== null && gate.excessDispersion <= 0.02) {
      return locale === "zh-CN"
        ? `Top-${shownN} 最近邻均低于 ${gate.modeCutoff} 分，但样本内分布收敛（Δ=${gate.excessDispersion.toFixed(3)}，非色彩混流）：疑似未收录模型或受提示词改写偏移。`
        : `All Top-${shownN} nearest neighbors < ${gate.modeCutoff} with tight within-cell dispersion (Δ=${gate.excessDispersion.toFixed(3)}, non-mixed palette): likely an unlisted model or prompt-mutated baseline.`;
    }
    return locale === "zh-CN"
      ? `Top-${shownN} 最近邻均低于 ${gate.modeCutoff} 分：${LOW_NEIGHBOR_COPY_ZH}。`
      : `All Top-${shownN} nearest neighbors < ${gate.modeCutoff}: ${LOW_NEIGHBOR_COPY_EN}.`;
  }
  const cutoff = options.cutoff ?? LOW_NEIGHBOR_SCORE_CUTOFF;
  if (!isTopNeighborsBelowCutoff(candidates, topN, cutoff)) return null;
  return locale === "zh-CN"
    ? `Top-${shownN} 最近邻均低于 ${cutoff} 分：${LOW_NEIGHBOR_COPY_ZH}。`
    : `All Top-${shownN} nearest neighbors < ${cutoff}: ${LOW_NEIGHBOR_COPY_EN}.`;
}

export const SELECTABLE_PROTOCOLS: readonly ApiProtocol[] = [
  "auto",
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "cloudflare",
];

/**
 * Format a protocol identifier into its full human-readable name across CLI, TUI, and WebUI.
 */
export function formatProtocolLabel(
  protocol: ApiProtocol | NormalizedProtocol | string | undefined,
  locale: Locale = "en-US"
): string {
  const raw = (protocol ?? "auto").trim().toLowerCase().replace(/_/g, "-");
  if (raw === "" || raw === "auto") {
    return locale === "zh-CN" ? "自动识别 (Auto)" : "Auto Detect";
  }
  if (
    raw === "openai-chat" ||
    raw === "openai" ||
    raw === "cc" ||
    raw === "chat-completions" ||
    raw === "openai-cc" ||
    raw === "chat"
  ) {
    return "OpenAI Chat Completions";
  }
  if (
    raw === "openai-responses" ||
    raw === "responses" ||
    raw === "openai-resp" ||
    raw === "resp"
  ) {
    return "OpenAI Responses";
  }
  if (
    raw === "anthropic-messages" ||
    raw === "anthropic" ||
    raw === "messages" ||
    raw === "claude-code" ||
    raw === "cc-anthropic" ||
    raw === "claude-code-messages"
  ) {
    return "Anthropic Messages";
  }
  if (
    raw === "cloudflare" ||
    raw === "cf" ||
    raw === "workers-ai" ||
    raw === "cloudflare-workers-ai" ||
    raw === "cloudflare-rest"
  ) {
    return "Cloudflare Workers AI";
  }
  if (
    raw === "cloudflare-gateway" ||
    raw === "cf-gateway" ||
    raw === "cf-ai-v1" ||
    raw === "ai-gateway"
  ) {
    return "Cloudflare AI Gateway";
  }
  return String(protocol);
}
