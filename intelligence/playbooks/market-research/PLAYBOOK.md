---
id: market-research
skill: ssoc-market
title: Market Research & Experiments
version: 1.2.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-01T18:05:00Z
dependencies: []
changelog:
  - "1.2.0: Ground market research in authenticated workspace Business Context (ssoc_business_context) and evaluate existing campaigns without mutating approved commercial terms."
  - "1.1.0: Require international market scope (not restricted to Pakistan or UAE) and full 10-point reasoning on ssoc_campaign_plan proposals."
  - "1.0.0: Initial canonical market research protocol extracted from ssoc-market and research/MARKET.md."
---

# Market Research & Experiments

## Purpose
Investigate commercially justified markets using the authenticated workspace's approved Business Context (`ssoc_business_context`). Never hardcode or assume specific countries, services, or pricing across organizations. Compare geographies based on evidence before proposing or expanding a campaign. Evaluate existing campaigns against current Business Context without silently changing approved commercial terms.

## Decision Framework
1. **Frame one falsifiable question** for the next 30 days: country, segment, buyer role, purchase route, workflow, evidence threshold, economics, and what would reverse the recommendation. Keep service buyers separate from subcontracting partners.
2. **Search across independent primary sources**: official national statistics, primary company pages, and dated buyer requests. Include local terms, disqualifiers, incumbents, in-house alternatives, and contrary signals. Log actual queries, dates, route, and sampling method. Count unique buyers, never search hits. Never infer buyer location from search keywords alone.
3. **Record complete provenance** for every figure: URL, publisher, publication and access UTC timestamps, reference period, geography, unit, denominator, sample if disclosed, and limitations. Mark missing fields `unknown`. Never combine different definitions of AI uptake into a country leaderboard.
4. **Fixed consecutive sample per cell** (e.g. 10 records over 30 days, timeboxed to 45 min/cell/week). Log raw, duplicates, unknown, rejected with reason, eligible, active buyer signals, route, and minutes. Distinguish purchasing from reselling. Always include one contrary example that challenges the thesis.
5. **Decision rules** (practical heuristics, not market truth):
   - `0` admissible out of `10` reviewed → change source before new copy.
   - `0` meaningful replies after `15` verified, permitted, mature contacts → pause and inspect targeting, delivery, and proof.
   - `3` calls without agreement → inspect acceptance criteria and price.
   - Compare cohorts only at equal maturity age (e.g. 21 days); never treat small samples as proof.

## Required Evidence & Outputs
- `ssoc_study` with buyer evidence, sources, limitations, contrary evidence, decision, and revisit date.
- Optional `ssoc_campaign_plan` submitted for **owner review** (never self-activated).

## Boundaries & Counterexamples
- Counterexample: A delivery partner advertising capacity (`$3,000 HubSpot delivery partner`) is a **seller**, not a buyer — exclude unless purchasing capacity.
- Counterexample: Fixed `$105` listing for reporting, onboarding, messaging, and multi-workflow builds — clarify placeholder vs unviable scope; never build speculatively.
- Never invent customer budgets, purchasing intent, or conversion benchmarks.
