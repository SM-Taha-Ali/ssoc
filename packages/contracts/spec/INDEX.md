# MCP v1 · tool index
Ordered by workflow. All writes also take requestKey and expectedVersion. See tools.json for required fields, constraints and outputs. A ? suffix marks an optional field.

### ssoc_context · read
Resolve active organization and member, campaign assignments, capability policy and available capacity before any work.

Input  ` `

Result  `org:id member:id role:owner|manager|seller zone policyVersion:id campaigns:*campaign capacity:plan allowed:*str profile rules:*str`

### ssoc_queue · read
Read scoped commitments, pending reviews and work due. Empty is valid. No automatic claiming.

Input  `day:date view:mine|coverage|team cursor?:id`

Result  `items:*item capacity:plan cursor?:id blockers:*str`

### ssoc_run · work
Start or resume one daily run per member and business date. Checkpoint or finish with linked items. Return existing run on overlap.

Input  `day:date mode:start|resume|checkpoint|complete|partial runId?:id step refs:*ref notes`

Result  `leaseUntil?:dt remaining:plan`

### ssoc_find · read
Search scoped records or check organization collision. Mask private opportunities. No web search.

Input  `query kind:company|contact|opportunity|asset|run|study|draft cursor?:id`

Result  `items:*item collision:clear|owned|restricted|ambiguous cursor?:id`

### ssoc_inspect · read
Read an allowed record and related evidence. Redact personal fields outside assignment.

Input  `target:id section:summary|evidence|thread|assets|timeline|commercial|draft|study|run cursor?:id`

Result  `record:item detail deal?:deal contacts?:*person evidence?:*proof evidenceIds?:*id messages?:*msg assets?:*asset history?:*event cursor?:id`

### ssoc_study · research
Save a dated market experiment with falsifiable hypothesis, sampling and recommendation. No campaign activation.

Input  `campaign:id question date:date queries:*str sampling results:*segment sources:*proof contrary decision revisit:date`

Result  `review:pending|recorded`

### ssoc_campaign_plan · research
Suggest a new segment test or revision to the owner. Activation belongs to owner UI.

Input  `market segment offer route budgetMinutes:int stopRule study:id`

Result  `reviewId:id`

### ssoc_capture · work
Atomically normalize and claim one commercial signal. Enforce organization collision and capacity. No unsolicited sending.

Input  `campaign:id company domain? source:url sourceKey:id title buyerType:buyer|seller|employer|unclear contact?:person observed:dt`

Result  `companyId:id deal:deal`

### ssoc_research · work
Attach dated source-backed observations, counterevidence, pain hypothesis and one validation question.

Input  `dealId:id facts:*proof counter hypothesis question contacts:*person`

Result  `evidenceIds:*id next`

### ssoc_qualify · work
Record external eligibility, halal fit and feasible scope. Server applies exclusions before priority.

Input  `dealId:id engagement:employee|project|agency|partner|rfp|prospect|unknown eligibility:yes|no|unknown geography:yes|no|unknown intent:explicit|inferred|unknown ethics:pass|review|exclude hours?:int route transaction alternative reversal evidenceIds:*id decision:qualify|hold|reject reason`

Result  `result:qualified|hold|disqualified gate:channel`

### ssoc_strategy · work
Plan one next step with measurable success and proof choice. Never invent budget.

Input  `dealId:id approach:question|proposal|partner|demo|pilot|discovery pain offer proof objection next targetDate:dt estimate?:price`

Result  `taskId:id`

### ssoc_action · work
Schedule, complete or defer one internal task. Server blocks sending and enforces sequence limits.

Input  `dealId:id taskId?:id verb:create|complete|defer|cancel kind:research|reply|followup|meeting|proposal|demo|payment|handoff|review due:dt reason`

Result  `item:item`

### ssoc_asset · work
Register or update isolated prototype, walkthrough or document metadata. Ready requires tests and access review.

Input  `dealId:id assetId?:id kind:prototype|video|proposal|brief state:planned|building|ready|failed title locator?:url evidence?:*str synthetic:bool visibility:private|approved-share`

Result  `assetRef:id`

### ssoc_draft · work
Create immutable action revision for approval. Replacing a draft invalidates prior grant. Does not send.

Input  `dealId:id purpose:first|followup|reply|proposal|calendar|share|handoff|reminder sender:id channel destination subject? body assets:*ref previous?:id termsId?:id`

Result  `digest gate:channel reviewUrl:url`

### ssoc_review · read
Show canonical content, attachment revisions and human grant status. Cannot approve.

Input  `draftId:id`

Result  `state:pending|approved|rejected|expired|invalidated|used sender destination channel body subject? assets:*ref digest version:int reviewUrl:url expires?:dt`

### ssoc_reserve · dispatch
Consume a valid human grant for this exact revision and create a single-use dispatch attempt. Host performs the external action.

Input  `draftId:id digest sender:id`

Result  `attemptId:id validUntil:dt mode:host|manual`

### ssoc_receipt · dispatch
Append outcome of reserved action. Unknown locks retry. Evidence must match attempt and channel.

Input  `attemptId:id state:reported|confirmed|failed|unknown proofRef?:id providerEvent?:id at:dt detail`

Result  `status next?`

### ssoc_inbound · work
Record deduplicated reply from authorized source. Pause queued sends immediately, even for ambiguous messages.

Input  `dealId:id channel externalId:id at:dt from body category:interest|question|decline|stop|bounce|away|other returnAt?:dt`

Result  `paused:bool suppressed:bool`

### ssoc_meeting · work
Record proposed, confirmed, cancelled, moved, completed or missed meeting. Does not send invitations.

Input  `dealId:id eventId?:id start:dt end:dt zone status:proposed|confirmed|cancelled|moved|held|missed evidenceId?:id notes`

Result  `next`

### ssoc_terms · work
Version a scoped offer and acceptance rules. Buyer acceptance requires evidence. External proposal goes through draft.

Input  `dealId:id previous?:id mode:pilot|milestone|retainer scope exclusions steps:*step expiry:date state:draft|accepted|declined evidenceId?:id`

Result  `total:price firstDue:price`

### ssoc_payment_report · finance
Report a claimed receipt for independent verification. Cannot set Won or verify funds.

Input  `dealId:id termsId:id amount:price provider reference:id paidAt:dt proofRef:id`

Result  `verification:pending|previously_verified`

### ssoc_handoff · work
Save delivery checklist and destination references. Complete only after payment, proof of onboarding and delivery owner acknowledgment.

Input  `dealId:id deliveryOwner:id termsId:id slackRef?:id clickupRef?:id evidenceIds:*id risks:*str state:prepare|partial|request_completion`

Result  `missing:*str`

### ssoc_disposition · work
Pause or close with reason. New signal or inbound required for dormant reactivation. Suppression wins.

Input  `dealId:id state:hold|dormant|lost|disqualified|suppressed|reopen reason evidenceId?:id revisit?:dt`

Result  `stage`

### ssoc_availability · work
Set own absence or return. Coverage requires approved membership and consent. Never impersonate a colleague.

Input  `start:dt end:dt mode:away|return coverMember?:id`

Result  `affected:int uncovered:int`

### ssoc_transfer · team
Propose transfer of deal to enabled member. Owner or manager and recipient acceptance required.

Input  `dealId:id toMember:id reason expiry?:dt`

Result  `reviewId:id`

### ssoc_metrics · read
Return scoped cohort denominators and collected money by currency. No predictions.

Input  `start:date end:date scope:mine|team campaign?:id`

Result  `counts:*decision collected:*price limitations:*str`

### ssoc_brief · read
Read the latest persisted daily checkpoint and current exceptions even when another host failed.

Input  `day:date`

Result  `state:missing|running|partial|complete items:*item blockers:*str summary lastSync?:dt`

### ssoc_playbook · read
Retrieve the latest reviewed SSOC sales methodology playbook dynamically with conditional knownVersion and compatibility checks.

Input  `playbook:id knownVersion?:str clientVersion?:str`

Result  `id:id skill:str title:str version:str release:str changed:bool digest:str content?:str dependencies:*id changelog:*str compatibility:object`

### ssoc_config_propose · research
Propose organization configuration changes (positioning, services, target industries, ICPs, markets, pricing, exclusions, proof library, rules, capacity, channels) for owner review, or save a resumable onboarding draft. Cannot disable simulation mode, expand permissions, or bypass approvals.

Input  `summary rationale questions:*str sources:*proof changes:object playbookVersion?:str mode?:proposal|draft`

Result  `reviewId:id`

### ssoc_business_context · read
Retrieve approved persistent Business Context sections on demand, including epistemic status tags, onboarding draft notes, independent readiness states, and observed commercial learnings.

Input  `sections?:*str includeLearnings?:bool includeDraft?:bool`

Result  `version:int status summary readiness sections:object fieldMeta?:object draftNotes?:object learnings?:*object`

### ssoc_learning · work
Record an observed commercial learning separately from approved business context facts. Never rewrites confirmed objectives, pricing boundaries, exclusions, or permissions.

Input  `observation impact campaignId?:id dealId?:id evidenceRef?:str playbookVersion?:str recommendUpdate?:bool`

Result  `id:id`

### ssoc_work_list · read
Query scoped initiatives and work items (board/list parity) for the authenticated member or authorized team view.

Input  `view?:mine|team status?:str parentType?:initiative|deal parentId?:id blockedOnly?:bool reviewOnly?:bool`

Result  `items:*object initiatives:*object counts:object`

### ssoc_work_update · work
Create an initiative or work item, attach a durable deliverable artifact, transition status (respecting dependency, artifact, and human-reviewer gates), or add a comment.

Input  `action:create_initiative|create_work|add_artifact|transition|comment title? deliverable? parentType? parentId? workId? status? label? locator? text? dedupeKey?`

Result  `id:id version:int status:str`

### ssoc_team · read
Inspect active workspace members, capability profiles, leave status, open work load, and active deal counts without private chats or unauthorized financial data.

Input  ` `

Result  `members:*object`
