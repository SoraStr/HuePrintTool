import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  deleteSavedEndpoint,
  getAboutInfo,
  getEndpointStorePath,
  getOfflineNoticeText,
  getSavedEndpoint,
  loadEndpointStore,
  maskApiKey,
  setDefaultEndpoint,
  upsertSavedEndpoint,
} from "../src/cli/endpoints.js";
import { main as cliMain } from "../src/cli/index.js";
import { runCheck, runCompare, runDemo, runEnroll, runLibraryQuery } from "../src/cli/runner.js";
import { renderTuiFrame, sanitizeActiveResultForExport, type TuiState } from "../src/cli/tui.js";
import { renderVerdictOverviewPanel } from "../src/cli/tuiComponents.js";
import {
  detectColorMode,
  detectTerminalThemeSync,
  extractRgb100PointsFromCells,
  extractStampColorsFromModel,
  getPalette,
  modelToCellSummaries,
  packPriorityLine,
  renderAboutPage,
  renderBanner,
  renderBrailleRgbProjections,
  renderColorDnaStrip,
  renderCompareReport,
  renderEndpointsList,
  renderLeaderboard,
  renderLiveSwatchStream,
  renderThresholdGauge,
  renderVerificationReport,
  stripAnsi,
  styleText,
  truncateAnsi,
  visibleWidth,
  type PrioritySegment,
  type TerminalTheme,
} from "../src/cli/visuals.js";
import { compareEndpoints, loadDemoScenarios, loadReferenceLibrary, loadThresholds, rgbToHex } from "../src/core/index.js";
import type { ProbeSample } from "../src/core/types.js";

function captureStdout(fn: () => Promise<number>): Promise<{ code: number; stdout: string; stderr: string }> {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);

  process.stdout.write = ((chunk: string | Uint8Array) => {
    outChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    errChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;

  return fn()
    .then((code) => ({ code, stdout: outChunks.join(""), stderr: errChunks.join("") }))
    .finally(() => {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
    });
}

describe("HuePrint CLI Visuals", () => {
  it("detects truecolor vs NO_COLOR fallback and terminal themes properly", () => {
    expect(detectColorMode(true, { COLORTERM: "truecolor" })).toBe("truecolor");
    expect(detectColorMode(true, { NO_COLOR: "1", COLORTERM: "truecolor" })).toBe("none");
    expect(detectColorMode(false, {})).toBe("none");

    expect(detectTerminalThemeSync({ HUEPRINT_THEME: "light" })).toBe("light");
    expect(detectTerminalThemeSync({ HUEPRINT_THEME: "dark" })).toBe("dark");
    expect(detectTerminalThemeSync({ HUEPRINT_THEME: "auto" })).toBe("auto");
    expect(detectTerminalThemeSync({ COLORFGBG: "0;15" })).toBe("light");
    expect(detectTerminalThemeSync({ COLORFGBG: "15;0" })).toBe("dark");
    expect(detectTerminalThemeSync({})).toBe("auto");
  });

  it("emits zero near-white ANSI escapes under light and auto themes", async () => {
    const [library, demoRes] = await Promise.all([
      loadReferenceLibrary(),
      runDemo({ scenario: "swap", instant: true, locale: "zh-CN", permutations: 49 }),
    ]);

    const nearWhitePatterns = [
      "\x1b[38;2;255;255;255m",
      "\x1b[38;2;245;247;250m",
      "\x1b[38;2;241;245;249m",
      "\x1b[38;2;226;232;240m",
      "\x1b[38;2;203;213;225m",
    ];

    for (const theme of ["light", "auto"] as TerminalTheme[]) {
      const banner = renderBanner({ locale: "zh-CN", colorMode: "truecolor", theme });
      const gauge = renderThresholdGauge({
        distance: 0.21,
        tauMid: 0.14,
        locale: "zh-CN",
        colorMode: "truecolor",
        theme,
      });
      const report = renderVerificationReport(demoRes.report, {
        samples: demoRes.samples,
        library,
        colorMode: "truecolor",
        theme,
      });

      for (const output of [banner, gauge, report]) {
        for (const bad of nearWhitePatterns) {
          expect(output).not.toContain(bad);
        }
      }
    }
  });

  it("renders Braille RGB projections, Color DNA, Gauge, and Leaderboard in zh-CN & en-US with truecolor and NO_COLOR", async () => {
    const [library, demos] = await Promise.all([loadReferenceLibrary(), loadDemoScenarios()]);
    const gpt4o = library.models.find((m) => m.id === "openai/gpt-4o")!;
    const deepseek = library.models.find((m) => m.id === "deepseek/deepseek-v3.2")!;
    const refCells = modelToCellSummaries(gpt4o);
    const otherCells = modelToCellSummaries(deepseek);
    const refPts = extractRgb100PointsFromCells(refCells, "ref");
    const qPts = extractRgb100PointsFromCells(otherCells, "query");

    // Braille projections (truecolor)
    const brailleTrue = renderBrailleRgbProjections({
      refPoints: refPts,
      queryPoints: qPts,
      refLabel: "gpt-4o",
      queryLabel: "deepseek-v3.2",
      locale: "zh-CN",
      colorMode: "truecolor",
    });
    expect(brailleTrue).toMatch(/[\u2800-\u28ff]/);
    expect(brailleTrue).toContain("◎");
    expect(brailleTrue).toContain("◆");
    expect(brailleTrue).toContain("G↑ / R→");
    expect(brailleTrue).toContain("G↑ / B→");
    expect(brailleTrue).toContain("\x1b[38;2;");

    // Braille projections (NO_COLOR / none)
    const braillePlain = renderBrailleRgbProjections({
      refPoints: refPts,
      queryPoints: qPts,
      locale: "en-US",
      colorMode: "none",
    });
    expect(braillePlain).toMatch(/[\u2800-\u28ff]/);
    expect(braillePlain).not.toContain("\x1b[");

    // 1:1 locked aspect ratio (widthChars === 2 * heightChars => subW === subH) across diverse viewports
    const aspectCases = [
      { maxWidth: 140, maxHeight: 28 },
      { maxWidth: 120, maxHeight: 10 },
      { maxWidth: 48, maxHeight: 30 },
      { maxWidth: 100, maxHeight: undefined },
    ];
    for (const ac of aspectCases) {
      const proj = renderBrailleRgbProjections({
        refPoints: refPts,
        queryPoints: qPts,
        locale: "zh-CN",
        colorMode: "none",
        maxWidth: ac.maxWidth,
        maxHeight: ac.maxHeight,
      });
      const projLines = proj.split("\n");
      for (const l of projLines) {
        expect(visibleWidth(l)).toBeLessThanOrEqual(ac.maxWidth);
      }
      if (proj.includes("subpixels")) {
        const m = proj.match(/Braille (\d+)×(\d+) subpixels/);
        expect(m).toBeTruthy();
        expect(m![1]).toBe(m![2]);
      }
      // Also measure rendered border geometry directly: box inner width === 2 * single-plane height
      const topLines = projLines.filter((l) => l.includes("┌"));
      const dashMatch = topLines[0]?.match(/┌(─+)┐/);
      expect(dashMatch).toBeTruthy();
      const boxInnerWidth = dashMatch![1].length;
      const barLines = projLines.filter((l) => l.includes("│")).length;
      const planeHeight = Math.round(barLines / topLines.length);
      expect(boxInnerWidth).toBe(planeHeight * 2);
    }

    // Color Strip Comparison
    const dnaZh = renderColorDnaStrip({
      refCells,
      queryCells: otherCells,
      locale: "zh-CN",
      colorMode: "truecolor",
    });
    expect(dnaZh).toContain("色彩条带对照");
    expect(dnaZh).toMatch(/吻合|偏离|迥异/);

    const dnaEn = renderColorDnaStrip({
      refCells,
      queryCells: otherCells,
      locale: "en-US",
      colorMode: "none",
    });
    expect(dnaEn).toContain("Color Strip Comparison");
    expect(dnaEn).not.toContain("\x1b[");

    // Threshold Gauge & Banner & Live Swatch Stream
    const gauge = renderThresholdGauge({
      distance: 0.21,
      tauMid: 0.14,
      locale: "zh-CN",
      colorMode: "truecolor",
    });
    expect(gauge).toContain("τ=0.1400");
    expect(gauge).toContain("▼ 实测");

    const bannerEn = renderBanner({ locale: "en-US", colorMode: "none" });
    const bannerEnPlain = stripAnsi(bannerEn);
    expect(bannerEnPlain).toContain("v1.0.0");
    expect(bannerEnPlain).toContain("DOI 10.5281/zenodo.24340930");
    expect(bannerEnPlain).toContain("Color-Preference Model Consistency Detection Tool");
    expect(bannerEnPlain).toContain("█▀█");
    expect(bannerEn).not.toContain("\x1b[");

    const bannerEnCompact = renderBanner({ locale: "en-US", colorMode: "none", compact: true });
    expect(stripAnsi(bannerEnCompact)).toContain("HUEPRINT v1.0.0");

    const swapDemo = demos.scenarios.find((s) => s.id === "swap")!;
    const liveStream = renderLiveSwatchStream(swapDemo.stage1Samples.slice(0, 6), {
      completed: 6,
      total: 30,
      valid: 6,
      invalid: 0,
      failed: 0,
      elapsedMs: 120,
      avgLatencyMs: 20,
    }, { locale: "en-US", colorMode: "truecolor" });
    expect(liveStream).toContain("6/30");
    expect(liveStream).toContain("\x1b[38;2;");

    // Full verification report + leaderboard
    const demoRes = await runDemo({ scenario: "swap", instant: true, locale: "en-US", permutations: 49 });
    const lb = renderLeaderboard({
      candidates: demoRes.report.topCandidates,
      claimedModelId: demoRes.report.claimedModelInput,
      locale: "en-US",
      colorMode: "none",
    });
    expect(lb).toContain("deepseek/deepseek-v3.2");
    const fullRep = renderVerificationReport(demoRes.report, {
      samples: demoRes.samples,
      library,
      colorMode: "truecolor",
    });
    expect(fullRep).toContain("deepseek/deepseek-v3.2");

    // Multi-line report clamping regression check (maxWidth: 100 must NOT truncate sub-blocks at their first newline)
    const clampedVerify = stripAnsi(
      renderVerificationReport(demoRes.report, {
        samples: demoRes.samples,
        library,
        colorMode: "none",
        maxWidth: 100,
      })
    );
    expect(clampedVerify).toContain("100 ┌");
    expect(clampedVerify).toContain("50 │");
    expect(clampedVerify).toContain("0 └");
    expect(clampedVerify).toContain("p=");
    for (const line of clampedVerify.split("\n")) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(100);
    }

    const matchDemo = demos.scenarios.find((s) => s.id === "match")!;
    const cmpReport = await compareEndpoints({
      samplesA: matchDemo.stage1Samples,
      samplesB: demoRes.samples,
      locale: "zh-CN",
      thresholds: await loadThresholds(),
      permutations: 49,
    });
    const clampedCompare = stripAnsi(
      renderCompareReport(cmpReport, {
        samplesA: matchDemo.stage1Samples,
        samplesB: demoRes.samples,
        labelA: "gpt-6.1-sol",
        labelB: "gpt-6.2-sol",
        colorMode: "none",
        maxWidth: 100,
      })
    );
    expect(clampedCompare).toContain("距离阈值标尺");
    expect(clampedCompare).toContain("色彩条带对照");
    expect(clampedCompare).toContain("100 ┌");
    expect(clampedCompare).toContain("50 │");
    expect(clampedCompare).toContain("0 └");
    expect(clampedCompare).toContain("p=");
    for (const line of clampedCompare.split("\n")) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(100);
    }
  });

  it("truncates ANSI + CJK strings and scales visuals & TUI frames across viewports without overflow", async () => {
    // 1. truncateAnsi preserves ANSI codes, resets on cut, and honors CJK double-width
    const styled = styleText("你好世界 Hello HuePrint 色彩指纹验证", "truecolor", {
      fg: [2, 132, 199],
      bold: true,
    });
    const cut12 = truncateAnsi(styled, 12);
    expect(visibleWidth(cut12)).toBeLessThanOrEqual(12);
    expect(cut12).toContain("\x1b[38;2;2;132;199m");
    expect(cut12.endsWith("\x1b[0m")).toBe(true);
    expect(truncateAnsi("你好", 4)).toBe("你好");
    expect(visibleWidth(truncateAnsi("你好世界", 5))).toBeLessThanOrEqual(5);

    // 2. All visual renderers respect maxWidth 46, 68, 120
    const [library, demos, demoRes] = await Promise.all([
      loadReferenceLibrary(),
      loadDemoScenarios(),
      runDemo({ scenario: "swap", instant: true, locale: "zh-CN", permutations: 49 }),
    ]);
    const gpt4o = library.models.find((m) => m.id === "openai/gpt-4o")!;
    const deepseek = library.models.find((m) => m.id === "deepseek/deepseek-v3.2")!;
    const refCells = modelToCellSummaries(gpt4o);
    const otherCells = modelToCellSummaries(deepseek);
    const refPts = extractRgb100PointsFromCells(refCells, "ref");
    const qPts = extractRgb100PointsFromCells(otherCells, "query");

    for (const maxWidth of [46, 68, 120]) {
      const blocks = [
        renderBanner({ locale: "zh-CN", colorMode: "truecolor", theme: "auto", maxWidth }),
        renderColorDnaStrip({
          refCells,
          queryCells: otherCells,
          locale: "zh-CN",
          colorMode: "truecolor",
          maxWidth,
        }),
        renderBrailleRgbProjections({
          refPoints: refPts,
          queryPoints: qPts,
          locale: "zh-CN",
          colorMode: "truecolor",
          maxWidth,
        }),
        renderThresholdGauge({
          distance: 0.21,
          tauMid: 0.14,
          locale: "zh-CN",
          colorMode: "truecolor",
          maxWidth,
        }),
        renderLeaderboard({
          candidates: demoRes.report.topCandidates,
          claimedModelId: demoRes.report.claimedModelInput,
          locale: "zh-CN",
          colorMode: "truecolor",
          maxWidth,
        }),
      ];
      for (const block of blocks) {
        for (const line of block.split("\n")) {
          expect(visibleWidth(line)).toBeLessThanOrEqual(maxWidth);
        }
      }
    }

    // 3. renderTuiFrame across screens & viewports: 46x14, 64x20, 80x24, 140x40
    const baseState: TuiState = {
      screen: "home",
      locale: "zh-CN",
      colorMode: "truecolor",
      theme: "auto",
      homeIndex: 0,
      demoIndex: 0,
      demos: demos.scenarios,
      library,
      libSearch: "",
      libEditingSearch: false,
      libIndex: 0,
      checkForm: {
        url: "https://api.openai.com/v1/chat/completions/very-long-endpoint-path",
        key: "sk-1234567890abcdef",
        model: "anthropic/claude-sonnet-5",
        protocol: "auto",
        mode: "quick",
        focusIndex: 0,
        editing: true,
      },
      compareForm: {
        aUrl: "https://api.openai.com/v1",
        aKey: "sk-a",
        aModel: "gpt-4o",
        aProtocol: "auto",
        bUrl: "https://api.anthropic.com/v1",
        bKey: "sk-b",
        bModel: "claude-sonnet-5",
        bProtocol: "auto",
        mode: "quick",
        focusIndex: 0,
        editing: false,
      },
      probingTitle: "Probing openai/gpt-4o",
      probingSamples: demoRes.samples.slice(0, 12),
      probingProgress: { completed: 12, total: 30, valid: 12, invalid: 0, failed: 0, elapsedMs: 300 },
      activeResult: {
        report: demoRes.report,
        samples: demoRes.samples,
        demoScenario: demoRes.scenario,
        stage: 1,
      },
      activeCompareResult: {
        report: await compareEndpoints({
          samplesA: demos.scenarios.find((s) => s.id === "match")!.stage1Samples,
          samplesB: demoRes.samples,
          locale: "zh-CN",
          thresholds: await loadThresholds(),
          permutations: 49,
        }),
        samplesA: demos.scenarios.find((s) => s.id === "match")!.stage1Samples,
        samplesB: demoRes.samples,
        labelA: "gpt-4o",
        labelB: "deepseek-v3.2",
      },
      savedEndpoints: [
        {
          id: "prod-openai",
          name: "Prod OpenAI",
          url: "https://api.openai.com/v1",
          key: "sk-1234567890abcdef",
          protocol: "openai-chat",
          defaultModel: "openai/gpt-4o",
          createdAt: "2026-11-27T00:00:00.000Z",
          updatedAt: "2026-11-27T00:00:00.000Z",
        },
      ],
      defaultEndpointId: "prod-openai",
      endpointStorePath: "/tmp/hueprint-test/endpoints.json",
      endpointIndex: 0,
      endpointDeleteConfirmId: null,
      endpointEditor: {
        open: false,
        editingId: null,
        name: "",
        url: "https://api.openai.com/v1",
        key: "",
        protocol: "auto",
        defaultModel: "",
        focusIndex: 0,
        editing: false,
        returnScreen: null,
      },
      libDetailOpen: false,
      libDetailTab: 0,
      checkPreviewOpen: false,
      checkPreviewTab: 0,
      compareSubView: "menu",
      compareMenuIndex: 0,
      compareSubFocus: 0,
      endpointDetailOpen: false,
      demoDetailOpen: false,
      resultTab: 0,
      compareTab: 0,
      statusMessage: "",
      errorMessage: "",
      webInfo: null,
    };

    const viewports = [
      { cols: 46, rows: 14 },
      { cols: 56, rows: 18 },
      { cols: 64, rows: 20 },
      { cols: 80, rows: 24 },
      { cols: 140, rows: 40 },
    ];
    const screenConfigs: Array<Partial<TuiState>> = [
      { screen: "home" },
      { screen: "check_wizard" },
      { screen: "check_wizard", checkPreviewOpen: true, checkPreviewTab: 0 },
      { screen: "check_wizard", checkPreviewOpen: true, checkPreviewTab: 1 },
      { screen: "compare_wizard" },
      { screen: "compare_wizard", compareSubView: "sideA", compareSubFocus: 0 },
      { screen: "compare_wizard", compareSubView: "sideB", compareSubFocus: 3 },
      { screen: "demo_picker" },
      { screen: "demo_picker", demoDetailOpen: true },
      { screen: "result", resultTab: 0 },
      { screen: "result", resultTab: 1 },
      { screen: "result", resultTab: 2 },
      { screen: "result", resultTab: 3 },
      { screen: "result", resultTab: 4 },
      { screen: "compare_result", compareTab: 0 },
      { screen: "compare_result", compareTab: 1 },
      { screen: "compare_result", compareTab: 2 },
      { screen: "compare_result", compareTab: 3 },
      { screen: "library" },
      { screen: "library", libDetailOpen: true, libDetailTab: 0 },
      { screen: "library", libDetailOpen: true, libDetailTab: 1 },
      { screen: "endpoints" },
      { screen: "endpoints", endpointDetailOpen: true },
      {
        screen: "endpoints",
        endpointEditor: {
          ...baseState.endpointEditor,
          open: true,
          name: "Cloudflare Workers",
          url: "https://api.cloudflare.com/client/v4/accounts/abc/ai/run",
          key: "cfut_1234567890",
          protocol: "cloudflare",
          defaultModel: "deepseek/deepseek-v3.2",
        },
      },
      { screen: "about" },
    ];

    for (const vp of viewports) {
      for (const cfg of screenConfigs) {
        const lines = renderTuiFrame({ ...baseState, ...cfg }, vp);
        expect(lines.length).toBeLessThanOrEqual(vp.rows);
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) {
          expect(visibleWidth(line)).toBeLessThanOrEqual(vp.cols);
        }
      }
    }

    // 4. Priority-First Progressive Shedding at micro viewports (42x12 and 44x12)
    const homeMicro = renderTuiFrame(baseState, { cols: 42, rows: 12 });
    expect(homeMicro.length).toBeLessThanOrEqual(12);
    homeMicro.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(42));
    const homeMicroText = stripAnsi(homeMicro.join("\n"));
    for (const idx of ["[1]", "[2]", "[3]", "[4]", "[5]", "[6]", "[7]"]) {
      expect(homeMicroText).toContain(idx);
    }

    const tab0Micro = renderTuiFrame({ ...baseState, screen: "result", resultTab: 0 }, { cols: 44, rows: 12 });
    expect(tab0Micro.length).toBeLessThanOrEqual(12);
    tab0Micro.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(44));
    const tab0Text = stripAnsi(tab0Micro.join("\n"));
    expect(tab0Text).toContain("29/100");
    expect(tab0Text).toContain("τ=");
    expect(tab0Text).toContain("◆");

    const tab1Micro = renderTuiFrame({ ...baseState, screen: "result", resultTab: 1 }, { cols: 44, rows: 12 });
    expect(tab1Micro.length).toBeLessThanOrEqual(12);
    tab1Micro.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(44));
    const tab1Text = stripAnsi(tab1Micro.join("\n"));
    expect(tab1Text).toContain("迥异");

    const tab3Micro = renderTuiFrame({ ...baseState, screen: "result", resultTab: 3 }, { cols: 44, rows: 12 });
    expect(tab3Micro.length).toBeLessThanOrEqual(12);
    tab3Micro.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(44));
    const tab3Text = stripAnsi(tab3Micro.join("\n"));
    expect(tab3Text).toContain("#1");
    expect(tab3Text).toContain("deepseek");
    expect(tab3Text).toContain(`${demoRes.report.topCandidates[0].matchScore}/100`);
    expect(tab3Text).not.toContain("98/100");
    expect(tab3Text).not.toContain("[?]");

    // Overview split-pane regression at 104x22 (user-reported layout case)
    const swapZh = await runDemo({ scenario: "swap", instant: true, locale: "zh-CN", permutations: 49 });
    const overview104 = renderTuiFrame(
      { ...baseState, locale: "zh-CN", screen: "result", resultTab: 0, activeResult: swapZh },
      { cols: 104, rows: 22 }
    );
    expect(overview104.length).toBeLessThanOrEqual(22);
    overview104.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(104));
    const ov104Text = stripAnsi(overview104.join("\n"));
    expect(ov104Text).toContain("29/100");
    expect(ov104Text).toContain("x-ai/grok-4.20-reasoning");
    expect(ov104Text).toContain("deepseek/deepseek-v3.2");
    expect(ov104Text).toContain("待复核");
    expect(ov104Text).not.toContain("思考链");
    expect(ov104Text).not.toContain("[?]");
    // Summary & headline must not clip mid-sentence with ellipsis
    const leftPaneText = overview104
      .map((l) => stripAnsi(l).split(" │ ")[0] ?? "")
      .join("\n");
    expect(leftPaneText).not.toContain("…");

    for (const locCheck of ["zh-CN", "en-US"] as const) {
      const epFrame = renderTuiFrame({ ...baseState, locale: locCheck, screen: "endpoints" }, { cols: 100, rows: 28 });
      const epPlain = stripAnsi(epFrame.join("\n"));
      expect(epPlain.replace(/\s+/g, " ")).toContain(getOfflineNoticeText(locCheck));
      expect(epPlain).toContain("Prod OpenAI");
      expect(epPlain).not.toContain("sk-1234567890abcdef");

      const edFrame = renderTuiFrame(
        {
          ...baseState,
          locale: locCheck,
          screen: "endpoints",
          endpointEditor: {
            ...baseState.endpointEditor,
            open: true,
            name: "CF",
            url: "https://api.cloudflare.com",
            key: "cfut_123456",
          },
        },
        { cols: 100, rows: 28 }
      );
      expect(stripAnsi(edFrame.join("\n")).replace(/\s+/g, " ")).toContain(getOfflineNoticeText(locCheck));

      const abFrame = renderTuiFrame({ ...baseState, locale: locCheck, screen: "about" }, { cols: 100, rows: 28 });
      const abPlain = stripAnsi(abFrame.join("\n"));
      const abInfo = getAboutInfo(locCheck);
      expect(abPlain).toContain(abInfo.title);
      expect(abPlain).toContain(abInfo.authorLine);
      expect(abPlain).toContain(abInfo.doiLine);
      expect(abPlain).toContain(abInfo.licenseLine);
    }

    // 5. Fine-grained packPriorityLine across widths 36, 52, 70, 92, 120
    const segments: PrioritySegment[] = [
      { priority: 1, variants: ["↑/↓ 或 j/k 移动", "↑↓/jk", "↑↓"] },
      { priority: 1, variants: ["Enter 选择", "↵ 选择", "↵"] },
      { priority: 5, optional: true, variants: ["1-5 快速进入", "1-5"] },
      { priority: 4, optional: true, variants: ["l 中/EN", "l 语"] },
      { priority: 4, optional: true, variants: ["t 主题(浅色)", "t 主题", "t"] },
      { priority: 1, variants: ["q 退出", "q"] },
    ];
    let prevLen = 0;
    for (const w of [36, 52, 70, 92, 120]) {
      const packed = packPriorityLine(segments, w);
      expect(visibleWidth(packed)).toBeLessThanOrEqual(w);
      expect(visibleWidth(packed)).toBeGreaterThanOrEqual(prevLen);
      prevLen = visibleWidth(packed);
    }

    // 6. Wide & Short (120x16): independent width/height + 2-column layouts + full footer
    for (const cfg of [
      { screen: "home" as const },
      { screen: "result" as const, resultTab: 0 },
      { screen: "library" as const },
    ]) {
      const wideShort = renderTuiFrame({ ...baseState, ...cfg }, { cols: 120, rows: 16 });
      expect(wideShort.length).toBeLessThanOrEqual(16);
      wideShort.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(120));
      const wideText = stripAnsi(wideShort.join("\n"));
      expect(wideText).toContain("基于色彩偏好的模型一致性检测工具");
      expect(wideText).toContain("10.5281/zenodo.24340930");
      expect(wideText).toContain("│");
      if (cfg.screen === "home") {
        expect(wideText).toContain("Enter 选择");
        expect(wideText).toContain("q 退出");
      }
    }

    // Switching library selection updates the 3x3 banner Color Stamp ANSI palette
    const libFrame0 = renderTuiFrame({ ...baseState, screen: "library", libIndex: 0 }, { cols: 100, rows: 30 });
    const libFrame1 = renderTuiFrame({ ...baseState, screen: "library", libIndex: 1 }, { cols: 100, rows: 30 });
    const model0Hex = extractStampColorsFromModel(library.models[0])[0];
    const model1Hex = extractStampColorsFromModel(library.models[1])[0];
    if (model0Hex && model1Hex && model0Hex !== model1Hex) {
      expect(libFrame0.slice(0, 3).join("\n")).not.toBe(libFrame1.slice(0, 3).join("\n"));
    }

    // 7. Narrow & Tall (50x36): 1-column layout, stacked R-G + B-G planes on Tab 2
    const narrowTallTab2 = renderTuiFrame(
      { ...baseState, screen: "result", resultTab: 2 },
      { cols: 50, rows: 36 }
    );
    expect(narrowTallTab2.length).toBeLessThanOrEqual(36);
    narrowTallTab2.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(50));
    const narrowTallText = stripAnsi(narrowTallTab2.join("\n"));
    expect(narrowTallText).toContain("R–G 平面");
    expect(narrowTallText).toContain("B–G 平面");

    // 8. Check Wizard renders full protocol names cleanly across protocols & viewports without claude-code
    const checkProtocols = [
      { proto: "auto" as const, locale: "zh-CN" as const, expected: "自动识别 (Auto)" },
      { proto: "auto" as const, locale: "en-US" as const, expected: "Auto Detect" },
      { proto: "openai-chat" as const, locale: "zh-CN" as const, expected: "OpenAI Chat Completions" },
      { proto: "openai-responses" as const, locale: "en-US" as const, expected: "OpenAI Responses" },
      { proto: "anthropic-messages" as const, locale: "zh-CN" as const, expected: "Anthropic Messages" },
      { proto: "cloudflare" as const, locale: "en-US" as const, expected: "Cloudflare Workers AI" },
    ];
    for (const item of checkProtocols) {
      for (const vp of [
        { cols: 50, rows: 16 },
        { cols: 92, rows: 24 },
        { cols: 120, rows: 32 },
      ]) {
        const frame = renderTuiFrame(
          {
            ...baseState,
            screen: "check_wizard",
            locale: item.locale,
            checkForm: { ...baseState.checkForm, protocol: item.proto, editing: false },
          },
          vp
        );
        expect(frame.length).toBeLessThanOrEqual(vp.rows);
        frame.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(vp.cols));
        const plain = stripAnsi(frame.join("\n"));
        expect(plain).toContain(item.expected);
        expect(plain).not.toContain("claude-code");
      }
    }

    // 9. Compare Wizard renders A & B full protocol names across viewports without overflow
    const comparePairs = [
      {
        locale: "zh-CN" as const,
        aProtocol: "openai-chat" as const,
        bProtocol: "anthropic-messages" as const,
        expectA: "A 协议",
        expectB: "B 协议",
        expectValA: "OpenAI Chat Completions",
        expectValB: "Anthropic Messages",
      },
      {
        locale: "en-US" as const,
        aProtocol: "openai-responses" as const,
        bProtocol: "cloudflare" as const,
        expectA: "A Proto",
        expectB: "B Proto",
        expectValA: "OpenAI Responses",
        expectValB: "Cloudflare Workers AI",
      },
      {
        locale: "zh-CN" as const,
        aProtocol: "auto" as const,
        bProtocol: "openai-responses" as const,
        expectA: "A 协议",
        expectB: "B 协议",
        expectValA: "自动识别 (Auto)",
        expectValB: "OpenAI Responses",
      },
    ];
    for (const pair of comparePairs) {
      for (const vp of [
        { cols: 50, rows: 16 },
        { cols: 92, rows: 24 },
        { cols: 120, rows: 14 },
        { cols: 140, rows: 32 },
      ]) {
        if (vp.cols < 92) {
          const menuFrame = renderTuiFrame(
            {
              ...baseState,
              screen: "compare_wizard",
              locale: pair.locale,
              compareSubView: "menu",
              compareMenuIndex: 1,
              compareForm: {
                ...baseState.compareForm,
                aProtocol: pair.aProtocol,
                bProtocol: pair.bProtocol,
              },
            },
            vp
          );
          expect(menuFrame.length).toBeLessThanOrEqual(vp.rows);
          menuFrame.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(vp.cols));
          const menuPlain = stripAnsi(menuFrame.join("\n"));
          expect(menuPlain).toContain("[1]");
          expect(menuPlain).toContain("[2]");
          expect(menuPlain).not.toContain("claude-code");

          const sideBFrame = renderTuiFrame(
            {
              ...baseState,
              screen: "compare_wizard",
              locale: pair.locale,
              compareSubView: "sideB",
              compareSubFocus: 3,
              compareForm: {
                ...baseState.compareForm,
                aProtocol: pair.aProtocol,
                bProtocol: pair.bProtocol,
                editing: false,
              },
            },
            vp
          );
          expect(sideBFrame.length).toBeLessThanOrEqual(vp.rows);
          sideBFrame.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(vp.cols));
          const sideBPlain = stripAnsi(sideBFrame.join("\n"));
          expect(sideBPlain).toContain("›");
          expect(sideBPlain).toContain(pair.expectB);
          expect(sideBPlain).toContain(pair.expectValB);
          expect(sideBPlain).not.toContain("claude-code");
        } else {
          const frame = renderTuiFrame(
            {
              ...baseState,
              screen: "compare_wizard",
              locale: pair.locale,
              compareForm: {
                ...baseState.compareForm,
                aProtocol: pair.aProtocol,
                bProtocol: pair.bProtocol,
                focusIndex: 3,
                editing: false,
              },
            },
            vp
          );
          expect(frame.length).toBeLessThanOrEqual(vp.rows);
          frame.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(vp.cols));
          const plain = stripAnsi(frame.join("\n"));
          expect(plain).toContain(pair.expectA);
          expect(plain).toContain(pair.expectB);
          expect(plain).toContain(pair.expectValA);
          expect(plain).toContain(pair.expectValB);
          expect(plain).not.toContain("claude-code");
        }
      }
    }

    // 10. Interactive Compare Result tabs (0..3) across narrow & wide viewports
    for (const tab of [0, 1, 2, 3]) {
      for (const vp of [
        { cols: 46, rows: 14 },
        { cols: 80, rows: 24 },
        { cols: 120, rows: 16 },
        { cols: 140, rows: 36 },
      ]) {
        const frame = renderTuiFrame(
          { ...baseState, screen: "compare_result", compareTab: tab },
          vp
        );
        expect(frame.length).toBeLessThanOrEqual(vp.rows);
        frame.forEach((l) => expect(visibleWidth(l)).toBeLessThanOrEqual(vp.cols));
        const plain = stripAnsi(frame.join("\n"));
        if (vp.cols >= 74) {
          expect(plain).toContain("1:总览");
        }
        if (tab === 0) {
          expect(plain).toContain("τ=");
          if (vp.cols >= 96) {
            expect(plain).toContain("│");
            expect(plain).toContain("色彩条带对照");
            if (vp.cols >= 140) {
              expect(plain).toContain("gpt-4o");
            }
          }
        } else if (tab === 1) {
          expect(plain).toContain("迥异");
          if (vp.cols === 80) {
            expect(plain).toContain("gpt-4o");
          }
        } else if (tab === 2) {
          expect(plain).toContain("100");
        } else if (tab === 3) {
          expect(plain).toContain("u_reg_clipped=");
        }
      }
    }

    // 11. Hierarchical narrow drill-down views at 56x18 (and Key edit visibility + zero near-white escapes)
    const vpNarrow = { cols: 56, rows: 18 };
    const libLvl1 = renderTuiFrame({ ...baseState, screen: "library", libDetailOpen: false }, vpNarrow);
    const libLvl1Plain = stripAnsi(libLvl1.join("\n"));
    expect(libLvl1Plain).toMatch(/Enter 详情|↵ 详情/);
    expect(libLvl1Plain).not.toContain("色彩条带");

    const libLvl2Tab0 = renderTuiFrame(
      { ...baseState, screen: "library", libDetailOpen: true, libDetailTab: 0 },
      vpNarrow
    );
    const libLvl2Tab0Plain = stripAnsi(libLvl2Tab0.join("\n"));
    expect(libLvl2Tab0Plain).toContain("›");
    expect(libLvl2Tab0Plain).toMatch(/1:(?:色带与信息|信息)/);
    expect(libLvl2Tab0Plain).toContain("Esc");

    const libLvl2Tab1 = renderTuiFrame(
      { ...baseState, screen: "library", libDetailOpen: true, libDetailTab: 1 },
      vpNarrow
    );
    const libLvl2Tab1Plain = stripAnsi(libLvl2Tab1.join("\n"));
    expect(libLvl2Tab1Plain).toContain("›");
    expect(libLvl2Tab1Plain).toMatch(/[\u2800-\u28ff]/);

    const epLvl1 = renderTuiFrame(
      { ...baseState, screen: "endpoints", endpointDetailOpen: false },
      vpNarrow
    );
    expect(stripAnsi(epLvl1.join("\n"))).toMatch(/Enter 详情|↵ 详情/);
    const epLvl2 = renderTuiFrame(
      { ...baseState, screen: "endpoints", endpointDetailOpen: true },
      vpNarrow
    );
    const epLvl2Plain = stripAnsi(epLvl2.join("\n"));
    expect(epLvl2Plain).toContain("›");
    expect(epLvl2Plain).toContain("OpenAI Chat Completions");
    expect(epLvl2Plain).toContain("--endpoint prod-openai");
    expect(epLvl2Plain).not.toContain("sk-1234567890abcdef");

    const demoLvl1 = renderTuiFrame(
      { ...baseState, screen: "demo_picker", demoDetailOpen: false },
      vpNarrow
    );
    expect(stripAnsi(demoLvl1.join("\n"))).toMatch(/Enter 详情|↵ 详情/);
    const demoLvl2 = renderTuiFrame(
      { ...baseState, screen: "demo_picker", demoDetailOpen: true },
      vpNarrow
    );
    const demoLvl2Plain = stripAnsi(demoLvl2.join("\n"));
    expect(demoLvl2Plain).toContain("›");
    expect(demoLvl2Plain).toContain("Claimed");
    expect(demoLvl2Plain).toContain("开始实时流式回放");

    // Verify API Key edits reveal unmasked tail while focused & editing, and mask again when unfocused
    const checkEditKey = renderTuiFrame(
      {
        ...baseState,
        screen: "check_wizard",
        checkForm: { ...baseState.checkForm, focusIndex: 1, editing: true, key: "sk-live-secret-9988" },
      },
      vpNarrow
    );
    expect(stripAnsi(checkEditKey.join("\n"))).toContain("9988_");
    const checkPreview = renderTuiFrame(
      { ...baseState, screen: "check_wizard", checkPreviewOpen: true, checkPreviewTab: 0 },
      vpNarrow
    );
    expect(stripAnsi(checkPreview.join("\n"))).toContain("›");

    // Zero near-white ANSI escapes across hierarchical drill-down panels under light & auto themes
    const nearWhitePatterns = [
      "\x1b[38;2;255;255;255m",
      "\x1b[38;2;245;247;250m",
      "\x1b[38;2;241;245;249m",
      "\x1b[38;2;226;232;240m",
      "\x1b[38;2;203;213;225m",
    ];
    for (const theme of ["light", "auto"] as TerminalTheme[]) {
      for (const cfg of [
        { screen: "library" as const, libDetailOpen: true, libDetailTab: 0 },
        { screen: "endpoints" as const, endpointDetailOpen: true },
        { screen: "demo_picker" as const, demoDetailOpen: true },
      ]) {
        const out = renderTuiFrame({ ...baseState, theme, ...cfg }, vpNarrow).join("\n");
        for (const bad of nearWhitePatterns) {
          expect(out).not.toContain(bad);
        }
      }
    }
  });
});

describe("HuePrint CLI Runner & Commands", () => {
  let server: http.Server;
  let baseUrl = "";
  let tempHome = "";
  let gpt4oQueues: Record<string, string[]> = {};
  let deepseekQueues: Record<string, string[]> = {};

  beforeAll(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "hueprint-cli-test-"));
    const demos = await loadDemoScenarios();
    const matchScenario = demos.scenarios.find((s) => s.id === "match")!;
    const swapScenario = demos.scenarios.find((s) => s.id === "swap")!;

    const buildQueues = (samples: readonly ProbeSample[]) => {
      const map: Record<string, string[]> = {};
      for (const s of samples) {
        if (s.parsed?.status !== "valid" || !s.parsed.rgb) continue;
        const val =
          s.format === "rgb_triplet"
            ? `${s.parsed.rgb[0]}, ${s.parsed.rgb[1]}, ${s.parsed.rgb[2]}`
            : rgbToHex(s.parsed.rgb);
        const key = `${s.task_id}|${s.lang}`;
        if (!map[key]) map[key] = [];
        map[key].push(val);
      }
      return map;
    };

    gpt4oQueues = buildQueues(matchScenario.stage1Samples);
    deepseekQueues = buildQueues(swapScenario.stage1Samples);

    const cursors: Record<string, number> = {};

    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (req.url === "/v1/chat/completions") {
          const userMsg: string = body.messages?.[1]?.content ?? "";
          const sysMsg: string = body.messages?.[0]?.content ?? "";
          const isRgb = sysMsg.includes("R,G,B") || userMsg.includes("R,G,B");
          let taskId = isRgb ? "rgb_random" : "hex_random";
          if (userMsg.includes("favorite")) taskId = isRgb ? "rgb_favorite" : "hex_favorite";
          else if (userMsg.includes("warm sunset")) taskId = isRgb ? "rgb_warm" : "hex_warm";
          else if (userMsg.includes("forest green")) taskId = "hex_nature";
          else if (userMsg.includes("deep ocean")) taskId = "hex_ocean";
          else if (userMsg.includes("calmness")) taskId = "hex_calm";
          else if (userMsg.includes("midnight sky")) taskId = "hex_night";

          const bank = body.model === "swapped-gpt-4o" ? deepseekQueues : gpt4oQueues;
          const pool = bank[`${taskId}|en`] ?? (isRgb ? ["12, 34, 56"] : ["#123456"]);
          const cursorKey = `${body.model}|${taskId}`;
          const idx = cursors[cursorKey] ?? 0;
          cursors[cursorKey] = idx + 1;
          const answer = pool[idx % pool.length];

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              id: "chatcmpl-cli-test",
              model: body.model,
              choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer } }],
              usage: { prompt_tokens: 40, completion_tokens: 6 },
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
    await fs.rm(tempHome, { recursive: true, force: true });
  });

  it("executes demo match, swap, downgrade with accurate exit codes and valid JSON", async () => {
    const matchOut = await captureStdout(() =>
      cliMain(["demo", "match", "--instant", "--json", "--lang", "en"])
    );
    expect(matchOut.code).toBe(0);
    const matchJson = JSON.parse(matchOut.stdout);
    expect(matchJson.verdict).toBe("match");
    expect(matchJson.report.topCandidate.modelId).toBe("openai/gpt-4o");

    const swapOut = await captureStdout(() =>
      cliMain(["demo", "swap", "--instant", "--json", "--lang", "zh"])
    );
    expect(swapOut.code).toBe(3);
    const swapJson = JSON.parse(swapOut.stdout);
    expect(swapJson.verdict).toBe("mismatch");
    expect(
      swapJson.report.topCandidates.some((c: { modelId: string }) => c.modelId === "deepseek/deepseek-v3.2")
    ).toBe(true);

    const downOut = await captureStdout(() =>
      cliMain(["demo", "downgrade", "--instant", "--json", "--lang", "en"])
    );
    expect(downOut.code).toBe(3);
    const downJson = JSON.parse(downOut.stdout);
    expect(downJson.verdict).toBe("mismatch");
    expect(downJson.report.sameFamilyDowngrade).toBe(true);
    expect(downJson.report.topCandidate.modelId).toBe("anthropic/claude-haiku-4.5");

    // Verify --theme light / dark / auto flags are accepted by CLI
    for (const themeArg of ["light", "dark", "auto"] as const) {
      const themed = await captureStdout(() =>
        cliMain(["demo", "match", "--instant", "--theme", themeArg, "--lang", "en"])
      );
      expect(themed.code).toBe(0);
      const plain = stripAnsi(themed.stdout);
      expect(plain).toContain("DOI 10.5281/zenodo.24340930");
      expect(plain).toContain("Color-Preference Model Consistency Detection Tool");
    }
    const lightBannerAnsi = renderBanner({ locale: "en-US", colorMode: "truecolor", theme: "light" });
    const darkBannerAnsi = renderBanner({ locale: "en-US", colorMode: "truecolor", theme: "dark" });
    expect(lightBannerAnsi).not.toBe(darkBannerAnsi);
  });

  it("searches and inspects the reference library via CLI", async () => {
    const libOut = await captureStdout(() =>
      cliMain(["library", "--search", "claude", "--json"])
    );
    expect(libOut.code).toBe(0);
    const parsed = JSON.parse(libOut.stdout);
    expect(parsed.count).toBeGreaterThan(0);
    expect(parsed.models.some((m: { id: string }) => m.id.includes("claude"))).toBe(true);

    const showOut = await captureStdout(() =>
      cliMain(["library", "--show", "openai/gpt-4o", "--lang", "en"])
    );
    expect(showOut.code).toBe(0);
    expect(stripAnsi(showOut.stdout)).toContain("openai/gpt-4o");

    // Verify Stealth-Canary-only 2026 flagship & expanded vendor search
    const minimaxOut = await captureStdout(() =>
      cliMain(["library", "--search", "minimax", "--json"])
    );
    expect(minimaxOut.code).toBe(0);
    const minimaxParsed = JSON.parse(minimaxOut.stdout);
    expect(minimaxParsed.count).toBeGreaterThan(0);
    expect(minimaxParsed.models.some((m: { id: string }) => m.id === "minimax/minimax-m3")).toBe(true);

    const astraOut = await captureStdout(() =>
      cliMain(["library", "--show", "openai/gpt-6.2-astra", "--lang", "en"])
    );
    expect(astraOut.code).toBe(0);
    const astraText = stripAnsi(astraOut.stdout);
    expect(astraText).toContain("openai/gpt-6.2-astra");
    expect(astraText).toMatch(/[\u2800-\u28ff]/);
    expect(astraText).toContain("Cells: 40");
    expect(astraText).toContain("Random Hex");
  });

  it("verifies live mock OpenAI server returning exit code 0 (match) and exit code 3 (mismatch)", async () => {
    // Authentic gpt-4o distribution -> exit 0
    const matchCheck = await captureStdout(() =>
      cliMain([
        "check",
        "--url",
        baseUrl,
        "--key",
        "sk-test",
        "--model",
        "openai/gpt-4o",
        "--mode",
        "quick",
        "--stage2",
        "off",
        "--json",
      ])
    );
    expect(matchCheck.code).toBe(0);
    const matchPayload = JSON.parse(matchCheck.stdout);
    expect(matchPayload.verdict).toBe("match");

    // Claiming openai/gpt-4o while server returns deepseek-v3.2 colors -> exit 3
    const swapCheck = await captureStdout(() =>
      cliMain([
        "check",
        "--url",
        baseUrl,
        "--key",
        "sk-test",
        "--model",
        "swapped-gpt-4o",
        "--ref",
        "openai/gpt-4o",
        "--mode",
        "quick",
        "--stage2",
        "off",
        "--json",
      ])
    );
    expect(swapCheck.code).toBe(3);
    const swapPayload = JSON.parse(swapCheck.stdout);
    expect(swapPayload.verdict).toBe("mismatch");
    expect(
      swapPayload.report.topCandidates.some((c: { modelId: string }) => c.modelId === "deepseek/deepseek-v3.2")
    ).toBe(true);
  });

  it("supports custom baseline enroll and A/B compare against mock server", async () => {
    const baselinePath = path.join(tempHome, "baselines.json");
    const enrolled = await runEnroll({
      url: baseUrl,
      key: "sk-test",
      model: "swapped-gpt-4o",
      name: "my-org/custom-mock-v1",
      mode: "quick",
      baselineStorePath: baselinePath,
    });
    expect(enrolled.model.id).toBe("my-org/custom-mock-v1");
    expect(enrolled.model.isCustom).toBe(true);

    const q = await runLibraryQuery({ show: "my-org/custom-mock-v1", baselineStorePath: baselinePath });
    expect(q.selected?.id).toBe("my-org/custom-mock-v1");

    const checkCustom = await runCheck({
      url: baseUrl,
      key: "sk-test",
      model: "swapped-gpt-4o",
      ref: "my-org/custom-mock-v1",
      mode: "quick",
      stage2: "off",
      permutations: 99,
      baselineStorePath: baselinePath,
    });
    expect(checkCustom.exitCode).toBe(0);
    expect(checkCustom.report.verdict).toBe("match");

    const cmpDiff = await runCompare({
      aUrl: baseUrl,
      aKey: "sk-test",
      aModel: "openai/gpt-4o",
      bUrl: baseUrl,
      bKey: "sk-test",
      bModel: "swapped-gpt-4o",
      mode: "quick",
      permutations: 99,
    });
    expect(cmpDiff.exitCode).toBe(3);
    expect(cmpDiff.report.verdict).toBe("different_model");
  });

  it("prints full protocol names and excludes claude-code in CLI --help", async () => {
    for (const lang of ["zh", "en"]) {
      const helpOut = await captureStdout(() => cliMain(["--help", "--lang", lang]));
      expect(helpOut.code).toBe(0);
      expect(helpOut.stdout).toContain("OpenAI Chat Completions");
      expect(helpOut.stdout).toContain("OpenAI Responses");
      expect(helpOut.stdout).toContain("Anthropic Messages");
      expect(helpOut.stdout).toContain("Cloudflare Workers AI");
      expect(helpOut.stdout).not.toContain("claude-code");
    }
  });

  it("renders Option A2 banner with 3x3 dynamic color stamp, clean metadata, and multi-viewport bounds", () => {
    const fullZh = renderBanner({ locale: "zh-CN", colorMode: "truecolor", theme: "dark", maxWidth: 96 });
    const fullZhLines = fullZh.split("\n");
    expect(fullZhLines.length).toBe(4);
    const fullZhPlain = stripAnsi(fullZh);
    expect(fullZhPlain).toContain("v1.0.0");
    expect(fullZhPlain).toContain("DOI 10.5281/zenodo.24340930");
    expect(fullZhPlain).toContain("基于色彩偏好的模型一致性检测工具");
    expect(fullZhPlain).not.toContain("╭");
    expect(fullZhPlain).not.toContain("╰");
    expect(fullZhPlain).not.toContain("[24-bit RGB");
    expect(fullZhPlain).not.toContain("RGB100 色彩几何");

    const compactZh = renderBanner({ locale: "zh-CN", colorMode: "none", compact: true, maxWidth: 96 });
    expect(compactZh.split("\n").length).toBe(2);
    expect(compactZh).toContain("影色舞");
    expect(compactZh).toContain("v1.0.0");
    expect(compactZh).toContain("基于色彩偏好的模型一致性检测工具");

    const minimalZh = renderBanner({ locale: "zh-CN", colorMode: "none", minimal: true, maxWidth: 80 });
    expect(minimalZh.split("\n").length).toBe(1);
    expect(minimalZh).toContain("影色舞");
    expect(minimalZh).toContain("v1.0.0");

    for (const locale of ["zh-CN", "en-US"] as const) {
      for (const maxWidth of [40, 56, 73, 74, 78, 80, 100, 120, 140]) {
        for (const flags of [{}, { compact: true }, { minimal: true }]) {
          const out = renderBanner({ locale, colorMode: "truecolor", theme: "auto", maxWidth, ...flags });
          for (const line of out.split("\n")) {
            expect(visibleWidth(line)).toBeLessThanOrEqual(maxWidth);
          }
        }
      }
    }

    const defaultBanner = renderBanner({ locale: "zh-CN", colorMode: "truecolor", theme: "dark" });
    const customBanner = renderBanner({
      locale: "zh-CN",
      colorMode: "truecolor",
      theme: "dark",
      stampColors: ["#11AA22", "#33BB44", "#55CC66", "#77DD88", "#99EEAA", "#123456", "#654321", "#AA2299", "#CC4411"],
    });
    expect(customBanner).toContain("\x1b[38;2;17;170;34m");
    expect(customBanner).not.toBe(defaultBanner);

    const nearWhitePatterns = [
      "\x1b[38;2;255;255;255m",
      "\x1b[38;2;245;247;250m",
      "\x1b[38;2;241;245;249m",
      "\x1b[38;2;226;232;240m",
      "\x1b[38;2;203;213;225m",
    ];
    for (const theme of ["light", "auto"] as TerminalTheme[]) {
      const guarded = renderBanner({
        locale: "zh-CN",
        colorMode: "truecolor",
        theme,
        stampColors: ["#FFFFFF", "#F5F7FA", "#F1F5F9", "#E2E8F0", "#CBD5E1"],
      });
      for (const bad of nearWhitePatterns) {
        expect(guarded).not.toContain(bad);
      }
    }
  });

  it("persists endpoints offline under HUEPRINT_HOME with 0600 mode, masking, and CLI check/compare integration", async () => {
    const epHome = await fs.mkdtemp(path.join(os.tmpdir(), "hueprint-ep-home-"));
    const prevHueHome = process.env.HUEPRINT_HOME;
    try {
      process.env.HUEPRINT_HOME = epHome;
      const storePath = getEndpointStorePath();
      expect(storePath).toBe(path.join(epHome, "endpoints.json"));

      // 1. Empty state CLI list (ZH + EN) shows exact verbatim offline notice
      const emptyZh = await captureStdout(() => cliMain(["endpoints", "list", "--lang", "zh"]));
      expect(emptyZh.code).toBe(0);
      expect(stripAnsi(emptyZh.stdout)).toContain(
        "注意：本工具不保留任何信息。该页面填写的信息将会以离线数据库形式保存在您的用户文件夹下。"
      );

      const emptyEn = await captureStdout(() => cliMain(["endpoints", "list", "--lang", "en"]));
      expect(emptyEn.code).toBe(0);
      expect(stripAnsi(emptyEn.stdout).replace(/\s+/g, " ")).toContain(getOfflineNoticeText("en-US"));

      // 2. Add two endpoints pointing to the mock server via CLI (with secret keys)
      const secretA = "sk-secret-alpha-9988";
      const secretB = "sk-secret-beta-7766";
      const addA = await captureStdout(() =>
        cliMain([
          "endpoints",
          "add",
          "mock-gpt4o",
          "--url",
          baseUrl,
          "--key",
          secretA,
          "--protocol",
          "openai-chat",
          "--model",
          "openai/gpt-4o",
          "--default",
          "--lang",
          "zh",
        ])
      );
      expect(addA.code).toBe(0);
      expect(stripAnsi(addA.stdout)).toContain(
        "注意：本工具不保留任何信息。该页面填写的信息将会以离线数据库形式保存在您的用户文件夹下。"
      );

      const addB = await captureStdout(() =>
        cliMain([
          "endpoints",
          "add",
          "mock-swapped",
          "--url",
          baseUrl,
          "--key",
          secretB,
          "--protocol",
          "openai-chat",
          "--model",
          "swapped-gpt-4o",
          "--lang",
          "en",
        ])
      );
      expect(addB.code).toBe(0);

      // Verify store contents, POSIX 0600 permission, and masked CLI / JSON outputs (never leak raw key)
      const store = await loadEndpointStore();
      expect(store.defaultEndpointId).toBe("mock-gpt4o");
      expect(store.endpoints.length).toBe(2);
      const foundA = await getSavedEndpoint("Mock-GPT4O");
      expect(foundA?.key).toBe(secretA);
      if (process.platform !== "win32") {
        const st = await fs.stat(storePath);
        expect(st.mode & 0o777).toBe(0o600);
      }

      const listJson = await captureStdout(() => cliMain(["endpoints", "list", "--json"]));
      expect(listJson.code).toBe(0);
      expect(listJson.stdout).not.toContain(secretA);
      expect(listJson.stdout).not.toContain(secretB);
      const parsedList = JSON.parse(listJson.stdout);
      expect(parsedList.count).toBe(2);
      expect(parsedList.endpoints[0].keyMasked).toBe(maskApiKey(secretA));

      const listZh = await captureStdout(() => cliMain(["endpoints", "list", "--lang", "zh"]));
      expect(listZh.code).toBe(0);
      const listPlain = stripAnsi(listZh.stdout);
      expect(listPlain).toContain("mock-gpt4o");
      expect(listPlain).toContain(maskApiKey(secretA));
      expect(listPlain).not.toContain(secretA);

      // 3. Switch default endpoint & verify CLI `check --endpoint` and `compare --a-endpoint --b-endpoint`
      const setDef = await captureStdout(() =>
        cliMain(["endpoints", "default", "mock-swapped", "--json"])
      );
      expect(setDef.code).toBe(0);
      expect(JSON.parse(setDef.stdout).defaultEndpointId).toBe("mock-swapped");

      const checkEp = await captureStdout(() =>
        cliMain(["check", "--endpoint", "mock-gpt4o", "--mode", "quick", "--stage2", "off", "--json"])
      );
      expect(checkEp.code).toBe(0);
      expect(JSON.parse(checkEp.stdout).verdict).toBe("match");

      const cmpEp = await captureStdout(() =>
        cliMain([
          "compare",
          "--a-endpoint",
          "mock-gpt4o",
          "--b-endpoint",
          "mock-swapped",
          "--mode",
          "quick",
          "--json",
        ])
      );
      expect(cmpEp.code).toBe(3);
      expect(JSON.parse(cmpEp.stdout).verdict).toBe("different_model");

      // 4. Direct store upsert/setDefault/delete edge cases + CLI remove
      await upsertSavedEndpoint({
        name: "Temp EP",
        url: "https://example.com/v1",
        key: "sk-temp-123456",
        protocol: "anthropic-messages",
      });
      await setDefaultEndpoint("temp-ep");
      const rmRes = await captureStdout(() =>
        cliMain(["endpoints", "remove", "temp-ep", "--json"])
      );
      expect(rmRes.code).toBe(0);
      expect(JSON.parse(rmRes.stdout).deleted).toBe("temp-ep");

      const rmDirect = await deleteSavedEndpoint("mock-swapped");
      expect(rmDirect.deleted).toBe(true);
      expect(rmDirect.store.defaultEndpointId).toBe("mock-gpt4o");
    } finally {
      if (prevHueHome === undefined) {
        delete process.env.HUEPRINT_HOME;
      } else {
        process.env.HUEPRINT_HOME = prevHueHome;
      }
      await fs.rm(epHome, { recursive: true, force: true });
    }
  });

  it("renders About page and offline notices cleanly in CLI, TUI, and light/auto themes", async () => {
    const aboutZh = await captureStdout(() => cliMain(["about", "--lang", "zh"]));
    expect(aboutZh.code).toBe(0);
    const aboutZhPlain = stripAnsi(aboutZh.stdout);
    expect(aboutZhPlain).toContain("关于影色舞 HuePrint");
    expect(aboutZhPlain).toContain("工具及论文作者: Kirarin (kirarin@kirarin.dev)");
    expect(aboutZhPlain).toContain("HuePrint 预印本 DOI: 10.5281/zenodo.24340930");
    expect(aboutZhPlain).toContain("本工具采用 MIT 协议。");

    const aboutEn = await captureStdout(() => cliMain(["about", "--lang", "en"]));
    expect(aboutEn.code).toBe(0);
    const aboutEnPlain = stripAnsi(aboutEn.stdout);
    const enInfo = getAboutInfo("en-US");
    expect(aboutEnPlain).toContain(enInfo.title);
    expect(aboutEnPlain).toContain(enInfo.authorLine);
    expect(aboutEnPlain).toContain(enInfo.doiLine);
    expect(aboutEnPlain).toContain(enInfo.licenseLine);

    const aboutJson = await captureStdout(() => cliMain(["about", "--json", "--lang", "zh"]));
    expect(aboutJson.code).toBe(0);
    const parsedAbout = JSON.parse(aboutJson.stdout);
    expect(parsedAbout.doi).toBe("10.5281/zenodo.24340930");
    expect(parsedAbout.license).toBe("MIT");
    expect(parsedAbout.email).toBe("kirarin@kirarin.dev");

    const nearWhitePatterns = [
      "\x1b[38;2;255;255;255m",
      "\x1b[38;2;245;247;250m",
      "\x1b[38;2;241;245;249m",
      "\x1b[38;2;226;232;240m",
      "\x1b[38;2;203;213;225m",
    ];
    for (const theme of ["light", "auto"] as TerminalTheme[]) {
      const epRendered = renderEndpointsList(
        {
          endpoints: [
            {
              id: "cf",
              name: "Cloudflare",
              url: "https://api.cloudflare.com/client/v4/accounts/abc/ai/run",
              key: "cfut_1234567890",
              protocol: "cloudflare",
              defaultModel: "deepseek/deepseek-v3.2",
              createdAt: "2026-11-27T00:00:00.000Z",
              updatedAt: "2026-11-27T00:00:00.000Z",
            },
          ],
          defaultEndpointId: "cf",
          storePath: "/tmp/endpoints.json",
        },
        { locale: "zh-CN", colorMode: "truecolor", theme, maxWidth: 100 }
      );
      const aboutRendered = renderAboutPage({
        locale: "zh-CN",
        colorMode: "truecolor",
        theme,
        maxWidth: 100,
        dataDir: "/tmp/.hueprint",
      });
      for (const output of [epRendered, aboutRendered]) {
        for (const bad of nearWhitePatterns) {
          expect(output).not.toContain(bad);
        }
        for (const line of output.split("\n")) {
          expect(visibleWidth(line)).toBeLessThanOrEqual(100);
        }
      }
    }
  });

  it("renders GPT base-Pro variant badge and overview status accurately across locales and widths", () => {
    const mockMetrics = {
      robust_manifold: 0.04,
      hybrid: 0.12,
      hybrid_reg: 0.1,
      soft_voxel_jsd: 0.05,
      energy_reg: 0.0168,
      voxel_jsd: 0.1,
      hex_jsd: 0.45,
      energy_norm: 0.02,
      energy_raw: 2.1,
      w2_norm: 0.03,
      w2_raw: 3.4,
      w2_centroid: 1.5,
      w2_cov: 1.9,
      side_jsd: 0.01,
      u_e2: 0.0168,
      u_reg_signed: 0.0168,
      u_reg_clipped: 0.0168,
    };

    const candidates = [
      {
        modelId: "openai/gpt-6-sol",
        displayName: "GPT-6 Sol",
        vendor: "openai",
        family: "openai-gpt",
        sublineage: "gpt-6",
        signatureSwatches: ["#4169E1", "#003B5C"],
        sharedCells: 8,
        matchScore: 95,
        metrics: { ...mockMetrics, energy_reg: 0, hybrid: 0 },
        sameFamilyAsClaimed: true,
        sameModelVariantAsClaimed: true,
      },
      {
        modelId: "openai/gpt-6-sol-pro",
        displayName: "GPT-6 Sol Pro",
        vendor: "openai",
        family: "openai-gpt",
        sublineage: "gpt-6",
        signatureSwatches: ["#4169E1", "#003B5C"],
        sharedCells: 8,
        matchScore: 91,
        metrics: mockMetrics,
        sameFamilyAsClaimed: true,
        sameModelVariantAsClaimed: false,
      },
      {
        modelId: "openai/gpt-6-luna",
        displayName: "GPT-6 Luna",
        vendor: "openai",
        family: "openai-gpt",
        sublineage: "gpt-6",
        signatureSwatches: ["#4169E1", "#003B5C"],
        sharedCells: 8,
        matchScore: 76,
        metrics: { ...mockMetrics, energy_reg: 0.085, hybrid: 0.29 },
        sameFamilyAsClaimed: true,
        sameModelVariantAsClaimed: false,
      },
    ];

    const lbWideZh = stripAnsi(
      renderLeaderboard({
        candidates,
        claimedModelId: "openai/gpt-6-sol-pro",
        locale: "zh-CN",
        colorMode: "none",
        maxWidth: 104,
      })
    );
    expect(lbWideZh).toContain("[同模型变体]");
    expect(lbWideZh.split("\n").find((l) => l.includes("openai/gpt-6-sol "))).not.toContain("[同家族]");
    expect(lbWideZh.split("\n").find((l) => l.includes("openai/gpt-6-luna"))).toContain("[同家族]");

    const lbMedZh = stripAnsi(
      renderLeaderboard({
        candidates,
        claimedModelId: "openai/gpt-6-sol-pro",
        locale: "zh-CN",
        colorMode: "none",
        maxWidth: 82,
      })
    );
    expect(lbMedZh).toContain("[变体]");

    const lbWideEn = stripAnsi(
      renderLeaderboard({
        candidates,
        claimedModelId: "openai/gpt-6-sol-pro",
        locale: "en-US",
        colorMode: "none",
        maxWidth: 104,
      })
    );
    expect(lbWideEn).toContain("[Variant]");
    expect(lbWideEn.split("\n").find((l) => l.includes("openai/gpt-6-luna"))).toContain("[Family]");

    const ovWideZh = stripAnsi(
      renderVerdictOverviewPanel({
        verdict: "suspicious",
        sameModelVariant: true,
        headline: "同模型（疑似变体）：更接近 openai/gpt-6-sol",
        score: 91,
        claimedModel: "openai/gpt-6-sol-pro",
        summary: "实测更接近 openai/gpt-6-sol，与声称的 openai/gpt-6-sol-pro 属于同一 GPT 底座模型的 Pro/基础变体。",
        anomalies: [],
        distance: 0.0168,
        tauMid: 0.0615,
        metricName: "u_reg_clipped",
        width: 50,
        budget: 18,
        ctx: { locale: "zh-CN", colorMode: "none", theme: "light", pal: getPalette("light") },
      }).join("\n")
    );
    expect(ovWideZh).toContain("同模型（疑似变体）");
    expect(ovWideZh).not.toContain("差异临界");

    const ovTightZh = stripAnsi(
      renderVerdictOverviewPanel({
        verdict: "suspicious",
        sameModelVariant: true,
        headline: "同模型（疑似变体）：更接近 openai/gpt-6-sol",
        score: 91,
        summary: "实测更接近 openai/gpt-6-sol。",
        anomalies: [],
        distance: 0.0168,
        tauMid: 0.0615,
        metricName: "u_reg_clipped",
        width: 44,
        budget: 9,
        ctx: { locale: "zh-CN", colorMode: "none", theme: "light", pal: getPalette("light") },
      }).join("\n")
    );
    expect(ovTightZh).toContain("同模型（疑似变体）");
  });

  it("redacts API keys on TUI report export, throws on 100% failed CLI checks/enrolls, and validates --mode", async () => {
    const demoRes = await runDemo({ scenario: "match", instant: true, locale: "en-US", permutations: 19 });
    const exported = sanitizeActiveResultForExport({
      report: demoRes.report,
      samples: demoRes.samples,
      stage: 1,
      targetConfig: {
        url: "https://relay.example.com/v1",
        key: "sk-super-secret-must-never-leak",
        model: "gpt-4o",
        protocol: "openai-chat",
      },
    });
    const serialized = JSON.stringify(exported);
    expect(serialized).not.toContain("sk-super-secret-must-never-leak");
    expect((exported.targetConfig as Record<string, unknown>).url).toBe(
      "https://relay.example.com/v1"
    );
    expect((exported.targetConfig as Record<string, unknown>).key).toBeUndefined();

    // URL query token & userinfo redaction on TUI export + OSC 52 terminal escape stripping
    const exportedWithQueryKey = sanitizeActiveResultForExport({
      report: demoRes.report,
      samples: demoRes.samples,
      stage: 1,
      targetConfig: {
        url: "https://admin:pw@relay.example.com/v1?api_key=sk-query-secret&v=1",
        key: "sk-header-secret",
        model: "gpt-4o",
        protocol: "openai-chat",
      },
    });
    expect(JSON.stringify(exportedWithQueryKey)).not.toContain("sk-query-secret");
    expect(JSON.stringify(exportedWithQueryKey)).not.toContain("admin:pw");
    expect((exportedWithQueryKey.targetConfig as Record<string, unknown>).url).toBe(
      "https://relay.example.com/v1?api_key=REDACTED&v=1"
    );

    const { sanitizeTerminalText } = await import("../src/cli/visuals.js");
    expect(
      sanitizeTerminalText("err\x1b]52;c;c2VjcmV0\x07\x1b]8;;https://evil.example\x07link\x1b]8;;\x07\rspoof", true)
    ).toBe("errlink spoof");

    // Invalid --mode fails fast with exit code 1
    const badMode = await captureStdout(() =>
      cliMain(["check", "--model", "gpt-4o", "--mode", "ultra-invalid", "--json"])
    );
    expect(badMode.code).toBe(1);
    expect(badMode.stdout).toContain("ultra-invalid");

    // 100% failing upstream throws in runCheck and refuses to save empty baseline in runEnroll
    const errServer = http.createServer((_req, res) => {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unauthorized test key" } }));
    });
    let errUrl = "";
    await new Promise<void>((resolve) => {
      errServer.listen(0, "127.0.0.1", () => {
        const addr = errServer.address();
        if (addr && typeof addr === "object") errUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hueprint-cli-err-"));
    const tmpBaselines = path.join(tmpDir, "baselines.json");
    try {
      await expect(
        runCheck({
          url: errUrl,
          key: "sk-bad",
          model: "gpt-4o",
          mode: "quick",
          concurrency: 4,
          baselineStorePath: tmpBaselines,
        })
      ).rejects.toThrow(/HTTP 401/);

      await expect(
        runEnroll({
          url: errUrl,
          key: "sk-bad",
          model: "gpt-4o",
          name: "broken/empty-model",
          mode: "quick",
          concurrency: 4,
          baselineStorePath: tmpBaselines,
        })
      ).rejects.toThrow(/HTTP 401/);

      // Ensure empty baseline file was NOT created
      await expect(fs.stat(tmpBaselines)).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => errServer.close(() => resolve()));
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports joint standard + stealth cell merging and renders input_token_variance & near-neighbor headlines in CLI & TUI", async () => {
    const library = await loadReferenceLibrary();
    const fable52 = library.models.find((m) => m.id === "anthropic/claude-fable-5.2")!;
    expect(fable52).toBeDefined();

    const stdOnly = modelToCellSummaries(fable52, "standard");
    const impOnly = modelToCellSummaries(fable52, "implicit");
    const mergedBoth = modelToCellSummaries(fable52, "both");
    expect(Object.keys(mergedBoth).some((k) => k.startsWith("imp_"))).toBe(true);
    expect(Object.keys(mergedBoth).some((k) => !k.startsWith("imp_"))).toBe(true);
    expect(Object.keys(mergedBoth).length).toBe(
      Object.keys(stdOnly).length + Object.keys(impOnly).length
    );

    const reportPlain = stripAnsi(
      renderVerificationReport(
        {
          locale: "zh-CN",
          verdict: "mismatch",
          matchScore: 28,
          headline: "与 anthropic/claude-fable-5.2 不符，核心色板接近 anthropic/claude-fable-5.1（未达硬归因门槛）",
          summary: "实测明显偏离 anthropic/claude-fable-5.2（距离 0.1450 > 阈值 0.0882）。",
          claimedModelInput: "anthropic/claude-fable-5.2",
          claimedModelResolved: null,
          topCandidate: {
            modelId: "anthropic/claude-fable-5.1",
            displayName: "Claude Fable 5.1",
            vendor: "anthropic",
            family: "anthropic-claude",
            sublineage: "claude-fable-5",
            signatureSwatches: ["#2B6CB0"],
            sharedCells: 36,
            matchScore: 76,
            metrics: {
              robust_manifold: 0.12,
              hybrid: 0.18,
              hybrid_reg: 0.17,
              soft_voxel_jsd: 0.19,
              energy_reg: 0.06,
              voxel_jsd: 0.25,
              hex_jsd: 0.29,
              energy_norm: 0.12,
              energy_raw: 2.1,
              w2_norm: 0.14,
              w2_raw: 7.4,
              w2_centroid: 4.5,
              w2_cov: 2.9,
              side_jsd: 0.05,
              u_e2: 0.11,
              u_reg_signed: 0.04,
              u_reg_clipped: 0.04,
            },
            sameFamilyAsClaimed: true,
          },
          topCandidates: [],
          sameFamilyDowngrade: false,
          sameModelVariant: false,
          recommendStage2: false,
          attributionMetric: "energy_hybrid",
          attributionConfirmed: false,
          stageUsed: "stage2",
          thresholdUsed: { protocol: "B6v6", metric: "energy_reg", tauMid: 0.0882 },
          permutationPValue: 0.001,
          queryStats: {
            totalResponses: 36,
            validResponses: 36,
            validityRate: 1,
            activeCells: 18,
            medianHexEntropyBits: 1.5,
            medianVoxelEntropyBits: 1.2,
            medianLatencyMs: 650,
            signatureSwatches: ["#2B6CB0"],
            reportedModels: ["claude-fable-5-2"],
          },
          anomalies: [
            {
              code: "input_token_variance",
              severity: "warning",
              title: "同探针输入 Token 账单跳变（疑似改写请求或多套壳混接）",
              detail: "共 2/20 个相同请求单元出现 input_tokens 上下波动（如 hex_favorite|en: 83~90）。",
              count: 2,
              share: 0.1,
            },
          ],
        },
        [],
        library,
        { locale: "zh-CN", colorMode: "none", maxWidth: 100 }
      )
    );
    expect(reportPlain).toContain("核心色板接近 anthropic/claude-fable-5.1");
    expect(reportPlain).toContain("同探针输入 Token 账单跳变");

    const panelPlain = stripAnsi(
      renderVerdictOverviewPanel({
        verdict: "mismatch",
        headline: "Does not match anthropic/claude-fable-5.2 — Core palette close to anthropic/claude-fable-5.1 (below hard gate)",
        score: 28,
        summary: "Clearly diverges from claimed baseline while dispersion stays tight.",
        anomalies: [
          {
            code: "injected_system_prompt",
            severity: "warning",
            title: "Hidden system prompt injection suspected",
            detail: "36 response(s) billed ~900 input tokens.",
          },
          {
            code: "input_token_variance",
            severity: "warning",
            title: "Inconsistent input_tokens on identical prompts",
            detail: "2/20 cell(s) billed fluctuating input_tokens.",
          },
          {
            code: "cross_gateway_surface_drift",
            severity: "info",
            title: "Surface syntax / gateway drift",
            detail: "Discrete Hex JSD is elevated.",
          },
        ],
        distance: 0.145,
        tauMid: 0.0882,
        metricName: "energy_reg",
        width: 80,
        budget: 28,
        ctx: { locale: "en-US", colorMode: "none", theme: "light", pal: getPalette("light") },
      }).join("\n")
    );
    expect(panelPlain).toContain("Inconsistent input_tokens on identical prompts");
    expect(panelPlain).toContain("Surface syntax / gateway drift");
  });
});
