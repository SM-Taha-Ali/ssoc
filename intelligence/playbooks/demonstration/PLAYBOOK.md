---
id: demonstration
skill: ssoc-demo
title: Synthetic Demonstrations & Proof Assets
version: 1.0.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-01T12:30:00Z
dependencies: []
changelog:
  - "1.0.0: Initial canonical synthetic demo methodology extracted from ssoc-demo."
---

# Synthetic Demonstrations & Proof Assets

## Purpose
Plan and build a private, verifiable synthetic software demonstration or narrated walkthrough for a qualified opportunity within the assigned time and spend cap.

## Decision Framework
1. **Reuse before building**: Read `ssoc_context` and `ssoc_inspect` strategy/assets. Skip speculative builds without a specific buyer question, capacity headroom, or real proof gap.
2. **Register `planned`** via `ssoc_asset` and checkpoint. Use sanitized fictional data only — zero customer credentials, production writes, affiliation claims, third-party logos without permission, or real personal records.
3. **Required demo brief**: fictional input, normal path, one deliberate exception, human correction, visible outcome, forbidden effects, and pass criteria. Label the simulation persistently.
4. **Verify before `ready`**: Test clean start, success, rejection, replay/duplicate safety, and reset. Record run command, dependency versions, fixtures, and test evidence. Aim for 60–90 seconds at 1440×900: 0–10s buyer task, 10–35s normal path, 35–60s exception & correction, final result + one question.
5. **Keep private by default**: Missing recording capability means `prototype` only. Failed test means `failed`. Never publish or share externally until exact artifact revision and audience are approved via `outreach`.

## Required Evidence & Outputs
- `ssoc_asset` state `ready` requires concrete test/access-review `evidence` strings.
- Updating an asset version invalidates drafts referencing older revisions.
