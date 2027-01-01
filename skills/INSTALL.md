# Portable sales skills
SSOC owns its own methodology. Existing skill patterns studied include OpenAI's skills structure, the available skill creation and product guidance, Antigravity's skill loader and community editing examples listed in research/Sources.md. These are original instructions. No third-party code was installed. Avoid layering several generic “humanizers”. They may erase qualifications, alter prices or add invented voice. Only ssoc-voice handles editing. It has no execution responsibility.

| Example user request | Entry skill | Required dependency or boundary |
|---|---|---|
| Start today's SSOC work | ssoc-day | Reads assignments and invokes relevant stages |
| Where should we sell next? | ssoc-market | Research memo, never authorizes contact |
| Find agency-compatible buyers | ssoc-prospect | Calls ssoc-qualification before recording |
| Is this really an eligible buyer? | ssoc-qualification | Evaluate transaction and counterevidence |
| Prepare a proposal message | ssoc-outreach | Calls ssoc-voice and checks grants |
| Make this sound like me | ssoc-voice | Preserve facts and disclose uncertainty |
| Build a 60-second prototype walkthrough | ssoc-demo | Private synthetic workspace, external sharing separate |
| Reply arrived or call moved | ssoc-conversation | Persist inbound before drafting |
| Quote, negotiate, collect, hand over | ssoc-close | SSOC verifier and delivery acknowledgment |

For Antigravity or Codex workspace use, copy only the nine directories containing SKILL.md to the sales workspace's .agents/skills/. For a ZIP importer use the individual archives where supported. Never install the outer implementation ZIP as a skill. Confirm host understands dependencies by asking it to show the selected routine and run a fixture. Loading one skill does not guarantee auto-loading another. For hosts with a single skill slot bundle the eight supporting SKILL.md bodies under references/<name>.md, replace sibling names in day with explicit reference paths, and test invocation. Keep one authoritative version. Never duplicate customer records into skills. Verify no unexpected tool use on unrelated prompts such as “explain OAuth” or “write a family message”.
