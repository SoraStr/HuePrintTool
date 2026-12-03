import { describe, expect, it } from "vitest";
import { runDemo } from "../src/cli/runner.js";
import { renderLeaderboard, stripAnsi, visibleWidth } from "../src/cli/visuals.js";
import {
  ABG_CORE_MAX_EXCESS_DISPERSION,
  LOW_NEIGHBOR_COPY_EN,
  LOW_NEIGHBOR_COPY_ZH,
  getLowNeighborNotice,
  getQuantTwinNotice,
  isQuantTwinModel,
  isTopNeighborsBelowCutoff,
} from "../src/core/index.js";
import type { AttributionGateResult } from "../src/core/types.js";

const ZH_NOTE = "因 GPT-6.1 Sol 和 GPT-6 Astra 疑似同属相同 Checkpoint 的不同量化版本，故有时无法区分二者。";

describe("Quantization-twin caveat (GPT-6.1 Sol / GPT-6 Astra)", () => {
  it("detects the twins only within Top-10 and returns the exact copy", () => {
    expect(isQuantTwinModel("openai/gpt-6.1-sol")).toBe(true);
    expect(isQuantTwinModel("OpenAI/GPT-6-Astra")).toBe(true);
    expect(isQuantTwinModel("openai/gpt-6-sol")).toBe(false);
    expect(isQuantTwinModel("openai/gpt-6-sol-pro")).toBe(false);

    const filler = Array.from({ length: 10 }, (_, i) => ({ modelId: `x/model-${i}` }));
    expect(getQuantTwinNotice(filler, "zh-CN")).toBeNull();
    expect(getQuantTwinNotice([...filler, { modelId: "openai/gpt-6-astra" }], "zh-CN")).toBeNull(); // rank 11
    const hit = getQuantTwinNotice([...filler.slice(0, 9), { modelId: "openai/gpt-6.1-sol" }], "zh-CN");
    expect(hit?.map((s) => s.text).join("")).toBe(ZH_NOTE);
    expect(hit?.filter((s) => s.strong).map((s) => s.text)).toEqual(["GPT-6.1 Sol", "GPT-6 Astra"]);
  });

  it("renders the caveat under the TUI leaderboard within width/height budgets", async () => {
    const demo = await runDemo({ scenario: "swap", instant: true, locale: "zh-CN", permutations: 49 });
    const base = demo.report.topCandidates;
    const twinCands = [base[0], { ...base[1], modelId: "openai/gpt-6-astra" }, ...base.slice(2)];

    const plainNoNote = stripAnsi(
      renderLeaderboard({ candidates: base, locale: "zh-CN", colorMode: "truecolor", theme: "dark", maxWidth: 120 })
    );
    expect(plainNoNote).not.toContain("量化版本");

    for (const [maxWidth, maxHeight] of [[120, undefined], [120, 9], [64, 8], [46, 6]] as const) {
      const out = renderLeaderboard({
        candidates: twinCands,
        locale: "zh-CN",
        colorMode: "truecolor",
        theme: "dark",
        limit: 10,
        maxWidth,
        maxHeight,
      });
      const lines = out.split("\n");
      for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(maxWidth);
      if (maxHeight !== undefined) expect(lines.length).toBeLessThanOrEqual(maxHeight);
      const plain = stripAnsi(out).replace(/\s+/g, "");
      expect(plain).toContain("疑似同属相同Checkpoint");
      if (maxWidth === 120) {
        expect(stripAnsi(out)).toContain("[≈量化同源]");
        expect(stripAnsi(out)).toContain(`≈ ${ZH_NOTE}`);
      }
    }
  });

  it("gates Top-10 attribution via ABG-Core mode cutoffs & excess dispersion unless 1:1 verdict is match", async () => {
    const low10 = Array.from({ length: 10 }, (_, i) => ({ matchScore: 81 - i }));
    expect(isTopNeighborsBelowCutoff(low10, 10, 82)).toBe(true);
    expect(isTopNeighborsBelowCutoff([{ matchScore: 82 }, ...low10.slice(1)], 10, 82)).toBe(false);
    // Rank 11 >= 82 does not rescue Top-10 all < 82
    expect(isTopNeighborsBelowCutoff([...low10, { matchScore: 95 }], 10, 82)).toBe(true);

    expect(getLowNeighborNotice(low10, "zh-CN", { verdict: "mismatch" })).toContain(
      LOW_NEIGHBOR_COPY_ZH
    );
    expect(getLowNeighborNotice(low10, "zh-CN", { verdict: "unknown" })).toContain(
      LOW_NEIGHBOR_COPY_ZH
    );
    // 1:1 verified match MUST NOT trigger the low-neighbor warning
    expect(getLowNeighborNotice(low10, "zh-CN", { verdict: "match" })).toBeNull();

    const belowQuickGate: AttributionGateResult = {
      policy: "abg-core",
      mode: "quick",
      modeCutoff: 74,
      passed: false,
      reason: "below_cutoff",
      refMedianN: 6,
      top1ScoreU: 68,
      gap12: 3,
      excessDispersion: 0.05,
    };
    const belowQuickTightGate: AttributionGateResult = {
      policy: "abg-core",
      mode: "quick",
      modeCutoff: 74,
      passed: false,
      reason: "below_cutoff",
      refMedianN: 6,
      top1ScoreU: 68,
      gap12: 3,
      excessDispersion: 0.01,
    };
    const dispDeepGate: AttributionGateResult = {
      policy: "abg-core",
      mode: "deep",
      modeCutoff: 84,
      passed: false,
      reason: "excess_dispersion",
      refMedianN: 6,
      top1ScoreU: 88,
      gap12: 6,
      excessDispersion: 0.125,
    };
    expect(getLowNeighborNotice(low10, "zh-CN", { verdict: "mismatch", attributionGate: belowQuickGate })).toBe(
      `Top-10 最近邻均低于 74 分：${LOW_NEIGHBOR_COPY_ZH}。`
    );
    const tightNotice = getLowNeighborNotice(low10, "zh-CN", {
      verdict: "mismatch",
      attributionGate: belowQuickTightGate,
    });
    expect(tightNotice).toContain("样本内分布收敛");
    expect(tightNotice).toContain("Δ=0.010");
    expect(tightNotice).not.toContain("该网关采用混合路由");
    expect(getLowNeighborNotice(low10, "en-US", { verdict: "mismatch", attributionGate: dispDeepGate })).toBe(
      `Elevated within-cell dispersion (Δ=0.125 > ${ABG_CORE_MAX_EXCESS_DISPERSION.toFixed(3)}): ${LOW_NEIGHBOR_COPY_EN}.`
    );
    expect(
      getLowNeighborNotice(low10, "zh-CN", {
        verdict: "mismatch",
        attributionGate: { ...belowQuickGate, passed: true, reason: "small_n_rescue" },
      })
    ).toBeNull();
    expect(
      getLowNeighborNotice(low10, "zh-CN", { verdict: "match", attributionGate: dispDeepGate })
    ).toBeNull();

    const swapDemo = await runDemo({ scenario: "swap", instant: true, locale: "zh-CN", permutations: 19 });
    expect(swapDemo.report.verdict).toBe("mismatch");
    expect(swapDemo.report.attributionGate?.mode).toBe("quick");
    expect(swapDemo.report.attributionGate?.modeCutoff).toBe(74);
    expect(swapDemo.report.attributionGate?.passed).toBe(false);
    expect(swapDemo.report.attributionGate?.reason).toBe("below_cutoff");
    expect(swapDemo.report.headline).toContain(LOW_NEIGHBOR_COPY_ZH);
    expect(swapDemo.report.summary).toContain("74");
    const lbSwap = stripAnsi(
      renderLeaderboard({
        candidates: swapDemo.report.topCandidates,
        verdict: swapDemo.report.verdict,
        attributionGate: swapDemo.report.attributionGate,
        locale: "zh-CN",
        colorMode: "none",
        maxWidth: 120,
      })
    );
    expect(lbSwap).toContain(`∅ Top-10 最近邻均低于 74 分：${LOW_NEIGHBOR_COPY_ZH}。`);
    expect(lbSwap).not.toContain("[最像]");

    const downgradeDemo = await runDemo({ scenario: "downgrade", instant: true, locale: "zh-CN", permutations: 19 });
    expect(downgradeDemo.report.verdict).toBe("mismatch");
    expect(downgradeDemo.report.attributionGate?.mode).toBe("quick");
    expect(downgradeDemo.report.attributionGate?.passed).toBe(true);
    expect(downgradeDemo.report.attributionGate?.reason).toBe("mode_cutoff");
    expect(downgradeDemo.report.attributionConfirmed).toBe(true);
    const lbDowngrade = stripAnsi(
      renderLeaderboard({
        candidates: downgradeDemo.report.topCandidates,
        verdict: downgradeDemo.report.verdict,
        attributionGate: downgradeDemo.report.attributionGate,
        locale: "zh-CN",
        colorMode: "none",
        maxWidth: 120,
      })
    );
    expect(lbDowngrade).not.toContain(LOW_NEIGHBOR_COPY_ZH);
    expect(lbDowngrade).toContain("[最像]");

    const matchDemo = await runDemo({ scenario: "match", instant: true, locale: "zh-CN", permutations: 19 });
    expect(matchDemo.report.verdict).toBe("match");
    expect(matchDemo.report.headline).not.toContain(LOW_NEIGHBOR_COPY_ZH);
    const lbMatch = stripAnsi(
      renderLeaderboard({
        candidates: matchDemo.report.topCandidates,
        verdict: matchDemo.report.verdict,
        attributionGate: matchDemo.report.attributionGate,
        locale: "zh-CN",
        colorMode: "none",
        maxWidth: 120,
      })
    );
    expect(lbMatch).not.toContain(LOW_NEIGHBOR_COPY_ZH);
  });
});
