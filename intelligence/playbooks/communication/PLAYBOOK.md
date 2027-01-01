---
id: communication
skill: ssoc-voice
title: Communication & Seller Voice
version: 1.0.0
minPluginVersion: 1.0.0
publishedAt: 2027-01-01T12:30:00Z
dependencies: []
changelog:
  - "1.0.0: Initial canonical communication and voice-editing methodology extracted from ssoc-voice."
---

# Communication & Seller Voice

## Purpose
Edit sales messages to sound direct, specific, and natural while preserving verified facts, honest uncertainty, and exact commercial terms. Pure editing — zero sending responsibility.

## Editing Rules
1. **Anchor on speaker & recipient**: Use the named seller's approved voice samples if available; never borrow another teammate's history. Match the buyer's language if fluent, plain English otherwise. Keep internal Roman Urdu separate from buyer-facing copy.
2. **Write what an operator says aloud**: Open with the actual task or buyer question. Prefer one short paragraph and one small decision. Target 45–95 words for introductions (shorter is fine).
3. **Cut AI fluff**: Remove invented familiarity, canned compliments, inflated verbs, generic AI labels, fake urgency, jargon stacks, repetitive sentence rhythm, and unnecessary meeting requests. Keep required commercial disclosures and opt-out language. Never add deliberate typos or fake personal anecdotes.
4. **Fact-audit every claim**: Verify every noun, price, promised date, percentage, role, link, and claim of completed work against primary sources. Restore hedging whenever proof is incomplete. Mentally swap the company for a competitor — if nothing breaks, find a real verifiable detail or skip the pitch.

## Example (only when facts match)
> "You want shipment requests entered into the TMS you already use. I'd start by flagging missing pickup dates before anything reaches dispatch. Does your TMS accept draft shipments, or would a reviewer need to approve them elsewhere?"

## Output Contract
- `subject` (when channel supports it), `body`, and a **private** one-line evidence check (never included inside the buyer-facing message).
