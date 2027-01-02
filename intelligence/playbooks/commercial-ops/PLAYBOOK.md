---
id: commercial-ops
skill: ssoc-commercial-ops
title: Commercial Operations, Attribution & Reporting
version: 1.1.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-02T13:15:00Z
dependencies: []
changelog:
  - "1.1.0: Cover invoice approval/issuance, milestone billing, Payoneer/bank/Upwork adapters, gross/fee/withholding/net separation, effective-dated tax rates, and legal-entity suffix guard."
  - "1.0.0: Initial canonical commercial operations playbook for ssoc-commercial-ops."
---

# Commercial Operations, Attribution & Reporting

## Purpose
Support invoicing, milestone billing, payment evidence checks, reconciliation, expense tracking, contributor attribution summaries, cohort reporting, and retention — without ever verifying funds autonomously, executing payouts, displaying unverified legal suffixes, or exposing another member's private entitlements.

## Entry Condition & Data Prerequisites
- Call `ssoc_context` and `ssoc_metrics` (scoped to `mine` or `team` per role).

## Operating Procedure
1. **Invoicing & legal identity**: Never display `LLC`, `Inc.`, or `Private Limited` as a verified legal entity unless `legalIdentity.legalStatus` is `verified` or `operational`. Invoices require human approval and issuance in SSOC (`draft -> approved -> issued`). Never fabricate registration numbers, addresses, tax IDs, bank accounts, or checkout pages.
2. **Payment providers & reconciliation**: Treat Payoneer Business (`payoneer_manual`), Corporate Bank/SWIFT (`bank_swift`), and Upwork Agency (`upwork_manual`) as evidence-based manual adapters unless an authorized API integration is explicitly configured. Separate **gross revenue**, **processing fees**, **currency conversion notes**, **tax withholding**, and **net receipts** in integer minor units per currency.
3. **Configurable tax rates**: Tax rates must be effective-dated, reviewed, and configured per organization — never hardcode `0.25%` or any universal rate. Keep statutory tax filing outside SSOC.
4. **Payments & Won condition**: Never sum mixed currencies without an explicit exchange basis. A promise, screenshot alone, or model claim never marks a deal paid — authorized humans verify payments in SSOC. Handle partial payments, overpayments, disputes, and refunds honestly.
5. **Attribution & privacy**: Separate company-sourced from member-sourced opportunities. Attendance alone does not allocate compensation. Never assume a fixed percentage or promise a payout. Respect opt-in per-deal agreements.
6. **Reporting integrity & handoff**: Distinguish activity, reviewed outcomes, contributions, recorded collections, expenses, and unresolved work. Never rank effort by raw message counts. After accepted scope and verified first payment, prepare one idempotent ClickUp/Slack handoff (or manual checklist if no integration is authorized).

## Examples & Counterexamples
- **Good**: Reporting `$3,000 USD` pending vs `$1,500 USD` verified separately alongside `GBP 0` verified, flagging missing acceptance evidence.
- **No-go**: Marking a deal `won` on a verbal promise or screenshot without human payment verification.

## Exit State & Recovery
- Clear reconciliation summary with record IDs, currency isolation, and explicit unknowns. On missing finance scope, report what is unavailable without fabricating totals.
