import { describe, expect, it } from "vitest";
import {
  compareEndpoints,
  isGptProVariantPair,
  loadDemoScenarios,
  loadReferenceLibrary,
  loadThresholds,
  mergeCustomBaselines,
  parseColorResponse,
  resolveReferenceModel,
  rgbToHex,
  samplesToReferenceModel,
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

    // Swap Stage-1 + Stage-2: confirmed attribution locks onto deepseek/deepseek-v3.2
    const swapReport = await verifyEndpoint({
      claimedModel: byId.swap.claimedModel,
      samples: [...byId.swap.stage1Samples, ...byId.swap.stage2Samples],
      locale: "en-US",
      library,
      thresholds,
      permutations: 199,
    });
    expect(swapReport.verdict).toBe("mismatch");
    expect(swapReport.attributionConfirmed).toBe(true);
    expect(swapReport.topCandidate?.modelId).toBe("deepseek/deepseek-v3.2");
    expect(swapReport.headline).toContain("deepseek/deepseek-v3.2");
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
    expect(downgradeReport.topCandidate?.modelId).toBe("anthropic/claude-haiku-4.5");
    expect(downgradeReport.sameFamilyDowngrade).toBe(true);
    expect(downgradeReport.headline).toContain("anthropic/claude-haiku-4.5");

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
  });
});
