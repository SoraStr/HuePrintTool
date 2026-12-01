import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { main as cliMain } from "../src/cli/index.js";
import { sanitizeCompareResultForExport } from "../src/cli/tui.js";
import { extractStampColorsFromModel } from "../src/cli/visuals.js";
import {
  assertSafeEndpointUrl,
  buildEndpointUrl,
  collectProbes,
  computeCellDistance,
  distanceToMatchScore,
  getPresetScheduleSpec,
  loadReferenceLibrary,
  mergeCustomBaselines,
  parseColorResponse,
  redactSecrets,
  redactUrlCredentials,
  samplesToReferenceModel,
  summarizeCellSamples,
  type ProbePreset,
  type ProbeSample,
} from "../src/core/index.js";
import { createAppServer, saveCustomBaseline } from "../src/server/index.js";

describe("Security, Desensitization & Robustness Regressions", () => {
  let originAServer: http.Server;
  let originBServer: http.Server;
  let originAUrl = "";
  let originBUrl = "";
  let originBHitCount = 0;
  let leakedAuthOnOriginB = "";

  beforeAll(async () => {
    originBServer = http.createServer((req, res) => {
      originBHitCount++;
      leakedAuthOnOriginB = String(
        req.headers.authorization ?? req.headers["x-api-key"] ?? ""
      );
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "#FF0000" } }],
        })
      );
    });

    originAServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};

        if (parsedUrl.pathname === "/v1/chat/completions") {
          if (body.model === "cross-origin-redirect") {
            res.writeHead(307, { Location: `${originBUrl}/v1/chat/completions` });
            res.end();
            return;
          }
          if (body.model === "same-origin-redirect") {
            res.writeHead(307, { Location: "/real/chat/completions" });
            res.end();
            return;
          }
          if (body.model === "echo-secret-error") {
            const auth = String(req.headers.authorization ?? "");
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: {
                  message: `Invalid API key provided: ${auth} on /accounts/0123456789abcdef0123456789abcdef`,
                },
              })
            );
            return;
          }
          if (body.model === "oversized-body") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end("x".repeat(2.5 * 1024 * 1024));
            return;
          }
          if (body.model === "query-key-check") {
            if (parsedUrl.searchParams.get("api_key") !== "query-secret-token-7788") {
              res.writeHead(403, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "missing query api_key" }));
              return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "ok-q",
                model: "gpt-4o",
                choices: [{ finish_reason: "stop", message: { content: "#2B6CB0" } }],
                usage: { prompt_tokens: 20, completion_tokens: 4 },
              })
            );
            return;
          }
        }

        if (parsedUrl.pathname === "/real/chat/completions") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "ok-redir",
              model: body.model,
              choices: [{ finish_reason: "stop", message: { content: "#33AA66" } }],
              usage: { prompt_tokens: 20, completion_tokens: 4 },
            })
          );
          return;
        }

        res.writeHead(404);
        res.end("Not found");
      });
    });

    await Promise.all([
      new Promise<void>((resolve) => {
        originBServer.listen(0, "127.0.0.1", () => {
          const addr = originBServer.address();
          if (addr && typeof addr === "object") originBUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      }),
      new Promise<void>((resolve) => {
        originAServer.listen(0, "127.0.0.1", () => {
          const addr = originAServer.address();
          if (addr && typeof addr === "object") originAUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      }),
    ]);
  });

  afterAll(async () => {
    await Promise.all([
      new Promise<void>((resolve) => originAServer.close(() => resolve())),
      new Promise<void>((resolve) => originBServer.close(() => resolve())),
    ]);
  });

  it("parses pathological repeated <think> tags in linear time without ReDoS", () => {
    const adversarial = "<think>".repeat(6000) + " internal trace #4488CC";
    const t0 = performance.now();
    const res = parseColorResponse(adversarial, "hex");
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(150);
    // Unclosed <think> moves trailing content into reasoning trace cleanly, matching collect.py
    expect(res.has_reasoning_trace).toBe(true);
    expect(res.status).toBe("empty");

    const multiMatched =
      "<think>first thought</think>#123456<thinking>second</thinking>";
    const resMatched = parseColorResponse(multiMatched, "hex");
    expect(resMatched.status).toBe("valid");
    expect(resMatched.canonical_hex).toBe("#123456");
    expect(resMatched.first_think_word).toBe("first");
  });

  it("defends metrics and baseline builders against NaN/malformed parsed payloads and invalid presets", () => {
    const poisonedSample = {
      trial_key: "p|hex_random|en|T1.0|r1",
      task_id: "hex_random",
      format: "hex",
      lang: "en",
      temperature: 1.0,
      rep: 1,
      raw_text: "#336699",
      parsed: {
        parser_version: "3.0",
        visible_text: "#336699",
        has_reasoning_trace: false,
        reasoning_char_len: 0,
        first_think_word: null,
        status: "valid",
        rgb: [Number.NaN, Number.POSITIVE_INFINITY, -999],
        voxel_bin_8: "bad",
        canonical_hex: "javascript:alert(1)",
        syntax: null,
      },
    } as unknown as ProbeSample;

    const cleanSample: ProbeSample = {
      trial_key: "c|hex_random|en|T1.0|r2",
      task_id: "hex_random",
      format: "hex",
      lang: "en",
      temperature: 1.0,
      rep: 2,
      raw_text: "#4477AA",
      parsed: parseColorResponse("#4477AA", "hex"),
    };

    const summary = summarizeCellSamples([poisonedSample, cleanSample]);
    expect(summary.n_valid).toBe(2);
    expect(summary.rgb_arr.every((pt) => pt.every((v) => Number.isFinite(v)))).toBe(true);
    const dist = computeCellDistance(summary, summary);
    expect(Number.isFinite(dist.w2_raw)).toBe(true);
    expect(Number.isFinite(dist.energy_reg)).toBe(true);

    expect(distanceToMatchScore(0.05, 0)).toBeGreaterThanOrEqual(68);
    expect(distanceToMatchScore(0.05, Number.NaN)).toBeGreaterThanOrEqual(68);
    expect(() => getPresetScheduleSpec("nonexistent_preset" as ProbePreset)).toThrow(
      /Invalid probe preset/
    );
  });

  it("supports Stealth-only custom baseline metadata and preserves standard/stealth suites on merge", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hueprint-stealth-merge-"));
    const storeFile = path.join(tmpDir, "baselines.json");
    try {
      const stealthSamples: ProbeSample[] = [
        {
          trial_key: "s|imp_brand_primary|en|T1.0|r1",
          task_id: "imp_brand_primary",
          condition: "implicit_ui",
          format: "hex",
          lang: "en",
          temperature: 1.0,
          rep: 1,
          raw_text: "#1E40AF",
          parsed: parseColorResponse("#1E40AF", "hex"),
        },
        {
          trial_key: "s|imp_ocean_surface|en|T1.0|r1",
          task_id: "imp_ocean_surface",
          condition: "implicit_ui",
          format: "hex",
          lang: "en",
          temperature: 1.0,
          rep: 1,
          raw_text: "#0F766E",
          parsed: parseColorResponse("#0F766E", "hex"),
        },
      ];

      const stealthOnlyModel = samplesToReferenceModel(stealthSamples, {
        id: "custom/dual-suite-model",
      });
      expect(stealthOnlyModel.cellCount).toBe(2);
      expect(stealthOnlyModel.signatureSwatches.length).toBe(2);
      expect(extractStampColorsFromModel(stealthOnlyModel).length).toBeGreaterThanOrEqual(2);

      await saveCustomBaseline(stealthOnlyModel, storeFile);

      const standardSamples: ProbeSample[] = [
        {
          trial_key: "s|hex_random|en|T1.0|r1",
          task_id: "hex_random",
          condition: "random",
          format: "hex",
          lang: "en",
          temperature: 1.0,
          rep: 1,
          raw_text: "#DC2626",
          parsed: parseColorResponse("#DC2626", "hex"),
        },
        {
          trial_key: "s|hex_calm|en|T1.0|r1",
          task_id: "hex_calm",
          condition: "semantic",
          format: "hex",
          lang: "en",
          temperature: 1.0,
          rep: 1,
          raw_text: "#2563EB",
          parsed: parseColorResponse("#2563EB", "hex"),
        },
      ];
      const stdModel = samplesToReferenceModel(standardSamples, {
        id: "custom/dual-suite-model",
      });
      const mergedSaved = await saveCustomBaseline(stdModel, storeFile);
      expect(Object.keys(mergedSaved.cells).length).toBe(2);
      expect(Object.keys(mergedSaved.implicitCells ?? {}).length).toBe(2);

      const baseLib = await loadReferenceLibrary();
      const mergedLib = mergeCustomBaselines(baseLib, [mergedSaved]);
      const found = mergedLib.models.find((m) => m.id === "custom/dual-suite-model");
      expect(found).toBeDefined();
      expect(Object.keys(found!.cells).length).toBe(2);
      expect(Object.keys(found!.implicitCells ?? {}).length).toBe(2);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks SSRF metadata hosts and dangerous schemes while allowing relay redirects and redacting secrets", async () => {
    expect(() => assertSafeEndpointUrl("file:///etc/passwd")).toThrow(/Unsupported endpoint URL scheme/);
    expect(() => assertSafeEndpointUrl("data:application/json,{}")).toThrow(
      /Unsupported endpoint URL scheme/
    );
    expect(() => assertSafeEndpointUrl("http://169.254.169.254/latest/meta-data/")).toThrow(
      /Blocked/
    );
    expect(() => assertSafeEndpointUrl("http://[::ffff:169.254.169.254]/")).toThrow(/Blocked/);
    expect(() => assertSafeEndpointUrl("http://100.100.100.200/latest/meta-data/")).toThrow(
      /Blocked/
    );
    expect(() => assertSafeEndpointUrl("http://metadata.google.internal/computeMetadata/v1/")).toThrow(
      /Blocked/
    );
    expect(() =>
      assertSafeEndpointUrl("http://0.0.0.0:11434/v1", { allowLoopback: false })
    ).toThrow(/Loopback endpoint URLs are not permitted/);
    expect(() =>
      assertSafeEndpointUrl("http://127.0.0.1:11434/v1", { allowLoopback: false })
    ).toThrow(/Loopback endpoint URLs are not permitted/);

    expect(() =>
      buildEndpointUrl("", "cloudflare", "../../zones", "0123456789abcdef0123456789abcdef")
    ).toThrow(/Invalid segment/);
    expect(() =>
      buildEndpointUrl("", "cloudflare", "@cf/meta/llama-3.1-8b-instruct", "../bad")
    ).toThrow(/Invalid Cloudflare accountId/);

    expect(
      redactUrlCredentials(
        "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1?x-api-key=secret123"
      )
    ).toBe("https://api.cloudflare.com/client/v4/accounts/REDACTED/ai/v1?x-api-key=REDACTED");

    // Relay station redirects (both cross-origin and same-origin) are followed seamlessly
    originBHitCount = 0;
    leakedAuthOnOriginB = "";
    const crossRedir = await collectProbes({
      target: {
        protocol: "openai-chat",
        baseUrl: originAUrl,
        apiKey: "sk-relay-redirect-key-9999",
        model: "cross-origin-redirect",
      },
      tasks: ["hex_random"],
      languages: ["en"],
      repsT1: 1,
      maxRetries: 1,
    });
    expect(crossRedir.validCount).toBe(1);
    expect(originBHitCount).toBe(1);
    expect(crossRedir.samples[0].parsed.canonical_hex).toBe("#FF0000");

    // Same-origin redirect works cleanly
    const sameRedir = await collectProbes({
      target: {
        protocol: "openai-chat",
        baseUrl: originAUrl,
        apiKey: "sk-same-origin-ok-1234",
        model: "same-origin-redirect",
      },
      tasks: ["hex_random"],
      languages: ["en"],
      repsT1: 1,
    });
    expect(sameRedir.validCount).toBe(1);
    expect(sameRedir.samples[0].parsed.canonical_hex).toBe("#33AA66");

    // Upstream HTTP 401 echoing secret Bearer key + Cloudflare 32-hex account ID is scrubbed
    const secretErrors: string[] = [];
    const secretVal = "sk-live-echoed-upstream-secret-55667788";
    await collectProbes({
      target: {
        protocol: "openai-chat",
        baseUrl: originAUrl,
        apiKey: secretVal,
        model: "echo-secret-error",
      },
      tasks: ["hex_random"],
      languages: ["en"],
      repsT1: 1,
      maxRetries: 1,
      onError: (err) => secretErrors.push(err.message),
    });
    expect(secretErrors.length).toBe(1);
    expect(secretErrors[0]).not.toContain(secretVal);
    expect(secretErrors[0]).not.toContain("0123456789abcdef0123456789abcdef");
    expect(secretErrors[0]).toContain("[REDACTED]");
    expect(secretErrors[0]).toContain("/accounts/REDACTED");

    // Oversized upstream body (> 2 MiB) is rejected cleanly
    const bigErrors: string[] = [];
    const bigRes = await collectProbes({
      target: {
        protocol: "openai-chat",
        baseUrl: originAUrl,
        apiKey: "sk-size-cap-test",
        model: "oversized-body",
      },
      tasks: ["hex_random"],
      languages: ["en"],
      repsT1: 1,
      maxRetries: 1,
      onError: (err) => bigErrors.push(err.message),
    });
    expect(bigRes.failedCount).toBe(1);
    expect(bigErrors[0]).toMatch(/exceeded maximum size/);

    // Compare export sanitization scrubs accidental credentials in labels
    const sanitizedCmp = sanitizeCompareResultForExport({
      report: {} as never,
      samplesA: [],
      samplesB: [],
      labelA: "https://user:pass@proxy.example.com/v1?key=sk-secret-abc123456789",
      labelB: "Bearer sk-secret-xyz987654321",
    });
    expect(String(sanitizedCmp.labelA)).not.toContain("pass");
    expect(String(sanitizedCmp.labelA)).not.toContain("sk-secret-abc123456789");
    expect(String(sanitizedCmp.labelB)).not.toContain("sk-secret-xyz987654321");
    expect(redactSecrets("x-api-key=ant-secret-key-99887766")).toContain("[REDACTED]");
  });

  it("enforces server DNS rebinding guard on 0.0.0.0, symlink containment, CSP headers, invalid preset 400s, and endpoint path/URL desensitization", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "hueprint-sec-srv-"));
    const webDir = path.join(tmpRoot, "web");
    const outsideSecretFile = path.join(tmpRoot, "outside-secret.txt");
    const epStorePath = path.join(tmpRoot, "endpoints.json");
    const baseStorePath = path.join(tmpRoot, "baselines.json");

    await fs.mkdir(webDir, { recursive: true });
    await fs.writeFile(
      path.join(webDir, "index.html"),
      "<!doctype html><html><head><script src=\"/theme-init.js\"></script></head><body>ok</body></html>",
      "utf8"
    );
    await fs.writeFile(outsideSecretFile, "TOP_SECRET_HOST_FILE", "utf8");
    await fs.symlink(outsideSecretFile, path.join(webDir, "leak.txt"));

    const loopbackServer = createAppServer({
      webDistDir: webDir,
      endpointStorePath: epStorePath,
      baselineStorePath: baseStorePath,
      allowedHost: "127.0.0.1",
    });
    const wildcardServer = createAppServer({
      webDistDir: webDir,
      endpointStorePath: epStorePath,
      baselineStorePath: baseStorePath,
      allowedHost: "0.0.0.0",
    });

    let loopbackUrl = "";
    let wildcardPort = 0;

    await Promise.all([
      new Promise<void>((resolve) => {
        loopbackServer.listen(0, "127.0.0.1", () => {
          const addr = loopbackServer.address();
          if (addr && typeof addr === "object") loopbackUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      }),
      new Promise<void>((resolve) => {
        wildcardServer.listen(0, "127.0.0.1", () => {
          const addr = wildcardServer.address();
          if (addr && typeof addr === "object") wildcardPort = addr.port;
          resolve();
        });
      }),
    ]);

    try {
      // 1. HTML serves strict CSP + X-Frame-Options: DENY
      const htmlRes = await fetch(`${loopbackUrl}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(htmlRes.headers.get("x-frame-options")).toBe("DENY");
      expect(htmlRes.headers.get("referrer-policy")).toBe("no-referrer");

      // 2. Symlink pointing outside webDistDir is blocked (404, never leaks content)
      const symRes = await fetch(`${loopbackUrl}/leak.txt`);
      expect(symRes.status).toBe(404);
      const symBody = await symRes.text();
      expect(symBody).not.toContain("TOP_SECRET_HOST_FILE");

      // 3. Invalid preset returns HTTP 400 JSON before SSE starts
      const badPresetRes = await fetch(`${loopbackUrl}/api/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: originAUrl,
          model: "gpt-4o",
          preset: "invalid_preset_xyz",
        }),
      });
      expect(badPresetRes.status).toBe(400);
      expect(badPresetRes.headers.get("content-type")).toContain("application/json");

      // 4. GET /api/endpoints omits raw filesystem `path` and redacts URL query secrets,
      //    while POST /api/audit with that redacted URL + endpointId still authenticates!
      const saveQueryEp = await fetch(`${loopbackUrl}/api/endpoints`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Query Key Relay",
          url: `${originAUrl}/v1?api_key=query-secret-token-7788`,
          key: "sk-header-secret-11223344",
          protocol: "openai-chat",
          defaultModel: "query-key-check",
        }),
      });
      expect(saveQueryEp.status).toBe(201);
      const epListRes = await fetch(`${loopbackUrl}/api/endpoints`);
      const epListJson = (await epListRes.json()) as Record<string, unknown> & {
        endpoints: Array<{ id: string; url: string }>;
      };
      expect("path" in epListJson).toBe(false);
      expect(epListJson.endpoints[0].url).toContain("api_key=REDACTED");
      expect(epListJson.endpoints[0].url).not.toContain("query-secret-token-7788");

      const auditWithRedactedUrl = await fetch(`${loopbackUrl}/api/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpointId: epListJson.endpoints[0].id,
          baseUrl: epListJson.endpoints[0].url,
          model: "query-key-check",
          preset: "quick",
        }),
      });
      expect(auditWithRedactedUrl.status).toBe(200);
      const sseText = await auditWithRedactedUrl.text();
      expect(sseText).toContain("event: result");

      // 5. Wildcard 0.0.0.0 server blocks external DNS rebinding Host headers & LAN-to-loopback SSRF
      const sendRawWithHost = (hostHeader: string, reqPath = "/api/health"): Promise<number> =>
        new Promise((resolve, reject) => {
          const req = http.request(
            {
              host: "127.0.0.1",
              port: wildcardPort,
              path: reqPath,
              method: "GET",
              headers: { Host: hostHeader },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
            }
          );
          req.on("error", reject);
          req.end();
        });

      expect(await sendRawWithHost(`evil-rebind.attacker.example:${wildcardPort}`)).toBe(403);
      expect(await sendRawWithHost(`192.168.1.50:${wildcardPort}`)).toBe(200);
      expect(await sendRawWithHost(`workstation.local:${wildcardPort}`)).toBe(200);

      // When bound to 0.0.0.0, POST /api/audit rejects loopback SSRF targets (400)
      const lanLoopbackSsrf = await fetch(`http://127.0.0.1:${wildcardPort}/api/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: originAUrl,
          model: "gpt-4o",
          preset: "quick",
        }),
      });
      expect(lanLoopbackSsrf.status).toBe(400);

      // 6. CLI invalid --stage2 and --port validation
      let cliOut = "";
      const origWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        cliOut += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      }) as typeof process.stdout.write;
      try {
        const badStage2Code = await cliMain([
          "check",
          "--model",
          "gpt-4o",
          "--stage2",
          "invalid",
          "--json",
        ]);
        expect(badStage2Code).toBe(1);
        expect(cliOut).toContain("stage2");
      } finally {
        process.stdout.write = origWrite;
      }
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => loopbackServer.close(() => resolve())),
        new Promise<void>((resolve) => wildcardServer.close(() => resolve())),
      ]);
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
