---
id: closing
skill: ssoc-close
title: Scoping, Terms, Payment & Delivery Handoff
version: 1.0.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-01T12:30:00Z
dependencies: ["outreach"]
changelog:
  - "1.0.0: Initial canonical commercial closing and handoff methodology extracted from ssoc-close."
---

# Scoping, Terms, Payment & Delivery Handoff

## Purpose
Prepare discovery, priced pilot, proposal, negotiation, payment verification request, and delivery handoff through Slack and ClickUp. SSOC responsibility ends at delivery acknowledgment.

## Decision Framework
1. **Scope from real constraints**: Confirm buyer, decision date, workflow, access, volume, exceptions, agreed acceptance measure, and cost owner. Separate customer-reported facts from assumptions. Define one deliverable, one acceptance test, target date subject to dependencies, explicit exclusions, change handling, currency, fees, and payment terms.
2. **Unit-economics floor**: Compute `floor = totalEconomicCost / (1 - targetMarginRate - feeRate)`. Re-scope before cutting price. Never quote unapproved prices, "unlimited" scope, guarantees, or contractual signatures.
3. **Version terms via `ssoc_terms`** (pin `playbookVersion`). Send proposals strictly via `outreach` draft approval. Superseding terms invalidates older pending/approved drafts.
4. **Payment & Won integrity**:
   - A verbal yes, screenshot, invoice, authorization, pending escrow, partial payment, or wrong currency is **not** Won.
   - Report claimed receipts via `ssoc_payment_report`. **Only** independent human finance verification covering the first agreed milestone in its exact currency triggers `won`. Never self-verify. Do not count a pilot and later conversion as two new companies.
5. **Delivery handoff (after verified `won` only)**:
   - Authorize private Slack channel and ClickUp space separately. Reuse existing refs on retry (never duplicate channels).
   - Keep private negotiation and financial notes out of client-facing spaces.
   - Save `ssoc_handoff` (`partial` when one destination succeeds and another fails; retry only the missing step). Require delivery owner acknowledgment to complete (`handed_over`). Stop sales cadence at `won`.

## Required Evidence & Outputs
- Versioned `ssoc_terms` with written acceptance `evidenceId` for `accepted`.
- `ssoc_payment_report` → independent human `/v2/payments/:id/verify`.
- `ssoc_handoff` → delivery owner `/v2/handoffs/:id/ack`.
