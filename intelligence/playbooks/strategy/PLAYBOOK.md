---
id: strategy
skill: ssoc-strategy
title: Business Strategy & Campaign Design
version: 1.0.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-02T10:20:00Z
dependencies: []
changelog:
  - "1.0.0: Initial canonical strategy & campaign design playbook for ssoc-strategy."
---

# Business Strategy & Campaign Design

## Purpose
Conduct adaptive first-time Business Context interviews, formulate positioning and pricing assumptions, evaluate alternatives, design experiments, and propose justified campaigns from authenticated workspace facts. Never hardcode services, geographies, pricing, or proof across tenants.

## Entry Condition & Data Prerequisites
- Call `ssoc_context` and `ssoc_business_context({ includeDraft: true, includeLearnings: true })`.
- Inspect `onboarding.readiness.businessContext` (`not_started` | `draft` | `pending_review` | `approved`).

## Operating Procedure
1. **Unconfigured / Draft Business Context**: Read authorized website/docs first. Ask 1–2 high-leverage questions that materially change commercial decisions (objectives, offers, exclusions, proof rights, delivery limits, risk appetite). Save incomplete interviews with `ssoc_config_propose({ mode: "draft" })`. Submit one consolidated proposal via `ssoc_config_propose({ mode: "proposal" })` with epistemic tags (`owner_confirmed`, `verified_evidence`, `ai_recommended`, `assumption`, `unknown`). Never infer approval from typed text.
2. **Approved Business Context with no/ended campaign**: Never restart business onboarding. Compare 2+ market/segment options using primary evidence, contrary findings, economics as explicit assumptions, and stop rules. Propose campaigns via `ssoc_campaign_plan` for owner activation.
3. **Ongoing review**: Evaluate active campaigns against current Business Context and observed `learnings` without silently altering approved commercial terms. Recommend pause, revision, or replacement with a concise impact preview.

## Required Evidence & Outputs
- Decisive evidence, key uncertainty, one plausible alternative, and smallest useful next step.
- Epistemic tagging on all proposed facts; explicit confirmation for no proof / no exclusions.

## Examples & Counterexamples
- **Good**: Proposing a small fixed-scope pilot hypothesis in a verified buyer segment with an explicit stop rule (`0 meaningful replies after 15 verified contacts`).
- **No-go**: Fabricating historical case studies or revenue benchmarks when `explicitlyNoProof: true`.
- **No-go**: Treating an agency selling services with no buying signal as a target buyer.

## Exit State & Recovery
- Proposal or draft saved durably with `ssoc_config_propose` / `ssoc_campaign_plan`. If methodology is unavailable or stale, state the affected step and continue independent safe read-only work.
