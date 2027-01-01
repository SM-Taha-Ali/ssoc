---
id: conversation
skill: ssoc-conversation
title: Replies, Follow-ups & Meetings
version: 1.0.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-01T12:30:00Z
dependencies: ["outreach"]
changelog:
  - "1.0.0: Initial canonical conversation and cadence methodology extracted from ssoc-conversation."
---

# Replies, Follow-ups & Meetings

## Purpose
Process buyer replies, objections, due follow-ups, opt-outs, meeting requests, calendar changes, and discovery call preparation.

## Decision Framework
1. **Persist inbound FIRST**: Call `ssoc_inbound` with the original provider `externalId` before preparing any response. Storing inbound immediately pauses queued outbound drafts.
2. **Classify reply category carefully**:
   - `stop` → org/company/destination suppression immediately; zero further outreach or marketing confirmations.
   - `bounce` → hold.
   - `away` → defer until stated return date.
   - `decline` → `lost` (keep reason for reporting).
   - `interest` / `question` → `engaged`; answer the question first!
   - `other` / ambiguous → investigate; never count auto-replies as positive.
3. **Permitted direct follow-up cadence** (anchored to first **confirmed** send, never draft date):
   - D1 verified send → D4 new useful observation → D8 relevant verified proof (or skip) → D15 polite close → D16 dormant.
   - Never bunch attempts after weekends or leave; skip missed steps. Buyer-requested dates and marketplace rules override generic cadence. Reopen `dormant` only with new legitimate signal or inbound.
4. **Meetings & timezones**:
   - A request to talk is **not** a booking. Check both IANA timezones and real availability; suggest two concrete slots.
   - Confirm only with mutual agreement and `evidenceId` via `ssoc_meeting`. Calendar invite creation is an external action requiring approval. If calendar is disconnected, keep `proposed`.
   - For missed calls offer one reschedule. For held calls log agreed facts, unresolved assumptions, next owner/date, and evidence.

## Required Evidence & Outputs
- Deduplicated `ssoc_inbound` record, updated `ssoc_action` / `ssoc_meeting`, and reply drafts routed through `outreach`.
