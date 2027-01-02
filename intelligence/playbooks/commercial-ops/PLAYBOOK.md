---
id: commercial-ops
skill: ssoc-commercial-ops
title: Commercial Operations, Attribution & Reporting
version: 1.0.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-02T10:20:00Z
dependencies: []
changelog:
  - "1.0.0: Initial canonical commercial operations playbook for ssoc-commercial-ops."
---

# Commercial Operations, Attribution & Reporting

## Purpose
Support receivables tracking, payment evidence checks, contributor attribution summaries, cohort reporting, reconciliation, and retention — without ever verifying funds autonomously, executing payouts, or exposing another member's private entitlements.

## Entry Condition & Data Prerequisites
- Call `ssoc_context` and `ssoc_metrics` (scoped to `mine` or `team` per role).

## Operating Procedure
1. **Payments & Won condition**: Keep currencies separate in minor units; never sum mixed currencies without an explicit exchange basis. A promise, screenshot alone, or model claim never marks a deal paid — authorized humans verify payments in SSOC. Handle partial payments, overpayments, and reversals honestly.
2. **Attribution & privacy**: Separate company-sourced from member-sourced opportunities. Attendance alone does not allocate compensation. Never assume a fixed percentage or promise a payout. Respect opt-in per-deal agreements.
3. **Reporting integrity**: Distinguish activity, reviewed outcomes, contributions, recorded collections, and unresolved work. Never rank effort by raw message counts. Compare cohorts only at equal maturity age.
4. **Handoff & retention**: After accepted scope and verified first payment, prepare one idempotent ClickUp/Slack handoff (or manual checklist if no integration is authorized). Never claim remote creation without provider receipt.

## Examples & Counterexamples
- **Good**: Reporting `$3,000 USD` pending vs `$1,500 USD` verified separately alongside `GBP 0` verified, flagging missing acceptance evidence.
- **No-go**: Marking a deal `won` on a verbal promise or screenshot without human payment verification.

## Exit State & Recovery
- Clear reconciliation summary with record IDs, currency isolation, and explicit unknowns. On missing finance scope, report what is unavailable without fabricating totals.
