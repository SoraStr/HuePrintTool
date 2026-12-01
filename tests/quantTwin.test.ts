import { describe, expect, it } from "vitest";
import { runDemo } from "../src/cli/runner.js";
import { renderLeaderboard, stripAnsi, visibleWidth } from "../src/cli/visuals.js";
import { getQuantTwinNotice, isQuantTwinModel } from "../src/core/index.js";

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
});
