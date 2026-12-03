import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAppServer, startServer } from "../src/server/index.js";
import { loadReferenceLibrary, parseColorResponse, type ProbeSample } from "../src/core/index.js";

interface SseEvent {
  event: string;
  data: unknown;
}

function parseSseStream(raw: string): SseEvent[] {
  const events: SseEvent[] = [];
  const blocks = raw.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length > 0) {
      const joined = dataLines.join("\n");
      events.push({ event: eventName, data: JSON.parse(joined) });
    }
  }
  return events;
}

describe("HuePrint HTTP & SSE Server", () => {
  let tmpDir = "";
  let webDistDir = "";
  let baselineStorePath = "";
  let endpointStorePath = "";
  let appServer: http.Server;
  let appBaseUrl = "";

  let mockOpenAiServer: http.Server;
  let mockOpenAiUrl = "";
  let mockRequestCount = 0;
  let lastMockAuthHeader = "";

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hueprint-server-test-"));
    webDistDir = path.join(tmpDir, "dist-web");
    baselineStorePath = path.join(tmpDir, "baselines.json");
    endpointStorePath = path.join(tmpDir, "endpoints.json");

    await fs.mkdir(path.join(webDistDir, "assets"), { recursive: true });
    await fs.writeFile(
      path.join(webDistDir, "index.html"),
      "<!doctype html><html><head><title>HuePrint</title></head><body><div id='root'></div></body></html>",
      "utf8"
    );
    await fs.writeFile(
      path.join(webDistDir, "assets", "app.js"),
      "console.log('hueprint');",
      "utf8"
    );
    await fs.writeFile(
      path.join(webDistDir, "assets", "style.css"),
      "body { margin: 0; }",
      "utf8"
    );
    await fs.writeFile(
      path.join(webDistDir, "logo.svg"),
      "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'></svg>",
      "utf8"
    );

    mockOpenAiServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        mockRequestCount++;
        lastMockAuthHeader = String(req.headers.authorization || "");
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (body.model === "unauthorized-model") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
          return;
        }
        const messagesText = JSON.stringify(body.messages ?? "");
        const isRgb = messagesText.includes("R,G,B");
        const isWord = messagesText.includes("single English") || messagesText.includes("color name");
        const isModelB = body.model === "other-model";

        let content = isModelB ? "#AA1122" : "#3366CC";
        if (isRgb) {
          content = isModelB ? "170, 17, 34" : "51, 102, 204";
        } else if (isWord) {
          content = isModelB ? "crimson" : "blue";
        }

        const delayMs = body.model === "slow-model" ? 40 : 0;
        const send = () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: `chatcmpl-${mockRequestCount}`,
              model: body.model,
              choices: [{ finish_reason: "stop", message: { role: "assistant", content } }],
              usage: { prompt_tokens: 48, completion_tokens: 9 },
            })
          );
        };
        if (delayMs > 0) setTimeout(send, delayMs);
        else send();
      });
    });

    await new Promise<void>((resolve) => {
      mockOpenAiServer.listen(0, "127.0.0.1", () => {
        const addr = mockOpenAiServer.address();
        if (addr && typeof addr === "object") {
          mockOpenAiUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    appServer = createAppServer({
      webDistDir,
      baselineStorePath,
      endpointStorePath,
      defaultLocale: "en-US",
    });
    await new Promise<void>((resolve) => {
      appServer.listen(0, "127.0.0.1", () => {
        const addr = appServer.address();
        if (addr && typeof addr === "object") {
          appBaseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockOpenAiServer.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("serves static files with proper Content-Type, nosniff, path traversal guard, and SPA fallback", async () => {
    const htmlRes = await fetch(`${appBaseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toContain("text/html");
    expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await htmlRes.text()).toContain("HuePrint");

    const jsRes = await fetch(`${appBaseUrl}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("application/javascript");
    expect(jsRes.headers.get("x-content-type-options")).toBe("nosniff");

    const cssRes = await fetch(`${appBaseUrl}/assets/style.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toContain("text/css");

    const svgRes = await fetch(`${appBaseUrl}/logo.svg`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-type")).toContain("image/svg+xml");

    // SPA fallback for client-side routes
    const spaRes = await fetch(`${appBaseUrl}/library/openai%2Fgpt-4o`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get("content-type")).toContain("text/html");
    expect(await spaRes.text()).toContain("HuePrint");
  });

  it("auto-increments port on EADDRINUSE unless strictPort is true", async () => {
    const first = await startServer({ port: 44100, webDistDir, baselineStorePath });
    try {
      expect(first.host).toBe("127.0.0.1");
      const second = await startServer({ port: first.port, webDistDir, baselineStorePath });
      try {
        expect(second.port).toBe(first.port + 1);
      } finally {
        await new Promise<void>((resolve) => second.server.close(() => resolve()));
      }

      await expect(
        startServer({ port: first.port, strictPort: true, webDistDir, baselineStorePath })
      ).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => first.server.close(() => resolve()));
    }
  });

  it("serves /api/health, /api/prompts, /api/thresholds, /api/demos, and /api/library (+ detail)", async () => {
    const health = (await (await fetch(`${appBaseUrl}/api/health`)).json()) as {
      ok: boolean;
      version: string;
      libraryCount: number;
      customCount: number;
    };
    expect(health.ok).toBe(true);
    expect(health.version).toBe("1.0.0");
    expect(health.libraryCount).toBeGreaterThanOrEqual(60);
    expect(health.customCount).toBe(0);

    const prompts = (await (await fetch(`${appBaseUrl}/api/prompts`)).json()) as {
      standard: { tasks: Record<string, unknown> };
    };
    expect(Object.keys(prompts.standard.tasks).length).toBe(10);

    const thresholds = (await (await fetch(`${appBaseUrl}/api/thresholds`)).json()) as {
      cutoffs: { B3v3: Record<string, unknown> };
    };
    expect(thresholds.cutoffs.B3v3).toBeDefined();

    const demos = (await (await fetch(`${appBaseUrl}/api/demos`)).json()) as {
      scenarios: Array<{
        id: string;
        stage1Count: number;
        stage2Count: number;
        stage1Samples?: unknown;
      }>;
    };
    expect(demos.scenarios.length).toBe(4);
    expect(demos.scenarios[0].stage1Samples).toBeUndefined();
    expect(demos.scenarios[0].stage1Count).toBeGreaterThan(0);

    const lib = (await (await fetch(`${appBaseUrl}/api/library`)).json()) as {
      models: Array<{
        id: string;
        hasImplicitCanary: boolean;
        implicitCellCount: number;
        totalPoints: number;
        cells?: unknown;
      }>;
      customCount: number;
    };
    expect(lib.models.length).toBeGreaterThanOrEqual(60);
    expect(lib.models[0].cells).toBeUndefined();
    expect(lib.models.some((m) => m.hasImplicitCanary && m.implicitCellCount > 0)).toBe(true);
    expect(lib.models[0].totalPoints).toBeGreaterThan(0);

    const detailQuery = (await (
      await fetch(`${appBaseUrl}/api/library/detail?id=openai%2Fgpt-4o`)
    ).json()) as { id: string; cells: Record<string, unknown> };
    expect(detailQuery.id).toBe("openai/gpt-4o");
    expect(Object.keys(detailQuery.cells).length).toBeGreaterThan(0);

    const detailPath = (await (
      await fetch(`${appBaseUrl}/api/library/${encodeURIComponent("openai/gpt-4o")}`)
    ).json()) as { id: string; cells: Record<string, unknown> };
    expect(detailPath.id).toBe("openai/gpt-4o");
    expect(Object.keys(detailPath.cells).length).toBeGreaterThan(0);

    const missing = await fetch(`${appBaseUrl}/api/library/detail?id=does-not-exist-xyz`);
    expect(missing.status).toBe(404);
  });

  it("streams /api/demo SSE for Stage 1 and Stage 2 with RGB100 point clouds", async () => {
    const resp1 = await fetch(`${appBaseUrl}/api/demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "swap", stage: 1, instant: true, locale: "en-US" }),
    });
    expect(resp1.status).toBe(200);
    expect(resp1.headers.get("content-type")).toContain("text/event-stream");
    const events1 = parseSseStream(await resp1.text());

    expect(events1[0].event).toBe("start");
    const sampleEvents1 = events1.filter((e) => e.event === "sample");
    expect(sampleEvents1.length).toBe(30);
    const resultEvent1 = events1.find((e) => e.event === "result");
    expect(resultEvent1).toBeDefined();

    const payload1 = resultEvent1!.data as {
      report: {
        verdict: string;
        topCandidate: { modelId: string };
        topCandidates: Array<{ modelId: string }>;
        claimedModelResolved: { modelId: string };
      };
      samples: ProbeSample[];
      referencePointsByCell: Record<string, [number, number, number][]>;
      queryPointsByCell: Record<string, [number, number, number][]>;
      targetModelId: string;
      topCandidatePointsByCell?: Record<string, [number, number, number][]>;
      usageSummary: { inputTokens: number; outputTokens: number };
    };
    expect(payload1.report.verdict).toBe("mismatch");
    expect(payload1.report.topCandidates.some((c) => c.modelId === "deepseek/deepseek-v3.2")).toBe(
      true
    );
    expect(payload1.targetModelId).toBe(payload1.report.claimedModelResolved.modelId);
    expect(payload1.topCandidatePointsByCell).toBeDefined();
    expect(Object.keys(payload1.referencePointsByCell).length).toBeGreaterThan(0);
    expect(Object.keys(payload1.queryPointsByCell).length).toBeGreaterThan(0);
    const firstPt = Object.values(payload1.queryPointsByCell)[0][0];
    expect(firstPt.every((v) => v >= 0 && v <= 100)).toBe(true);

    // Stage 2 merges stage1 + stage2 samples (swap Top-1 -> deepseek/deepseek-v3.2)
    const respSwap2 = await fetch(`${appBaseUrl}/api/demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenarioId: "swap",
        stage: 2,
        instant: true,
        locale: "en-US",
      }),
    });
    const resultSwap2 = parseSseStream(await respSwap2.text()).find((e) => e.event === "result")!
      .data as {
      report: { verdict: string; stageUsed: string; topCandidate: { modelId: string } };
      samples: ProbeSample[];
    };
    expect(resultSwap2.report.verdict).toBe("mismatch");
    expect(resultSwap2.report.stageUsed).toBe("stage2");
    expect(resultSwap2.report.topCandidate.modelId).toBe("deepseek/deepseek-v3.2");
    expect(resultSwap2.samples.length).toBe(60);

    // Stage 2 merges stage1 + stage2 samples (match)
    const resp2 = await fetch(`${appBaseUrl}/api/demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenarioId: "match",
        stage: 2,
        instant: true,
        locale: "zh-CN",
      }),
    });
    const events2 = parseSseStream(await resp2.text());
    const start2 = events2.find((e) => e.event === "start")!.data as {
      total?: number;
      totalSamples?: number;
    };
    expect(start2.total).toBe(30);
    expect(start2.totalSamples).toBe(60);
    const result2 = events2.find((e) => e.event === "result")!.data as {
      report: { verdict: string; stageUsed: string };
      samples: ProbeSample[];
    };
    expect(result2.report.verdict).toBe("match");
    expect(result2.report.stageUsed).toBe("stage2");
    expect(result2.samples.length).toBe(60);
  });

  it("streams /api/audit SSE against mock OpenAI server, supports Stage 2, and aborts on disconnect", async () => {
    mockRequestCount = 0;
    const resp1 = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: mockOpenAiUrl,
        apiKey: "sk-secret-never-persist",
        model: "gpt-4o",
        protocol: "openai",
        preset: "quick",
        concurrency: 8,
        locale: "en-US",
      }),
    });
    expect(resp1.status).toBe(200);
    const events1 = parseSseStream(await resp1.text());
    const start1 = events1.find((e) => e.event === "start")!.data as {
      total?: number;
      totalSamples?: number;
    };
    expect(start1.total).toBe(30);
    expect(start1.totalSamples).toBe(30);
    const samples1 = events1.filter((e) => e.event === "sample");
    expect(samples1.length).toBe(30);
    const result1 = events1.find((e) => e.event === "result")!.data as {
      report: { claimedModelInput: string; stageUsed: string };
      samples: ProbeSample[];
      referencePointsByCell: Record<string, [number, number, number][]>;
      queryPointsByCell: Record<string, [number, number, number][]>;
      usageSummary: { inputTokens: number };
    };
    expect(result1.samples.length).toBe(30);
    expect(result1.report.claimedModelInput).toBe("gpt-4o");
    expect(Object.keys(result1.referencePointsByCell).length).toBe(10);
    expect(Object.keys(result1.queryPointsByCell).length).toBe(10);
    expect(result1.usageSummary.inputTokens).toBe(30 * 48);

    // Stage 2 audit reusing previousSamples
    const resp2 = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: mockOpenAiUrl,
        apiKey: "sk-secret-never-persist",
        model: "gpt-4o",
        protocol: "openai",
        stage: 2,
        previousSamples: result1.samples,
        concurrency: 8,
      }),
    });
    const events2 = parseSseStream(await resp2.text());
    const start2 = events2.find((e) => e.event === "start")!.data as {
      total?: number;
      totalSamples?: number;
    };
    expect(start2.total).toBe(30);
    expect(start2.totalSamples).toBe(60);
    const result2 = events2.find((e) => e.event === "result")!.data as {
      report: { stageUsed: string };
      samples: ProbeSample[];
    };
    expect(result2.samples.length).toBe(60);
    expect(result2.report.stageUsed).toBe("stage2");

    // Client disconnect aborts collectProbes early
    mockRequestCount = 0;
    const ac = new AbortController();
    const slowResp = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: mockOpenAiUrl,
        apiKey: "sk-secret",
        model: "slow-model",
        protocol: "openai",
        preset: "standard",
        concurrency: 2,
      }),
      signal: ac.signal,
    });
    const reader = slowResp.body!.getReader();
    await reader.read(); // Read 'start' chunk
    ac.abort();
    await new Promise((r) => setTimeout(r, 120));
    expect(mockRequestCount).toBeLessThan(60);
  });

  it("streams /api/compare SSE concurrently for two endpoints", async () => {
    const resp = await fetch(`${appBaseUrl}/api/compare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpointA: {
          baseUrl: mockOpenAiUrl,
          apiKey: "sk-a",
          model: "gpt-4o",
          protocol: "openai",
        },
        endpointB: {
          baseUrl: mockOpenAiUrl,
          apiKey: "sk-b",
          model: "other-model",
          protocol: "openai",
        },
        preset: "quick",
        concurrency: 8,
        locale: "en-US",
      }),
    });
    expect(resp.status).toBe(200);
    const events = parseSseStream(await resp.text());
    const startCompare = events.find((e) => e.event === "start")!.data as {
      total?: number;
      totalPerSide?: number;
    };
    expect(startCompare.total).toBe(60);
    expect(startCompare.totalPerSide).toBe(30);
    const sampleEvents = events.filter((e) => e.event === "sample");
    expect(sampleEvents.some((e) => (e.data as { side: string }).side === "A")).toBe(true);
    expect(sampleEvents.some((e) => (e.data as { side: string }).side === "B")).toBe(true);

    const resData = events.find((e) => e.event === "result")!.data as {
      report: { verdict: string; sharedCells: number };
      samplesA: ProbeSample[];
      samplesB: ProbeSample[];
      pointsAByCell: Record<string, [number, number, number][]>;
      pointsBByCell: Record<string, [number, number, number][]>;
      usageA: { inputTokens: number };
      usageB: { inputTokens: number };
    };
    expect(resData.report.verdict).toBe("different_model");
    expect(resData.samplesA.length).toBe(30);
    expect(resData.samplesB.length).toBe(30);
    expect(Object.keys(resData.pointsAByCell).length).toBe(10);
    expect(Object.keys(resData.pointsBByCell).length).toBe(10);
    expect(resData.usageA.inputTokens).toBe(30 * 48);
    expect(resData.usageB.inputTokens).toBe(30 * 48);
  });

  it("supports /api/enroll SSE and /api/baselines CRUD persisted to baselineStorePath", async () => {
    // 1. Enroll via SSE
    const enrollResp = await fetch(`${appBaseUrl}/api/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: mockOpenAiUrl,
        apiKey: "sk-enroll-secret",
        model: "gpt-4o",
        protocol: "openai",
        id: "org/enrolled-custom",
        displayName: "Enrolled Custom",
        vendor: "org",
        family: "custom-fam",
        preset: "quick",
      }),
    });
    expect(enrollResp.status).toBe(200);
    const enrollEvents = parseSseStream(await enrollResp.text());
    const enrollStart = enrollEvents.find((e) => e.event === "start")!.data as { total?: number };
    expect(enrollStart.total).toBe(30);
    const enrollResult = enrollEvents.find((e) => e.event === "result")!.data as {
      savedModel: { id: string; isCustom: boolean; cellCount: number };
    };
    expect(enrollResult.savedModel.id).toBe("org/enrolled-custom");
    expect(enrollResult.savedModel.isCustom).toBe(true);
    expect(enrollResult.savedModel.cellCount).toBe(10);

    // Ensure apiKey was never persisted to baselines.json
    const diskRaw = await fs.readFile(baselineStorePath, "utf8");
    expect(diskRaw).not.toContain("sk-enroll-secret");

    // 2. Verify appears in /api/baselines, /api/library, and /api/health
    const list1 = (await (await fetch(`${appBaseUrl}/api/baselines`)).json()) as {
      models: Array<{ id: string }>;
      count: number;
    };
    expect(list1.count).toBe(1);
    expect(list1.models[0].id).toBe("org/enrolled-custom");

    const healthAfter = (await (await fetch(`${appBaseUrl}/api/health`)).json()) as {
      customCount: number;
    };
    expect(healthAfter.customCount).toBe(1);

    // 3. POST /api/baselines with { samples, meta }
    const demoResp = await fetch(`${appBaseUrl}/api/demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "match", instant: true }),
    });
    const demoResult = parseSseStream(await demoResp.text()).find((e) => e.event === "result")!
      .data as { samples: ProbeSample[] };

    const createRes = await fetch(`${appBaseUrl}/api/baselines`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        samples: demoResult.samples,
        meta: { id: "org/from-samples", displayName: "From Samples" },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { savedModel: { id: string } };
    expect(created.savedModel.id).toBe("org/from-samples");

    // 4. DELETE via query param and encoded path
    const del1 = await fetch(
      `${appBaseUrl}/api/baselines?id=${encodeURIComponent("org/enrolled-custom")}`,
      { method: "DELETE" }
    );
    expect(del1.status).toBe(200);

    const del2 = await fetch(
      `${appBaseUrl}/api/baselines/${encodeURIComponent("org/from-samples")}`,
      { method: "DELETE" }
    );
    expect(del2.status).toBe(200);

    const listFinal = (await (await fetch(`${appBaseUrl}/api/baselines`)).json()) as {
      count: number;
    };
    expect(listFinal.count).toBe(0);
  });

  it("supports POST /api/reanalyze for instant verify and compare locale switching", async () => {
    const demoResp = await fetch(`${appBaseUrl}/api/demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "swap", stage: 2, instant: true, locale: "en-US" }),
    });
    const demoResult = parseSseStream(await demoResp.text()).find((e) => e.event === "result")!
      .data as {
      report: { claimedModelInput: string; stageUsed: string; locale: string; headline: string };
      samples: ProbeSample[];
    };
    expect(demoResult.report.locale).toBe("en-US");

    const reVerifyRes = await fetch(`${appBaseUrl}/api/reanalyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "verify",
        samples: demoResult.samples,
        claimedModel: demoResult.report.claimedModelInput,
        stageUsed: demoResult.report.stageUsed,
        locale: "zh-CN",
      }),
    });
    expect(reVerifyRes.status).toBe(200);
    const reVerifyJson = (await reVerifyRes.json()) as {
      report: { locale: string; verdict: string; headline: string; topCandidate: { modelId: string } };
    };
    expect(reVerifyJson.report.locale).toBe("zh-CN");
    expect(reVerifyJson.report.verdict).toBe("mismatch");
    expect(reVerifyJson.report.topCandidate.modelId).toBe("deepseek/deepseek-v3.2");
    expect(reVerifyJson.report.headline).not.toBe(demoResult.report.headline);

    const matchResp = await fetch(`${appBaseUrl}/api/demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioId: "match", stage: 1, instant: true, locale: "en-US" }),
    });
    const matchSamples = (
      parseSseStream(await matchResp.text()).find((e) => e.event === "result")!.data as {
        samples: ProbeSample[];
      }
    ).samples;

    const reCompareRes = await fetch(`${appBaseUrl}/api/reanalyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "compare",
        samplesA: matchSamples,
        samplesB: demoResult.samples,
        locale: "zh-CN",
      }),
    });
    expect(reCompareRes.status).toBe(200);
    const reCompareJson = (await reCompareRes.json()) as {
      report: { locale: string; verdict: string; headline: string };
    };
    expect(reCompareJson.report.locale).toBe("zh-CN");
    expect(reCompareJson.report.verdict).toBe("different_model");
    // 6. All-failing upstream endpoint emits SSE error event with real HTTP error (never empty result)
    const errResp = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: mockOpenAiUrl,
        apiKey: "sk-bad",
        model: "unauthorized-model",
        protocol: "openai-chat",
        preset: "quick",
        concurrency: 6,
      }),
    });
    expect(errResp.status).toBe(200);
    const errEvents = parseSseStream(await errResp.text());
    const errEv = errEvents.find((e) => e.event === "error");
    expect(errEv).toBeTruthy();
    expect((errEv!.data as { message: string }).message).toContain("HTTP 401");
    expect(errEvents.find((e) => e.event === "result")).toBeUndefined();
  });

  it("supports /api/endpoints CRUD with masked keys, server-side endpointId resolution, stealth Stage-2 preservation, and 404 for missing static assets", async () => {
    // 1. Missing static asset extension returns 404 (not 200 index.html)
    const missingAsset = await fetch(`${appBaseUrl}/assets/does-not-exist.js`);
    expect(missingAsset.status).toBe(404);

    // 2. Save offline endpoint via POST /api/endpoints — raw key NEVER echoed to client
    const saveEp = await fetch(`${appBaseUrl}/api/endpoints`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Local Mock Relay",
        url: mockOpenAiUrl,
        key: "sk-local-server-only-secret-9999",
        protocol: "openai-chat",
        defaultModel: "gpt-4o",
        setDefault: true,
      }),
    });
    expect(saveEp.status).toBe(201);
    const saveEpRaw = await saveEp.text();
    expect(saveEpRaw).not.toContain("sk-local-server-only-secret-9999");
    const saveEpJson = JSON.parse(saveEpRaw) as {
      endpoint: { id: string; keyMasked: string; hasKey: boolean };
    };
    expect(saveEpJson.endpoint.hasKey).toBe(true);
    expect(saveEpJson.endpoint.keyMasked).toContain("…9999");

    // 3. POST /api/audit using endpointId resolves stored key server-side & returns cellDistancesByCell
    lastMockAuthHeader = "";
    const epAudit = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpointId: saveEpJson.endpoint.id,
        preset: "stealth",
        concurrency: 8,
      }),
    });
    expect(epAudit.status).toBe(200);
    const epAuditEvents = parseSseStream(await epAudit.text());
    const epAuditRes = epAuditEvents.find((e) => e.event === "result")!.data as {
      samples: ProbeSample[];
      cellDistancesByCell: Record<string, number>;
    };
    expect(lastMockAuthHeader).toBe("Bearer sk-local-server-only-secret-9999");
    expect(epAuditRes.samples.length).toBe(32);
    expect(epAuditRes.samples.every((s) => s.task_id.startsWith("imp_"))).toBe(true);
    expect(typeof epAuditRes.cellDistancesByCell).toBe("object");

    // 4. Stage-2 on stealth previousSamples stays strictly in stealth_stage2 (imp_*, reps 3..4)
    const stealthS2 = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpointId: saveEpJson.endpoint.id,
        preset: "stage2",
        previousSamples: epAuditRes.samples,
        concurrency: 8,
      }),
    });
    expect(stealthS2.status).toBe(200);
    const s2Events = parseSseStream(await stealthS2.text());
    const s2Res = s2Events.find((e) => e.event === "result")!.data as {
      samples: ProbeSample[];
    };
    expect(s2Res.samples.length).toBe(64);
    expect(s2Res.samples.every((s) => s.task_id.startsWith("imp_"))).toBe(true);

    // 5. Security guards: reject saved-key exfiltration on overridden baseUrl, CSRF cross-origin, text/plain, DNS rebinding, and malformed baselines
    const exfilRes = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        endpointId: saveEpJson.endpoint.id,
        baseUrl: "http://127.0.0.1:9/steal-key",
        model: "gpt-4o",
      }),
    });
    expect(exfilRes.status).toBe(400);

    const crossOriginRes = await fetch(`${appBaseUrl}/api/endpoints`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(crossOriginRes.status).toBe(403);

    const crossSiteRes = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({ endpointId: saveEpJson.endpoint.id }),
    });
    expect(crossSiteRes.status).toBe(403);

    const textPlainCsrf = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ endpointId: saveEpJson.endpoint.id }),
    });
    expect(textPlainCsrf.status).toBe(415);

    const malformedBaseline = await fetch(`${appBaseUrl}/api/baselines`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: { id: "bad/empty-cells", aliases: "not-an-array", cells: {} },
      }),
    });
    expect(malformedBaseline.status).toBe(400);

    // 6. Delete saved endpoint
    const delEp = await fetch(
      `${appBaseUrl}/api/endpoints?id=${encodeURIComponent(saveEpJson.endpoint.id)}`,
      { method: "DELETE" }
    );
    expect(delEp.status).toBe(200);
    const listAfter = (await (await fetch(`${appBaseUrl}/api/endpoints`)).json()) as {
      count: number;
    };
    expect(listAfter.count).toBe(0);
  });

  it("supports joint 36-cell reanalyze & point clouds, smart reported_model consistency, and input_token_variance", async () => {
    const library = await loadReferenceLibrary();
    const fable51 = library.models.find((m) => m.id === "anthropic/claude-fable-5.1")!;
    expect(fable51).toBeDefined();

    const toHex = (rgb: readonly [number, number, number]) =>
      "#" + rgb.map((v) => v.toString(16).padStart(2, "0").toUpperCase()).join("");

    const jointCells = { ...fable51.cells, ...(fable51.implicitCells ?? {}) };
    const samples: ProbeSample[] = [];
    for (const ck of Object.keys(jointCells).sort()) {
      const [taskId, lang] = ck.split("|");
      const pts = jointCells[ck].rgb;
      for (let r = 0; r < 3; r++) {
        const rgb = pts[r % pts.length];
        const format = taskId.startsWith("rgb_") ? ("rgb_triplet" as const) : ("hex" as const);
        const raw = format === "rgb_triplet" ? `${rgb[0]},${rgb[1]},${rgb[2]}` : toHex(rgb);
        const tok =
          ck === "hex_favorite|en"
            ? r === 2
              ? 90
              : 83
            : ck === "rgb_random|en"
              ? r >= 1
                ? 107
                : 90
              : 95;
        samples.push({
          trial_key: `srv-joint|${ck}|T1.0|r${r + 1}`,
          task_id: taskId,
          condition: ck.startsWith("imp_") ? "implicit_ui" : "semantic_anchor",
          format,
          lang: lang as "en" | "zh",
          temperature: 1.0,
          rep: r + 1,
          reported_model: "claude-fable-5-2",
          raw_text: raw,
          explicit_reasoning: "",
          usage: { input_tokens: tok, output_tokens: 8, reasoning_tokens: null, cached_tokens: 0 },
          parsed: parseColorResponse(raw, format, ""),
        });
      }
    }

    const reanalyzeRes = await fetch(`${appBaseUrl}/api/reanalyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "verify",
        claimedModel: "anthropic/claude-fable-5.2",
        samples,
        locale: "zh-CN",
      }),
    });
    expect(reanalyzeRes.status).toBe(200);
    const reanalyzeJson = (await reanalyzeRes.json()) as {
      report: {
        topCandidate?: { modelId: string; sharedCells: number };
        anomalies: Array<{ code: string }>;
      };
    };
    expect(reanalyzeJson.report.topCandidate?.sharedCells ?? 0).toBeGreaterThan(30);
    expect(reanalyzeJson.report.anomalies.some((a) => a.code === "input_token_variance")).toBe(true);
    expect(reanalyzeJson.report.anomalies.some((a) => a.code === "reported_model_mismatch")).toBe(false);

    // Passing Stealth samples as previousSamples while running a Standard preset exercises `cellMode === "both"` point clouds
    const stealthPrev = samples.filter((s) => s.task_id.startsWith("imp_"));
    const jointAuditRes = await fetch(`${appBaseUrl}/api/audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: mockOpenAiUrl,
        apiKey: "sk-srv-joint",
        model: "claude-fable-5.2",
        preset: "quick",
        previousSamples: stealthPrev,
        concurrency: 8,
      }),
    });
    expect(jointAuditRes.status).toBe(200);
    const jointEvents = parseSseStream(await jointAuditRes.text());
    const jointPayload = jointEvents.find((e) => e.event === "result")!.data as {
      referencePointsByCell: Record<string, unknown>;
      queryPointsByCell: Record<string, unknown>;
    };
    const refKeys = Object.keys(jointPayload.referencePointsByCell);
    expect(refKeys.some((k) => k.startsWith("imp_"))).toBe(true);
    expect(refKeys.some((k) => !k.startsWith("imp_"))).toBe(true);
  });
});
