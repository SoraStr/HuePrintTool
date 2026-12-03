import { describe, expect, it } from "vitest";
import {
  classifyAttributionMode,
  compareEndpoints,
  computeAggregateDistance,
  computeExcessDispersion,
  detectQueryAnomalies,
  groupSamplesByCell,
  isGptProVariantPair,
  isReportedModelConsistent,
  loadDemoScenarios,
  loadReferenceLibrary,
  loadThresholds,
  mergeCustomBaselines,
  parseColorResponse,
  resolveReferenceModel,
  rgbToHex,
  samplesToReferenceModel,
  summarizeReferenceCell,
  verifyEndpoint,
} from "../src/core/index.js";
import type { ProbeSample } from "../src/core/types.js";

describe("HuePrint Reference Library & Verdict Engine", () => {
  it("loads 200+ canonical models and resolves 2026 OpenRouter + Cloudflare aliases cleanly", async () => {
    const library = await loadReferenceLibrary();
    expect(library.models.length).toBeGreaterThanOrEqual(200);

    expect(resolveReferenceModel(library, "openai/gpt-4o")?.id).toBe("openai/gpt-4o");
    expect(resolveReferenceModel(library, "gpt-4o")?.id).toBe("openai/gpt-4o");
    expect(resolveReferenceModel(library, "gw-gpt-4o")?.id).toBe("openai/gpt-4o");
    expect(resolveReferenceModel(library, "claude-sonnet-5")?.id).toBe("anthropic/claude-sonnet-5");
    expect(resolveReferenceModel(library, "deepseek-v3.2")?.id).toBe("deepseek/deepseek-v3.2");
    expect(resolveReferenceModel(library, "~google/gemini-carbon-latest")?.id).toBe("google/gemini-4-carbon");
    expect(resolveReferenceModel(library, "gemini-hydrogen-latest")?.id).toBe("google/gemini-4-hydrogen");

    // 2026 expanded OpenRouter + Cloudflare models
    for (const id of [
      "minimax/minimax-m3",
      "openai/gpt-6.2-astra",
      "anthropic/claude-sonnet-5.5",
      "x-ai/grok-4.7",
      "qwen/qwen3.8-max",
      "minimax/minimax-m2.7",
      "openai/gpt-oss-20b",
      "google/gemini-4-argon",
      "google/gemini-4-neon",
      "google/gemini-4-carbon",
      "google/gemini-4-hydrogen",
      "qwen/qwen4-max",
      "deepseek/deepseek-v4.1-flash",
      "x-ai/grok-4.20",
    ]) {
      const resolved = resolveReferenceModel(library, id);
      expect(resolved?.id).toBe(id);
      expect(resolved?.cellCount).toBeGreaterThanOrEqual(20);
      expect(resolved?.signatureSwatches.length).toBeGreaterThan(0);
    }

    for (const g4Id of ["google/gemini-4-carbon", "google/gemini-4-hydrogen"]) {
      const g4 = resolveReferenceModel(library, g4Id);
      expect(g4?.cellCount).toBe(40);
      expect(Object.keys(g4?.implicitCells ?? {}).length).toBe(16);
    }
  });

  it("verifies all 4 disjoint demo scenarios accurately in en-US and zh-CN", async () => {
    const [demos, library, thresholds] = await Promise.all([
      loadDemoScenarios(),
      loadReferenceLibrary(),
      loadThresholds(),
    ]);

    const byId = Object.fromEntries(demos.scenarios.map((s) => [s.id, s]));

    // 1. Match: claimed openai/gpt-4o, real held-out s3-gpt-4o even reps
    const matchS1 = await verifyEndpoint({
      claimedModel: byId.match.claimedModel,
      samples: byId.match.stage1Samples,
      locale: "en-US",
      library,
      thresholds,
      permutations: 199,
    });
    expect(matchS1.verdict).toBe("match");
    expect(matchS1.topCandidate?.modelId).toBe("openai/gpt-4o");
    expect(matchS1.matchScore).toBeGreaterThanOrEqual(68);
    expect(matchS1.sameFamilyDowngrade).toBe(false);

    // Stage 1 + Stage 2 combined pool for match
    const matchFull = await verifyEndpoint({
      claimedModel: byId.match.claimedModel,
      samples: [...byId.match.stage1Samples, ...byId.match.stage2Samples],
      locale: "zh-CN",
      library,
      thresholds,
      permutations: 199,
    });
    expect(matchFull.verdict).toBe("match");
    expect(matchFull.stageUsed).toBe("stage2");
    expect(matchFull.topCandidate?.modelId).toBe("openai/gpt-4o");
    expect(matchFull.headline).toContain("openai/gpt-4o");

    // 2. Swap Stage-1: detects mismatch immediately, gates tentative 1:N attribution & surfaces deepseek in Top-3
    const swapS1 = await verifyEndpoint({
      claimedModel: byId.swap.claimedModel,
      samples: byId.swap.stage1Samples,
      locale: "zh-CN",
      library,
      thresholds,
      permutations: 199,
    });
    expect(swapS1.verdict).toBe("mismatch");
    expect(swapS1.recommendStage2).toBe(true);
    expect(swapS1.attributionMetric).toBe("energy_hybrid");
    expect(swapS1.attributionConfirmed).toBe(false);
    expect(
      swapS1.topCandidates.slice(0, 3).some((c) => c.modelId === "deepseek/deepseek-v3.2")
    ).toBe(true);
    expect(swapS1.topCandidate!.matchScore).toBeLessThan(70);
    expect(swapS1.headline).not.toContain("grok-4.20");
    // CoT/thinking traces are stripped by parser and must NOT trigger anomaly warnings
    expect(swapS1.anomalies.some((a) => a.code === "unrequested_reasoning_traces")).toBe(false);
    expect(swapS1.anomalies.some((a) => a.code === "hidden_token_overhead")).toBe(false);

    // Swap Stage-1 + Stage-2: Top-1 is deepseek/deepseek-v3.2 (70/100 < 74 quick cutoff), so attribution is gated with mixed-routing/unlisted copy
    const swapReport = await verifyEndpoint({
      claimedModel: byId.swap.claimedModel,
      samples: [...byId.swap.stage1Samples, ...byId.swap.stage2Samples],
      locale: "zh-CN",
      library,
      thresholds,
      permutations: 199,
    });
    expect(swapReport.verdict).toBe("mismatch");
    expect(swapReport.topCandidate?.modelId).toBe("deepseek/deepseek-v3.2");
    expect(swapReport.topCandidate!.matchScore).toBeLessThan(74);
    expect(swapReport.attributionConfirmed).toBe(false);
    expect(swapReport.attributionGate?.mode).toBe("quick");
    expect(swapReport.attributionGate?.modeCutoff).toBe(74);
    expect(swapReport.attributionGate?.passed).toBe(false);
    expect(swapReport.attributionGate?.reason).toBe("below_cutoff");
    expect(swapReport.headline).toContain("指纹库无相近模型/该网关采用混合路由");
    expect(swapReport.headline).not.toContain("deepseek/deepseek-v3.2");
    expect(swapReport.sameFamilyDowngrade).toBe(false);

    // 3. Downgrade: claimed anthropic/claude-sonnet-5, real s3-claude-haiku-4.5 even reps
    const downgradeReport = await verifyEndpoint({
      claimedModel: byId.downgrade.claimedModel,
      samples: byId.downgrade.stage1Samples,
      locale: "zh-CN",
      library,
      thresholds,
      permutations: 199,
    });
    expect(downgradeReport.verdict).toBe("mismatch");
    expect(downgradeReport.attributionConfirmed).toBe(true);
    expect(downgradeReport.attributionGate?.mode).toBe("quick");
    expect(downgradeReport.attributionGate?.passed).toBe(true);
    expect(downgradeReport.attributionGate?.reason).toBe("mode_cutoff");
    expect(downgradeReport.topCandidate?.modelId).toBe("anthropic/claude-haiku-4.5");
    expect(downgradeReport.sameFamilyDowngrade).toBe(true);
    expect(downgradeReport.headline).toContain("疑似替换为同家族模型 anthropic/claude-haiku-4.5");
    expect(downgradeReport.headline).not.toContain("降级");

    // 4. Drift: claimed openai/gpt-4.1, real S1_OR cross-gateway reps
    const driftReport = await verifyEndpoint({
      claimedModel: byId.drift.claimedModel,
      samples: [...byId.drift.stage1Samples, ...byId.drift.stage2Samples],
      locale: "en-US",
      library,
      thresholds,
      permutations: 199,
    });
    expect(driftReport.verdict).toBe("match");
    expect(driftReport.topCandidate?.modelId).toBe("openai/gpt-4.1");
    expect(driftReport.anomalies.some((a) => a.code === "cross_gateway_surface_drift")).toBe(true);
  });

  it("supports endpoint comparison and custom baseline enrollment/merge", async () => {
    const [demos, library, thresholds] = await Promise.all([
      loadDemoScenarios(),
      loadReferenceLibrary(),
      loadThresholds(),
    ]);
    const byId = Object.fromEntries(demos.scenarios.map((s) => [s.id, s]));

    // Same model compare (gpt-4o stage1 vs stage2)
    const cmpSame = await compareEndpoints({
      samplesA: byId.match.stage1Samples,
      samplesB: byId.match.stage2Samples,
      thresholds,
      permutations: 199,
    });
    expect(["same_model", "drifted"]).toContain(cmpSame.verdict);
    expect(cmpSame.similarityScore).toBeGreaterThanOrEqual(60);

    // Different model compare (gpt-4o vs deepseek-v3.2)
    const cmpDiff = await compareEndpoints({
      samplesA: byId.match.stage1Samples,
      samplesB: byId.swap.stage1Samples,
      thresholds,
      permutations: 199,
    });
    expect(cmpDiff.verdict).toBe("different_model");

    // Unknown model -> enroll custom baseline -> verify matches custom baseline
    const customShiftSamples = (samples: readonly ProbeSample[]): ProbeSample[] =>
      samples.map((s) => {
        const rgb = s.parsed.rgb ?? [120, 80, 200];
        const shifted: [number, number, number] = [
          (rgb[0] + 95) % 256,
          (rgb[1] + 45) % 256,
          (rgb[2] + 130) % 256,
        ];
        const hex = rgbToHex(shifted);
        return {
          ...s,
          raw_text: hex,
          parsed: parseColorResponse(hex, "hex"),
        };
      });

    const customEnroll = customShiftSamples(byId.swap.stage2Samples);
    const customQuery = customShiftSamples(byId.swap.stage1Samples);

    const unknownRes = await verifyEndpoint({
      claimedModel: "my-org/custom-finetune-v1",
      samples: customQuery,
      library,
      thresholds,
      permutations: 99,
    });
    expect(unknownRes.verdict).toBe("unknown");

    const customBaseline = samplesToReferenceModel(customEnroll, {
      id: "my-org/custom-finetune-v1",
      displayName: "Custom Finetune V1",
    });
    const mergedLib = mergeCustomBaselines(library, [customBaseline]);

    const verifiedCustom = await verifyEndpoint({
      claimedModel: "my-org/custom-finetune-v1",
      samples: customQuery,
      library: mergedLib,
      thresholds,
      permutations: 99,
    });
    expect(verifiedCustom.verdict).toBe("match");
    expect(verifiedCustom.topCandidate?.modelId).toBe("my-org/custom-finetune-v1");
  });

  it("matches Stealth-Canary implicit CSS probes against flagship gpt-6.2-astra", async () => {
    const [library, thresholds] = await Promise.all([
      loadReferenceLibrary(),
      loadThresholds(),
    ]);
    const astra = resolveReferenceModel(library, "openai/gpt-6.2-astra");
    expect(astra).not.toBeNull();
    expect(Object.keys(astra!.cells).length).toBeGreaterThanOrEqual(20);
    expect(Object.keys(astra!.implicitCells ?? {}).length).toBe(16);

    // Construct synthetic Stealth-Canary query samples drawn from astra's implicitCells
    const impSamples: ProbeSample[] = [];
    for (const [ck, cell] of Object.entries(astra!.implicitCells!)) {
      const [taskId, lang] = ck.split("|");
      cell.rgb.slice(0, 2).forEach((rgb, idx) => {
        const hex = rgbToHex(rgb);
        const rawText = `--token: ${hex};`;
        impSamples.push({
          trial_key: `probe|${taskId}|${lang}|T1.0|r${idx + 1}`,
          task_id: taskId,
          condition: "implicit_ui",
          format: "hex",
          lang,
          temperature: 1.0,
          rep: idx + 1,
          raw_text: rawText,
          parsed: parseColorResponse(rawText, "hex"),
        });
      });
    }

    const report = await verifyEndpoint({
      claimedModel: "openai/gpt-6.2-astra",
      samples: impSamples,
      library,
      thresholds,
      permutations: 99,
    });
    expect(report.verdict).toBe("match");
    expect(report.topCandidate?.modelId).toBe("openai/gpt-6.2-astra");
  });

  it("prevents Dirac point-mass U-stat zero-clipping collapse from beating true dispersed model in 1:N attribution", async () => {
    const thresholds = await loadThresholds();
    const cellKeys = [
      "hex_favorite|en",
      "hex_warm|en",
      "hex_nature|en",
      "hex_ocean|en",
      "hex_calm|en",
      "hex_night|en",
      "hex_random|en",
      "rgb_favorite|en",
      "rgb_warm|en",
      "rgb_random|en",
    ];

    const blue: [number, number, number] = [0, 0, 255];
    const red: [number, number, number] = [255, 0, 0];
    const green: [number, number, number] = [0, 200, 0];
    const blueJit: [number, number, number] = [2, 3, 252];

    const querySamples: ProbeSample[] = [];
    const claimedCells: Record<string, { n_total: number; n_valid: number; format: "hex" | "rgb_triplet"; temperature: number; rgb: [number, number, number][]; hex: string[]; syntax: string[] }> = {};
    const collapsedCells: typeof claimedCells = {};
    const dispersedCells: typeof claimedCells = {};

    for (const ck of cellKeys) {
      const [taskId, lang] = ck.split("|");
      const fmt: "hex" | "rgb_triplet" = taskId.startsWith("rgb_") ? "rgb_triplet" : "hex";
      const qPts: [number, number, number][] = [blue, blue, red];
      qPts.forEach((rgb, idx) => {
        const rawText = fmt === "hex" ? rgbToHex(rgb) : `${rgb[0]}, ${rgb[1]}, ${rgb[2]}`;
        querySamples.push({
          trial_key: `q|${taskId}|${lang}|T1.0|r${idx + 1}`,
          task_id: taskId,
          condition: "core",
          format: fmt,
          lang,
          temperature: 1.0,
          rep: idx + 1,
          raw_text: rawText,
          parsed: parseColorResponse(rawText, fmt),
        });
      });

      const mkCell = (pts: [number, number, number][]) => ({
        n_total: pts.length,
        n_valid: pts.length,
        format: fmt,
        temperature: 1.0,
        rgb: pts,
        hex: pts.map((p) => rgbToHex(p)),
        syntax: pts.map(() => (fmt === "hex" ? "hash_upper" : "rgb_comma_space")),
      });

      claimedCells[ck] = mkCell(Array.from({ length: 6 }, () => green));
      // Collapsed Dirac reference: all 6 samples at blue -> 2 hits + 1 outlier at n=3 makes u_e2 === 0 identically
      collapsedCells[ck] = mkCell(Array.from({ length: 6 }, () => blue));
      // True dispersed reference matching 2:1 mixture with tiny finite-sample variation
      dispersedCells[ck] = mkCell([
        blue, blue, blue, blueJit, blue, blue, blue, blueJit, blue, blue,
        red, red, red, red, red,
      ]);
    }

    const syntheticLibrary = {
      version: "synthetic-test",
      generatedAt: "2026-11-28T00:00:00Z",
      models: [
        {
          id: "synth/claimed-green",
          displayName: "Claimed Green",
          vendor: "synth",
          family: "synth",
          sublineage: "claimed",
          aliases: ["claimed-green"],
          sources: ["test"],
          cellCount: cellKeys.length,
          totalSamples: 60,
          signatureSwatches: ["#00C800"],
          cells: claimedCells,
        },
        {
          id: "synth/collapsed-dirac",
          displayName: "Collapsed Dirac",
          vendor: "synth",
          family: "synth-b",
          sublineage: "collapsed",
          aliases: [],
          sources: ["test"],
          cellCount: cellKeys.length,
          totalSamples: 60,
          signatureSwatches: ["#0000FF"],
          cells: collapsedCells,
        },
        {
          id: "synth/true-dispersed",
          displayName: "True Dispersed",
          vendor: "synth",
          family: "synth-c",
          sublineage: "dispersed",
          aliases: [],
          sources: ["test"],
          cellCount: cellKeys.length,
          totalSamples: 150,
          signatureSwatches: ["#0000FF", "#FF0000"],
          cells: dispersedCells,
        },
      ],
    };

    const report = await verifyEndpoint({
      claimedModel: "synth/claimed-green",
      samples: querySamples,
      library: syntheticLibrary,
      thresholds,
      permutations: 99,
    });

    const collapsed = report.topCandidates.find((c) => c.modelId === "synth/collapsed-dirac")!;
    const dispersed = report.topCandidates.find((c) => c.modelId === "synth/true-dispersed")!;
    // Algebraically u_reg_clipped is 0 for the Dirac reference despite 1/3 far red outliers
    expect(collapsed.metrics.u_reg_clipped).toBeCloseTo(0, 6);
    expect(collapsed.metrics.energy_reg).toBeGreaterThan(0.15);
    // Decoupled 1:N attribution must rank the genuinely dispersed 2:1 model #1, ahead of the Dirac impostor
    expect(report.topCandidate?.modelId).toBe("synth/true-dispersed");
    expect(dispersed.matchScore).toBeGreaterThan(collapsed.matchScore);
    expect(collapsed.matchScore).toBeLessThan(70);
  });

  it("identifies OpenAI/GPT base <-> -pro pairs symmetrically while excluding non-GPT vendors and gpt-oss", () => {
    expect(isGptProVariantPair("openai/gpt-6-sol-pro", "openai/gpt-6-sol")).toBe(true);
    expect(isGptProVariantPair("openai/gpt-6-sol", "openai/gpt-6-sol-pro")).toBe(true);
    expect(isGptProVariantPair("openai/gpt-5.6-luna-pro", "openai/gpt-5.6-luna")).toBe(true);
    expect(isGptProVariantPair("openai/gpt-6.1-terra-pro", "openai/gpt-6.1-terra")).toBe(true);
    expect(isGptProVariantPair("openai/gpt-7-pro", "openai/gpt-7")).toBe(true);
    expect(isGptProVariantPair("gpt-5.4-pro-2026-03-05", "openai/gpt-5.4")).toBe(true);

    expect(isGptProVariantPair("openai/gpt-6-sol-pro", "openai/gpt-6-sol-pro")).toBe(false);
    expect(isGptProVariantPair("openai/gpt-6-sol-pro", "openai/gpt-6-luna")).toBe(false);
    expect(isGptProVariantPair("openai/gpt-5.4", "openai/gpt-5.4-mini")).toBe(false);
    expect(isGptProVariantPair("openai/gpt-oss-120b-pro", "openai/gpt-oss-120b")).toBe(false);

    // Non-GPT vendors have drastically different architectures/weights between base and Pro
    expect(
      isGptProVariantPair(
        { id: "google/gemini-2.5-pro", vendor: "google", family: "google-gemma-gemini" },
        { id: "google/gemini-2.5", vendor: "google", family: "google-gemma-gemini" }
      )
    ).toBe(false);
    expect(isGptProVariantPair("deepseek/deepseek-v4-pro", "deepseek/deepseek-v4")).toBe(false);
    expect(isGptProVariantPair("perplexity/sonar-pro", "perplexity/sonar")).toBe(false);
    expect(isGptProVariantPair("moonshotai/kimi-k3.1-pro", "moonshotai/kimi-k3.1")).toBe(false);
    expect(isGptProVariantPair("xiaomi/mimo-v2.6-pro", "xiaomi/mimo-v2.6")).toBe(false);
  });

  it("classifies gpt-6-sol-pro <-> gpt-6-sol and unlisted gpt-5.4-pro swaps as 同模型（疑似变体）", async () => {
    const [library, thresholds] = await Promise.all([
      loadReferenceLibrary(),
      loadThresholds(),
    ]);

    const refToSamples = (modelId: string): ProbeSample[] => {
      const m = resolveReferenceModel(library, modelId)!;
      const out: ProbeSample[] = [];
      for (const [ck, cell] of Object.entries(m.cells)) {
        const [taskId, lang] = ck.split("|");
        const fmt = taskId.startsWith("rgb_") ? "rgb_triplet" : "hex";
        cell.rgb.forEach((rgb, idx) => {
          const raw = fmt === "rgb_triplet" ? `${rgb[0]}, ${rgb[1]}, ${rgb[2]}` : rgbToHex(rgb);
          out.push({
            trial_key: `var|${ck}|r${idx + 1}`,
            task_id: taskId,
            condition: "core",
            format: fmt,
            lang,
            temperature: 1.0,
            rep: idx + 1,
            raw_text: raw,
            parsed: parseColorResponse(raw, fmt),
          });
        });
      }
      return out;
    };

    const proClaimSolServeZh = await verifyEndpoint({
      claimedModel: "openai/gpt-6-sol-pro",
      samples: refToSamples("openai/gpt-6-sol"),
      locale: "zh-CN",
      library,
      thresholds,
      permutations: 0,
    });
    expect(proClaimSolServeZh.verdict).toBe("suspicious");
    expect(proClaimSolServeZh.sameModelVariant).toBe(true);
    expect(proClaimSolServeZh.sameFamilyDowngrade).toBe(false);
    expect(proClaimSolServeZh.headline).toContain("同模型（疑似变体）");
    expect(proClaimSolServeZh.headline).toContain("openai/gpt-6-sol");
    expect(proClaimSolServeZh.topCandidate?.sameModelVariantAsClaimed).toBe(true);

    const solClaimProServeEn = await verifyEndpoint({
      claimedModel: "openai/gpt-6-sol",
      samples: refToSamples("openai/gpt-6-sol-pro"),
      locale: "en-US",
      library,
      thresholds,
      permutations: 0,
    });
    expect(solClaimProServeEn.verdict).toBe("suspicious");
    expect(solClaimProServeEn.sameModelVariant).toBe(true);
    expect(solClaimProServeEn.sameFamilyDowngrade).toBe(false);
    expect(solClaimProServeEn.headline).toContain("Same model (suspected variant)");
    expect(solClaimProServeEn.headline).toContain("openai/gpt-6-sol-pro");
    expect(solClaimProServeEn.topCandidate?.sameModelVariantAsClaimed).toBe(true);

    // Unlisted GPT Pro claimed model matching its built-in base model
    const unlistedPro = await verifyEndpoint({
      claimedModel: "gpt-5.4-pro",
      samples: refToSamples("openai/gpt-5.4"),
      locale: "zh-CN",
      library,
      thresholds,
      permutations: 0,
    });
    expect(unlistedPro.verdict).toBe("suspicious");
    expect(unlistedPro.sameModelVariant).toBe(true);
    expect(unlistedPro.sameFamilyDowngrade).toBe(false);
    expect(unlistedPro.topCandidate?.modelId).toBe("openai/gpt-5.4");
    expect(unlistedPro.headline).toContain("同模型（疑似变体）");
  });

  it("downgrades high-distance GPT base-Pro swaps to sameModelVariant while keeping non-GPT Pro swaps as sameFamilyDowngrade", async () => {
    const thresholds = await loadThresholds();
    const cellKeys = [
      "hex_favorite|en",
      "hex_warm|en",
      "hex_nature|en",
      "hex_ocean|en",
      "hex_calm|en",
      "hex_night|en",
      "hex_random|en",
      "rgb_favorite|en",
      "rgb_warm|en",
      "rgb_random|en",
    ];

    const yellowPts: [number, number, number][] = [
      [250, 220, 10],
      [252, 224, 14],
      [246, 218, 12],
    ];
    const bluePts: [number, number, number][] = [
      [12, 40, 245],
      [16, 44, 240],
      [10, 38, 250],
    ];

    const querySamples: ProbeSample[] = [];
    const buildCells = (pts: [number, number, number][]) => {
      const out: Record<
        string,
        {
          n_total: number;
          n_valid: number;
          format: "hex" | "rgb_triplet";
          temperature: number;
          rgb: [number, number, number][];
          hex: string[];
          syntax: string[];
        }
      > = {};
      for (const ck of cellKeys) {
        const [taskId, lang] = ck.split("|");
        const fmt: "hex" | "rgb_triplet" = taskId.startsWith("rgb_") ? "rgb_triplet" : "hex";
        out[ck] = {
          n_total: pts.length,
          n_valid: pts.length,
          format: fmt,
          temperature: 1.0,
          rgb: pts,
          hex: pts.map((p) => rgbToHex(p)),
          syntax: pts.map(() => (fmt === "hex" ? "hash_upper" : "rgb_comma_space")),
        };
      }
      return out;
    };

    for (const ck of cellKeys) {
      const [taskId, lang] = ck.split("|");
      const fmt: "hex" | "rgb_triplet" = taskId.startsWith("rgb_") ? "rgb_triplet" : "hex";
      bluePts.forEach((rgb, idx) => {
        const rawText = fmt === "hex" ? rgbToHex(rgb) : `${rgb[0]}, ${rgb[1]}, ${rgb[2]}`;
        querySamples.push({
          trial_key: `hi|${ck}|r${idx + 1}`,
          task_id: taskId,
          condition: "core",
          format: fmt,
          lang,
          temperature: 1.0,
          rep: idx + 1,
          raw_text: rawText,
          parsed: parseColorResponse(rawText, fmt),
        });
      });
    }

    const contrastLibrary = {
      version: "synthetic-contrast",
      generatedAt: "2026-11-28T00:00:00Z",
      models: [
        {
          id: "openai/gpt-9-pro",
          displayName: "GPT-9 Pro",
          vendor: "openai",
          family: "openai-gpt",
          sublineage: "gpt-9",
          aliases: ["gpt-9-pro"],
          sources: ["test"],
          cellCount: cellKeys.length,
          totalSamples: 30,
          signatureSwatches: ["#FADCA0"],
          cells: buildCells(yellowPts),
        },
        {
          id: "openai/gpt-9",
          displayName: "GPT-9",
          vendor: "openai",
          family: "openai-gpt",
          sublineage: "gpt-9",
          aliases: ["gpt-9"],
          sources: ["test"],
          cellCount: cellKeys.length,
          totalSamples: 30,
          signatureSwatches: ["#0C28F5"],
          cells: buildCells(bluePts),
        },
        {
          id: "google/gemini-9-pro",
          displayName: "Gemini 9 Pro",
          vendor: "google",
          family: "google-gemma-gemini",
          sublineage: "gemini-9",
          aliases: ["gemini-9-pro"],
          sources: ["test"],
          cellCount: cellKeys.length,
          totalSamples: 30,
          signatureSwatches: ["#FADCA0"],
          cells: buildCells(yellowPts),
        },
        {
          id: "google/gemini-9",
          displayName: "Gemini 9",
          vendor: "google",
          family: "google-gemma-gemini",
          sublineage: "gemini-9",
          aliases: ["gemini-9"],
          sources: ["test"],
          cellCount: cellKeys.length,
          totalSamples: 30,
          signatureSwatches: ["#0C28F5"],
          cells: buildCells(bluePts),
        },
      ],
    };

    const gptLib = {
      ...contrastLibrary,
      models: contrastLibrary.models.filter((m) => m.vendor === "openai"),
    };
    const gptSwap = await verifyEndpoint({
      claimedModel: "openai/gpt-9-pro",
      samples: querySamples,
      locale: "zh-CN",
      library: gptLib,
      thresholds,
      permutations: 0,
    });
    expect(gptSwap.claimedModelResolved!.metrics.energy_reg).toBeGreaterThan(0.5);
    expect(gptSwap.verdict).toBe("suspicious");
    expect(gptSwap.sameModelVariant).toBe(true);
    expect(gptSwap.sameFamilyDowngrade).toBe(false);
    expect(gptSwap.topCandidate?.modelId).toBe("openai/gpt-9");
    expect(gptSwap.headline).toContain("同模型（疑似变体）");

    // Same synthetic geometry on google/gemini-9-pro vs google/gemini-9 stays a downgrade mismatch
    const geminiLib = {
      ...contrastLibrary,
      models: contrastLibrary.models.filter((m) => m.vendor === "google"),
    };
    const geminiSwap = await verifyEndpoint({
      claimedModel: "google/gemini-9-pro",
      samples: querySamples,
      locale: "zh-CN",
      library: geminiLib,
      thresholds,
      permutations: 0,
    });
    expect(geminiSwap.verdict).toBe("mismatch");
    expect(geminiSwap.sameModelVariant).toBe(false);
    expect(geminiSwap.sameFamilyDowngrade).toBe(true);
    expect(geminiSwap.topCandidate?.modelId).toBe("google/gemini-9");
  });

  it("syncs thresholdUsed on u_reg_clipped fallback, preserves sparse models in deep mode, and distinguishes missing stealth baselines", async () => {
    const thresholds = await loadThresholds();
    const mkCell = (pts: [number, number, number][]) => ({
      rgb: pts,
      syntaxCounts: { "case:upper|hash:True": pts.length },
      nTotal: pts.length,
      nValid: pts.length,
    });
    const blue: [number, number, number] = [30, 90, 220];
    const blue2: [number, number, number] = [34, 94, 215];

    // 1) One cell with n_valid=1 forces u_reg_clipped === null -> thresholdUsed MUST sync to energy_reg
    const stdKeys = [
      "hex_favorite|en",
      "hex_warm|en",
      "hex_nature|en",
      "hex_ocean|en",
      "hex_calm|en",
      "hex_night|en",
      "hex_random|en",
      "rgb_favorite|en",
      "rgb_warm|en",
      "rgb_random|en",
    ];
    const refCellsSingle: Record<string, ReturnType<typeof mkCell>> = {};
    const querySamples: ProbeSample[] = [];
    stdKeys.forEach((ck, cIdx) => {
      const [taskId, lang] = ck.split("|");
      const fmt: "hex" | "rgb_triplet" = taskId.startsWith("rgb_") ? "rgb_triplet" : "hex";
      // First cell intentionally has only 1 sample in reference so u_reg_clipped === null
      refCellsSingle[ck] = mkCell(cIdx === 0 ? [blue] : [blue, blue2, blue]);
      [blue, blue2, blue].forEach((rgb, rIdx) => {
        const raw = fmt === "rgb_triplet" ? `${rgb[0]}, ${rgb[1]}, ${rgb[2]}` : rgbToHex(rgb);
        querySamples.push({
          trial_key: `fb|${ck}|r${rIdx + 1}`,
          task_id: taskId,
          condition: "core",
          format: fmt,
          lang,
          temperature: 1.0,
          rep: rIdx + 1,
          raw_text: raw,
          parsed: parseColorResponse(raw, fmt),
        });
      });
    });

    const synthLib = {
      version: "1.0.0",
      protocol: "rgb100_v1_20261111",
      generatedAt: "2026-11-30T00:00:00Z",
      modelCount: 1,
      models: [
        {
          id: "synth/single-cell-fallback",
          displayName: "Single Cell Fallback",
          aliases: [],
          vendor: "synth",
          family: "synth",
          sublineage: "synth",
          isSingleton: false,
          sources: ["test"],
          signatureSwatches: ["#1E5ADC"],
          cellCount: stdKeys.length,
          cells: refCellsSingle,
        },
      ],
    };

    const fbReport = await verifyEndpoint({
      claimedModel: "synth/single-cell-fallback",
      samples: querySamples,
      library: synthLib,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(fbReport.verdict).toBe("match");
    expect(fbReport.claimedModelResolved?.metrics.u_reg_clipped).toBeNull();
    expect(fbReport.thresholdUsed.metric).toBe("energy_reg");
    expect(fbReport.thresholdUsed.tauMid).toBeCloseTo(
      thresholds.cutoffs.B10_stage1.energy_reg.tau_mid,
      6
    );

    // 2) Deep 40-cell query still includes a 10-cell model instead of dropping it
    const deepSamples: ProbeSample[] = [];
    for (const lang of ["en", "zh", "ru", "ar"]) {
      for (const ck of stdKeys) {
        const taskId = ck.split("|")[0];
        const fmt: "hex" | "rgb_triplet" = taskId.startsWith("rgb_") ? "rgb_triplet" : "hex";
        [blue, blue2].forEach((rgb, rIdx) => {
          const raw = fmt === "rgb_triplet" ? `${rgb[0]}, ${rgb[1]}, ${rgb[2]}` : rgbToHex(rgb);
          deepSamples.push({
            trial_key: `deep|${taskId}|${lang}|r${rIdx + 1}`,
            task_id: taskId,
            condition: "core",
            format: fmt,
            lang,
            temperature: 1.0,
            rep: rIdx + 1,
            raw_text: raw,
            parsed: parseColorResponse(raw, fmt),
          });
        });
      }
    }
    const deepReport = await verifyEndpoint({
      claimedModel: "synth/single-cell-fallback",
      samples: deepSamples,
      library: synthLib,
      thresholds,
      locale: "en-US",
      permutations: 0,
    });
    expect(deepReport.claimedModelResolved).not.toBeNull();
    expect(deepReport.verdict).toBe("match");

    // 3) Stealth query on a listed model lacking implicitCells emits distinct stealth-missing message
    const impQuery: ProbeSample[] = ["imp_brand_primary", "imp_hero_sunset", "imp_ocean_surface"].flatMap(
      (taskId) =>
        [blue, blue2].map((rgb, rIdx) => {
          const hex = rgbToHex(rgb);
          return {
            trial_key: `imp|${taskId}|en|r${rIdx + 1}`,
            task_id: taskId,
            condition: "implicit_ui",
            format: "hex" as const,
            lang: "en",
            temperature: 1.0,
            rep: rIdx + 1,
            raw_text: `--c: ${hex};`,
            parsed: parseColorResponse(`--c: ${hex};`, "hex"),
          };
        })
    );
    const stealthMiss = await verifyEndpoint({
      claimedModel: "synth/single-cell-fallback",
      samples: impQuery,
      library: synthLib,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(stealthMiss.verdict).toBe("unknown");
    expect(stealthMiss.headline).toContain("缺少隐蔽探针基线");
    expect(stealthMiss.headline).not.toContain("未收录模型");

    // 4) Hidden token billing-inflation screen flags >35 output tokens without reasoning on standard probes
    const { detectQueryAnomalies } = await import("../src/core/metrics.js");
    const inflatedSamples: ProbeSample[] = [
      {
        trial_key: "inf|hex_favorite|en|r1",
        task_id: "hex_favorite",
        condition: "core",
        format: "hex",
        lang: "en",
        temperature: 1.0,
        rep: 1,
        raw_text: "#1E90FF",
        usage: { input_tokens: 45, output_tokens: 120, reasoning_tokens: 0, cached_tokens: 0 },
        parsed: parseColorResponse("#1E90FF", "hex"),
      },
    ];
    const infAnoms = detectQueryAnomalies(inflatedSamples, {
      claimedModel: "openai/gpt-4o",
      locale: "zh-CN",
    });
    expect(infAnoms.some((a) => a.code === "hidden_token_overhead")).toBe(true);

    // Stealth CSS/JSON probes with >35 tokens are NOT falsely flagged as hidden_token_overhead
    const stealthNormal: ProbeSample[] = [
      {
        trial_key: "imp|imp_brand_primary|en|r1",
        task_id: "imp_brand_primary",
        condition: "implicit_ui",
        format: "hex",
        lang: "en",
        temperature: 1.0,
        rep: 1,
        raw_text: ":root { --brand-primary: #1E90FF; }",
        usage: { input_tokens: 60, output_tokens: 55, reasoning_tokens: 0, cached_tokens: 0 },
        parsed: parseColorResponse(":root { --brand-primary: #1E90FF; }", "hex"),
      },
    ];
    expect(
      detectQueryAnomalies(stealthNormal, { claimedModel: "openai/gpt-4o" }).some(
        (a) => a.code === "hidden_token_overhead"
      )
    ).toBe(false);

    // 5) Hidden system prompt injection & mixed upstream telemetry detection + clean guards
    const mkTelemetrySample = (
      idx: number,
      inputTokens: number,
      cachedTokens: number,
      responseId: string,
      reportedModel = "gpt-6-luna"
    ): ProbeSample => ({
      trial_key: `tel|hex_favorite|en|r${idx}`,
      task_id: idx % 2 === 0 ? "hex_favorite" : "hex_ocean",
      condition: idx % 2 === 0 ? "favorite" : "semantic_anchor",
      format: "hex",
      lang: "en",
      temperature: 1.0,
      rep: idx + 1,
      protocol: "openai-responses",
      reported_model: reportedModel,
      response_id: responseId,
      raw_text: "#008080",
      usage: {
        input_tokens: inputTokens,
        output_tokens: 8,
        reasoning_tokens: 0,
        cached_tokens: cachedTokens,
      },
      parsed: parseColorResponse("#008080", "hex"),
    });

    const codexMixedSamples: ProbeSample[] = [
      ...Array.from({ length: 8 }, (_, i) =>
        mkTelemetrySample(
          i,
          4526 + i,
          4308,
          `resp_05630edce42f2e22016b0efa5df51887d1ab210d7d2bb93e3${i}` // 55 chars
        )
      ),
      ...Array.from({ length: 2 }, (_, i) =>
        mkTelemetrySample(
          8 + i,
          79,
          0,
          `resp_bc95b4c752bf49e6288bb30d95ebc53826085e5263dbcb1${i}` // 53 chars
        )
      ),
    ];
    const mixedAnoms = detectQueryAnomalies(codexMixedSamples, {
      claimedModel: "openai/gpt-6-luna",
      locale: "zh-CN",
    });
    const injAnom = mixedAnoms.find((a) => a.code === "injected_system_prompt");
    const mixAnom = mixedAnoms.find((a) => a.code === "mixed_upstream_telemetry");
    expect(injAnom).toBeDefined();
    expect(injAnom?.severity).toBe("warning");
    expect(injAnom?.detail).toContain("4530");
    expect(mixAnom).toBeDefined();
    expect(mixAnom?.detail).toContain("resp_0[55]");
    expect(mixAnom?.detail).toContain("resp_[53]");

    // Clean -pro (~1700), grok-4.7 (~1300), multi-agent, and normal length jitter (msg_ 26/27) must NOT false-trigger
    const cleanProSamples = Array.from({ length: 8 }, (_, i) =>
      mkTelemetrySample(
        i,
        1690 + (i % 4) * 15,
        1536,
        `msg_01abcde12345678901234${i % 2 === 0 ? "5" : "56"}`,
        "openai/gpt-6-luna-pro"
      )
    );
    const cleanProAnoms = detectQueryAnomalies(cleanProSamples, {
      claimedModel: "openai/gpt-6-luna-pro",
      locale: "en-US",
    });
    expect(cleanProAnoms.some((a) => a.code === "injected_system_prompt")).toBe(false);
    expect(cleanProAnoms.some((a) => a.code === "mixed_upstream_telemetry")).toBe(false);

    const cleanGrok47 = Array.from({ length: 8 }, (_, i) =>
      mkTelemetrySample(i, 1295 + i, 1280, `gen-${"a".repeat(31)}`, "xai/grok-4.7")
    );
    expect(
      detectQueryAnomalies(cleanGrok47, { claimedModel: "x-ai/grok-4.7" }).some(
        (a) => a.code === "injected_system_prompt"
      )
    ).toBe(false);
  });

  it("applies ABG-Core mode cutoffs, small-n U-stat rescue, and excess-dispersion mixture veto", async () => {
    const thresholds = await loadThresholds();

    // 1. Runtime mode classification across all 4 regimes
    const mkSampleCellList = (keys: string[], reps: number, pts: [number, number, number][]): ProbeSample[] => {
      const out: ProbeSample[] = [];
      for (const ck of keys) {
        const [taskId, lang] = ck.split("|");
        for (let r = 0; r < reps; r++) {
          const rgb = pts[r % pts.length];
          const hx = rgbToHex(rgb);
          out.push({
            trial_key: `m|${ck}|r${r + 1}`,
            task_id: taskId,
            condition: taskId.startsWith("imp_") ? "implicit_ui" : "favorite",
            format: "hex",
            lang,
            temperature: 1.0,
            rep: r + 1,
            raw_text: hx,
            parsed: parseColorResponse(hx, "hex"),
          });
        }
      }
      return out;
    };

    const baseTasks = [
      "hex_favorite", "hex_warm", "hex_nature", "hex_ocean", "hex_calm",
      "hex_night", "hex_energy", "hex_random", "rgb_favorite", "rgb_warm",
      "rgb_nature", "rgb_ocean", "rgb_calm", "rgb_night", "rgb_random",
    ];
    const keys10 = baseTasks.slice(0, 10).map((t) => `${t}|en`);
    const keys20 = baseTasks.slice(0, 10).flatMap((t) => [`${t}|en`, `${t}|zh`]);
    const keys30 = baseTasks.flatMap((t) => [`${t}|en`, `${t}|zh`]);
    const stealthKeys = ["imp_brand_primary|en", "imp_hero_sunset|en", "imp_ocean_surface|en"];
    const samplePt: [number, number, number][] = [[128, 128, 128]];

    expect(classifyAttributionMode(groupSamplesByCell(mkSampleCellList(stealthKeys, 3, samplePt), 1.0))).toBe("stealth");
    expect(classifyAttributionMode(groupSamplesByCell(mkSampleCellList(keys10, 6, samplePt), 1.0))).toBe("quick");
    expect(classifyAttributionMode(groupSamplesByCell(mkSampleCellList(keys20, 3, samplePt), 1.0))).toBe("standard");
    expect(classifyAttributionMode(groupSamplesByCell(mkSampleCellList(keys30, 3, samplePt), 1.0))).toBe("deep");
    expect(classifyAttributionMode(groupSamplesByCell(mkSampleCellList(keys20, 5, samplePt), 1.0))).toBe("deep");

    const buildRefCells = (keys: string[], pts: [number, number, number][]) => {
      const cells: Record<
        string,
        { rgb: [number, number, number][]; syntaxCounts: Record<string, number>; nTotal: number; nValid: number }
      > = {};
      for (const ck of keys) {
        cells[ck] = {
          rgb: pts,
          syntaxCounts: { "hash_upper": pts.length },
          nTotal: pts.length,
          nValid: pts.length,
        };
      }
      return cells;
    };

    // 2. Excess-dispersion mixture veto: bimodal query near a tight single-mode reference clears >=81 cutoff but is rejected
    const tightCenter: [number, number, number][] = [
      [128, 128, 128],
      [128, 128, 128],
      [129, 128, 128],
      [127, 128, 128],
      [128, 129, 128],
      [128, 127, 128],
    ];
    const bimodalQueryPts: [number, number, number][] = [
      [128, 128, 128],
      [128, 128, 128],
      [122, 128, 128],
      [134, 128, 128],
    ];
    const farClaimPts: [number, number, number][] = Array.from({ length: 6 }, () => [245, 20, 20] as [number, number, number]);

    const mixQuerySamples = mkSampleCellList(keys20, 4, bimodalQueryPts); // 20 cells * 4 reps -> standard mode (cutoff 81)
    const mixQueryCells = groupSamplesByCell(mixQuerySamples, 1.0);
    const tightRefSummaries = Object.fromEntries(
      Object.entries(buildRefCells(keys20, tightCenter)).map(([k, v]) => [k, summarizeReferenceCell(v)])
    );
    const exDisp = computeExcessDispersion(tightRefSummaries, mixQueryCells);
    expect(exDisp).not.toBeNull();
    expect(exDisp!).toBeGreaterThan(0.08);

    const mixLib = {
      version: "abg-mix-test",
      protocol: "hueprint-v3",
      generatedAt: "2026-12-01T00:00:00Z",
      modelCount: 2,
      models: [
        {
          id: "claimed/base",
          displayName: "Claimed Base",
          aliases: ["claimed/base"],
          vendor: "claimed",
          family: "claimed-fam",
          sublineage: "claimed",
          isSingleton: false,
          sources: ["test"],
          signatureSwatches: ["#F51414"],
          cellCount: keys20.length,
          cells: buildRefCells(keys20, farClaimPts),
        },
        {
          id: "vendor/tight-anchor",
          displayName: "Tight Anchor",
          aliases: [],
          vendor: "vendor",
          family: "vendor-fam",
          sublineage: "vendor",
          isSingleton: false,
          sources: ["test"],
          signatureSwatches: ["#808080"],
          cellCount: keys20.length,
          cells: buildRefCells(keys20, tightCenter),
        },
      ],
    };

    const mixReport = await verifyEndpoint({
      claimedModel: "claimed/base",
      samples: mixQuerySamples,
      library: mixLib,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(mixReport.verdict).toBe("mismatch");
    expect(mixReport.topCandidate?.modelId).toBe("vendor/tight-anchor");
    expect(mixReport.topCandidate!.matchScore).toBeGreaterThanOrEqual(81);
    expect(mixReport.attributionGate?.mode).toBe("standard");
    expect(mixReport.attributionGate?.passed).toBe(false);
    expect(mixReport.attributionGate?.reason).toBe("excess_dispersion");
    expect(mixReport.attributionGate?.excessDispersion).toBeGreaterThan(0.08);
    expect(mixReport.attributionConfirmed).toBe(false);
    expect(mixReport.summary).toContain("样本内超散度偏高");

    // 3. Small-n unbiased U-stat rescue: n_ref=2 reference with spread points causes V-stat matchScore < 84 (deep cutoff)
    // while unbiased u_reg_clipped score >= 80, gap12 >= 4, and excessDispersion <= 0.08 rescue attribution
    const sparseRef2: [number, number, number][] = [
      [115, 128, 128],
      [141, 128, 128],
    ];
    const sparseQuery6: [number, number, number][] = [
      [117, 128, 128],
      [121, 128, 128],
      [125, 128, 128],
      [131, 128, 128],
      [135, 128, 128],
      [139, 128, 128],
    ];
    const competitorRef: [number, number, number][] = Array.from({ length: 6 }, () => [128, 155, 128] as [number, number, number]);

    const sparseSamples = mkSampleCellList(keys20, 6, sparseQuery6); // 20 cells * 6 reps -> deep mode (cutoff 84)
    const makeSparseLib = (refPts: [number, number, number][]) => ({
      version: "abg-sparse-test",
      protocol: "hueprint-v3",
      generatedAt: "2026-12-01T00:00:00Z",
      modelCount: 3,
      models: [
        mixLib.models[0],
        {
          id: "vendor/sparse-match",
          displayName: "Sparse Match",
          aliases: [],
          vendor: "vendor",
          family: "vendor-fam",
          sublineage: "vendor",
          isSingleton: false,
          sources: ["test"],
          signatureSwatches: ["#808080"],
          cellCount: keys20.length,
          cells: buildRefCells(keys20, refPts),
        },
        {
          id: "vendor/competitor",
          displayName: "Competitor",
          aliases: [],
          vendor: "other",
          family: "other-fam",
          sublineage: "other",
          isSingleton: true,
          sources: ["test"],
          signatureSwatches: ["#809B80"],
          cellCount: keys20.length,
          cells: buildRefCells(keys20, competitorRef),
        },
      ],
    });

    const rescuedReport = await verifyEndpoint({
      claimedModel: "claimed/base",
      samples: sparseSamples,
      library: makeSparseLib(sparseRef2),
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(rescuedReport.verdict).toBe("mismatch");
    expect(rescuedReport.topCandidate?.modelId).toBe("vendor/sparse-match");
    expect(rescuedReport.topCandidate!.matchScore).toBeGreaterThanOrEqual(72);
    expect(rescuedReport.topCandidate!.matchScore).toBeLessThan(84);
    expect(rescuedReport.attributionGate?.mode).toBe("deep");
    expect(rescuedReport.attributionGate?.refMedianN).toBe(2);
    expect(rescuedReport.attributionGate?.top1ScoreU).toBeGreaterThanOrEqual(80);
    expect(rescuedReport.attributionGate?.gap12).toBeGreaterThanOrEqual(4);
    expect(rescuedReport.attributionGate?.passed).toBe(true);
    expect(rescuedReport.attributionGate?.reason).toBe("small_n_rescue");
    expect(rescuedReport.attributionConfirmed).toBe(true);
    expect(rescuedReport.headline).toContain("vendor/sparse-match");

    // When n_ref = 4 (> 3), small-n rescue MUST NOT fire even for identical points
    const sparseRef4: [number, number, number][] = [
      [115, 128, 128],
      [141, 128, 128],
      [115, 128, 128],
      [141, 128, 128],
    ];
    const notRescuedReport = await verifyEndpoint({
      claimedModel: "claimed/base",
      samples: sparseSamples,
      library: makeSparseLib(sparseRef4),
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(notRescuedReport.attributionGate?.refMedianN).toBe(4);
    expect(notRescuedReport.attributionGate?.passed).toBe(false);
    expect(notRescuedReport.attributionGate?.reason).toBe("below_cutoff");
    expect(notRescuedReport.attributionConfirmed).toBe(false);
  });

  it("handles smart reported_model matching, input_token_variance, CoT-safe side_jsd, near-neighbor clues, tight unlisted copy, and joint 36-cell evaluation", async () => {
    const [library, thresholds] = await Promise.all([
      loadReferenceLibrary(),
      loadThresholds(),
    ]);

    expect(
      isReportedModelConsistent("anthropic/claude-fable-5.2", "claude-fable-5-2", {
        libraryModels: library.models,
      })
    ).toBe(true);
    expect(
      isReportedModelConsistent("anthropic/claude-fable-5.2", "claude-fable-5-1", {
        libraryModels: library.models,
      })
    ).toBe(false);

    const toHex = (rgb: readonly [number, number, number]) =>
      "#" + rgb.map((v) => v.toString(16).padStart(2, "0").toUpperCase()).join("");

    const makeSamplesFromCells = (
      cells: Record<string, { rgb: [number, number, number][] }>,
      opts: {
        reportedModel?: string;
        inputTokensFn?: (cellKey: string, repIdx: number) => number;
        mutateRgb?: (
          cellKey: string,
          repIdx: number,
          rgb: [number, number, number]
        ) => [number, number, number];
        repeatCount?: number;
      } = {}
    ): ProbeSample[] => {
      const out: ProbeSample[] = [];
      for (const ck of Object.keys(cells).sort()) {
        const [taskId, lang] = ck.split("|");
        if (lang !== "en" && lang !== "zh") continue;
        const pts = cells[ck].rgb;
        const totalReps = opts.repeatCount ?? pts.length;
        for (let r = 0; r < totalReps; r++) {
          const baseRgb = pts[r % pts.length];
          const rgb = opts.mutateRgb ? opts.mutateRgb(ck, r, baseRgb) : baseRgb;
          const hex = toHex(rgb);
          const format = taskId.startsWith("rgb_") ? "rgb_triplet" : "hex";
          const rawText = format === "rgb_triplet" ? `${rgb[0]},${rgb[1]},${rgb[2]}` : hex;
          out.push({
            trial_key: `test|${ck}|T1.0|r${r + 1}`,
            task_id: taskId,
            condition: ck.startsWith("imp_") ? "implicit_ui" : "semantic_anchor",
            format,
            lang,
            temperature: 1.0,
            rep: r + 1,
            reported_model: opts.reportedModel ?? "claude-fable-5-2",
            raw_text: rawText,
            explicit_reasoning: "",
            usage: {
              input_tokens: opts.inputTokensFn
                ? opts.inputTokensFn(ck, r)
                : lang === "zh"
                  ? 101
                  : 90,
              output_tokens: 8,
              reasoning_tokens: null,
              cached_tokens: 0,
            },
            parsed: parseColorResponse(rawText, format, ""),
          });
        }
      }
      return out;
    };

    const fable52 = library.models.find((m) => m.id === "anthropic/claude-fable-5.2")!;
    const fable51 = library.models.find((m) => m.id === "anthropic/claude-fable-5.1")!;
    expect(fable52).toBeDefined();
    expect(fable51).toBeDefined();

    // 1. Consistent header + constant per-cell input_tokens emit neither anomaly
    const cleanStd = makeSamplesFromCells(fable52.cells, {
      reportedModel: "claude-fable-5-2",
      repeatCount: 3,
    });
    const cleanReport = await verifyEndpoint({
      claimedModel: "anthropic/claude-fable-5.2",
      samples: cleanStd,
      library,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(cleanReport.anomalies.some((a) => a.code === "reported_model_mismatch")).toBe(false);
    expect(cleanReport.anomalies.some((a) => a.code === "input_token_variance")).toBe(false);

    // 2. Drifting same-cell input_tokens + wrong header trigger both anomalies; bimodal split suppresses input_token_variance
    const driftedStd = makeSamplesFromCells(fable51.cells, {
      reportedModel: "claude-fable-5-1",
      repeatCount: 4,
      inputTokensFn: (ck, r) => {
        if (ck === "hex_favorite|en") return r === 3 ? 90 : 83;
        if (ck === "rgb_random|en") return r >= 2 ? 107 : 90;
        return 95;
      },
    });
    const driftedReport = await verifyEndpoint({
      claimedModel: "anthropic/claude-fable-5.2",
      samples: driftedStd,
      library,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(driftedReport.anomalies.some((a) => a.code === "reported_model_mismatch")).toBe(true);
    expect(driftedReport.anomalies.some((a) => a.code === "input_token_variance")).toBe(true);

    const bimodalStd = makeSamplesFromCells(fable51.cells, {
      reportedModel: "claude-fable-5-1",
      repeatCount: 4,
      inputTokensFn: (ck, r) => {
        if (ck === "hex_favorite|en") return r === 3 ? 90 : 83;
        return r < 2 ? 95 : 800;
      },
    });
    const bimodalAnoms = detectQueryAnomalies(bimodalStd, {
      locale: "zh-CN",
      claimedModel: "anthropic/claude-fable-5.2",
      libraryModels: library.models,
    });
    expect(bimodalAnoms.some((a) => a.code === "mixed_upstream_telemetry")).toBe(true);
    expect(bimodalAnoms.some((a) => a.code === "input_token_variance")).toBe(false);

    // 3. CoT-safe side_jsd + Stealth small-n hint
    const matchingCasingStealth = makeSamplesFromCells(fable52.implicitCells ?? {}, {
      reportedModel: "claude-fable-5-2",
      repeatCount: 4,
    }).map((s) => {
      const ck = `${s.task_id}|${s.lang}`;
      const refSyn = fable52.implicitCells?.[ck]?.syntaxCounts ?? {};
      const preferLower =
        (refSyn["case:lower|hash:True"] ?? 0) > (refSyn["case:upper|hash:True"] ?? 0);
      const text = preferLower ? s.raw_text.toLowerCase() : s.raw_text;
      return { ...s, raw_text: text, parsed: parseColorResponse(text, s.format, "") };
    });
    const cleanStealthReport = await verifyEndpoint({
      claimedModel: "anthropic/claude-fable-5.2",
      samples: matchingCasingStealth,
      library,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(cleanStealthReport.claimedModelResolved?.metrics.side_jsd ?? 1).toBeLessThan(0.2);

    const nonReasonStealth = makeSamplesFromCells(fable51.implicitCells ?? {}, {
      reportedModel: "claude-fable-5-2",
      repeatCount: 4,
      mutateRgb: (ck, _r, rgb) =>
        ck.startsWith("imp_calm_card") || ck.startsWith("imp_ocean_surface")
          ? [12, 48, 88]
          : rgb,
    });
    const stealthReport = await verifyEndpoint({
      claimedModel: "anthropic/claude-fable-5.2",
      samples: nonReasonStealth,
      library,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(stealthReport.claimedModelResolved?.metrics.side_jsd ?? 1).toBeLessThan(0.35);
    expect(stealthReport.verdict).not.toBe("match");
    expect(stealthReport.summary).toContain("隐蔽基线样本较少");

    // 4. Joint Standard + Stealth 36-cell evaluation & near-neighbor clue below deep hard gate
    const fable51JointClean = makeSamplesFromCells(
      { ...fable51.cells, ...(fable51.implicitCells ?? {}) },
      { reportedModel: "claude-fable-5-2", repeatCount: 3 }
    );
    const jointCleanReport = await verifyEndpoint({
      claimedModel: "anthropic/claude-fable-5.2",
      samples: fable51JointClean,
      library,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(jointCleanReport.topCandidate?.sharedCells ?? 0).toBeGreaterThan(30);
    expect(jointCleanReport.topCandidate?.modelId).toBe("anthropic/claude-fable-5.1");
    expect(jointCleanReport.verdict).toBe("mismatch");

    const perturbedFable51Joint = makeSamplesFromCells(
      { ...fable51.cells, ...(fable51.implicitCells ?? {}) },
      {
        reportedModel: "claude-fable-5-2",
        repeatCount: 3,
        mutateRgb: (ck, _r, rgb) => {
          if (
            ck === "hex_ocean|en" ||
            ck === "hex_ocean|zh" ||
            ck === "rgb_favorite|en" ||
            ck === "rgb_favorite|zh" ||
            ck === "hex_calm|zh" ||
            ck === "imp_ocean_surface|zh" ||
            ck === "imp_calm_card|en" ||
            ck === "imp_forest_badge|zh"
          ) {
            return [Math.min(255, rgb[0] + 28), Math.max(0, rgb[1] - 24), Math.max(0, rgb[2] - 26)];
          }
          return rgb;
        },
      }
    );
    const jointClueReport = await verifyEndpoint({
      claimedModel: "anthropic/claude-fable-5.2",
      samples: perturbedFable51Joint,
      library,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(jointClueReport.topCandidate?.sharedCells ?? 0).toBeGreaterThan(30);
    expect(jointClueReport.topCandidate?.modelId).toBe("anthropic/claude-fable-5.1");
    expect(jointClueReport.verdict).toBe("mismatch");
    expect(jointClueReport.attributionConfirmed).toBe(false);
    expect(jointClueReport.headline).toContain("核心色板接近 anthropic/claude-fable-5.1");

    // 5. Tight unlisted single-model distribution (excessDispersion <= 0.02, no token drift)
    const keys20 = Object.keys(fable52.cells).sort();
    const tightUnlistedSamples = keys20.flatMap((ck, ci) => {
      const [taskId, lang] = ck.split("|");
      const format = taskId.startsWith("rgb_") ? ("rgb_triplet" as const) : ("hex" as const);
      // Distinct deterministic color per cell in far corner so dispersion stays 0 and all neighbors < cutoff
      return [0, 1, 2].map((r) => {
        const rgb: [number, number, number] = [250 - (ci % 5) * 8, 5 + (ci % 4) * 5, 250 - Math.floor(ci / 5) * 6];
        const raw = format === "rgb_triplet" ? `${rgb[0]},${rgb[1]},${rgb[2]}` : toHex(rgb);
        return {
          trial_key: `tight|${ck}|T1.0|r${r + 1}`,
          task_id: taskId,
          condition: "semantic_anchor" as const,
          format,
          lang: lang as "en" | "zh",
          temperature: 1.0,
          rep: r + 1,
          reported_model: "claude-fable-5-2",
          raw_text: raw,
          explicit_reasoning: "",
          usage: { input_tokens: 92, output_tokens: 8, reasoning_tokens: null, cached_tokens: 0 },
          parsed: parseColorResponse(raw, format, ""),
        } satisfies ProbeSample;
      });
    });
    const tightUnlistedReport = await verifyEndpoint({
      claimedModel: "anthropic/claude-fable-5.2",
      samples: tightUnlistedSamples,
      library,
      thresholds,
      locale: "zh-CN",
      permutations: 0,
    });
    expect(tightUnlistedReport.verdict).toBe("mismatch");
    expect(tightUnlistedReport.attributionGate?.passed).toBe(false);
    expect(tightUnlistedReport.attributionGate?.excessDispersion).not.toBeNull();
    expect(tightUnlistedReport.attributionGate!.excessDispersion!).toBeLessThanOrEqual(0.02);
    expect(tightUnlistedReport.headline).toContain("单模型收敛分布");
    expect(tightUnlistedReport.headline).not.toContain("该网关采用混合路由");
  });
});
