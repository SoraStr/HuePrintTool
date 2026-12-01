import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildEndpointUrl,
  collectProbes,
  formatProtocolLabel,
  loadPrompts,
  normalizeProtocol,
  resolveStage2Preset,
} from "../src/core/index.js";

describe("HuePrint Live Collector", () => {
  let server: http.Server;
  let baseUrl = "";
  let failOnceCounter = 0;
  let lastAnthropicHeaders: http.IncomingHttpHeaders = {};
  let lastAnthropicBody: Record<string, unknown> = {};
  let lastResponsesHeaders: http.IncomingHttpHeaders = {};
  let lastResponsesBody: Record<string, unknown> = {};

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyStr = Buffer.concat(chunks).toString("utf8");
        const body = bodyStr ? JSON.parse(bodyStr) : {};

        if (req.url === "/v1/chat/completions") {
          if (body.model === "retry-model" && failOnceCounter < 1) {
            failOnceCounter++;
            res.writeHead(429, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "rate_limited" }));
            return;
          }
          if (body.model === "mandatory-reasoning-model") {
            if (body.reasoning !== undefined) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  error: { message: "Reasoning is mandatory for this endpoint and cannot be disabled." },
                })
              );
              return;
            }
            expect(body.max_tokens).toBeGreaterThanOrEqual(1024);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "chatcmpl-reason-ok",
                model: body.model,
                choices: [
                  {
                    finish_reason: "stop",
                    message: {
                      role: "assistant",
                      content: "#2288CC",
                      reasoning_content: "Selecting blue",
                    },
                  },
                ],
                usage: { prompt_tokens: 40, completion_tokens: 24, completion_tokens_details: { reasoning_tokens: 18 } },
              })
            );
            return;
          }
          if (body.model === "max-completion-tokens-model") {
            if ("max_tokens" in body) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." },
                })
              );
              return;
            }
            expect(body.max_completion_tokens).toBeGreaterThanOrEqual(64);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "chatcmpl-mct-ok",
                model: body.model,
                choices: [{ finish_reason: "stop", message: { role: "assistant", content: "#5577EE" } }],
                usage: { prompt_tokens: 40, completion_tokens: 8 },
              })
            );
            return;
          }
          if (body.model === "truncated-thinking-model") {
            if ((body.max_tokens ?? 0) < 1024) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  id: "chatcmpl-trunc",
                  model: body.model,
                  choices: [
                    {
                      finish_reason: "length",
                      message: {
                        role: "assistant",
                        content: "",
                        reasoning_content: "Still thinking about which color fits best in detail...",
                      },
                    },
                  ],
                  usage: { prompt_tokens: 40, completion_tokens: 32, completion_tokens_details: { reasoning_tokens: 32 } },
                })
              );
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "chatcmpl-trunc-ok",
                model: body.model,
                choices: [
                  {
                    finish_reason: "stop",
                    message: {
                      role: "assistant",
                      content: "#44AA88",
                      reasoning_content: "Done thinking.",
                    },
                  },
                ],
                usage: { prompt_tokens: 40, completion_tokens: 60, completion_tokens_details: { reasoning_tokens: 48 } },
              })
            );
            return;
          }
          const isRgb = JSON.stringify(body.messages).includes("R,G,B");
          const content = isRgb
            ? "<think>Checking warm tone</think> 255, 128, 64"
            : "<think>Picking color</think> #3366CC";
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "chatcmpl-mock",
              model: body.model,
              choices: [
                {
                  finish_reason: "stop",
                  message: { role: "assistant", content },
                },
              ],
              usage: { prompt_tokens: 40, completion_tokens: 12 },
            })
          );
          return;
        }

        if (req.url === "/v1/responses") {
          lastResponsesHeaders = req.headers;
          lastResponsesBody = body;

          if (body.model === "responses-adaptive-model") {
            if (body.temperature !== undefined) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  error: { message: "Unsupported parameter: 'temperature' is not supported with this model." },
                })
              );
              return;
            }
            if ((body.max_output_tokens ?? 0) < 1024) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  id: "resp-incomplete",
                  model: body.model,
                  status: "incomplete",
                  incomplete_details: { reason: "max_output_tokens" },
                  output: [
                    {
                      type: "reasoning",
                      summary: [{ type: "summary_text", text: "Reasoning about hue without finishing." }],
                    },
                  ],
                  usage: {
                    input_tokens: 42,
                    output_tokens: 32,
                    output_tokens_details: { reasoning_tokens: 32 },
                  },
                })
              );
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "resp-adaptive-ok",
                model: body.model,
                status: "completed",
                output: [
                  {
                    type: "reasoning",
                    summary: [{ type: "summary_text", text: "Selected crimson shade." }],
                  },
                  {
                    type: "message",
                    content: [{ type: "output_text", text: "#CC3344" }],
                  },
                ],
                usage: {
                  input_tokens: 42,
                  output_tokens: 58,
                  input_tokens_details: { cached_tokens: 8 },
                  output_tokens_details: { reasoning_tokens: 44 },
                },
              })
            );
            return;
          }

          const instrText = JSON.stringify(body.instructions ?? "");
          const isRgb = instrText.includes("R,G,B");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "resp-mock",
              model: body.model,
              status: "completed",
              output: [
                {
                  type: "reasoning",
                  summary: [{ type: "summary_text", text: "Comparing warm palettes" }],
                },
                {
                  type: "message",
                  content: [{ type: "output_text", text: isRgb ? "40, 80, 120" : "#225588" }],
                },
              ],
              usage: {
                input_tokens: 48,
                output_tokens: 20,
                input_tokens_details: { cached_tokens: 12 },
                output_tokens_details: { reasoning_tokens: 10 },
              },
            })
          );
          return;
        }

        if (req.url === "/v1/messages") {
          lastAnthropicHeaders = req.headers;
          lastAnthropicBody = body;
          const sysText = JSON.stringify(body.system ?? "");
          const isRgb = sysText.includes("R,G,B");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "msg-mock",
              model: body.model,
              stop_reason: "end_turn",
              content: [
                { type: "thinking", thinking: "Internal trace" },
                { type: "text", text: isRgb ? "10, 20, 30" : "#112233" },
              ],
              usage: { input_tokens: 45, output_tokens: 15 },
            })
          );
          return;
        }

        res.writeHead(404);
        res.end("Not found");
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("auto-detects protocols and respects preset call counts", async () => {
    expect(normalizeProtocol("auto", "https://api.anthropic.com/v1", "claude-sonnet-5")).toBe(
      "anthropic-messages"
    );
    expect(normalizeProtocol("auto", "https://api.openai.com/v1", "gpt-4o")).toBe("openai-chat");
    expect(normalizeProtocol("auto", "https://api.openai.com/v1/responses", "gpt-5")).toBe(
      "openai-responses"
    );
    expect(normalizeProtocol("responses", "https://api.openai.com/v1", "gpt-5")).toBe(
      "openai-responses"
    );
    expect(normalizeProtocol("claude-code", "https://api.anthropic.com/v1", "claude-sonnet-5")).toBe(
      "anthropic-messages"
    );
    expect(normalizeProtocol("auto", "https://api.cloudflare.com/client/v4", "@cf/meta/llama-3.1-8b-instruct")).toBe(
      "cloudflare"
    );

    expect(formatProtocolLabel("auto", "zh-CN")).toBe("自动识别 (Auto)");
    expect(formatProtocolLabel("auto", "en-US")).toBe("Auto Detect");
    expect(formatProtocolLabel("openai-chat", "zh-CN")).toBe("OpenAI Chat Completions");
    expect(formatProtocolLabel("openai-responses", "en-US")).toBe("OpenAI Responses");
    expect(formatProtocolLabel("anthropic-messages", "zh-CN")).toBe("Anthropic Messages");
    expect(formatProtocolLabel("cloudflare", "en-US")).toBe("Cloudflare Workers AI");

    const battery = await loadPrompts();
    const resQuick = await collectProbes({
      target: { protocol: "openai-chat", baseUrl, apiKey: "sk-test", model: "gpt-4o" },
      preset: "quick",
      concurrency: 10,
      promptsBattery: battery,
    });
    expect(resQuick.protocolUsed).toBe("openai-chat");
    expect(resQuick.totalCalls).toBe(30);
    expect(resQuick.validCount).toBe(30);
    expect(resQuick.samples.every((s) => s.parsed.has_reasoning_trace)).toBe(true);
    expect(resQuick.samples.some((s) => s.parsed.canonical_hex === "#3366CC")).toBe(true);
    expect(resQuick.samples.some((s) => s.parsed.canonical_hex === "#FF8040")).toBe(true);
    expect(resQuick.usageSummary.inputTokens).toBe(30 * 40);
    expect(resQuick.usageSummary.outputTokens).toBeGreaterThan(0);
  });

  it("supports stealth (32 calls), Anthropic Messages consolidation, OpenAI Responses, retries, streaming, and abort", async () => {
    failOnceCounter = 0;
    const streamed: number[] = [];

    // Anthropic Messages + streaming on stealth (32 calls)
    const anthRes = await collectProbes({
      target: { protocol: "anthropic-messages", baseUrl, apiKey: "ant-test", model: "claude-sonnet-5" },
      preset: "stealth",
      concurrency: 8,
      onSample: (_s, prog) => streamed.push(prog.completed),
    });
    expect(anthRes.protocolUsed).toBe("anthropic-messages");
    expect(anthRes.totalCalls).toBe(32);
    expect(anthRes.validCount).toBe(32);
    expect(streamed.length).toBe(32);
    expect(anthRes.samples[0].parsed.first_think_word).toBe("internal");

    // Legacy "claude-code" folds cleanly into Anthropic Messages without beta/CLI headers or array system prompt
    const legacyCcRes = await collectProbes({
      target: { protocol: "claude-code" as unknown as "anthropic-messages", baseUrl, apiKey: "ant-legacy-test", model: "claude-sonnet-5" },
      preset: "stage2",
      tasks: ["hex_favorite", "rgb_favorite"],
      languages: ["en"],
      repsT1: 1,
    });
    expect(legacyCcRes.protocolUsed).toBe("anthropic-messages");
    expect(legacyCcRes.totalCalls).toBe(2);
    expect(legacyCcRes.validCount).toBe(2);
    expect(lastAnthropicHeaders["anthropic-beta"]).toBeUndefined();
    expect(lastAnthropicHeaders["user-agent"]).not.toContain("claude-cli");
    expect(lastAnthropicHeaders["x-api-key"]).toBe("ant-legacy-test");
    expect(typeof lastAnthropicBody.system).toBe("string");

    // OpenAI Responses API (/v1/responses): instructions, input, max_output_tokens, output[] reasoning + message
    const respRes = await collectProbes({
      target: { protocol: "openai-responses", baseUrl, apiKey: "resp-test", model: "gpt-5" },
      tasks: ["hex_favorite", "rgb_favorite"],
      languages: ["en"],
      repsT1: 1,
    });
    expect(respRes.protocolUsed).toBe("openai-responses");
    expect(respRes.totalCalls).toBe(2);
    expect(respRes.validCount).toBe(2);
    expect(lastResponsesHeaders.authorization).toBe("Bearer resp-test");
    expect(typeof lastResponsesBody.instructions).toBe("string");
    expect(typeof lastResponsesBody.input).toBe("string");
    expect(typeof lastResponsesBody.max_output_tokens).toBe("number");
    expect(lastResponsesBody.reasoning).toBeUndefined();
    expect(respRes.samples.some((s) => s.parsed.canonical_hex === "#225588")).toBe(true);
    expect(respRes.samples.some((s) => s.parsed.canonical_hex === "#285078")).toBe(true);
    expect(respRes.samples[0].usage?.reasoning_tokens).toBe(10);
    expect(respRes.samples[0].usage?.cached_tokens).toBe(12);
    expect(respRes.samples[0].parsed.first_think_word).toBe("comparing");

    // Retry on 429
    const retryRes = await collectProbes({
      target: { protocol: "cc", baseUrl, apiKey: "sk-test", model: "retry-model" },
      tasks: ["hex_favorite"],
      languages: ["en"],
      repsT1: 1,
      maxRetries: 3,
    });
    expect(retryRes.validCount).toBe(1);
    expect(failOnceCounter).toBe(1);

    // AbortSignal
    const controller = new AbortController();
    const abortRes = await collectProbes({
      target: { protocol: "openai-chat", baseUrl, apiKey: "sk-test", model: "gpt-4o" },
      preset: "standard", // 60 calls
      concurrency: 2,
      signal: controller.signal,
      onSample: (_s, p) => {
        if (p.completed >= 4) controller.abort();
      },
    });
    expect(abortRes.aborted).toBe(true);
    expect(abortRes.validCount).toBeLessThan(60);
  });

  it("recovers automatically from mandatory reasoning 400, truncated empty thinking, and OpenAI Responses temperature/incomplete", async () => {
    // 1) HTTP 400 "Reasoning is mandatory" recovers by omitting reasoning and bumping max_tokens >= 1024
    const mandatoryRes = await collectProbes({
      target: {
        protocol: "openai-chat",
        baseUrl,
        apiKey: "sk-test",
        model: "mandatory-reasoning-model",
        extraBody: { reasoning: { enabled: false } },
      },
      tasks: ["hex_favorite"],
      languages: ["en"],
      repsT1: 2,
      concurrency: 1,
    });
    expect(mandatoryRes.validCount).toBe(2);
    expect(mandatoryRes.failedCount).toBe(0);
    expect(mandatoryRes.samples[0].parsed.canonical_hex).toBe("#2288CC");

    // 2) max_tokens: 32 truncated empty thinking recovers to valid #44AA88 at max_tokens: 1024
    const truncRes = await collectProbes({
      target: {
        protocol: "openai-chat",
        baseUrl,
        apiKey: "sk-test",
        model: "truncated-thinking-model",
      },
      tasks: ["hex_favorite"],
      languages: ["en"],
      repsT1: 2,
      concurrency: 1,
    });
    expect(truncRes.validCount).toBe(2);
    expect(truncRes.failedCount).toBe(0);
    expect(truncRes.samples.every((s) => s.parsed.canonical_hex === "#44AA88")).toBe(true);

    // 3) OpenAI Responses 2-step adaptive recovery: drop unsupported temperature (400), then bump max_output_tokens >= 1024 on incomplete
    const respAdaptRes = await collectProbes({
      target: {
        protocol: "openai-responses",
        baseUrl,
        apiKey: "sk-test",
        model: "responses-adaptive-model",
      },
      tasks: ["hex_favorite"],
      languages: ["en"],
      repsT1: 2,
      concurrency: 1,
    });
    expect(respAdaptRes.validCount).toBe(2);
    expect(respAdaptRes.failedCount).toBe(0);
    expect(respAdaptRes.samples.every((s) => s.parsed.canonical_hex === "#CC3344")).toBe(true);
    expect(respAdaptRes.samples[0].temperature_sent).toBeNull();
  });

  it("handles third-party proxy URLs, auto protocol for relay claude-*, max_completion_tokens fallback, and Stage-2 suite matching", async () => {
    // Third-party relay serving claude-* under auto must stay openai-chat (not anthropic-messages)
    expect(normalizeProtocol("auto", "https://relay.example.com/v1", "claude-sonnet-4-5")).toBe(
      "openai-chat"
    );
    expect(normalizeProtocol("auto", "https://api.anthropic.com/v1", "claude-sonnet-4-5")).toBe(
      "anthropic-messages"
    );

    // Non-/v1 provider paths & query strings preserved cleanly
    expect(buildEndpointUrl("https://ark.cn-beijing.volces.com/api/v3", "openai-chat")).toBe(
      "https://ark.cn-beijing.volces.com/api/v3/chat/completions"
    );
    expect(buildEndpointUrl("https://open.bigmodel.cn/api/paas/v4", "openai-chat")).toBe(
      "https://open.bigmodel.cn/api/paas/v4/chat/completions"
    );
    expect(
      buildEndpointUrl("https://generativelanguage.googleapis.com/v1beta/openai", "openai-chat")
    ).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(
      buildEndpointUrl(
        "https://my-res.openai.azure.com/openai/deployments/gpt-4o?api-version=2024-06-01",
        "openai-chat"
      )
    ).toBe(
      "https://my-res.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-06-01"
    );

    // Adaptive fallback max_tokens -> max_completion_tokens on HTTP 400
    const mctRes = await collectProbes({
      target: {
        protocol: "openai-chat",
        baseUrl,
        apiKey: "sk-test",
        model: "max-completion-tokens-model",
      },
      tasks: ["hex_favorite"],
      languages: ["en"],
      repsT1: 2,
      concurrency: 1,
    });
    expect(mctRes.validCount).toBe(2);
    expect(mctRes.failedCount).toBe(0);
    expect(mctRes.samples.every((s) => s.parsed.canonical_hex === "#5577EE")).toBe(true);

    // Concurrent workers (concurrency=6) recover all probes cleanly when first wave hits 400 max_completion_tokens
    const mctConcurrent = await collectProbes({
      target: {
        protocol: "openai-chat",
        baseUrl,
        apiKey: "sk-test",
        model: "max-completion-tokens-model",
      },
      tasks: ["hex_favorite", "hex_random", "hex_calm"],
      languages: ["en"],
      repsT1: 4,
      concurrency: 6,
    });
    expect(mctConcurrent.validCount).toBe(12);
    expect(mctConcurrent.failedCount).toBe(0);

    // URL credential redaction & remote terminal escape sanitization
    const { redactUrlCredentials, sanitizeRemoteText } = await import("../src/core/collector.js");
    expect(
      redactUrlCredentials("https://user:pass@proxy.example.com/v1?key=sk-secret-123&foo=bar")
    ).toBe("https://proxy.example.com/v1?key=REDACTED&foo=bar");
    expect(sanitizeRemoteText("gpt-4o\x1b]52;c;ZXY=\x07\r\nhijack", true)).toBe("gpt-4o hijack");

    // Stage-2 suite matching never mixes stealth and standard suites
    expect(
      resolveStage2Preset("stealth", [
        {
          trial_key: "t|imp_brand_primary|en|T1.0|r1",
          task_id: "imp_brand_primary",
          format: "hex",
          lang: "en",
          rep: 1,
          raw_text: "#112233",
          parsed: {
            parser_version: "3.0",
            visible_text: "#112233",
            has_reasoning_trace: false,
            reasoning_char_len: 0,
            first_think_word: null,
            status: "valid",
            rgb: [17, 34, 51],
            voxel_bin_8: "0_1_1",
            canonical_hex: "#112233",
            syntax: null,
          },
        },
      ])
    ).toBe("stealth_stage2");
    expect(resolveStage2Preset("deep")).toBe("deep_stage2");
    expect(resolveStage2Preset("standard")).toBe("standard_stage2");
    expect(resolveStage2Preset("quick")).toBe("stage2");
  });
});
