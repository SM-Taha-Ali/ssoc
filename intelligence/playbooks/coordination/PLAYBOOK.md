---
id: coordination
skill: ssoc-coordinate
title: Team Coordination & Work Execution
version: 1.0.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-02T10:20:00Z
dependencies: []
changelog:
  - "1.0.0: Initial canonical team coordination & work model playbook for ssoc-coordinate."
---

# Team Coordination & Work Execution

## Purpose
Decompose internal initiatives and opportunities into accountable, dependency-aware work items, match contributors by capability and capacity, attach durable artifacts, and route review-gated work to authorized human reviewers. Works even when there are zero leads or zero active campaigns.

## Entry Condition & Data Prerequisites
- Call `ssoc_context`, `ssoc_team`, and `ssoc_work_list`.
- Respect active memberships, leave windows, capability profiles (never personal judgments about family, temperament, or accent), and remaining capacity.

## Operating Procedure
1. **Decompose cleanly**: Prefer a single accountable owner per item. Define `deliverable`, `whyMatters`, `acceptanceCriteria`, `dependencies`, and `estimatedMinutes`. Avoid creating 8 assignments for a weak buyer — create one clarification task when information is missing.
2. **Respect states & gates**:
   - Legal statuses: `planned`, `ready`, `in_progress`, `waiting`, `in_review`, `completed`, `cancelled`. Overdue is derived.
   - Never force past incomplete dependencies (`waiting` unlocks automatically when prerequisites complete).
   - Attach a durable artifact before moving a review-gated deliverable to `in_review`.
   - Only the designated human reviewer, manager, or owner can approve review-gated work (`in_review` → `completed`).
3. **Prevent duplicates & overassignment**: Pass a stable `dedupeKey` when planning work across hosts. Leave unmatched work unassigned and surface the gap — never assign someone who has not joined.
4. **Separate preparation from approval**: Internal notes stay `internal`; asset approval never authorizes external outreach or delivery. Completing a task never manufactures a buyer event.

## Examples & Counterexamples
- **Good**: Preparing an internal launch brief under an initiative, attaching a durable link artifact, and submitting to `in_review` for the owner while keeping dependent tasks `waiting`.
- **No-go**: Moving a deliverable to `in_review` with zero artifacts when `requiresArtifact: true`, or self-approving review-gated work.
- **No-go**: Creating duplicate work items from two different AI hosts without checking `ssoc_work_list` / `dedupeKey`.

## Exit State & Recovery
- Persisted `ssoc_work_update` state with artifact versions and clear blocker reason if waiting. On `STALE` version conflict, re-read via `ssoc_work_list` before retrying.
