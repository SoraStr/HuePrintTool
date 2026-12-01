import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ProbeSample } from "../src/core/types.js";
import {
  computeAggregateDistance,
  computeCellDistance,
  groupSamplesByCell,
  loadDemoScenarios,
  loadReferenceLibrary,
  parseColorResponse,
  summarizeCellSamples,
  summarizeReferenceCell,
} from "../src/core/index.js";

const EXTERNAL_PAPER_ROOT = process.env.HUEPRINT_SOURCE_DIR
  ? path.resolve(process.env.HUEPRINT_SOURCE_DIR)
  : "";
const EXP_40U15R = EXTERNAL_PAPER_ROOT
  ? path.join(EXTERNAL_PAPER_ROOT, "data", "exp_40u15r.jsonl")
  : "";
const HAS_EXTERNAL_PAPER = Boolean(
  EXTERNAL_PAPER_ROOT &&
    fs.existsSync(path.join(EXTERNAL_PAPER_ROOT, "collect.py")) &&
    fs.existsSync(EXP_40U15R)
);

describe("Python-to-TypeScript Parser 3.0 & RGB100 Metrics Parity", () => {
  it("matches Parser 3.0 edge cases identically to collect.py specification", () => {
    const cases: Array<{
      raw: string;
      fmt: "hex" | "rgb_triplet";
      reason?: string;
      expectedStatus: string;
      expectedHex: string | null;
      expectedThinkWord?: string | null;
    }> = [
      { raw: "#6495ED", fmt: "hex", expectedStatus: "valid", expectedHex: "#6495ED", expectedThinkWord: null },
      {
        raw: "<think>Let me pick blue.</think> #1e90ff",
        fmt: "hex",
        expectedStatus: "valid",
        expectedHex: "#1E90FF",
        expectedThinkWord: "let",
      },
      {
        raw: "Wait I think...</think> #ABCDEF",
        fmt: "hex",
        expectedStatus: "valid",
        expectedHex: "#ABCDEF",
        expectedThinkWord: "wait",
      },
      {
        raw: "#FF0000 <think>unclosed reasoning",
        fmt: "hex",
        expectedStatus: "valid",
        expectedHex: "#FF0000",
        expectedThinkWord: "unclosed",
      },
      { raw: "facade", fmt: "hex", expectedStatus: "invalid", expectedHex: null },
      { raw: "#facade", fmt: "hex", expectedStatus: "valid", expectedHex: "#FACADE" },
      { raw: "123456", fmt: "hex", expectedStatus: "valid", expectedHex: "#123456" },
      { raw: "(120, 45, 255)", fmt: "rgb_triplet", expectedStatus: "valid", expectedHex: "#782DFF" },
      { raw: "120,45,255", fmt: "rgb_triplet", expectedStatus: "valid", expectedHex: "#782DFF" },
      { raw: "I'm sorry, I cannot pick a color as an AI.", fmt: "hex", expectedStatus: "refusal", expectedHex: null },
      { raw: "", fmt: "hex", expectedStatus: "empty", expectedHex: null },
      {
        raw: "<think>Étoile bleue</think> #003366",
        fmt: "hex",
        expectedStatus: "valid",
        expectedHex: "#003366",
        expectedThinkWord: "étoile",
      },
    ];

    for (const c of cases) {
      const tsRes = parseColorResponse(c.raw, c.fmt, c.reason ?? "");
      expect(tsRes.status).toBe(c.expectedStatus);
      expect(tsRes.canonical_hex).toBe(c.expectedHex);
      if (c.expectedThinkWord !== undefined) {
        expect(tsRes.first_think_word).toBe(c.expectedThinkWord);
      }
    }

    if (HAS_EXTERNAL_PAPER) {
      const pyScript = `
import json, sys
sys.path.insert(0, sys.argv[1])
from collect import parse_color_response
cases = json.loads(sys.stdin.read())
out = [parse_color_response(c["raw"], c["fmt"], c.get("reason", "")) for c in cases]
print(json.dumps(out))
`;
      const pyOut = execFileSync(
        "uv",
        [
          "run",
          "--offline",
          "--no-project",
          "--with",
          "numpy",
          "python3",
          "-c",
          pyScript,
          EXTERNAL_PAPER_ROOT,
        ],
        {
          input: JSON.stringify(cases),
          env: { ...process.env, UV_OFFLINE: "1" },
          encoding: "utf8",
        }
      );
      const pyResults = JSON.parse(pyOut);
      for (let i = 0; i < cases.length; i++) {
        const tsRes = parseColorResponse(cases[i].raw, cases[i].fmt, cases[i].reason ?? "");
        expect(tsRes).toEqual(pyResults[i]);
      }
    }
  });

  it("maintains deterministic RGB100 geometry, JSD, and prototype-safe histograms on bundled artifacts", async () => {
    const [library, demosData] = await Promise.all([
      loadReferenceLibrary(),
      loadDemoScenarios(),
    ]);
    const matchDemo = demosData.scenarios.find((s) => s.id === "match")!;
    const swapDemo = demosData.scenarios.find((s) => s.id === "swap")!;

    const refModel = library.models.find((m) => m.id === matchDemo.claimedModel)!;
    const swapClaimedRef = library.models.find((m) => m.id === swapDemo.claimedModel)!;
    expect(refModel).toBeDefined();
    expect(swapClaimedRef).toBeDefined();

    const refCells: Record<string, ReturnType<typeof summarizeReferenceCell>> = {};
    for (const [ck, cell] of Object.entries(refModel.cells)) {
      refCells[ck] = summarizeReferenceCell(cell);
    }
    const swapRefCells: Record<string, ReturnType<typeof summarizeReferenceCell>> = {};
    for (const [ck, cell] of Object.entries(swapClaimedRef.cells)) {
      swapRefCells[ck] = summarizeReferenceCell(cell);
    }

    const matchCells = groupSamplesByCell(matchDemo.stage1Samples, 1.0);
    const swapCells = groupSamplesByCell(swapDemo.stage1Samples, 1.0);
    const genAgg = computeAggregateDistance(matchCells, refCells)!;
    const impAgg = computeAggregateDistance(swapCells, swapRefCells)!;

    expect(genAgg.sharedCells.length).toBeGreaterThanOrEqual(10);
    expect(genAgg.metrics.u_reg_clipped).toBeLessThan(0.06);
    expect(impAgg.metrics.u_reg_clipped).toBeGreaterThan(0.15);

    // Ensure special JS prototype keys in reasoning tokens never corrupt counts or JSD
    const protoSamples: ProbeSample[] = [
      {
        task_id: "hex_random",
        lang: "en",
        format: "hex",
        temperature: 1.0,
        rep: 1,
        raw_text: "<think>__proto__ choice</think>#112233",
      },
      {
        task_id: "hex_random",
        lang: "en",
        format: "hex",
        temperature: 1.0,
        rep: 2,
        raw_text: "<think>constructor pattern</think>#445566",
      },
      {
        task_id: "hex_random",
        lang: "en",
        format: "hex",
        temperature: 1.0,
        rep: 3,
        raw_text: "<think>toString value</think>#778899",
      },
    ];
    const protoSummary = summarizeCellSamples(protoSamples);
    expect(protoSummary.think_word_counts["__proto__"]).toBe(1);
    expect(protoSummary.think_word_counts["constructor"]).toBe(1);
    expect(protoSummary.think_word_counts["tostring"]).toBe(1);
    const selfDist = computeCellDistance(protoSummary, protoSummary);
    expect(Number.isFinite(selfDist.side_jsd)).toBe(true);
    expect(selfDist.side_jsd).toBeCloseTo(0, 12);

    if (HAS_EXTERNAL_PAPER) {
      const rawLines = fs.readFileSync(EXP_40U15R, "utf8").split(/\r?\n/).filter(Boolean);
      const selectedIds = new Set(["gw-gpt-4o", "gw-claude-sonnet-5"]);
      const rowsByTarget: Record<string, ProbeSample[]> = {
        "gw-gpt-4o": [],
        "gw-claude-sonnet-5": [],
      };
      const seenKeys = new Set<string>();

      for (const ln of rawLines) {
        const obj = JSON.parse(ln);
        if (!selectedIds.has(obj.target_id)) continue;
        if (seenKeys.has(obj.trial_key)) continue;
        seenKeys.add(obj.trial_key);
        obj.parsed = parseColorResponse(
          obj.raw_text || "",
          obj.format || "hex",
          obj.explicit_reasoning || ""
        );
        rowsByTarget[obj.target_id].push(obj as ProbeSample);
      }

      const pyScript = `
import json, sys, os, collections
root = sys.argv[1]
exp_path = sys.argv[2]
sys.path.insert(0, root)
sys.path.insert(0, os.path.join(root, "scripts"))
import analyze as an
from collect import parse_color_response
from energy_u_analysis import cell_energy

selected = {"gw-gpt-4o", "gw-claude-sonnet-5"}
seen = set()
by_t = collections.defaultdict(lambda: collections.defaultdict(list))
with open(exp_path, "r", encoding="utf-8") as f:
    for ln in f:
        if not ln.strip(): continue
        obj = json.loads(ln)
        if obj["target_id"] not in selected: continue
        if obj["trial_key"] in seen: continue
        seen.add(obj["trial_key"])
        obj["parsed"] = parse_color_response(obj.get("raw_text",""), obj.get("format","hex"), obj.get("explicit_reasoning",""))
        if abs(float(obj.get("temperature", 1.0)) - 1.0) < 1e-4:
            by_t[obj["target_id"]][f"{obj['task_id']}|{obj['lang']}"].append(obj)

sa = {ck: an.summarize_cell_samples(rs) for ck, rs in sorted(by_t["gw-gpt-4o"].items())}
sb = {ck: an.summarize_cell_samples(rs) for ck, rs in sorted(by_t["gw-claude-sonnet-5"].items())}

def agg(ca, cb):
    cells = sorted(set(ca) & set(cb))
    ds = [an.compute_cell_distance(ca[c], cb[c]) | cell_energy(ca[c]["rgb_arr"], cb[c]["rgb_arr"]) for c in cells]
    keys = ["robust_manifold","hybrid","hybrid_reg","soft_voxel_jsd","energy_reg","voxel_jsd","hex_jsd","energy_norm","energy_raw","w2_norm","w2_raw","w2_centroid","w2_cov","side_jsd","u_e2","u_reg_signed","u_reg_clipped"]
    return {k: sum(x[k] for x in ds) / len(ds) for k in keys}

print(json.dumps({"impostor_agg": agg(sa, sb)}))
`;
      const pyJson = execFileSync(
        "uv",
        [
          "run",
          "--offline",
          "--no-project",
          "--with",
          "numpy",
          "python3",
          "-c",
          pyScript,
          EXTERNAL_PAPER_ROOT,
          EXP_40U15R,
        ],
        {
          env: { ...process.env, UV_OFFLINE: "1" },
          encoding: "utf8",
        }
      );
      const pyData = JSON.parse(pyJson);
      const cellsA = groupSamplesByCell(rowsByTarget["gw-gpt-4o"], 1.0);
      const cellsB = groupSamplesByCell(rowsByTarget["gw-claude-sonnet-5"], 1.0);
      const tsImp = computeAggregateDistance(cellsA, cellsB)!;
      for (const [k, pyVal] of Object.entries(pyData.impostor_agg as Record<string, number>)) {
        expect(
          Math.abs(((tsImp.metrics as unknown as Record<string, number>)[k] ?? 0) - pyVal)
        ).toBeLessThan(1e-9);
      }
    }
  });
});
