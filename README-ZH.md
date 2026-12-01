# 影色舞 HuePrint

**基于色彩偏好的模型一致性检测工具。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](package.json)

你调用的 API 背后真的运行着你付费购买的模型吗——还是被悄悄偷换、同家族降级、或路由到了其他后端？**影色舞（HuePrint）** 无需权重访问、无需 logprobs、零运行时依赖，仅用 30–60 次超短色彩探针（成本约 1 美分）即可在数秒内完成黑盒模型一致性检测。

[English Documentation (README.md)](README.md)

---

## 快速开始

```bash
# 1. 启动全彩交互式终端 TUI（在 TTY 终端中）
npx github:SoraStr/HuePrintTool

# 2. 启动本地 WebUI 控制台（自动打开 http://127.0.0.1:4173）
npx github:SoraStr/HuePrintTool web

# 3. 无需 API Key，一键回放真实留出集演示场景（match | swap | downgrade | drift）
npx github:SoraStr/HuePrintTool demo swap
```

> 若使用 npm v12+（Node 24+），请添加 `--allow-git=all` 参数（如 `npx --allow-git=all github:SoraStr/HuePrintTool ...`）；也可本地克隆后执行 `npm install && npm run build && npm link` 直接使用 `hueprint` 命令。

---

## 工作原理

不同的大语言模型检查点在自由选色与语义锚点提示词上，会形成稳定且可区分的**色彩 DNA（Color DNA）**行为指纹：

1. **Color DNA 色卡条带**：HuePrint 向目标接口发送 30–60 次轻量级色彩探针（如 *偏好颜色*、*温暖日落*、*深海色调*、*午夜星空*），或采用伪装成前端 CSS/JSON 设计变量的隐蔽探针（`stealth` 模式），通过 Parser 3.0 提取 `#RRGGBB` / `R,G,B` 数值与语法/思考链侧信道特征。
2. **3D RGB100 点云几何空间**：所有有效颜色都会投影至归一化 `[0, 100]^3` 的 `RGB100` 空间（`100 × RGB / 255`）。HuePrint 不依赖脆弱的精确字符串匹配，而是使用**正则化无偏 U 统计量能量距离**（`u_reg_clipped`）与**正则化 V 能量距离**（`energy_reg`）度量连续三维分布差异，并辅以 JSD 与 Bures-Wasserstein $W_2$ 指标。
3. **阈值标尺仪表盘**：实测距离将与离线冻结的经验阈值（`B10_stage1`、`B10_stage2`、`B3v3`、`B6v6`）比对，生成 0–100 匹配度评分与通俗易懂的判定结论（`match` 一致、`suspicious` 可疑临界、`mismatch` 不符、`unknown` 未收录）。
4. **两阶段自动复核（Two-Stage Confirm）**：当 30 次调用的 Stage-1 初筛落入临界区间时，HuePrint 可自动（`--stage2 auto`）追加 30 次 Stage-2 复核采样，在几乎不增加正常请求开销的前提下大幅压低误报率。
5. **200 个内置参考模型库**：内置 200 个规范模型指纹（覆盖 OpenAI、Anthropic、Google（含 Gemini 4 Carbon / Hydrogen / Argon / Neon）、Meta Llama、DeepSeek、Qwen、Mistral、NVIDIA Nemotron、xAI Grok、MiniMax、智谱 GLM、月之暗面 Kimi、字节跳动 Seed、小米 MiMo、腾讯混元 Hunyuan、百度 ERNIE、StepFun、Upstage、Cohere、Amazon、Granite 等），支持通过 `enroll` 录入自定义基线。

---

## CLI 命令与参数

### 子命令

| 命令 | 说明 |
| --- | --- |
| `hueprint` | 启动全彩交互式终端 TUI（TTY） |
| `hueprint check --model <name>` | 对单个在线 API 接口进行身份验真 |
| `hueprint compare --a-model <m1> --b-model <m2>` | 对比两个接口的行为指纹（A/B 测试或漂移检测） |
| `hueprint demo [match\|swap\|downgrade\|drift]` | 离线回放 4 个真实留出集验真场景 |
| `hueprint enroll --model <m> --name <id>` | 采样并保存自定义参考基线 |
| `hueprint library [--search <q>] [--show <id>]` | 检索或查看 200 个内置模型指纹 |
| `hueprint endpoints [list\|add\|remove\|default]` | 管理本地离线端点与 API Key（`~/.hueprint/endpoints.json`，与 TUI / WebUI 共享） |
| `hueprint web [--port 4173] [--host 127.0.0.1]` | 启动本地 HTTP/SSE 服务与 WebUI |

### 常用参数

- `--url <url>`：API Base URL（回退读取已保存默认端点 / `HUEPRINT_BASE_URL` / `OPENAI_BASE_URL`）
- `--key <key>`：API Key（回退读取已保存默认端点 / `HUEPRINT_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `OPENROUTER_API_KEY` / `CF_API_TOKEN`）
- `--endpoint <name>`：引用已保存的本地离线端点名称或 ID
- `--model <model>`：模型 ID —— 实际发给接口的 `model` 参数（如 `gw-gpt-6-astra`、`gpt-6.2-astra`）
- `--claimed <id>`：声称模型 —— 用于比对的指纹库基线 ID；省略时按库内 ID 与别名从 `--model` 自动绑定
- `--ref <id>`：`--claimed` 的旧别名
- `--protocol <proto>`：`auto`（自动识别）| `openai-chat`（OpenAI Chat Completions，别名 `openai`）| `openai-responses`（OpenAI Responses，别名 `responses`）| `anthropic-messages`（Anthropic Messages，别名 `anthropic`）| `cloudflare`（Cloudflare Workers AI）
- `--account-id <id>`：Cloudflare 账户 ID（环境变量回退：`CF_ACCOUNT_ID`）
- `--mode <mode>`：`quick`（30 次）| `standard`（60 次）| `deep`（120 次，四语全量）| `stealth`（32 次隐式 CSS/JSON 探针）
- `--stage2 <auto|off>`：Stage-1 临界时自动追加对应模式的 Stage-2 复核（默认：`auto`）
- `--concurrency <n>`：并发请求数（默认：`6`）
- `--save-report <path>`：保存完整 JSON 验真报告（自动脱敏 API Key）
- `--lang <zh|en>`：输出语言（`zh` 或 `en`；环境变量回退：`HUEPRINT_LANG`、`LANG`）
- `--theme <auto|light|dark>`：终端配色主题（环境变量回退：`HUEPRINT_THEME`）
- `--json`：输出纯 JSON 结构化结果
- `--instant`：`demo` 模式下跳过流式回放延迟
- `-h, --help` / `-v, --version`：显示帮助或版本号（`1.0.0`）

`compare` 子命令使用 `--a-url`、`--a-key`、`--a-model`、`--a-protocol` 与 `--b-url`、`--b-key`、`--b-model`、`--b-protocol`。
`web` 子命令支持 `--port <n>`、`--host <addr>`、`--no-open`。

### 退出码

- `0`：验证一致 / 同一模型 / 执行成功
- `2`：可疑 / 临界漂移 / 参考库未收录模型
- `3`：检测到模型不符（跨模型偷换或同家族降级）/ 不同模型
- `1`：参数错误或运行异常

---

## 使用示例

```bash
# 验真 OpenAI 兼容接口
hueprint check \
  --url https://openrouter.ai/api/v1 \
  --key "$OPENROUTER_API_KEY" \
  --model openai/gpt-4o \
  --mode quick

# 使用隐蔽前端 CSS/JSON 探针模式进行检测
hueprint check --model anthropic/claude-sonnet-5 --mode stealth --lang zh

# 对比两个不同供应商提供的同名模型是否存在差异
hueprint compare \
  --a-url https://api.provider-a.example/v1 --a-key "$KEY_A" --a-model deepseek/deepseek-v3.2 \
  --b-url https://api.provider-b.example/v1 --b-key "$KEY_B" --b-model deepseek/deepseek-v3.2

# 为私有微调模型录入自定义基线
hueprint enroll --url http://127.0.0.1:8000/v1 --model my-finetune --name org/my-finetune-v1
```

---

## 开源协议与学术引用

- **软件代码（`src/`、`scripts/`、`tests/`）**：采用 [MIT License](LICENSE) 开源协议，Copyright (c) 2026 Kirarin。
- **内置参考指纹库、阈值基线与文档（`data/`、`README*.md`）**：采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 协议。

如果您在科研或生产环境审计中使用了 HuePrint（协议版本 `rgb100_v1_20261111`），请引用：

> Xiguan He and Siqi Li. *"Talk Is Cheap, Show Me Your Colors: Low-Budget Consistency Auditing for Aggregated LLM Services."* HuePrint Technical Report / Preprint (2026).
