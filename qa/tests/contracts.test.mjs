import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ALL_SCOPES,
  TOOL_NAMES,
  TOOL_SCOPE_MAP,
  checkAllSchemasValid,
  examplesDocument,
  getToolsForScopes,
  toolsDocument,
  validateToolInput
} from '../../packages/contracts/dist/index.js';

test('all 34 MCP tool schemas are valid Draft 2020-12 and mapped to INDEX.md scopes', () => {
  assert.equal(toolsDocument.tools.length, 34);
  assert.equal(TOOL_NAMES.length, 34);
  checkAllSchemasValid();
  for (const name of TOOL_NAMES) {
    assert.ok(ALL_SCOPES.includes(TOOL_SCOPE_MAP[name]), `Missing valid scope for ${name}`);
  }
});

test('all 34 synthetic example fixtures validate and reject injected extra fields', () => {
  assert.equal(examplesDocument.calls.length, 34);
  const exampleNames = new Set(examplesDocument.calls.map((c) => c.name));
  assert.equal(exampleNames.size, 34);

  for (const call of examplesDocument.calls) {
    const ok = validateToolInput(call.name, call.arguments);
    assert.equal(ok.valid, true, `${call.name} failed: ${ok.errors.join('; ')}`);

    const badOrg = validateToolInput(call.name, { ...call.arguments, orgId: 'other-org' });
    assert.equal(badOrg.valid, false, `${call.name} accepted injected orgId`);

    const badApproved = validateToolInput(call.name, { ...call.arguments, approved: true });
    assert.equal(badApproved.valid, false, `${call.name} accepted injected approved:true`);

    const toolDef = toolsDocument.tools.find((t) => t.name === call.name);
    const hasRequired = Array.isArray(toolDef?.inputSchema?.required) && toolDef.inputSchema.required.length > 0;
    if (hasRequired) {
      const empty = validateToolInput(call.name, {});
      assert.equal(empty.valid, false, `${call.name} accepted empty object`);
    }
  }
});

test('per-scope tool filtering partitions tools accurately', () => {
  const readTools = getToolsForScopes(['read']).map((t) => t.name);
  assert.ok(readTools.includes('ssoc_context'));
  assert.ok(readTools.includes('ssoc_brief'));
  assert.ok(!readTools.includes('ssoc_reserve'));
  assert.ok(!readTools.includes('ssoc_payment_report'));

  const dispatchTools = getToolsForScopes(['dispatch']).map((t) => t.name);
  assert.deepEqual(dispatchTools.sort(), ['ssoc_receipt', 'ssoc_reserve']);

  const financeTools = getToolsForScopes(['finance']).map((t) => t.name);
  assert.deepEqual(financeTools, ['ssoc_payment_report']);
});

test('all 12 portable skills have valid frontmatter, known tool names, and byte-identical ZIPs', () => {
  const skillsDir = path.resolve('skills');
  const entries = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  assert.equal(entries.length, 12);

  const toolSet = new Set(TOOL_NAMES);
  for (const name of entries) {
    const skillPath = path.join(skillsDir, name, 'SKILL.md');
    const content = fs.readFileSync(skillPath, 'utf8');
    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fmMatch, `Missing YAML frontmatter in ${name}`);
    assert.match(fmMatch[1], new RegExp(`name:\\s*${name}\\b`), `name mismatch in ${name}`);
    assert.match(fmMatch[1], /description:\s*.+/, `missing description in ${name}`);

    const refs = content.match(/ssoc_[a-z_]+/g) ?? [];
    for (const ref of refs) {
      assert.ok(toolSet.has(ref), `Skill ${name} references unknown tool ${ref}`);
    }

    const zipPath = path.join(skillsDir, `${name}.zip`);
    assert.ok(fs.existsSync(zipPath), `Missing zip ${zipPath}`);
    const zipBytes = execFileSync('python', [
      '-c',
      `import zipfile, sys; z=zipfile.ZipFile(sys.argv[1]); sys.stdout.buffer.write(z.read(sys.argv[2]))`,
      zipPath,
      `${name}/SKILL.md`
    ]);
    assert.deepEqual(zipBytes, fs.readFileSync(skillPath), `ZIP content mismatch for ${name}`);
  }
});
