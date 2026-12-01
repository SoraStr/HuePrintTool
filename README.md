# HuePrint

**Color-preference model consistency detection tool (中文名：影色舞).**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](package.json)

Is your API endpoint really serving the model you paid for—or silently swapping, downgrading, or routing it elsewhere? **HuePrint** verifies LLM API identities in seconds using 30–60 ultra-short color probes (~1¢), zero logprobs, zero model weights, and zero runtime dependencies.

[中文文档 (README-ZH.md)](README-ZH.md)

---

## Quick Start

```bash
# 1. Launch interactive truecolor TUI (in a TTY terminal)
npx github:SoraStr/HuePrintTool

# 2. Launch the local Darkroom Proof Web UI (auto-opens http://127.0.0.1:4173)
npx github:SoraStr/HuePrintTool web

# 3. Try an instant offline demo with zero API key (match | swap | downgrade | drift)
npx github:SoraStr/HuePrintTool demo swap
```

> On npm v12+ (Node 24+), pass `--allow-git=all` (`npx --allow-git=all github:SoraStr/HuePrintTool ...`), or clone locally and run `npm install && npm run build && npm link` to expose the `hueprint` command directly.

---

## How HuePrint Works

Different LLM checkpoints encode distinct, stable color preferences across semantic and unconstrained prompts—forming a behavioral **Color DNA**.

1. **Color DNA Swatch Strip**: HuePrint sends 30–60 compact color prompts (e.g., *favorite color*, *warm sunset*, *deep ocean*, *midnight sky*) or stealth UI/CSS design-token prompts (`stealth` mode) and parses `#RRGGBB` / `R,G,B` codes alongside syntax and reasoning side-channels.
2. **3D RGB100 Point Cloud**: Every valid color is projected into normalized `RGB100` space (`100 × RGB / 255` on `[0, 100]^3`). Instead of brittle exact-string matching, HuePrint measures continuous 3D geometric distance using **regularized unbiased U-energy** (`u_reg_clipped`) and **regularized V-energy** (`energy_reg`), plus JSD and Bures-Wasserstein $W_2$ metrics.
3. **Threshold Gauge**: Observed distance is evaluated against frozen empirical cutoffs (`B10_stage1`, `B10_stage2`, `B3v3`, `B6v6`) calibrated to separate genuine endpoints from impostors, producing a 0–100 match score and plain-language verdict (`match`, `suspicious`, `mismatch`, or `unknown`).
4. **Two-Stage Confirm**: When a 30-call Stage-1 screen lands in the borderline zone (`suspicious`), HuePrint automatically (or on demand) collects +30 Stage-2 confirmation calls (`--stage2 auto`) to cut false alarms without wasting tokens on clear matches or mismatches.
5. **200-Model Reference Library**: Ships offline with 200 canonical models across OpenAI, Anthropic, Google (including Gemini 4 Carbon, Hydrogen, Argon, Neon), Meta Llama, DeepSeek, Qwen, Mistral, NVIDIA Nemotron, xAI Grok, MiniMax, Zhipu GLM, Moonshot Kimi, ByteDance Seed, Xiaomi MiMo, Tencent Hunyuan, Baidu ERNIE, StepFun, Upstage, Cohere, Amazon, and Granite—plus support for enrolling custom baselines (`enroll`).

---

## CLI Commands & Flags

### Subcommands

| Command | Description |
| --- | --- |
| `hueprint` | Launch interactive truecolor terminal UI (TTY) |
| `hueprint check --model <name>` | Verify a live API endpoint against the reference library |
| `hueprint compare --a-model <m1> --b-model <m2>` | Compare two endpoints (A/B or before/after drift check) |
| `hueprint demo [match\|swap\|downgrade\|drift]` | Replay authentic held-out verification scenarios offline |
| `hueprint enroll --model <m> --name <id>` | Sample an endpoint and save a custom reference baseline |
| `hueprint library [--search <q>] [--show <id>]` | Browse or inspect the 200-model fingerprint library |
| `hueprint endpoints [list\|add\|remove\|default]` | Manage local offline endpoints & API keys (`~/.hueprint/endpoints.json`, shared with TUI & WebUI) |
| `hueprint web [--port 4173] [--host 127.0.0.1]` | Start the local HTTP/SSE server and Web UI |

### Common Options

- `--url <url>`: API base URL (fallback: saved default endpoint / `HUEPRINT_BASE_URL` / `OPENAI_BASE_URL`)
- `--key <key>`: API key (fallback: saved default endpoint / `HUEPRINT_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `OPENROUTER_API_KEY` / `CF_API_TOKEN`)
- `--endpoint <name>`: Reference a saved offline endpoint by name or ID
- `--model <model>`: Model ID — the literal `model` parameter sent to the endpoint (e.g., `gw-gpt-6-astra`, `gpt-6.2-astra`)
- `--claimed <id>`: Claimed baseline model ID to audit against; when omitted, auto-bound from `--model` via library IDs and aliases
- `--ref <id>`: Legacy alias of `--claimed`
- `--protocol <proto>`: `auto` (Auto Detect) | `openai-chat` (OpenAI Chat Completions, alias `openai`) | `openai-responses` (OpenAI Responses, alias `responses`) | `anthropic-messages` (Anthropic Messages, alias `anthropic`) | `cloudflare` (Cloudflare Workers AI)
- `--account-id <id>`: Cloudflare account ID (env fallback: `CF_ACCOUNT_ID`)
- `--mode <mode>`: `quick` (30 calls) | `standard` (60 calls) | `deep` (120 calls, 4 languages) | `stealth` (32 implicit CSS/JSON calls)
- `--stage2 <auto|off>`: Auto-run Stage-2 confirmation calls when Stage-1 is borderline (default: `auto`)
- `--concurrency <n>`: Max concurrent probe requests (default: `6`)
- `--save-report <path>`: Save full JSON verification report (API keys are automatically redacted)
- `--lang <zh|en>`: Output language (`zh` or `en`; env fallback: `HUEPRINT_LANG`, `LANG`)
- `--theme <auto|light|dark>`: Terminal color theme (env fallback: `HUEPRINT_THEME`)
- `--json`: Emit machine-readable JSON output
- `--instant`: Skip simulated streaming delay in `demo` mode
- `-h, --help` / `-v, --version`: Show help or version (`1.0.0`)

For `compare`, pass `--a-url`, `--a-key`, `--a-model`, `--a-protocol` and `--b-url`, `--b-key`, `--b-model`, `--b-protocol`.
For `web`, pass `--port <n>`, `--host <addr>`, `--no-open`.

### Exit Codes

- `0`: Verified match / same model / success
- `2`: Suspicious / borderline drift / unknown model
- `3`: Mismatch / model swap or downgrade / different model
- `1`: Invalid arguments or runtime error

---

## Examples

```bash
# Verify an OpenAI-compatible endpoint
hueprint check \
  --url https://openrouter.ai/api/v1 \
  --key "$OPENROUTER_API_KEY" \
  --model openai/gpt-4o \
  --mode quick

# Stealth check using implicit CSS/JSON design-token probes
hueprint check --model anthropic/claude-sonnet-5 --mode stealth --lang en

# Compare two providers serving the same declared model
hueprint compare \
  --a-url https://api.provider-a.example/v1 --a-key "$KEY_A" --a-model deepseek/deepseek-v3.2 \
  --b-url https://api.provider-b.example/v1 --b-key "$KEY_B" --b-model deepseek/deepseek-v3.2

# Enroll a custom fine-tuned model baseline
hueprint enroll --url http://127.0.0.1:8000/v1 --model my-finetune --name org/my-finetune-v1
```

---

## License & Academic Attribution

- **Software (`src/`, `scripts/`, `tests/`)**: [MIT License](LICENSE) — Copyright (c) 2026 Kirarin.
- **Reference Library, Threshold Baselines & Documentation (`data/`, `README*.md`)**: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

If you use HuePrint in research or production auditing, please cite the HuePrint protocol (`rgb100_v1_20261111`):

> Xiguan He and Siqi Li. *"Talk Is Cheap, Show Me Your Colors: Low-Budget Consistency Auditing for Aggregated LLM Services."* HuePrint Technical Report / Preprint (2026).
