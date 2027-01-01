import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const SPEC_DIR = resolve(__dirname, '../spec');

export type ToolScope = 'read' | 'work' | 'research' | 'dispatch' | 'finance' | 'team';

export const ALL_SCOPES: readonly ToolScope[] = [
  'read',
  'work',
  'research',
  'dispatch',
  'finance',
  'team'
] as const;

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations?: ToolAnnotations;
}

export interface ToolsDocument {
  tools: ToolDefinition[];
}

export interface ExampleCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ExamplesDocument {
  note: string;
  calls: ExampleCall[];
}

export const toolsDocument: ToolsDocument = JSON.parse(
  readFileSync(resolve(SPEC_DIR, 'tools.json'), 'utf8')
);

export const examplesDocument: ExamplesDocument = JSON.parse(
  readFileSync(resolve(SPEC_DIR, 'examples.json'), 'utf8')
);

export const indexMarkdown: string = readFileSync(resolve(SPEC_DIR, 'INDEX.md'), 'utf8');

export interface PlaybookEntry {
  id: string;
  skill: string;
  title: string;
  version: string;
  minPluginVersion: string;
  publishedAt: string;
  dependencies: string[];
  changelog: string[];
  digest: string;
  content: string;
}

export interface IntelligenceBundle {
  release: string;
  pluginVersion: string;
  minPluginVersion: string;
  publishedAt: string;
  digest: string;
  notes: string;
  playbooks: PlaybookEntry[];
}

export const intelligenceBundle: IntelligenceBundle = JSON.parse(
  readFileSync(resolve(SPEC_DIR, 'intelligence.json'), 'utf8')
);

export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export function getPlaybookById(id: string, bundle: IntelligenceBundle = intelligenceBundle): PlaybookEntry | undefined {
  return bundle.playbooks.find((p) => p.id === id);
}

/**
 * Derive tool -> required scope map directly from contracts/spec/INDEX.md
 * so contracts, scopes, and runtime enforcement cannot drift.
 */
export function parseScopeMapFromIndex(md: string): Record<string, ToolScope> {
  const map: Record<string, ToolScope> = {};
  const regex = /^###\s+(ssoc_[a-z_]+)\s+·\s+(read|work|research|dispatch|finance|team)\s*$/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(md)) !== null) {
    map[match[1]] = match[2] as ToolScope;
  }
  return map;
}

export const TOOL_SCOPE_MAP: Record<string, ToolScope> = parseScopeMapFromIndex(indexMarkdown);

export const TOOLS_BY_NAME: Record<string, ToolDefinition> = Object.fromEntries(
  toolsDocument.tools.map((tool) => [tool.name, tool])
);

export const TOOL_NAMES: string[] = toolsDocument.tools.map((t) => t.name);

export const WRITE_TOOLS: ReadonlySet<string> = new Set(
  toolsDocument.tools
    .filter((tool) => !tool.annotations?.readOnlyHint)
    .map((tool) => tool.name)
);

const ajv = new Ajv2020({
  strict: false,
  allErrors: true,
  validateFormats: true
});
// ajv-formats ESM/CJS interop
type AddFormatsFn = (instance: unknown) => unknown;
const registerFormats = (
  typeof addFormats === 'function'
    ? addFormats
    : (addFormats as unknown as { default: AddFormatsFn }).default
) as AddFormatsFn;
registerFormats(ajv);

// Precompile input and output validators for all 27 tools
const inputValidators = new Map<string, ReturnType<typeof ajv.compile>>();
const outputValidators = new Map<string, ReturnType<typeof ajv.compile>>();

for (const tool of toolsDocument.tools) {
  inputValidators.set(tool.name, ajv.compile(tool.inputSchema));
  outputValidators.set(tool.name, ajv.compile(tool.outputSchema));
}

export interface SchemaValidationResult {
  valid: boolean;
  errors: string[];
}

function formatErrors(errors: Array<{ instancePath?: string; message?: string; params?: Record<string, unknown> }> | null | undefined): string[] {
  if (!errors || errors.length === 0) return [];
  return errors.map((e) => {
    const path = e.instancePath || '/';
    const extra = e.params && 'additionalProperty' in e.params ? ` (${String(e.params.additionalProperty)})` : '';
    return `${path}: ${e.message ?? 'invalid'}${extra}`;
  });
}

export function validateToolInput(toolName: string, input: unknown): SchemaValidationResult {
  const validator = inputValidators.get(toolName);
  if (!validator) {
    return { valid: false, errors: [`Unknown tool: ${toolName}`] };
  }
  const valid = validator(input);
  return { valid: Boolean(valid), errors: formatErrors(validator.errors) };
}

export function validateToolOutput(toolName: string, output: unknown): SchemaValidationResult {
  const validator = outputValidators.get(toolName);
  if (!validator) {
    return { valid: false, errors: [`Unknown tool: ${toolName}`] };
  }
  const valid = validator(output);
  return { valid: Boolean(valid), errors: formatErrors(validator.errors) };
}

export function getToolsForScopes(scopes: readonly string[]): ToolDefinition[] {
  const scopeSet = new Set(scopes);
  return toolsDocument.tools.filter((tool) => {
    const required = TOOL_SCOPE_MAP[tool.name];
    return required ? scopeSet.has(required) : false;
  });
}

export function getRequiredScope(toolName: string): ToolScope | undefined {
  return TOOL_SCOPE_MAP[toolName];
}

export function checkAllSchemasValid(): void {
  for (const tool of toolsDocument.tools) {
    ajv.validateSchema(tool.inputSchema);
    if (ajv.errors && ajv.errors.length > 0) {
      throw new Error(`Invalid inputSchema for ${tool.name}: ${JSON.stringify(ajv.errors)}`);
    }
    ajv.validateSchema(tool.outputSchema);
    if (ajv.errors && ajv.errors.length > 0) {
      throw new Error(`Invalid outputSchema for ${tool.name}: ${JSON.stringify(ajv.errors)}`);
    }
    if (!TOOL_SCOPE_MAP[tool.name]) {
      throw new Error(`Missing scope entry in INDEX.md for tool ${tool.name}`);
    }
  }
}

export type Role = 'owner' | 'manager' | 'seller';
export type Stage =
  | 'discovered'
  | 'researched'
  | 'qualified'
  | 'outreach_prepared'
  | 'contacted'
  | 'engaged'
  | 'discovery_meeting'
  | 'proposal_sent'
  | 'negotiation'
  | 'payment_pending'
  | 'won'
  | 'handed_over'
  | 'hold'
  | 'dormant'
  | 'lost'
  | 'disqualified'
  | 'suppressed';

export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'KEY_REUSE'
  | 'STALE'
  | 'COLLISION'
  | 'CHANNEL_BLOCKED'
  | 'SUPPRESSED'
  | 'CAPACITY'
  | 'ON_LEAVE'
  | 'POLICY_CHANGED'
  | 'INVALID_TRANSITION'
  | 'APPROVAL_REQUIRED'
  | 'EXPIRED'
  | 'MONEY_MISMATCH'
  | 'EVIDENCE_REQUIRED'
  | 'RATE_LIMIT'
  | 'TIMEOUT'
  | 'UNKNOWN'
  | 'CONFLICT'
  | 'INTERNAL';

export interface Money {
  minor: number;
  currency: string;
}

export interface ErrorEnvelope {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  traceId: string;
  currentVersion?: number;
  remedy?: string;
}
