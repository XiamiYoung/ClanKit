# ClanKit · Official Website: [clankit.app](https://clankit.app/)

**English** | [简体中文](./README.zh-CN.md)

A local-first, multi-LLM desktop workspace for chat, agent collaboration, and tool orchestration.

Built with Electron and Vue 3. Runs Anthropic, OpenRouter, OpenAI-compatible, DeepSeek, Google, and any custom provider you wire up — side by side, in the same app.

---

## New in 1.1 — put Claude Code and Codex on the same team

![Claude Code, Codex and ClanKit's built-in agent working in one group chat (illustration)](./docs/screenshots/en/agent_team.png)

*Illustration with a simulated conversation.*

Bring Claude Code and Codex into ClanKit as agents of their own, next to the built-in ones, and let them work on the same task:

- **One group chat** — Claude Code, Codex and ClanKit's agents share the conversation, so nobody copies results between windows.
- **Delegate and hand off with `@`** — give each agent its part. They can work side by side, or pass the result on for review.
- **Your folder, your call** — they work in the folder you choose for the chat, and permission requests are answered right there.

Requires Claude Code or Codex installed and signed in on your computer.

---

<!-- evals:start -->
## Evaluation

Changes to agent behaviour are checked with synthetic cases sent through the app's real pipeline. Latest result (`gpt-6.1-terra`, 2026-11-30, 4 of them rerun on top of an earlier run): **85 / 85** passed.

[![Pass rate per category across runs](./evals/publish/trend.svg)](https://clankit.app/evals/dashboard/)

A dashed step means cases or grading rules changed there.

| Category | Passed |
| --- | --- |
| Chat | 17 / 17 |
| Tools | 16 / 16 |
| History | 15 / 15 |
| Group chat | 14 / 14 |
| Productivity | 18 / 18 |
| Entry points | 5 / 5 |

<a href="https://clankit.app/evals/dashboard/"><kbd>Open the evaluation dashboard</kbd></a>

[Evaluation guide](./evals/README.md)
<!-- evals:end -->

---

## Demo

<a href="https://youtu.be/CFOSY6yZ54o" title="Watch the ClanKit demo on YouTube">
  <img src="./docs/screenshots/en/en_video_thumb.png" alt="Watch the ClanKit demo on YouTube" width="720">
</a>

> Prefer Bilibili? See the [Chinese README](./README.zh-CN.md#demo).

---

## Features

### Meet your agents. Shape every detail.

![Agent roster](./docs/screenshots/en/agents_en.png)

A roster on one side, full anatomy on the other — every part configurable. Browse every persona at a glance: pinned favourites, recents, and the full library. Switch in one tap.

### Configure every part — visually.

![Agent body view](./docs/screenshots/en/agent_custom_creation_en.png)

Brain · model · voice · memory · skills · tools · MCP · RAG. Click any body part on the anatomy view to jump straight to its config — no buried menus.

### Understand the person, not just the words.

![Persona analysis](./docs/screenshots/en/analysis_2.png)

Once you import a digital twin, persona analysis surfaces values, decision style, emotional tells, recurring concerns, even relationship dynamics. Every claim links back to evidence in the original messages.

### Role-play.

![Role-play](./docs/screenshots/en/roleplay2_en.png)

Drop fictional personas into your own life — and watch the chaos. Mix invented characters with your own user profile, then let them gossip across timelines. Pure absurd-comedy fuel: script ideas, role-play sessions, party games at 2am.

### Pick up the phone and talk to your agent.

![Voice call](./docs/screenshots/en/audio_call_en.png)

Real-time voice for hands-free work. Brainstorm on a walk, dictate a report, run a code review while cooking. Local STT, LLM streaming, on-device synthesis. Push-to-talk or continuous live call mode, group voice with multiple agents on one call, and a searchable transcript that stays after the call.

### One Markdown, two homes that stay in sync.

![Obsidian sync](./docs/screenshots/en/aidoc_obsidian_en.png)

Author drafts inside ClanKit, or open your existing Obsidian vault — same files, same folders, two-way sync. Edit on either side and the other catches up.

### New in 1.0 — your documents become a wiki.

![Wiki overview](./docs/screenshots/en/wiki_overview_en.png)

Drop source files into your AI Doc folder and run **Sync wiki**: ClanKit writes linked wiki pages in the languages you choose. Read them in a dedicated Wiki window with search, a multi-level topic tree built on demand, an outline, backlinks and the sources behind every page.

![Wiki article](./docs/screenshots/en/wiki_article_en.png)

### New in 1.0 — see how your knowledge connects.

![3D knowledge graph](./docs/screenshots/en/graph_3d_en.png)

Explore pages and source files as a 3D graph, colored by topic, with the best-connected pages glowing.

![2D topic map](./docs/screenshots/en/graph_2d_en.png)

Switch to 2D for a topic map: each topic gets its own region sized by how much you know about it, source files are squares, and ringed pages bridge three or more other topics. Hover a node to see only its direct links; click it to open the page.

### Focus mode — just you, the page, and an agent on call.

![Focus mode](./docs/screenshots/en/focus_mode_en.png)

Hide the navigation, the chat, every panel — the writing surface takes over the screen, and any agent stays one keystroke away.

---

## Highlights

**Chat & agents**
- Multi-provider, multi-model — per-chat and per-agent model override
- Multi-agent system with distinct personas, skills, and tools per agent
- Group chat with multi-agent collaboration and `@mention` routing
- Claude Code and Codex as agents, working alongside built-in ones in the same chat
- Full per-agent isolation: prompts, skills, MCP servers, HTTP tools, RAG context

**Tool use & automation**
- Agentic tool-use loop (filesystem, shell, git, web, data processing, planning)
- MCP server integration
- HTTP tools (bring your own REST endpoints as first-class tools)
- Code tools: your own JavaScript, run in a sandbox with a time limit and the same approval flow as shell commands
- Voice pipeline (STT / TTS with usage accounting)

**Knowledge & content**
- RAG workflows with local vector storage and hybrid search
- Skills system (local filesystem + remote skill hub)
- AI docs workspace (markdown + office/drawing helpers)
- AI Wiki generated from your source documents, with topic classification and a dedicated reading window
- 3D and 2D knowledge graph
- AI news view with configurable feed aggregation

**Platform**
- Windows and macOS installers
- Local-first — your chats, agents, knowledge base, and API keys live on disk. The only network calls are the ones you configure (provider APIs, MCP servers) plus a single anonymous install ping you can opt out of in the setup wizard or in Config → Security
- Built-in i18n (English / Chinese)

---

## Installation

### Pre-built installers

Download the latest release from the [Releases](../../releases) page:

- **Windows:** `.exe` installer (NSIS)
- **macOS:** `.dmg` (Intel + Apple Silicon)

### From source

```bash
git clone https://github.com/XiamiYoung/ClanKit.git
cd ClanKit
npm install
npm run dev
```

This starts Vite and launches Electron. Renderer changes hot-reload; changes under `electron/` require restarting the app.

**Requirements:** Node.js 18+, npm.

> **Optional backend services.** ClanKit ships with an optional cloud account / telemetry backend hosted at `api.clankit.app`. When building from source, you don't need it — the app runs in **guest mode** with all core features (chat, agents, MCP, knowledge base, voice) available locally. To opt out completely, leave `electron/build-config.dev.json` empty or absent (see `electron/build-config.example.json` for the schema).

---

## Quick Start

1. Launch the app.
2. Open **Config** → **Providers** and add at least one provider (Anthropic, OpenRouter, OpenAI, etc.) with its API key. Or choose a subscription: Claude Code, Codex or ChatGPT, no API key needed.
3. Pick a default model.
4. Go to **Chats** and start a conversation.

All credentials are stored locally in `config.json` (see [Data location](#data-location) below). They never leave your machine unless you explicitly call a provider.

---

## Scripts

| Command              | What it does                                          |
| -------------------- | ----------------------------------------------------- |
| `npm run dev`        | Start Vite dev server and launch Electron             |
| `npm test`           | Run the Vitest suite                                  |
| `npm run build`      | Build the renderer into `dist/`                       |
| `npm run preview`    | Preview the built renderer in a browser               |
| `npm run electron`   | Launch Electron against the current build / dev setup |
| `npm run dist:win`   | Package a Windows NSIS installer into `dist-release/` |
| `npm run dist:mac`   | Package a macOS DMG into `dist-release/`              |
| `npm run dist:all`   | Package both Windows and macOS                        |

---

## Building Installers

The dist scripts compile Electron main-process JS to V8 bytecode before packaging, then restore the source files:

```bash
npm run dist:win    # Windows NSIS installer
npm run dist:mac    # macOS DMG
npm run dist:all    # Both
```

On Windows without a code-signing certificate, skip signing to avoid symlink errors:

```bash
set CSC_IDENTITY_AUTO_DISCOVERY=false && npm run dist:win
```

Each dist command runs: (1) `vite build` — build the Vue renderer, (2) `electron-builder` — package the app (asar with JS source).

---

## Releases

Pushing a version tag triggers GitHub Actions to build installers for Windows and macOS and publish them as a GitHub Release:

```bash
npm version patch
git push && git push --tags
```

---

## Data Location

Default user data directory:

- **Windows:** `%APPDATA%\clankit\data`
- **macOS:** `~/Library/Application Support/clankit/data`
- **Linux:** `~/.config/clankit/data`

Override via the `CLANKIT_DATA_PATH` environment variable (set it in your shell before launching the app, e.g. `set CLANKIT_DATA_PATH=... && npm run dev` on Windows or `CLANKIT_DATA_PATH=... npm run dev` on macOS/Linux).

Typical files inside the data directory:

- `config.json` — app settings, providers, model defaults
- `agents.json` — agent definitions
- `tools.json` — HTTP tool definitions
- `mcp-servers.json` — MCP server config
- `knowledge.json` — knowledge-base index
- `chats/index.json`, `chats/<id>.json` — chat metadata and transcripts

Other runtime path settings (`skillsPath`, `DoCPath`, `artifactPath`) live in `config.json`.

---

## Routes

The app uses hash-based routing for Electron compatibility:

`/chats`, `/agents`, `/skills`, `/knowledge`, `/mcp`, `/tools`, `/notes`, `/tasks`, `/ai-tasks`, `/news`, `/auth`, `/config`

---

## Project Layout

```
ClanKit/
├── electron/              # Main process (Node.js, CommonJS)
│   ├── main.js            # App bootstrap
│   ├── preload.js         # contextBridge API surface
│   ├── ipc/               # IPC handlers (18 modules)
│   ├── agent/             # Agent loop, model clients, tools, MCP
│   ├── im-bridge/         # External IM bridges
│   └── ...
├── src/                   # Vue renderer (ES modules)
│   ├── views/             # Pages
│   ├── components/        # Chat UI, layout, common controls
│   ├── composables/       # useSendMessage, useChunkHandler, etc.
│   ├── stores/            # Pinia stores
│   ├── services/          # storage.js — IPC abstraction
│   └── i18n/              # Locale dictionaries
├── build/icons/           # App icons for packaging
└── scripts/               # Build and runtime scripts
```

Deeper architecture, IPC protocol, agent execution pipeline, and collaboration loop invariants live in source comments next to the code (`electron/agent/agentLoop.js`, `electron/ipc/agent.js`, `src/composables/useChunkHandler.js`).

---

## Tech Stack

Electron 31 · Vue 3.4 (Composition API) · Pinia 2 · Vue Router 4 · Vite 5 · Tailwind CSS 3.4 · Marked + highlight.js + DOMPurify · TipTap · Babylon.js.

---

## Development Notes

- Renderer changes support Vite HMR.
- Changes under `electron/` require restarting the app process (no Electron hot-reload).
- All new UI strings must go through the i18n dictionary (`src/i18n/index.js`); code and comments are English-only.
- Hash-based routes only — do not use history-mode routing.

---

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for how to propose changes, the license terms attached to contributions, and the project's coding conventions.

For security vulnerabilities, please **do not** open a public issue — see [SECURITY.md](./SECURITY.md) for the private disclosure channel.

---

## Acknowledgements

- **Speech DNA / persona-extraction pipeline** — the design under `electron/agent/chatImport/` (Speech DNA extractor, persona builder, claim/evidence flow) is inspired by [Nuwa-Skill](https://github.com/alchaincyf/nuwa-skill/tree/main).

---

## License

ClanKit is open source under the [Apache License 2.0](./LICENSE).

You are free to use, modify, and redistribute this software, including for commercial purposes, under the terms of the license. The "ClanKit" name and logo are trademarks and are not covered by the license — see Section 6 of the LICENSE file and the [NOTICE](./NOTICE) file.
