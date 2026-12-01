#!/usr/bin/env node
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { normalizeLocale, redactSecrets, redactUrlCredentials } from "../core/index.js";
import type { ApiProtocol, Locale, ProbePreset, ProbeSample } from "../core/types.js";
import {
  deleteSavedEndpoint,
  formatDisplayStorePath,
  getAboutInfo,
  getEndpointStorePath,
  getOfflineNoticeText,
  loadEndpointStore,
  maskApiKey,
  setDefaultEndpoint,
  upsertSavedEndpoint,
} from "./endpoints.js";
import {
  getExitCodeForCompare,
  getExitCodeForVerification,
  getHueprintHome,
  runCheck,
  runCompare,
  runDemo,
  runEnroll,
  runLibraryQuery,
} from "./runner.js";
import { runTui } from "./tui.js";
import {
  detectColorMode,
  detectTerminalThemeSync,
  getPalette,
  renderAboutPage,
  renderCompareReport,
  renderEndpointsList,
  renderLibraryList,
  renderLibraryModelDetail,
  renderLiveSwatchStream,
  renderVerificationReport,
  sanitizeTerminalText,
  styleText,
  type LiveProgressInfo,
  type TerminalTheme,
} from "./visuals.js";

const VERSION = "1.0.0";

function formatHelp(locale: Locale): string {
  if (locale === "zh-CN") {
    return `影色舞 HuePrint v${VERSION} — 基于色彩偏好的模型一致性检测工具

用法:
  hueprint                                      启动交互式全彩终端 TUI (TTY)
  hueprint check --model <name> [选项]          验证单个 API 接口
  hueprint compare --a-model <m1> --b-model <m2> [选项]  对照两个接口行为指纹
  hueprint demo [match|swap|downgrade|drift] [选项]      回放离线演示样本
  hueprint enroll --model <m> --name <id> [选项]         采样并录入自定义基线
  hueprint library [--search <q>] [--show <id>]          浏览内置模型指纹库
  hueprint endpoints [list|add|remove|default]           管理本地离线端点与 API Key
  hueprint web [--port 4173] [--host 127.0.0.1]          启动本地 WebUI
  hueprint about                                         查看作者、DOI 与开源协议信息

常用选项:
  --url <url>             API Base URL (回退读取已保存默认端点 / 环境变量)
  --key <key>             API Key (回退读取已保存默认端点 / 环境变量)
  --endpoint <name>       引用离线保存的端点名称或 ID
  --model <model>         模型 ID：实际发给接口的 model 参数（如 gw-gpt-6-astra）
  --claimed <id>          声称模型：对比的指纹库基线；省略时按别名从 --model 自动绑定
  --ref <id>              --claimed 的旧别名
  --protocol <proto>      接口协议 (默认 auto):
                          auto               自动识别 (Auto)
                          openai-chat        OpenAI Chat Completions (别名 openai)
                          openai-responses   OpenAI Responses (别名 responses)
                          anthropic-messages Anthropic Messages (别名 anthropic)
                          cloudflare         Cloudflare Workers AI
  --account-id <id>       Cloudflare 账户 ID (回退读取 CF_ACCOUNT_ID)
  --mode <mode>           quick (30次) | standard (60次) | deep (120次) | stealth (32次)
  --stage2 <auto|off>     临界样本自动追加 Stage-2 复核 (默认 auto)
  --concurrency <n>       并发请求数 (默认 6)
  --default               endpoints add 时设为默认端点
  --save-report <path>    保存完整 JSON 报告
  --lang <zh|en>          输出语言 (zh | en)
  --theme <mode>          终端配色主题: auto | light | dark (默认自适应; 也可设 HUEPRINT_THEME)
  --json                  输出纯 JSON 格式
  --instant               demo 模式下跳过流式回放延迟
  -h, --help              显示帮助
  -v, --version           显示版本号

退出码:
  0 = 验证一致 / 同一模型 / 成功
  2 = 可疑 / 临界漂移 / 未收录模型
  3 = 检测到模型不符 / 不同模型
  1 = 参数错误或运行失败
`;
  }

  return `HuePrint v${VERSION} — Color-Preference Model Consistency Detection Tool

Usage:
  hueprint                                      Launch interactive truecolor TUI (TTY)
  hueprint check --model <name> [options]       Verify a live LLM API endpoint
  hueprint compare --a-model <m1> --b-model <m2> [options]  Compare two endpoints
  hueprint demo [match|swap|downgrade|drift] [options]      Replay real held-out scenarios
  hueprint enroll --model <m> --name <id> [options]         Enroll custom baseline
  hueprint library [--search <q>] [--show <id>]             Browse built-in fingerprint library
  hueprint endpoints [list|add|remove|default]              Manage offline endpoints & API keys
  hueprint web [--port 4173] [--host 127.0.0.1]             Launch local WebUI
  hueprint about                                            Show author, preprint DOI, and license

Options:
  --url <url>             API Base URL (fallback: saved default endpoint / env)
  --key <key>             API Key (fallback: saved default endpoint / env)
  --endpoint <name>       Use a saved offline endpoint by name or ID
  --model <model>         Model ID: the literal \`model\` parameter sent to the endpoint
  --claimed <id>          Claimed baseline to audit against; auto-bound from --model via aliases when omitted
  --ref <id>              Legacy alias of --claimed
  --protocol <proto>      API protocol (default auto):
                          auto               Auto Detect
                          openai-chat        OpenAI Chat Completions (alias: openai)
                          openai-responses   OpenAI Responses (alias: responses)
                          anthropic-messages Anthropic Messages (alias: anthropic)
                          cloudflare         Cloudflare Workers AI
  --account-id <id>       Cloudflare Account ID (fallback: CF_ACCOUNT_ID)
  --mode <mode>           quick (30) | standard (60) | deep (120) | stealth (32)
  --stage2 <auto|off>     Auto-run Stage-2 confirmation when borderline (default: auto)
  --concurrency <n>       Request concurrency (default: 6)
  --default               Set endpoint as default during endpoints add
  --save-report <path>    Write full JSON report to file
  --lang <zh|en>          Output language (zh | en)
  --theme <mode>          Terminal theme: auto | light | dark (default auto; or HUEPRINT_THEME)
  --json                  Emit structured JSON output
  --instant               Skip streaming replay delay in demo mode
  -h, --help              Show this help
  -v, --version           Show version

Exit Codes:
  0 = Verified match / same model / success
  2 = Suspicious / drifted / unknown model
  3 = Mismatch / different model
  1 = Error / invalid arguments
`;
}

function resolveCliLocale(langArg?: string): Locale {
  if (langArg) return normalizeLocale(langArg);
  const sysLang = process.env.HUEPRINT_LANG || process.env.LANG || "";
  if (sysLang.toLowerCase().startsWith("en")) return "en-US";
  return "zh-CN";
}

function resolveCliTheme(themeArg?: string): TerminalTheme {
  if (!themeArg) return detectTerminalThemeSync();
  const normalized = themeArg.trim().toLowerCase();
  if (normalized === "auto" || normalized === "light" || normalized === "dark") {
    return normalized;
  }
  throw new Error(`Invalid --theme "${themeArg}". Expected: auto | light | dark`);
}

function resolveCliMode(modeArg: string | undefined, fallback: ProbePreset, locale: Locale): ProbePreset {
  if (!modeArg) return fallback;
  const normalized = modeArg.trim().toLowerCase();
  if (normalized === "quick" || normalized === "standard" || normalized === "deep" || normalized === "stealth") {
    return normalized;
  }
  throw new Error(
    locale === "zh-CN"
      ? `无效的 --mode "${modeArg}"，可选值: quick | standard | deep | stealth`
      : `Invalid --mode "${modeArg}". Expected: quick | standard | deep | stealth`
  );
}

function resolveCliStage2(stage2Arg: string | undefined, locale: Locale): "auto" | "off" {
  if (!stage2Arg) return "auto";
  const normalized = stage2Arg.trim().toLowerCase();
  if (normalized === "auto" || normalized === "off") return normalized;
  throw new Error(
    locale === "zh-CN"
      ? `无效的 --stage2 "${stage2Arg}"，可选值: auto | off`
      : `Invalid --stage2 "${stage2Arg}". Expected: auto | off`
  );
}

function resolveCliConcurrency(concArg: string | undefined): number {
  if (!concArg) return 6;
  const n = Number(concArg);
  if (!Number.isFinite(n) || n < 1) return 6;
  return Math.min(64, Math.floor(n));
}

function createTerminalProgressPrinter(locale: Locale, jsonMode: boolean, theme: TerminalTheme) {
  const mode = detectColorMode();
  const isTTY = Boolean(process.stdout.isTTY);
  const samples: ProbeSample[] = [];
  let lastLines = 0;

  return (sample: ProbeSample, progress: LiveProgressInfo) => {
    if (jsonMode) return;
    samples.push(sample);
    if (!isTTY) return;
    const lats = samples
      .map((s) => s.latency_ms)
      .filter((v): v is number => v != null && Number.isFinite(v));
    const avgLat = lats.length > 0 ? lats.reduce((a, b) => a + b, 0) / lats.length : null;
    const rendered = renderLiveSwatchStream(samples, { ...progress, avgLatencyMs: avgLat }, { locale, colorMode: mode, theme });
    const lines = rendered.split("\n");
    if (lastLines > 0) {
      process.stdout.write(`\x1b[${lastLines}A\x1b[J`);
    }
    process.stdout.write(rendered + "\n");
    lastLines = lines.length;
  };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      lang: { type: "string" },
      theme: { type: "string" },
      json: { type: "boolean" },
      instant: { type: "boolean" },
      url: { type: "string" },
      key: { type: "string" },
      endpoint: { type: "string" },
      model: { type: "string" },
      ref: { type: "string" },
      claimed: { type: "string" },
      protocol: { type: "string" },
      "account-id": { type: "string" },
      mode: { type: "string" },
      stage2: { type: "string" },
      concurrency: { type: "string" },
      default: { type: "boolean" },
      "save-report": { type: "string" },
      "a-url": { type: "string" },
      "a-key": { type: "string" },
      "a-endpoint": { type: "string" },
      "a-model": { type: "string" },
      "a-protocol": { type: "string" },
      "b-url": { type: "string" },
      "b-key": { type: "string" },
      "b-endpoint": { type: "string" },
      "b-model": { type: "string" },
      "b-protocol": { type: "string" },
      name: { type: "string" },
      "display-name": { type: "string" },
      vendor: { type: "string" },
      family: { type: "string" },
      search: { type: "string" },
      show: { type: "string" },
      port: { type: "string" },
      host: { type: "string" },
      "no-open": { type: "boolean" },
    },
  });

  const values = parsed.values as Record<string, string | boolean | undefined>;
  const positionals = parsed.positionals;
  const locale = resolveCliLocale(typeof values.lang === "string" ? values.lang : undefined);
  const jsonMode = Boolean(values.json);
  const colorMode = detectColorMode();
  let theme: TerminalTheme = detectTerminalThemeSync();
  try {
    theme = resolveCliTheme(typeof values.theme === "string" ? values.theme : undefined);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (jsonMode) {
      process.stdout.write(JSON.stringify({ error: msg, exitCode: 1 }, null, 2) + "\n");
    } else {
      process.stderr.write(styleText(`Error: ${msg}\n`, colorMode, { ...getPalette(theme).danger, bold: true }));
    }
    return 1;
  }
  const pal = getPalette(theme);

  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  if (values.help) {
    process.stdout.write(formatHelp(locale));
    return 0;
  }

  const subcommand = positionals[0];
  if (!subcommand) {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      await runTui({ locale, theme });
      return 0;
    }
    process.stdout.write(formatHelp(locale));
    return 0;
  }

  const termWidth =
    process.stdout.isTTY && process.stdout.columns ? process.stdout.columns : undefined;

  try {
    switch (subcommand) {
      case "check": {
        const model = typeof values.model === "string" ? values.model : "";
        const endpoint = typeof values.endpoint === "string" ? values.endpoint : undefined;
        if (!model && !endpoint) {
          throw new Error(
            locale === "zh-CN"
              ? "缺少必需参数 --model (或使用含默认模型的 --endpoint)"
              : "Missing required --model flag (or --endpoint with a saved default model)"
          );
        }
        const mode = resolveCliMode(
          typeof values.mode === "string" ? values.mode : undefined,
          "quick",
          locale
        );
        const stage2 = resolveCliStage2(
          typeof values.stage2 === "string" ? values.stage2 : undefined,
          locale
        );
        const concurrency = resolveCliConcurrency(
          typeof values.concurrency === "string" ? values.concurrency : undefined
        );
        const printer = createTerminalProgressPrinter(locale, jsonMode, theme);

        const res = await runCheck({
          url: typeof values.url === "string" ? values.url : undefined,
          key: typeof values.key === "string" ? values.key : undefined,
          endpoint,
          model: model || undefined,
          claimed:
            typeof values.claimed === "string"
              ? values.claimed
              : typeof values.ref === "string"
                ? values.ref
                : undefined,
          protocol: typeof values.protocol === "string" ? (values.protocol as ApiProtocol) : undefined,
          accountId: typeof values["account-id"] === "string" ? values["account-id"] : undefined,
          mode,
          stage2,
          concurrency,
          locale,
          saveReportPath: typeof values["save-report"] === "string" ? values["save-report"] : undefined,
          onSample: printer,
          onStage2Start: () => {
            if (!jsonMode && process.stdout.isTTY) {
              process.stdout.write(
                styleText(
                  locale === "zh-CN"
                    ? "\n▸ Stage-1 临界，自动启动 Stage-2 深度复核 (+30次)...\n"
                    : "\n▸ Borderline Stage-1 result — running Stage-2 confirmation (+30 calls)...\n",
                  colorMode,
                  { ...pal.warning, bold: true }
                )
              );
            }
          },
        });

        if (jsonMode) {
          process.stdout.write(
            JSON.stringify(
              {
                verdict: res.report.verdict,
                matchScore: res.report.matchScore,
                exitCode: res.exitCode,
                report: res.report,
                usageSummary: res.collectResult.usageSummary,
              },
              null,
              2
            ) + "\n"
          );
        } else {
          process.stdout.write(
            "\n" +
              renderVerificationReport(res.report, {
                samples: res.samples,
                library: res.library,
                colorMode,
                theme,
                maxWidth: termWidth,
              }) +
              "\n"
          );
        }
        return getExitCodeForVerification(res.report);
      }

      case "compare": {
        const aModel = typeof values["a-model"] === "string" ? values["a-model"] : "";
        const bModel = typeof values["b-model"] === "string" ? values["b-model"] : "";
        const aEndpoint = typeof values["a-endpoint"] === "string" ? values["a-endpoint"] : undefined;
        const bEndpoint = typeof values["b-endpoint"] === "string" ? values["b-endpoint"] : undefined;
        if ((!aModel && !aEndpoint) || (!bModel && !bEndpoint)) {
          throw new Error(
            locale === "zh-CN"
              ? "compare 命令需要指定 --a-model / --a-endpoint 和 --b-model / --b-endpoint"
              : "compare requires --a-model/--a-endpoint and --b-model/--b-endpoint"
          );
        }
        const labelA = aModel || aEndpoint || "Endpoint A";
        const labelB = bModel || bEndpoint || "Endpoint B";
        const mode = resolveCliMode(
          typeof values.mode === "string" ? values.mode : undefined,
          "quick",
          locale
        );
        const concurrency = resolveCliConcurrency(
          typeof values.concurrency === "string" ? values.concurrency : undefined
        );
        const printer = createTerminalProgressPrinter(locale, jsonMode, theme);
        const perSideDefault = mode === "standard" ? 60 : mode === "deep" ? 120 : mode === "stealth" ? 32 : 30;
        const sideStats = {
          A: { completed: 0, total: perSideDefault, valid: 0, invalid: 0, failed: 0, inTok: 0, outTok: 0 },
          B: { completed: 0, total: perSideDefault, valid: 0, invalid: 0, failed: 0, inTok: 0, outTok: 0 },
        };
        const tCompareStart = performance.now();

        const res = await runCompare({
          aUrl: typeof values["a-url"] === "string" ? values["a-url"] : undefined,
          aKey: typeof values["a-key"] === "string" ? values["a-key"] : undefined,
          aEndpoint,
          aModel: aModel || undefined,
          aProtocol: typeof values["a-protocol"] === "string" ? values["a-protocol"] : undefined,
          bUrl: typeof values["b-url"] === "string" ? values["b-url"] : undefined,
          bKey: typeof values["b-key"] === "string" ? values["b-key"] : undefined,
          bEndpoint,
          bModel: bModel || undefined,
          bProtocol: typeof values["b-protocol"] === "string" ? values["b-protocol"] : undefined,
          mode,
          concurrency,
          locale,
          onSample: (side, sample, prog) => {
            sideStats[side] = {
              completed: prog.completed,
              total: prog.total,
              valid: prog.valid,
              invalid: prog.invalid,
              failed: prog.failed,
              inTok: prog.estimatedInputTokens,
              outTok: prog.estimatedOutputTokens,
            };
            printer(sample, {
              completed: sideStats.A.completed + sideStats.B.completed,
              total: sideStats.A.total + sideStats.B.total,
              valid: sideStats.A.valid + sideStats.B.valid,
              invalid: sideStats.A.invalid + sideStats.B.invalid,
              failed: sideStats.A.failed + sideStats.B.failed,
              elapsedMs: Math.round(performance.now() - tCompareStart),
            });
          },
        });

        if (jsonMode) {
          process.stdout.write(
            JSON.stringify(
              {
                verdict: res.report.verdict,
                similarityScore: res.report.similarityScore,
                exitCode: res.exitCode,
                report: res.report,
                usageA: res.collectA.usageSummary,
                usageB: res.collectB.usageSummary,
              },
              null,
              2
            ) + "\n"
          );
        } else {
          process.stdout.write(
            "\n" +
              renderCompareReport(res.report, {
                samplesA: res.samplesA,
                samplesB: res.samplesB,
                labelA,
                labelB,
                colorMode,
                theme,
                maxWidth: termWidth,
              }) +
              "\n"
          );
        }
        return getExitCodeForCompare(res.report);
      }

      case "demo": {
        const rawKind = (positionals[1] || "swap").toLowerCase();
        if (!["match", "swap", "downgrade", "drift"].includes(rawKind)) {
          throw new Error(`Unknown demo scenario "${rawKind}". Expected: match | swap | downgrade | drift`);
        }
        const scenario = rawKind as "match" | "swap" | "downgrade" | "drift";
        const instant = Boolean(values.instant) || jsonMode;
        const printer = instant ? undefined : createTerminalProgressPrinter(locale, jsonMode, theme);

        const res = await runDemo({
          scenario,
          stage: 1,
          instant,
          locale,
          onSample: printer,
        });

        if (jsonMode) {
          process.stdout.write(
            JSON.stringify(
              {
                scenario: {
                  id: res.scenario.id,
                  kind: res.scenario.kind,
                  claimedModel: res.scenario.claimedModel,
                  actualModel: res.scenario.actualModel,
                },
                verdict: res.report.verdict,
                matchScore: res.report.matchScore,
                exitCode: res.exitCode,
                report: res.report,
              },
              null,
              2
            ) + "\n"
          );
        } else {
          process.stdout.write(
            "\n" +
              renderVerificationReport(res.report, {
                samples: res.samples,
                library: res.library,
                colorMode,
                theme,
                maxWidth: termWidth,
              }) +
              "\n"
          );
        }
        return res.exitCode;
      }

      case "enroll": {
        const model = typeof values.model === "string" ? values.model : "";
        const endpoint = typeof values.endpoint === "string" ? values.endpoint : undefined;
        const name = typeof values.name === "string" ? values.name : "";
        if ((!model && !endpoint) || !name) {
          throw new Error(
            locale === "zh-CN"
              ? "enroll 命令需要指定 --name 与 --model (或含默认模型的 --endpoint)"
              : "enroll requires --name and --model (or --endpoint with a saved default model)"
          );
        }
        const mode = resolveCliMode(
          typeof values.mode === "string" ? values.mode : undefined,
          "standard",
          locale
        );
        const concurrency = resolveCliConcurrency(
          typeof values.concurrency === "string" ? values.concurrency : undefined
        );
        const printer = createTerminalProgressPrinter(locale, jsonMode, theme);

        const res = await runEnroll({
          url: typeof values.url === "string" ? values.url : undefined,
          key: typeof values.key === "string" ? values.key : undefined,
          endpoint,
          model: model || undefined,
          name,
          displayName: typeof values["display-name"] === "string" ? values["display-name"] : undefined,
          vendor: typeof values.vendor === "string" ? values.vendor : undefined,
          family: typeof values.family === "string" ? values.family : undefined,
          protocol: typeof values.protocol === "string" ? values.protocol : undefined,
          accountId: typeof values["account-id"] === "string" ? values["account-id"] : undefined,
          mode,
          concurrency,
          onSample: printer,
        });

        const displaySavedPath = formatDisplayStorePath(res.baselinesPath);
        if (jsonMode) {
          process.stdout.write(
            JSON.stringify(
              {
                savedPath: displaySavedPath,
                model: {
                  id: res.model.id,
                  displayName: res.model.displayName,
                  vendor: res.model.vendor,
                  family: res.model.family,
                  cellCount: res.model.cellCount,
                  signatureSwatches: res.model.signatureSwatches,
                },
                usageSummary: res.collectResult.usageSummary,
              },
              null,
              2
            ) + "\n"
          );
        } else {
          process.stdout.write(
            "\n" +
              renderLibraryModelDetail(res.model, { locale, colorMode, theme, maxWidth: termWidth }) +
              "\n" +
              styleText(
                locale === "zh-CN"
                  ? `✓ 已保存自定义基线 "${res.model.id}" 到 ${displaySavedPath}\n`
                  : `✓ Saved custom baseline "${res.model.id}" to ${displaySavedPath}\n`,
                colorMode,
                { ...pal.success, bold: true }
              )
          );
        }
        return 0;
      }

      case "library": {
        const search = typeof values.search === "string" ? values.search : undefined;
        const show = typeof values.show === "string" ? values.show : undefined;
        const res = await runLibraryQuery({ search, show });

        if (show) {
          if (!res.selected) {
            throw new Error(
              locale === "zh-CN" ? `未找到模型: ${show}` : `Model not found in library: ${show}`
            );
          }
          if (jsonMode) {
            process.stdout.write(JSON.stringify(res.selected, null, 2) + "\n");
          } else {
            process.stdout.write(
              renderLibraryModelDetail(res.selected, { locale, colorMode, theme, maxWidth: termWidth }) + "\n"
            );
          }
          return 0;
        }

        if (jsonMode) {
          process.stdout.write(
            JSON.stringify(
              {
                count: res.models.length,
                models: res.models.map((m) => ({
                  id: m.id,
                  displayName: m.displayName,
                  vendor: m.vendor,
                  family: m.family,
                  sublineage: m.sublineage,
                  cellCount: m.cellCount,
                  signatureSwatches: m.signatureSwatches,
                  isCustom: Boolean(m.isCustom),
                })),
              },
              null,
              2
            ) + "\n"
          );
        } else {
          process.stdout.write(
            renderLibraryList(res.models, { locale, colorMode, theme, search, maxWidth: termWidth }) + "\n"
          );
        }
        return 0;
      }

      case "endpoint":
      case "endpoints": {
        const action = (positionals[1] || "list").toLowerCase();
        const storePath = getEndpointStorePath();

        if (action === "list" || action === "ls") {
          const store = await loadEndpointStore(storePath);
          const displayStorePath = formatDisplayStorePath(storePath);
          if (jsonMode) {
            process.stdout.write(
              JSON.stringify(
                {
                  path: displayStorePath,
                  displayPath: displayStorePath,
                  notice: getOfflineNoticeText(locale),
                  defaultEndpointId: store.defaultEndpointId,
                  count: store.endpoints.length,
                  endpoints: store.endpoints.map((ep) => ({
                    id: ep.id,
                    name: ep.name,
                    url: redactUrlCredentials(ep.url),
                    keyMasked: maskApiKey(ep.key),
                    hasKey: Boolean(ep.key),
                    protocol: ep.protocol,
                    defaultModel: ep.defaultModel ?? null,
                    isDefault: ep.id === store.defaultEndpointId,
                    createdAt: ep.createdAt,
                    updatedAt: ep.updatedAt,
                  })),
                },
                null,
                2
              ) + "\n"
            );
          } else {
            process.stdout.write(
              renderEndpointsList(
                {
                  endpoints: store.endpoints,
                  defaultEndpointId: store.defaultEndpointId,
                  storePath,
                },
                { locale, colorMode, theme, maxWidth: termWidth }
              ) + "\n"
            );
          }
          return 0;
        }

        if (action === "add" || action === "save" || action === "set") {
          const epName = positionals[2] || (typeof values.name === "string" ? values.name : "");
          const epUrl = typeof values.url === "string" ? values.url : "";
          if (!epName || !epUrl) {
            throw new Error(
              locale === "zh-CN"
                ? "endpoints add 需要端点名称与 --url，例如: hueprint endpoints add prod --url https://api.openai.com/v1 --key sk-..."
                : "endpoints add requires a name and --url, e.g. hueprint endpoints add prod --url https://api.openai.com/v1 --key sk-..."
            );
          }
          const saved = await upsertSavedEndpoint(
            {
              name: epName,
              url: epUrl,
              key: typeof values.key === "string" ? values.key : undefined,
              protocol: typeof values.protocol === "string" ? values.protocol : undefined,
              defaultModel: typeof values.model === "string" ? values.model : undefined,
              setDefault: Boolean(values.default),
            },
            storePath
          );
          const displaySavedPath = formatDisplayStorePath(saved.path);
          if (jsonMode) {
            process.stdout.write(
              JSON.stringify(
                {
                  path: displaySavedPath,
                  displayPath: displaySavedPath,
                  notice: getOfflineNoticeText(locale),
                  defaultEndpointId: saved.store.defaultEndpointId,
                  endpoint: {
                    id: saved.endpoint.id,
                    name: saved.endpoint.name,
                    url: redactUrlCredentials(saved.endpoint.url),
                    keyMasked: maskApiKey(saved.endpoint.key),
                    hasKey: Boolean(saved.endpoint.key),
                    protocol: saved.endpoint.protocol,
                    defaultModel: saved.endpoint.defaultModel ?? null,
                    isDefault: saved.endpoint.id === saved.store.defaultEndpointId,
                  },
                },
                null,
                2
              ) + "\n"
            );
          } else {
            process.stdout.write(
              styleText(
                locale === "zh-CN"
                  ? `✓ 已保存端点 "${saved.endpoint.name}" (${saved.endpoint.id}) 到 ${displaySavedPath}\n`
                  : `✓ Saved endpoint "${saved.endpoint.name}" (${saved.endpoint.id}) to ${displaySavedPath}\n`,
                colorMode,
                { ...pal.success, bold: true }
              ) +
                styleText(`  ℹ ${getOfflineNoticeText(locale)}\n`, colorMode, pal.accent)
            );
          }
          return 0;
        }

        if (action === "remove" || action === "rm" || action === "delete") {
          const targetName = positionals[2] || (typeof values.name === "string" ? values.name : "");
          if (!targetName) {
            throw new Error(
              locale === "zh-CN"
                ? "endpoints remove 需要指定端点名称或 ID"
                : "endpoints remove requires an endpoint name or ID"
            );
          }
          const res = await deleteSavedEndpoint(targetName, storePath);
          if (!res.deleted) {
            throw new Error(
              locale === "zh-CN" ? `未找到端点: ${targetName}` : `Saved endpoint not found: ${targetName}`
            );
          }
          if (jsonMode) {
            process.stdout.write(
              JSON.stringify(
                {
                  deleted: targetName,
                  path: formatDisplayStorePath(res.path),
                  defaultEndpointId: res.store.defaultEndpointId,
                  remainingCount: res.store.endpoints.length,
                },
                null,
                2
              ) + "\n"
            );
          } else {
            process.stdout.write(
              styleText(
                locale === "zh-CN"
                  ? `✓ 已从离线数据库移除端点 "${targetName}"\n`
                  : `✓ Removed endpoint "${targetName}" from offline database\n`,
                colorMode,
                { ...pal.success, bold: true }
              )
            );
          }
          return 0;
        }

        if (action === "default" || action === "use") {
          const targetName = positionals[2] || (typeof values.name === "string" ? values.name : "");
          if (!targetName) {
            throw new Error(
              locale === "zh-CN"
                ? "endpoints default 需要指定端点名称或 ID"
                : "endpoints default requires an endpoint name or ID"
            );
          }
          const res = await setDefaultEndpoint(targetName, storePath);
          if (!res.endpoint) {
            throw new Error(
              locale === "zh-CN" ? `未找到端点: ${targetName}` : `Saved endpoint not found: ${targetName}`
            );
          }
          if (jsonMode) {
            process.stdout.write(
              JSON.stringify(
                {
                  defaultEndpointId: res.endpoint.id,
                  name: res.endpoint.name,
                  path: formatDisplayStorePath(res.path),
                },
                null,
                2
              ) + "\n"
            );
          } else {
            process.stdout.write(
              styleText(
                locale === "zh-CN"
                  ? `✓ 已将 "${res.endpoint.name}" 设为默认离线端点\n`
                  : `✓ Set "${res.endpoint.name}" as default offline endpoint\n`,
                colorMode,
                { ...pal.success, bold: true }
              )
            );
          }
          return 0;
        }

        throw new Error(
          locale === "zh-CN"
            ? `未知 endpoints 操作 "${action}"，支持: list | add | remove | default`
            : `Unknown endpoints action "${action}". Expected: list | add | remove | default`
        );
      }

      case "about": {
        const about = getAboutInfo(locale);
        const dataDir = getHueprintHome();
        const displayDataDir = formatDisplayStorePath(dataDir);
        if (jsonMode) {
          process.stdout.write(
            JSON.stringify(
              {
                version: VERSION,
                author: "Kirarin",
                email: "kirarin@kirarin.dev",
                doi: "10.5281/zenodo.24340930",
                license: "MIT",
                dataDir: displayDataDir,
                displayDataDir,
                title: about.title,
                lines: [about.authorLine, about.doiLine, about.licenseLine],
                privacyNotice: about.privacyLine,
              },
              null,
              2
            ) + "\n"
          );
        } else {
          process.stdout.write(
            renderAboutPage({
              locale,
              version: VERSION,
              colorMode,
              theme,
              maxWidth: termWidth,
              dataDir,
            }) + "\n"
          );
        }
        return 0;
      }

      case "web": {
        const port = values.port ? Number(values.port) : 4173;
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          throw new Error(
            locale === "zh-CN"
              ? `无效的端口号 "${String(values.port)}"，应为 0–65535 整数`
              : `Invalid --port "${String(values.port)}". Expected integer 0–65535`
          );
        }
        const host = typeof values.host === "string" ? values.host.trim() : "127.0.0.1";
        const noOpen = Boolean(values["no-open"]);
        const hostLower = host.toLowerCase();
        const isLoopbackHost =
          hostLower === "127.0.0.1" || hostLower === "localhost" || hostLower === "::1";
        if (!isLoopbackHost) {
          process.stderr.write(
            styleText(
              locale === "zh-CN"
                ? `[安全警告] 正在绑定非本地回环地址 (${host})：WebUI 无网络身份认证，同一网络内主机可访问已保存端点。\n`
                : `[Security Warning] Binding to non-loopback host (${host}): WebUI has no network auth; saved endpoints are reachable on this interface.\n`,
              colorMode,
              { ...pal.warning, bold: true }
            )
          );
        }

        const { startServer } = await import("../server/index.js");
        const handle = await startServer({
          port,
          host,
          open: !noOpen,
          locale,
        });
        process.stdout.write(
          styleText(
            locale === "zh-CN"
              ? `影色舞 HuePrint WebUI 已启动: ${handle.url}\n`
              : `HuePrint WebUI listening at ${handle.url}\n`,
            colorMode,
            { ...pal.success, bold: true }
          )
        );
        // Keep process alive until SIGINT/SIGTERM while HTTP server listens
        await new Promise<void>((resolve) => {
          const done = () => {
            handle.server.close(() => resolve());
          };
          process.once("SIGINT", done);
          process.once("SIGTERM", done);
        });
        return 0;
      }

      default:
        throw new Error(
          locale === "zh-CN"
            ? `未知子命令 "${subcommand}"，运行 hueprint --help 查看用法。`
            : `Unknown command "${subcommand}". Run hueprint --help for usage.`
        );
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const cliSecrets = [
      typeof values.key === "string" ? values.key : undefined,
      typeof values["a-key"] === "string" ? values["a-key"] : undefined,
      typeof values["b-key"] === "string" ? values["b-key"] : undefined,
      typeof values["account-id"] === "string" ? values["account-id"] : undefined,
    ];
    const safeMsg = redactSecrets(sanitizeTerminalText(rawMsg, true), cliSecrets);
    if (jsonMode) {
      process.stdout.write(JSON.stringify({ error: safeMsg, exitCode: 1 }, null, 2) + "\n");
    } else {
      process.stderr.write(styleText(`Error: ${safeMsg}\n`, colorMode, { ...pal.danger, bold: true }));
    }
    return 1;
  }
}

function checkIsEntrypoint(): boolean {
  if (typeof process === "undefined" || !Array.isArray(process.argv) || !process.argv[1]) {
    return false;
  }
  try {
    const resolved = fs.realpathSync(process.argv[1]);
    if (import.meta.url === pathToFileURL(resolved).href) {
      return true;
    }
  } catch {
    // ignore realpath errors
  }
  return (
    process.argv[1].endsWith("/cli/index.js") ||
    process.argv[1].endsWith("\\cli\\index.js") ||
    process.argv[1].endsWith("/cli/index.ts") ||
    process.argv[1].endsWith("\\cli\\index.ts")
  );
}

if (checkIsEntrypoint()) {
  main().then(
    (code) => {
      process.exit(code);
    },
    (err) => {
      const msg = redactSecrets(sanitizeTerminalText(err instanceof Error ? err.message : String(err), true));
      process.stderr.write(`Fatal error: ${msg}\n`);
      process.exit(1);
    }
  );
}
