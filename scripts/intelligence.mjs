import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const INTEL_DIR = path.join(ROOT, 'intelligence');
const PLAYBOOKS_DIR = path.join(INTEL_DIR, 'playbooks');
const MANIFEST_OUT = path.join(INTEL_DIR, 'manifest.json');
const BUNDLE_OUT = path.join(ROOT, 'packages/contracts/spec/intelligence.json');

const EXPECTED_IDS = [
  'daily-operations',
  'market-research',
  'prospect-discovery',
  'qualification',
  'outreach',
  'communication',
  'demonstration',
  'conversation',
  'closing'
];

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{20,}/,
  /mongodb(\+srv)?:\/\/[^/\s]+:[^/\s]+@/i,
  /JWT_SECRET\s*=\s*\S+/,
  /API_KEY\s*=\s*\S+/,
  /Bearer\s+[A-Za-z0-9._-]{24,}/i
];

function parseFrontmatter(raw, filePath) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    throw new Error(`Missing YAML frontmatter in ${filePath}`);
  }
  const [, yamlText, body] = match;
  const meta = { dependencies: [], changelog: [] };
  let currentListKey = null;
  for (const line of yamlText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('- ') && currentListKey) {
      meta[currentListKey].push(trimmed.slice(2).trim().replace(/^["']|["']$/g, ''));
      continue;
    }
    const kv = trimmed.match(/^([a-zA-Z]+):\s*(.*)$/);
    if (!kv) throw new Error(`Invalid frontmatter line in ${filePath}: "${line}"`);
    const [, key, rawVal] = kv;
    const val = rawVal.trim();
    if (val === '') {
      currentListKey = key;
      meta[key] = [];
    } else if (val.startsWith('[') && val.endsWith(']')) {
      currentListKey = null;
      meta[key] = JSON.parse(val);
    } else {
      currentListKey = null;
      meta[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body: body.trim() };
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function buildBundle() {
  const release = JSON.parse(fs.readFileSync(path.join(INTEL_DIR, 'release.json'), 'utf8'));
  if (!release.release || !SEMVER_RE.test(release.minPluginVersion) || !SEMVER_RE.test(release.pluginVersion)) {
    throw new Error('intelligence/release.json must specify release, pluginVersion, and minPluginVersion (semver)');
  }

  const dirs = fs
    .readdirSync(PLAYBOOKS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const playbooks = [];
  const seenIds = new Set();

  for (const dir of dirs) {
    const file = path.join(PLAYBOOKS_DIR, dir, 'PLAYBOOK.md');
    if (!fs.existsSync(file)) throw new Error(`Missing PLAYBOOK.md in ${dir}`);
    const raw = fs.readFileSync(file, 'utf8');
    for (const pat of SECRET_PATTERNS) {
      if (pat.test(raw)) throw new Error(`Potential secret detected in ${file}`);
    }
    const { meta, body } = parseFrontmatter(raw, file);
    if (meta.id !== dir) throw new Error(`Playbook id "${meta.id}" does not match folder "${dir}"`);
    if (seenIds.has(meta.id)) throw new Error(`Duplicate playbook id: ${meta.id}`);
    seenIds.add(meta.id);
    if (!SEMVER_RE.test(meta.version)) throw new Error(`Invalid semver version "${meta.version}" in ${dir}`);
    if (!SEMVER_RE.test(meta.minPluginVersion)) throw new Error(`Invalid minPluginVersion in ${dir}`);
    if (!meta.skill || !meta.title || !meta.publishedAt) {
      throw new Error(`Missing required metadata (skill, title, publishedAt) in ${dir}`);
    }
    if (!body || body.length < 100) throw new Error(`Playbook content too short in ${dir}`);

    const digest = sha256(`${meta.id}@${meta.version}\n${body}`);
    playbooks.push({
      id: meta.id,
      skill: meta.skill,
      title: meta.title,
      version: meta.version,
      minPluginVersion: meta.minPluginVersion,
      publishedAt: meta.publishedAt,
      dependencies: meta.dependencies ?? [],
      changelog: meta.changelog ?? [],
      digest,
      content: body
    });
  }

  for (const id of EXPECTED_IDS) {
    if (!seenIds.has(id)) throw new Error(`Missing required canonical playbook: ${id}`);
  }
  for (const pb of playbooks) {
    for (const dep of pb.dependencies) {
      if (!seenIds.has(dep)) throw new Error(`Playbook "${pb.id}" depends on unknown playbook "${dep}"`);
    }
  }

  const releaseDigest = sha256(playbooks.map((p) => `${p.id}:${p.version}:${p.digest}`).join('\n'));
  const manifest = {
    release: release.release,
    pluginVersion: release.pluginVersion,
    minPluginVersion: release.minPluginVersion,
    publishedAt: release.publishedAt,
    digest: releaseDigest,
    notes: release.notes ?? '',
    playbooks: playbooks.map(({ content: _c, ...summary }) => summary)
  };
  const bundle = { ...manifest, playbooks };
  return { manifest, bundle };
}

const mode = process.argv[2] ?? 'build';
const { manifest, bundle } = buildBundle();

if (mode === 'validate') {
  if (!fs.existsSync(MANIFEST_OUT) || !fs.existsSync(BUNDLE_OUT)) {
    throw new Error('Generated intelligence manifest or bundle missing. Run npm run intelligence:build');
  }
  const existingManifest = JSON.parse(fs.readFileSync(MANIFEST_OUT, 'utf8'));
  if (existingManifest.digest !== manifest.digest || existingManifest.release !== manifest.release) {
    throw new Error('intelligence/manifest.json is stale. Run npm run intelligence:build');
  }
  console.log(`Intelligence release ${manifest.release} valid (${manifest.playbooks.length} playbooks, digest ${manifest.digest.slice(0, 12)})`);
} else {
  fs.writeFileSync(MANIFEST_OUT, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(BUNDLE_OUT, JSON.stringify(bundle, null, 2) + '\n', 'utf8');
  console.log(`Built intelligence release ${manifest.release} (${manifest.playbooks.length} playbooks, digest ${manifest.digest.slice(0, 12)})`);
}
