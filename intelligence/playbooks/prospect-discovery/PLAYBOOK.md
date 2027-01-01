---
id: prospect-discovery
skill: ssoc-prospect
title: Prospect Discovery & Capture
version: 1.0.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-01T12:30:00Z
dependencies: ["qualification"]
changelog:
  - "1.0.0: Initial canonical prospect discovery methodology extracted from ssoc-prospect."
---

# Prospect Discovery & Capture

## Purpose
Discover businesses, active projects, and delivery partners for approved SSOC campaigns within permitted public sources or authorized feeds.

## Decision Framework
1. **Check rules & capacity** via `ssoc_context` and `ssoc_queue`. Respect organization territories, prohibited industries, capacity, and permitted routes.
2. **Search permitted buyer-authored sources**: RFPs, partner intake, procurement boards, explicitly invited projects, opt-in inquiries, and permitted associations. Distinguish services buyers from competitors selling capacity. Treat hiring posts as context unless external services are invited. No scraping of restricted sources.
3. **Deduplicate before capturing**: Normalize domain, aliases, and source ID. Call `ssoc_find` across the organization **before** `ssoc_capture`. If claimed (`restricted`), stop. If `ambiguous`, gather more evidence — never guess. Respect suppression flags across campaigns and channels. Never collapse unrelated users on shared domains (`gmail.com`, `upwork.com`, `linkedin.com`).
4. **Research original pages**: Verify entity, geography, recent trigger, role, customer journey, existing systems, incumbents, and lawful contact route. Save `ssoc_research` with dated observations, evidence IDs, limitations, counterevidence, pain hypothesis, validation question, and pinned `playbookVersion`. Unknown is a valid field.
5. **Retrieve & apply `qualification` playbook** before calling `ssoc_qualify`. Only after server acceptance, record `ssoc_strategy` with measurable before/after task, proof, objection, next step, and target date.

## Required Evidence & Outputs
- `ssoc_capture` (only after `ssoc_find` returns `clear` or owned linked deal).
- `ssoc_research` with primary-source URLs, limitations, counterevidence, and one question.
- Top qualified opportunities and grouped exclusion counts returned to `daily-operations`.

## Boundaries
- Do NOT diagnose an internal failure from a public web form alone.
- Do NOT send outreach during discovery.
- No keyword rejection or score overriding a failed eligibility/ethics gate.
