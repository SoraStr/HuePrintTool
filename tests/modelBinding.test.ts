import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCheck } from "../src/cli/runner.js";
import { renderTuiFrame, type TuiState } from "../src/cli/tui.js";
import { formatModelBindingLine, stripAnsi } from "../src/cli/visuals.js";
import {
  autoBindClaimedModel,
  canonicalizeModelSlug,
  formatBindingLabel,
  isReportedModelConsistent,
  loadDemoScenarios,
  loadReferenceLibrary,
  matchReferenceModel,
  resolveModelBinding,
} from "../src/core/index.js";
import { createAppServer } from "../src/server/index.js";

describe("Model ID ↔ Claimed Model Binding", () => {
  let mockLlmServer: http.Server;
  let mockLlmUrl = "";
  let lastRequestedModel = "";

  beforeAll(async () => {
    const library = await loadReferenceLibrary();
    const gpt4o = library.models.find((m) => m.id === "openai/gpt-4o")!;
    const fallbackHex = gpt4o.signatureSwatches[0] ?? "#2B6CB0";

    mockLlmServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        lastRequestedModel = String(body.model ?? "");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "chatcmpl-bind",
            model: lastRequestedModel,
            choices: [{ finish_reason: "stop", message: { content: fallbackHex } }],
            usage: { prompt_tokens: 24, completion_tokens: 4 },
          })
        );
      });
    });

    await new Promise<void>((resolve) => {
      mockLlmServer.listen(0, "127.0.0.1", () => {
        const addr = mockLlmServer.address();
        if (addr && typeof addr === "object") {
          mockLlmUrl = `http://127.0.0.1:${addr.port}/v1`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockLlmServer.close(() => resolve()));
  });

  it("resolves exact IDs, gateway aliases, normalized short names, unknown blind IDs, and manual overrides", async () => {
    const library = await loadReferenceLibrary();
    const models = library.models;

    // 1. Gateway alias: gw-gpt-6-astra -> openai/gpt-6-astra
    const gwBind = autoBindClaimedModel(models, "gw-gpt-6-astra");
    expect(gwBind.claimedModelId).toBe("openai/gpt-6-astra");
    expect(["alias", "normalized"]).toContain(gwBind.source);
    expect(formatBindingLabel(gwBind, "zh-CN")).toContain("自动绑定");

    // 2. Short / normalized & exact: gpt-6.2-astra -> openai/gpt-6.2-astra
    const shortBind = autoBindClaimedModel(models, "gpt-6.2-astra");
    expect(shortBind.claimedModelId).toBe("openai/gpt-6.2-astra");
    expect(["alias", "normalized"]).toContain(shortBind.source);

    const exactBind = autoBindClaimedModel(models, "openai/gpt-6.2-astra");
    expect(exactBind.claimedModelId).toBe("openai/gpt-6.2-astra");
    expect(exactBind.source).toBe("exact");
    expect(formatModelBindingLine(exactBind, "zh-CN")).toBeNull();

    // Unprefixed API model ID: deepseek-chat -> deepseek/deepseek-v3.2
    const dsBind = autoBindClaimedModel(models, "deepseek-chat");
    expect(dsBind.claimedModelId).toBe("deepseek/deepseek-v3.2");
    expect(dsBind.source).toBe("alias");

    // 3. Unknown ID -> none (blind attribution)
    const unknownBind = autoBindClaimedModel(models, "private-checkpoint-x99");
    expect(unknownBind.claimedModelId).toBeNull();
    expect(unknownBind.source).toBe("none");
    expect(formatBindingLabel(unknownBind, "zh-CN")).toContain("盲测归因");
    expect(formatBindingLabel(unknownBind, "en-US")).toContain("blind attribution");

    // 4. Explicit override -> manual (canonicalized when matching library)
    const manualBind = resolveModelBinding({
      models,
      requestModelId: "my-relay-deployment-1",
      claimedOverride: "gpt-4o",
    });
    expect(manualBind.requestModelId).toBe("my-relay-deployment-1");
    expect(manualBind.claimedModelId).toBe("openai/gpt-4o");
    expect(manualBind.source).toBe("manual");
    expect(formatBindingLabel(manualBind, "zh-CN")).toBe("手动指定");
    expect(formatModelBindingLine(manualBind, "zh-CN")).toContain(
      "模型 ID my-relay-deployment-1 → 声称 openai/gpt-4o · 手动指定"
    );

    expect(matchReferenceModel(models, "")).toBeNull();

    // 5. Smart reported_model canonicalization & consistency
    expect(canonicalizeModelSlug("anthropic/claude-fable-5-2-20260401")).toBe("claude-fable-5.2");
    expect(canonicalizeModelSlug("@cf/vendor/gw-gpt-4o-latest")).toBe("gpt-4o");
    expect(
      isReportedModelConsistent("anthropic/claude-fable-5.2", "claude-fable-5-2", {
        libraryModels: models,
      })
    ).toBe(true);
    expect(
      isReportedModelConsistent("anthropic/claude-fable-5.2", "claude-fable-5-2-20260401", {
        libraryModels: models,
      })
    ).toBe(true);
    expect(
      isReportedModelConsistent("anthropic/claude-fable-5.2", "gw-claude-fable-5.2", {
        libraryModels: models,
      })
    ).toBe(true);
    expect(
      isReportedModelConsistent("deepseek/deepseek-v3.2", "deepseek-chat", {
        libraryModels: models,
      })
    ).toBe(true);
    expect(
      isReportedModelConsistent("anthropic/claude-fable-5.2", "claude-fable-5-1", {
        libraryModels: models,
      })
    ).toBe(false);
    expect(
      isReportedModelConsistent("openai/gpt-4o", "gpt-4o-mini", {
        libraryModels: models,
      })
    ).toBe(false);
  });

  it("applies auto-binding and explicit `claimed` override in runCheck, TUI check_wizard, and /api/audit", async () => {
    // 1. runCheck sends literal `model` to upstream while auditing against `claimed` override
    lastRequestedModel = "";
    const manualRes = await runCheck({
      url: mockLlmUrl,
      key: "sk-bind-test-key",
      model: "relay-custom-slot-a",
      claimed: "gpt-4o",
      mode: "quick",
      stage2: "off",
      permutations: 49,
    });
    expect(lastRequestedModel).toBe("relay-custom-slot-a");
    expect(manualRes.report.modelBinding).toEqual({
      requestModelId: "relay-custom-slot-a",
      claimedModelId: "openai/gpt-4o",
      source: "manual",
    });
    expect(manualRes.report.claimedModelResolved?.modelId).toBe("openai/gpt-4o");

    // 2. runCheck auto-binds `gw-gpt-6-astra` -> `openai/gpt-6-astra` when `claimed` is omitted
    const autoRes = await runCheck({
      url: mockLlmUrl,
      key: "sk-bind-test-key",
      model: "gw-gpt-6-astra",
      mode: "quick",
      stage2: "off",
      permutations: 49,
    });
    expect(lastRequestedModel).toBe("gw-gpt-6-astra");
    expect(autoRes.report.modelBinding?.claimedModelId).toBe("openai/gpt-6-astra");
    expect(autoRes.report.claimedModelResolved?.modelId).toBe("openai/gpt-6-astra");

    // 3. TUI check_wizard renders split Model ID + Claimed Model rows with live auto-binding
    const [library, demos] = await Promise.all([loadReferenceLibrary(), loadDemoScenarios()]);
    const tuiState: TuiState = {
      screen: "check_wizard",
      locale: "zh-CN",
      colorMode: "truecolor",
      theme: "dark",
      homeIndex: 0,
      demoIndex: 0,
      demos: demos.scenarios,
      library,
      libSearch: "",
      libEditingSearch: false,
      libIndex: 0,
      checkForm: {
        url: "https://relay.example.com/v1",
        key: "sk-test-12345678",
        model: "gw-gpt-6-astra",
        claimed: "",
        claimedManual: false,
        protocol: "auto",
        mode: "quick",
        focusIndex: 3,
        editing: false,
      },
      compareForm: {
        aUrl: "",
        aKey: "",
        aModel: "",
        aProtocol: "auto",
        bUrl: "",
        bKey: "",
        bModel: "",
        bProtocol: "auto",
        mode: "quick",
        focusIndex: 0,
        editing: false,
      },
      savedEndpoints: [],
      defaultEndpointId: null,
      endpointStorePath: "~/.hueprint/endpoints.json",
      endpointIndex: 0,
      endpointDeleteConfirmId: null,
      endpointEditor: {
        open: false,
        editingId: null,
        name: "",
        url: "",
        key: "",
        protocol: "auto",
        defaultModel: "",
        focusIndex: 0,
        editing: false,
      },
      probingTitle: "",
      probingSamples: [],
      probingProgress: { completed: 0, total: 30, valid: 0, invalid: 0, failed: 0, elapsedMs: 0 },
      activeResult: null,
      activeCompareResult: null,
      resultTab: 0,
      compareTab: 0,
      statusMessage: "",
      errorMessage: "",
      webInfo: null,
    };
    const framePlain = stripAnsi(renderTuiFrame(tuiState, 120, 32).join("\n"));
    expect(framePlain).toContain("模型 ID");
    expect(framePlain).toContain("声称模型");
    expect(framePlain).toContain("openai/gpt-6-astra");
    expect(framePlain).toContain("自动绑定");

    // 4. Server /api/audit honors claimedBinding: "auto" and manual blind empty override
    const appServer = createAppServer({ allowedHost: "127.0.0.1" });
    let appUrl = "";
    await new Promise<void>((resolve) => {
      appServer.listen(0, "127.0.0.1", () => {
        const addr = appServer.address();
        if (addr && typeof addr === "object") appUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
    try {
      const sseAuto = await (
        await fetch(`${appUrl}/api/audit`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl: mockLlmUrl,
            apiKey: "sk-srv-bind",
            model: "gw-gpt-6-astra",
            claimedBinding: "auto",
            preset: "quick",
          }),
        })
      ).text();
      expect(sseAuto).toContain('"claimedModelId":"openai/gpt-6-astra"');

      // Manual blind option (refModelId omitted/empty with claimedBinding: "manual") forces blind attribution even if model is in library
      const sseManualBlind = await (
        await fetch(`${appUrl}/api/audit`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl: mockLlmUrl,
            apiKey: "sk-srv-bind",
            model: "openai/gpt-4o",
            refModelId: "",
            claimedBinding: "manual",
            preset: "quick",
          }),
        })
      ).text();
      expect(sseManualBlind).toContain('"claimedModelId":null');
      expect(sseManualBlind).toContain('"source":"manual"');
      expect(sseManualBlind).toContain('"verdict":"unknown"');
    } finally {
      await new Promise<void>((resolve) => appServer.close(() => resolve()));
    }
  });
});
