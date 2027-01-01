# SSOC v2 Implementation Ledger

Branch: `rewrite/v2` (from `c1557d6`, rollback tag `v1-rollback-anchor`). Clean-slate rewrite — legacy application code deleted; Git history and `server/.env` credentials preserved untouched.

## Database & Environment
- **Legacy app removed**: `api/`, `client/`, `server/src/`, old test scripts, `audit_results.json`.
- **Supplied packages preserved**: `SSOC-v2/`, `SSOC-Design/`, `QuminAI-Market.md`, `.git/`, `server/.env`.
- **Isolated v2 DB**: MongoDB 5.0 single-node replica set `rs0` on `127.0.0.1:27099` (`ssoc_v2_dev`, dbpath `.local/mongo-v2`, gitignored).
- **Separate existing DBs left untouched**: `127.0.0.1:28018` (`mongod` service) and repo-local `data/db/` (not listening on 27017; verify exclusivity before deleting files).
- **Dev server ports**: API & MCP `http://127.0.0.1:4100` (`http://127.0.0.1:4100/mcp`), Web UI `http://127.0.0.1:5173`.
- **Dev synthetic credentials**: Owner `taha@quminai.example` / `DevPassword123!`, Seller `hassan@quminai.example` / `DevPassword123!`.

## Monorepo Packages
- `packages/contracts/` — 27 MCP tool schemas (`tools.json`), `INDEX.md`-derived scope map, Ajv Draft 2020-12 input/output validators.
- `packages/domain/` — zero-dep pure rules (money minor units, price floor, IANA/DST/cadence, capacity, URL safety, domain canonicalization & collision, structured-fact qualification gate with zero keyword lists, stage machine, PKCE S256, signed cursor, draft digest, canonical payload fingerprint).
- `packages/storage/` — MongoDB 6.x driver repositories, replica-set transactions, partial unique indexes, append-only events, durable outbox, idempotency keys.
- `packages/services/` — shared Auth, OAuth 2.1, all 27 MCP tool commands, and trusted human-only web commands (review decision, one-time attempt consume, reconcile, evidence, payment verify/reverse, handoff ack, coverage accept, campaign plan activation, tenant export).
- `packages/mcp/` — stateless Streamable HTTP MCP server (`@modelcontextprotocol/sdk`), per-scope `tools/list` filtering and call-time scope enforcement.
- `workers/maintenance/` — deterministic maintenance worker (no LLM): aged attempt lock to `unknown`, draft expiry, stale draft reminder, missed morning run detection, outbox dispatch.
- `apps/api/` — Express HTTP server mounting OAuth 2.1 discovery/endpoints, `/mcp`, and `/v2/*` REST routes.
- `apps/web/` — React 18 + Vite + TypeScript UI aligned with `SSOC-Design/00-Gemini-Design-Brief.md`.
- `skills/` — all 9 portable skills + byte-identical ZIPs verified against `tools.json`.
- `qa/tests/` — contract, unit, and real MongoDB 5.0 RS integration tests across slices 01–07.

## Release Slices Status
| Slice | Status | Evidence |
|---|---|---|
| 00 Clean-slate & env | Done | Legacy app removed, isolated Mongo 5.0 `rs0` live on `27099` |
| 01 Tenancy | Done | `qa/tests/tenancy.test.mjs` passed |
| 02 Connector | Done | `qa/tests/connector.test.mjs` passed (caught & fixed refresh-token reuse revocation rollback bug!) |
| 03 Domain | Done | `qa/tests/domain.test.mjs` passed |
| 04 Vertical proof | Done | `qa/tests/vertical-proof.test.mjs` passed |
| 05 UI | Done | `apps/web` built, `tsc --noEmit` passed, browser subagent verified all routes at 1440px & 390px (fixed mobile bottom nav clipping/Settings/aria-labels, sender display name, Today company names) |
| 06 Sales lifecycle | Done | `qa/tests/lifecycle.test.mjs` passed (caught & fixed `discovered -> discovery_meeting` transition) |
| 07 Ops & skills | Done | `qa/tests/resume-leave.test.mjs` + `qa/tests/contracts.test.mjs` passed |
| 08 Production cutover | Blocked pending authorization | Requires HTTPS staging deployment, live OAuth host probes (ChatGPT/Claude/Antigravity), semantic 200-brief blind holdout, and owner sign-off |
