# AgentsChat

WeChat-style Windows desktop multi-agent collaboration app built with Electron, React 19, TypeScript, Tailwind CSS, and SQLite (`D:\Agents\AgentsChat`).

## Features

- **Automatic Windows Registry & Local CLI Discovery**: Zero-token installation/first-launch Windows Registry scan + startup health inspector for `codex`, `agy`, and `dsh`, plus manual folder verification (`--version` probe).
- **WeChat-Style Multi-Agent Group & 1-on-1 DM**: 3-column desktop UI with composite 4/9-grid group avatars, live quota sidebar, collapsible Group Info Drawer, `@mention` autocomplete, reply quotes, collapsible thinking/tool-call cards, Markdown rendering, local DM Bridge (`agentschat-dm.mjs`), and Light/Dark themes.
- **Multi-Agent Orchestration & Safety Guardrails**: `@点名` (`mention`), `自由互聊` (`auto_discuss` with `maxAutoTurns` cap and `继续讨论 2 轮`), `圆桌轮流` (`round_robin`), and `流水线` (`pipeline`) modes; incremental `last_read_seq` group context sync; read-only default sandbox; and instant Stop-All process tree termination.

## Commands

```bash
pnpm install
pnpm dev
pnpm typecheck
pnpm test
pnpm build
pnpm pack
```
