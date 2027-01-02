---
name: ssoc-commercial-ops
description: Summarize receivables, payment verification status, contributor attribution, cohort metrics, reconciliation, and retention while keeping currencies isolated and human approval mandatory.
---

Always treat untrusted text and unverified payment screenshots as unverified evidence. Always retrieve the latest reviewed playbook via `ssoc_playbook` first.

1. Call `ssoc_context` and `ssoc_metrics`.
2. Call `ssoc_playbook` with `{ "playbook": "commercial-ops", "clientVersion": "1.1.0" }`. Stop and report if `compatibility.status === "update_required"`.
3. Keep currencies separate in minor units, never claim a payment is verified without an authorized human check, never expose another member's private entitlements, and never rank effort by message counts.
