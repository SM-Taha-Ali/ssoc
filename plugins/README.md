# SSOC Plugins & Dynamic Intelligence Operations Guide

## Architecture
1. **Host Plugin** (`plugins/ssoc`, `plugins/ssoc-claude`, `plugins/ssoc-antigravity`): Thin, stable operating shell with 9 skills, remote MCP config, safety boundaries, and branding. **No secrets, no API keys, no source code.**
2. **SSOC Intelligence** (`intelligence/`): Versioned, canonical reviewed sales playbooks with SHA-256 digests (`intelligence/manifest.json`) bundled into `packages/contracts/spec/intelligence.json`.
3. **SSOC Runtime** (`apps/api`, `packages/services`, `packages/mcp`, `packages/storage`): OAuth 2.1, tenant isolation, persistent MongoDB state, `ssoc_playbook` dynamic retrieval, compatibility checks, version pinning, and auditability.

## Host Artifacts
| Host | Marketplace / Manifest | Downloadable Archive |
|---|---|---|
| ChatGPT / Codex | `.agents/plugins/marketplace.json` + `plugins/ssoc/.codex-plugin/plugin.json` + `.mcp.json` | `/plugins/ssoc-codex.zip` |
| Claude / Claude Code | `.claude-plugin/marketplace.json` + `plugins/ssoc-claude/.claude-plugin/plugin.json` + `.mcp.json` | `/plugins/ssoc-claude.zip` |
| Google Antigravity | `plugins/ssoc-antigravity/plugin.json` + `mcp_config.json` + `rules/AGENTS.md` | `/plugins/ssoc-antigravity.zip` |
| Skills-only fallback | `skills/<name>/SKILL.md` | `/plugins/ssoc-skills-bundle.zip` |

Build for another environment without editing generated files:
```bash
node scripts/plugins.mjs build --env=staging
node scripts/plugins.mjs build --url=https://ssoc.quminai.com/mcp
```

## How to publish a future methodology update
1. Edit the canonical Markdown in `intelligence/playbooks/<id>/PLAYBOOK.md` and bump its semver `version` and `changelog`.
2. Bump `release` in `intelligence/release.json` (keep `minPluginVersion` unchanged unless a native plugin update is genuinely required).
3. Run `npm run intelligence:build && npm run release:verify`.
4. Commit and push to `main`. Vercel deploys automatically.
5. The next compatible AI session retrieves the new version automatically via `ssoc_playbook` — **zero reinstall, zero skill re-upload, zero OAuth reconnect.**

## How to roll back an intelligence release
1. `git revert <commit>` (or restore the previous `intelligence/playbooks/**` and `intelligence/release.json`).
2. Run `npm run intelligence:build && npm run release:verify` and push to `main`.

## When a native plugin update IS required
Bump `minPluginVersion` in `intelligence/release.json` and the affected playbook frontmatter only when a host plugin change is genuinely mandatory (e.g., new required safety instruction or incompatible tool flow). Older plugins will receive `compatibility.status: "update_required"` with an explicit message and will not silently run incompatible instructions.

## Scheduling capabilities & limitations
- Desired routine: **10:00 AM Asia/Karachi** prepare → **01:30 PM** stop launching new work → **02:00 PM** briefing ready.
- Scheduling lives in the host (not the plugin installer). Desktop hosts require an awake machine; cloud hosts vary by plan. Do **not** assume a single continuous 4-hour run.
- SSOC uses bounded, resumable `ssoc_run` checkpoints + deterministic server-side missed-run alerts (`workers/maintenance/`). No LLM runs inside the maintenance worker.
