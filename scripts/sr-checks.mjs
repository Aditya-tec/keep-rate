#!/usr/bin/env node
/**
 * Repository-level security requirement checks (spec 11.2). Zero dependencies; runs on Windows and Linux.
 *
 *   node scripts/sr-checks.mjs              check this repository
 *   node scripts/sr-checks.mjs --self-test  run the checks against in-memory positive and negative cases
 *
 * Covers SR-20, SR-21, SR-22, SR-23, SR-24, SR-26, SR-32, SR-33, SR-36, SR-37, and the SR-25 rules that can
 * be read from the workflow files. Targets that don't exist yet are skipped with a warning, unless CI sets
 * CI_REQUIRE_DIST, CI_REQUIRE_WEB or CI_REQUIRE_API to 1.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** npm package name (ADR-015). The unscoped name "keeprate" belongs to an unrelated publisher. */
export const NPM_PACKAGE = 'keeprate-cli';
export const PACK_ALLOWLIST = ['package.json', 'README.md', 'LICENSE', 'dist/keeprate.mjs'];
export const MAX_UNPACKED_BYTES = 250 * 1024;
export const MIN_SECURITY_TXT_DAYS = 30;
export const SKILL_FILES = [
  { file: 'plugin/skills/check/SKILL.md', name: 'check' },
  { file: 'skills/keeprate/SKILL.md', name: 'keeprate' },
];

// ---------------------------------------------------------------------------------------------------------
// Minimal TOML reader: enough to find keys by their full dotted path in a wrangler.toml.

export function stripTomlComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}

function scanTopLevel(text, separator) {
  const positions = [];
  let quote = '';
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (c === separator && depth === 0) positions.push(i);
  }
  return positions;
}

function splitKey(key) {
  return key.split('.').map((part) => part.trim().replace(/^["']|["']$/g, ''));
}

function addEntry(entries, segments, value) {
  if (value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1);
    let from = 0;
    for (const to of [...scanTopLevel(inner, ','), inner.length]) {
      const part = inner.slice(from, to);
      from = to + 1;
      const eq = scanTopLevel(part, '=')[0];
      if (eq !== undefined) {
        addEntry(entries, [...segments, ...splitKey(part.slice(0, eq))], part.slice(eq + 1).trim());
      }
    }
    return;
  }
  entries.push({ path: segments.join('.'), key: segments.at(-1) ?? '', value });
}

export function tomlEntries(text) {
  const entries = [];
  let table = [];
  let multiline = '';
  for (const raw of text.split(/\r?\n/)) {
    if (multiline) {
      if (raw.includes(multiline)) multiline = '';
      continue;
    }
    const line = stripTomlComment(raw).trim();
    if (!line) continue;
    const header = line.match(/^\[\[?\s*([A-Za-z0-9_\-."' ]+?)\s*\]\]?$/);
    if (header) {
      table = splitKey(header[1]);
      continue;
    }
    const eq = scanTopLevel(line, '=')[0];
    if (eq === undefined) continue;
    const value = line.slice(eq + 1).trim();
    const triple = value.match(/^("""|''')/);
    if (triple && !value.slice(3).includes(triple[1])) multiline = triple[1];
    addEntry(entries, [...table, ...splitKey(line.slice(0, eq))], value);
  }
  return entries;
}

// ---------------------------------------------------------------------------------------------------------
// SR-20 and SR-33: wrangler.toml

const SECRET_KEY = /SECRET|PEPPER|TOKEN|KEY|PASSWORD/i;
const PUBLIC_ID_KEY = /^\s*(account_id|database_id|preview_database_id|namespace_id|preview_id|id)\s*=/;

export function checkWranglerSecrets(text) {
  const errors = [];
  for (const { path: keyPath, key, value } of tomlEntries(text)) {
    const hasLiteral = /^(".+"|'.+'|\d+)/.test(value) && value !== '""' && value !== "''";
    if (SECRET_KEY.test(key) && hasLiteral) {
      errors.push(`SR-20: wrangler.toml sets "${keyPath}". Use "wrangler secret put" instead.`);
    }
  }
  text.split(/\r?\n/).forEach((line, index) => {
    const where = `wrangler.toml line ${index + 1}`;
    if (line.includes('kr1_')) errors.push(`SR-20: ${where} contains a KeepRate install secret prefix.`);
    if (line.includes('PRIVATE KEY')) errors.push(`SR-20: ${where} contains a private key block.`);
    if (PUBLIC_ID_KEY.test(line)) return;
    for (const [token] of line.matchAll(/[A-Za-z0-9+/]{32,}={0,2}/g)) {
      const mixed = /[a-z]/.test(token) && /[A-Z]/.test(token) && /[0-9]/.test(token);
      if (mixed || /^[0-9a-f]{40,}$/i.test(token)) {
        errors.push(
          `SR-20: ${where} contains a value that looks like a secret (${token.length} characters).`,
        );
      }
    }
  });
  return errors;
}

export function checkInvocationLogs(text) {
  const errors = [];
  const warnings = [];
  const entries = tomlEntries(text);
  const has = (keyPath, value) => entries.some((e) => e.path === keyPath && e.value === value);
  for (const env of ['staging', 'production']) {
    // Wrangler environments do not inherit "observability", so each one must set it itself.
    if (!has(`env.${env}.observability.logs.invocation_logs`, 'false')) {
      errors.push(`SR-33: [env.${env}.observability.logs] must set invocation_logs = false.`);
    }
  }
  for (const entry of entries) {
    if (entry.key === 'invocation_logs' && entry.value !== 'false') {
      errors.push(`SR-33: "${entry.path}" must be false.`);
    }
    if (entry.key === 'logpush' && entry.value === 'true') {
      errors.push(`SR-33: "${entry.path}" would export request logs.`);
    }
  }
  if (!has('observability.logs.invocation_logs', 'false')) {
    warnings.push('SR-33: also set invocation_logs = false at top level, for a deploy without --env.');
  }
  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------------------
// SR-21, SR-22 and SR-25: workflows and composite actions

const PINNED = /^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/;

export function checkWorkflow(text, file, { isAction = false } = {}) {
  const errors = [];
  if (!isAction && !/^permissions\s*:/m.test(text)) {
    errors.push(`SR-21: ${file} has no top-level "permissions:" key.`);
  }
  if (/permissions\s*:\s*write-all/.test(text)) errors.push(`SR-21: ${file} grants write-all.`);
  if (text.includes('pull_request_target')) errors.push(`SR-22: ${file} mentions pull_request_target.`);
  if (/^\s*registry-url\s*:/m.test(text)) {
    errors.push(`SR-25: ${file} sets registry-url, which breaks OIDC trusted publishing.`);
  }
  if (/secrets\.NPM_TOKEN|^\s*NODE_AUTH_TOKEN\s*:/m.test(text)) {
    errors.push(`SR-25: ${file} uses a long-lived npm token.`);
  }
  text.split(/\r?\n/).forEach((line, index) => {
    const match =
      line.match(/^\s*(?:-\s+)?["']?uses["']?\s*:\s*(.+)$/) ?? line.match(/^[^#]*\{[^}]*\buses\s*:\s*(.+)$/);
    if (!match) return;
    const [, rest = ''] = match;
    const ref =
      rest
        .trim()
        .split(/[\s,}]/)[0]
        ?.replace(/^["']|["']$/g, '') ?? '';
    if (ref.startsWith('./')) return;
    const where = `${file} line ${index + 1}`;
    if (!PINNED.test(ref))
      errors.push(`SR-21: ${where}: "${ref}" is not pinned to a 40-character commit SHA.`);
    else if (!/#\s*v\d+\.\d+\.\d+/.test(rest)) errors.push(`SR-21: ${where}: add a "# vX.Y.Z" comment.`);
  });
  return errors;
}

// ---------------------------------------------------------------------------------------------------------
// SR-36: an artifact from another run is trusted only if this repository started that run (ADR-024)

/** Lines without comments, so that a rule can't be satisfied by writing about it. */
function yamlCode(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\s*(#|\/\/)/.test(line))
    .map(stripTomlComment);
}

/** List items with everything nested in them: enough to keep one step's "uses" and "with" together. */
function listItems(lines) {
  const items = [];
  let open = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    open = open.filter((item) => indent > item.indent);
    for (const item of open) item.lines.push(line);
    if (/^\s*-(\s|$)/.test(line)) {
      const item = { indent, lines: [line] };
      items.push(item);
      open.push(item);
    }
  }
  return items.map((item) => item.lines.join('\n'));
}

const EVENT_FILTER = /\bevent\s*===?\s*["'](schedule|workflow_dispatch)["']/;
const EVENT_PULL_REQUEST = /\bevent\s*===?\s*["']pull_request/;
const HEAD_REPOSITORY_FILTER =
  /head_repository\??\.full_name\s*===?\s*(env\.GITHUB_REPOSITORY\b|process\.env\.GITHUB_REPOSITORY\b|(\$\{\{\s*)?github\.repository\b)/;

function downloadsFromAnotherRun(lines) {
  const code = lines.join('\n');
  if (/\bgh\s+run\s+download\b/.test(code) || /\bartifacts\/[^\s"']+\/zip\b/.test(code)) return true;
  if (/\buses\s*:\s*["']?[\w.-]+\/action-download-artifact@/.test(code)) return true;
  return listItems(lines).some(
    (step) => /\bdownload-artifact@/.test(step) && /(^|[\s{,])run-id\s*:/.test(step),
  );
}

export function checkArtifactDownloads(text, file) {
  const lines = yamlCode(text);
  if (!downloadsFromAnotherRun(lines)) return [];
  const code = lines.join('\n');
  const errors = [];
  if (!EVENT_FILTER.test(code) || EVENT_PULL_REQUEST.test(code)) {
    errors.push(
      `SR-36: ${file} downloads another run's artifact without requiring a schedule or workflow_dispatch event.`,
    );
  }
  if (!HEAD_REPOSITORY_FILTER.test(code)) {
    errors.push(
      `SR-36: ${file} downloads another run's artifact without requiring head_repository.full_name to be this repository.`,
    );
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------------------
// SR-37: a job that can write the repository must not leave its token in .git/config (ADR-024)

/** The top-level lines and each job's lines, by indentation. */
function workflowParts(lines) {
  const jobs = [];
  const top = [];
  let inJobs = false;
  let jobIndent = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      inJobs = /^jobs\s*:/.test(line);
      jobIndent = 0;
    }
    if (!inJobs || indent === 0) {
      top.push(line);
      continue;
    }
    jobIndent ||= indent;
    if (indent === jobIndent) jobs.push({ name: line.trim().replace(/:.*$/, ''), lines: [] });
    jobs.at(-1)?.lines.push(line);
  }
  return { top, jobs };
}

/** What the "permissions:" key among these lines grants: undefined when there is no such key. */
function permissionsOf(lines, indent) {
  const at = lines.findIndex((line) => new RegExp(`^ {${indent}}permissions\\s*:`).test(line));
  if (at === -1) return undefined;
  const block = [lines[at]];
  for (const line of lines.slice(at + 1)) {
    if (line.length - line.trimStart().length <= indent) break;
    block.push(line);
  }
  return block.join('\n');
}

const CONTENTS_WRITE = /\bcontents\s*:\s*["']?write\b|\bwrite-all\b/;

export function checkWriteCheckouts(text, file) {
  const errors = [];
  const { top, jobs } = workflowParts(yamlCode(text));
  const inherited = permissionsOf(top, 0) ?? '';
  for (const job of jobs) {
    const body = job.lines.slice(1);
    const indent = body[0] ? body[0].length - body[0].trimStart().length : 0;
    if (!CONTENTS_WRITE.test(permissionsOf(body, indent) ?? inherited)) continue;
    for (const step of listItems(body)) {
      if (
        /\buses\s*:\s*["']?actions\/checkout@/.test(step) &&
        !/\bpersist-credentials\s*:\s*false\b/.test(step)
      ) {
        errors.push(
          `SR-37: ${file} job "${job.name}" has contents: write, so its checkout must set "persist-credentials: false".`,
        );
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------------------
// SR-23 and SR-24: the published CLI package

const LIFECYCLE_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'prepare',
  'prepublish',
  'prepublishOnly',
  'prepack',
  'postpack',
];

export function checkCliPackageJson(pkg) {
  const errors = [];
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
    'bundleDependencies',
    'bundledDependencies',
  ]) {
    const value = pkg[field];
    if (value && Object.keys(value).length > 0)
      errors.push(`SR-23: the CLI package must not have "${field}".`);
  }
  for (const script of LIFECYCLE_SCRIPTS) {
    if (pkg.scripts?.[script] !== undefined) errors.push(`SR-23: the CLI package has a "${script}" script.`);
  }
  return errors;
}

/** `result` is one entry of `npm pack --json` output. */
export function checkPackResult(result) {
  const errors = [];
  const files = (result.files ?? []).map((f) => f.path.replaceAll('\\', '/'));
  for (const file of files) {
    if (!PACK_ALLOWLIST.includes(file)) errors.push(`SR-24: unexpected file in the tarball: ${file}`);
  }
  if (!files.includes('dist/keeprate.mjs')) errors.push('SR-24: the tarball has no dist/keeprate.mjs.');
  if (!(result.unpackedSize <= MAX_UNPACKED_BYTES)) {
    errors.push(`SR-24: unpacked size ${result.unpackedSize} bytes is over ${MAX_UNPACKED_BYTES}.`);
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------------------
// SR-26: security.txt

export function checkSecurityTxt(text, now = Date.now()) {
  const errors = [];
  if (!/^Contact:\s*\S+/im.test(text)) errors.push('SR-26: security.txt has no "Contact:" line.');
  const expires = text.match(/^Expires:\s*(\S+)/im)?.[1];
  const time = expires ? Date.parse(expires) : Number.NaN;
  if (Number.isNaN(time)) errors.push('SR-26: security.txt has no valid "Expires:" date.');
  else if (time - now < MIN_SECURITY_TXT_DAYS * 86_400_000) {
    errors.push(`SR-26: security.txt expires on ${expires}, less than ${MIN_SECURITY_TXT_DAYS} days away.`);
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------------------
// SR-32: skills

export function splitSkill(text) {
  const match = text.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return null;
  return { frontmatter: match[1].split(/\r?\n/), body: match[2].replaceAll('\r\n', '\n') };
}

/** Where the skills install the CLI: a folder of the user, outside any project. */
const SKILL_PREFIX = '$HOME/.keeprate/npx';

/**
 * The commands of both skills (ADR-024). The current repository must not choose what runs, so there is no npx:
 * npm only installs, with an explicit prefix and registry, and the user's node runs the file by full path.
 * The npm_config_prefix variable is for npm's shell wrapper on Windows, which reads the repository's .npmrc.
 */
export function skillCommands(version) {
  const cli = `node "${SKILL_PREFIX}/node_modules/${NPM_PACKAGE}/dist/keeprate.mjs"`;
  return {
    install:
      `npm_config_prefix="${SKILL_PREFIX}" npm install --prefix="${SKILL_PREFIX}" ` +
      '--registry=https://registry.npmjs.org/ --ignore-scripts --no-audit --no-fund ' +
      `${NPM_PACKAGE}@${version}`,
    report: `${cli} --json`,
    dryRun: `${cli} share --dry-run --json`,
    /** Followed by the hash. Never pre-approved. */
    confirm: `${cli} share --confirm`,
  };
}

export function allowedRules(version) {
  const { install, report, dryRun } = skillCommands(version);
  return [install, report, dryRun].map((command) => `Bash(${command})`);
}

export function checkSkill(text, { version, name, file }) {
  const errors = [];
  const skill = splitSkill(text);
  if (!skill) return [`SR-32: ${file} has no frontmatter.`];
  const values = (key) =>
    skill.frontmatter.filter((l) => l.startsWith(`${key}:`)).map((l) => l.slice(key.length + 1).trim());
  if (values('name').join() !== name) errors.push(`SR-32: ${file} must have "name: ${name}".`);
  if (values('disable-model-invocation').join() !== 'true') {
    errors.push(`SR-32: ${file} must set "disable-model-invocation: true".`);
  }
  const lines = values('allowed-tools');
  if (lines.length !== 1) {
    errors.push(`SR-32: ${file} must have exactly one "allowed-tools:" line.`);
  } else {
    const [line] = lines;
    if (line.includes('*')) errors.push(`SR-32: ${file} has a wildcard in allowed-tools.`);
    for (const [rule] of line.matchAll(/Bash\([^()]*\)/g)) {
      if (/\bshare\b/.test(rule) && !/\sshare --dry-run\b/.test(rule)) {
        errors.push(`SR-32: ${file} pre-approves share without --dry-run.`);
      }
    }
    const expected = allowedRules(version).join(' ');
    if (line !== expected) errors.push(`SR-32: ${file} allowed-tools must be exactly: ${expected}`);
  }
  // A rule only matches when the body tells Claude to run exactly that command.
  for (const command of Object.values(skillCommands(version))) {
    if (!skill.body.includes(command))
      errors.push(`SR-32: ${file} body does not have the command: ${command}`);
  }
  for (const [, pkg, pinned] of skill.body.matchAll(/(?<![\w.-])(keeprate[\w.-]*)@([^\s`"']+)/g)) {
    if (pkg !== NPM_PACKAGE || pinned !== version) {
      errors.push(`SR-32: ${file} body names ${pkg}@${pinned}; expected ${NPM_PACKAGE}@${version}.`);
    }
  }
  // A command position only: the install folder itself is called ".keeprate/npx".
  if (/(?<![\w./-])(npx|bunx|npm exec|pnpm dlx|yarn dlx)\s[^\n`]*keeprate/.test(skill.body)) {
    errors.push(
      `SR-32: ${file} body runs the CLI through a package runner, which lets a repository choose the code.`,
    );
  }
  if (/\s--yes\b/.test(skill.body)) errors.push(`SR-32: ${file} mentions a --yes flag.`);
  return errors;
}

// ---------------------------------------------------------------------------------------------------------
// Repository run

function listFiles(dir, filter, recursive = false) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return recursive ? listFiles(full, filter, true) : [];
    return filter(entry.name) ? [full] : [];
  });
}

function npmPack(cwd) {
  const windows = process.platform === 'win32';
  // Fixed arguments only; a shell is needed on Windows because npm is a .cmd file.
  const output = execFileSync('npm pack --dry-run --json --ignore-scripts', {
    cwd,
    encoding: 'utf8',
    shell: windows ? true : '/bin/sh',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const parsed = JSON.parse(output);
  return Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
}

export function runChecks({ root, env = process.env, now = Date.now() }) {
  const errors = [];
  const warnings = [];
  const at = (...parts) => path.join(root, ...parts);
  const read = (file) => readFileSync(at(file), 'utf8');
  const required = (flag) => env[flag] === '1' || env[flag] === 'true';
  const absent = (flag, message) => (required(flag) ? errors : warnings).push(message);

  // SR-21, SR-22, SR-25, SR-36, SR-37
  const isYaml = (name) => /\.ya?ml$/.test(name);
  const workflows = listFiles(at('.github', 'workflows'), isYaml);
  if (workflows.length === 0) errors.push('SR-21: no workflow files found in .github/workflows.');
  const actions = listFiles(at('.github', 'actions'), isYaml, true);
  for (const file of [...workflows, ...actions]) {
    const relative = path.relative(root, file).replaceAll('\\', '/');
    const isAction = actions.includes(file);
    const text = readFileSync(file, 'utf8');
    errors.push(...checkWorkflow(text, relative, { isAction }));
    errors.push(...checkArtifactDownloads(text, relative));
    if (!isAction) errors.push(...checkWriteCheckouts(text, relative));
  }

  // SR-20, SR-33
  for (const other of ['wrangler.json', 'wrangler.jsonc']) {
    if (existsSync(at('apps', 'api', other))) {
      errors.push(`SR-20: apps/api/${other} is not checked; the config must be apps/api/wrangler.toml.`);
    }
  }
  if (existsSync(at('apps', 'api', 'wrangler.toml'))) {
    const toml = read('apps/api/wrangler.toml');
    errors.push(...checkWranglerSecrets(toml));
    const logs = checkInvocationLogs(toml);
    errors.push(...logs.errors);
    warnings.push(...logs.warnings);
  } else {
    absent('CI_REQUIRE_API', 'SR-20/SR-33: apps/api/wrangler.toml is absent; skipped.');
  }

  // SR-23, SR-24
  let cliName;
  if (existsSync(at('packages', 'cli', 'package.json'))) {
    const pkg = JSON.parse(read('packages/cli/package.json'));
    cliName = pkg.name;
    errors.push(...checkCliPackageJson(pkg));
  } else {
    errors.push('SR-23: packages/cli/package.json is missing.');
  }
  if (existsSync(at('packages', 'cli', 'dist'))) {
    try {
      errors.push(...checkPackResult(npmPack(at('packages', 'cli'))));
    } catch (error) {
      errors.push(`SR-24: "npm pack --dry-run" failed: ${error.message.split('\n')[0]}`);
    }
  } else {
    absent('CI_REQUIRE_DIST', 'SR-24: packages/cli/dist is absent; skipped.');
  }
  if (cliName !== undefined && cliName !== NPM_PACKAGE) {
    absent(
      'CI_REQUIRE_DIST',
      `ADR-015: packages/cli/package.json is named "${cliName}" but must be "${NPM_PACKAGE}" before publishing.`,
    );
  }

  // SR-26
  const securityTxt = 'apps/web/public/.well-known/security.txt';
  if (existsSync(at(securityTxt))) errors.push(...checkSecurityTxt(read(securityTxt), now));
  else absent('CI_REQUIRE_WEB', `SR-26: ${securityTxt} is absent; skipped.`);

  // SR-32
  let version;
  try {
    version = JSON.parse(read('plugin/.claude-plugin/plugin.json')).version;
  } catch {
    errors.push('SR-32: plugin/.claude-plugin/plugin.json is missing or not valid JSON.');
  }
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
    errors.push('SR-32: plugin.json "version" must be an exact X.Y.Z.');
  } else {
    const bodies = [];
    for (const { file, name } of SKILL_FILES) {
      if (!existsSync(at(file))) {
        errors.push(`SR-32: ${file} is missing.`);
        continue;
      }
      const text = read(file);
      errors.push(...checkSkill(text, { version, name, file }));
      bodies.push(splitSkill(text)?.body);
    }
    if (bodies.length === 2 && bodies[0] !== bodies[1]) {
      errors.push('SR-32: the two SKILL.md files must have the same body.');
    }
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------------------
// Self-test

export function selfTest() {
  const sha = 'a'.repeat(40);
  const goodToml = `
name = "keeprate-api" # comment with KR_PEPPER mentioned
[vars]
KR_POW_BITS = "22"
[observability.logs]
invocation_logs = false
[env.staging.observability.logs]
invocation_logs = false
[[env.staging.d1_databases]]
database_id = "01234567-89ab-cdef-0123-456789abcdef"
[env.production]
observability = { enabled = true, logs = { invocation_logs = false } }
`;
  const workflow = (uses, extra = '') =>
    `on: push\npermissions:\n  contents: read\njobs:\n  a:\n    steps:\n      - uses: ${uses}\n${extra}`;
  const commands = skillCommands('1.0.0');
  const skillBody = Object.values(commands).join('\n');
  const skill = (version, rules = allowedRules(version).join(' '), flag = 'true') =>
    `---\nname: check\ndisable-model-invocation: ${flag}\nallowed-tools: ${rules}\n---\n${Object.values(skillCommands(version)).join('\n')}\n`;
  const withBody = (body) =>
    `---\nname: check\ndisable-model-invocation: true\nallowed-tools: ${allowedRules('1.0.0').join(' ')}\n---\n${body}\n`;
  const extraRule = (command) => skill('1.0.0', `${allowedRules('1.0.0').join(' ')} Bash(${command})`);
  const skillOptions = { version: '1.0.0', name: 'check', file: 'SKILL.md' };

  const download = 'gh run download "$id" --name catalog';
  const jsFilter =
    'runs.find((r) => (r.event === "schedule" || r.event === "workflow_dispatch") &&\n' +
    '  r.head_repository?.full_name === process.env.GITHUB_REPOSITORY);';
  const jqFilter = 'select((.event == "schedule") and .head_repository.full_name == env.GITHUB_REPOSITORY)';
  const action = (...parts) => `runs:\n  steps:\n    - run: |\n        ${parts.join('\n        ')}\n`;
  const downloadStep = (withRunId) =>
    `steps:\n  - uses: actions/download-artifact@${sha} # v8.0.0\n    with:\n      name: catalog\n${withRunId ? '      run-id: 1\n' : ''}  - run: echo\n`;
  const writeJob = (withLines, permissions = 'contents: write') =>
    `on: push\npermissions:\n  contents: read\njobs:\n  export:\n    permissions:\n      ${permissions}\n    steps:\n` +
    `      - uses: actions/checkout@${sha} # v7.0.0\n${withLines}      - run: git push\n`;
  const noPersist = '        with:\n          persist-credentials: false\n';
  const pack = (paths, unpackedSize = 1000) => ({ files: paths.map((p) => ({ path: p })), unpackedSize });
  const now = Date.parse('2026-12-24T00:00:00Z');
  const fakeBase64 = 'Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A';

  /** [label, errors returned, expect at least one error] */
  const cases = [
    ['SR-20 clean toml', checkWranglerSecrets(goodToml), false],
    ['SR-20 secret var', checkWranglerSecrets('[vars]\nKR_PEPPER = "x"'), true],
    ['SR-20 inline secret', checkWranglerSecrets('vars = { API_TOKEN = "x" }'), true],
    ['SR-20 base64 blob', checkWranglerSecrets(`[vars]\nVALUE = "${fakeBase64}"`), true],
    ['SR-20 blob in comment', checkWranglerSecrets(`# old: ${fakeBase64}`), true],
    ['SR-20 install secret', checkWranglerSecrets('X = "kr1_abc"'), true],
    ['SR-21 pinned', checkWorkflow(workflow(`actions/checkout@${sha} # v1.0.0`), 'w.yml'), false],
    ['SR-21 local', checkWorkflow(workflow('./.github/actions/setup'), 'w.yml'), false],
    ['SR-21 subpath', checkWorkflow(workflow(`github/codeql-action/init@${sha} # v4.0.0`), 'w.yml'), false],
    ['SR-21 tag', checkWorkflow(workflow('actions/checkout@v4'), 'w.yml'), true],
    ['SR-21 short sha', checkWorkflow(workflow('actions/checkout@abc1234 # v1.0.0'), 'w.yml'), true],
    ['SR-21 no version comment', checkWorkflow(workflow(`actions/checkout@${sha}`), 'w.yml'), true],
    ['SR-21 flow mapping', checkWorkflow('permissions: {}\nsteps: [{ uses: a/b@main }]', 'w.yml'), true],
    ['SR-21 no permissions', checkWorkflow('on: push\njobs: {}\n', 'w.yml'), true],
    [
      'SR-21 composite action',
      checkWorkflow('runs:\n  using: composite\n', 'a.yml', { isAction: true }),
      false,
    ],
    ['SR-21 write-all', checkWorkflow('permissions: write-all\n', 'w.yml'), true],
    ['SR-22 target', checkWorkflow('on: pull_request_target\npermissions: {}\n', 'w.yml'), true],
    ['SR-25 registry-url', checkWorkflow('permissions: {}\n  registry-url: x\n', 'w.yml'), true],
    ['SR-23 clean', checkCliPackageJson({ scripts: { build: 'x' }, devDependencies: { a: '1' } }), false],
    ['SR-23 dependency', checkCliPackageJson({ dependencies: { a: '1' } }), true],
    ['SR-23 postinstall', checkCliPackageJson({ scripts: { postinstall: 'x' } }), true],
    ['SR-24 allowlisted', checkPackResult(pack(PACK_ALLOWLIST)), false],
    ['SR-24 extra file', checkPackResult(pack([...PACK_ALLOWLIST, 'src/index.ts'])), true],
    ['SR-24 too big', checkPackResult(pack(PACK_ALLOWLIST, MAX_UNPACKED_BYTES + 1)), true],
    ['SR-26 valid', checkSecurityTxt('Contact: https://x\nExpires: 2027-12-01T00:00:00Z', now), false],
    ['SR-26 expiring', checkSecurityTxt('Contact: https://x\nExpires: 2027-01-01T00:00:00Z', now), true],
    ['SR-26 no contact', checkSecurityTxt('Expires: 2027-12-01T00:00:00Z', now), true],
    ['SR-32 clean', checkSkill(skill('1.0.0'), skillOptions), false],
    ['SR-32 wildcard', checkSkill(skill('1.0.0', `Bash(npx -y ${NPM_PACKAGE}@1.0.0 *)`), skillOptions), true],
    ['SR-32 extra wildcard', checkSkill(extraRule('node *'), skillOptions), true],
    [
      'SR-32 share allowed',
      checkSkill(extraRule(`${commands.confirm} 0123456789abcdef`), skillOptions),
      true,
    ],
    ['SR-32 bare share allowed', checkSkill(extraRule('npx -y x share'), skillOptions), true],
    [
      'SR-32 npx form',
      checkSkill(
        skill(
          '1.0.0',
          `Bash(npx -y ${NPM_PACKAGE}@1.0.0 --json) Bash(npx -y ${NPM_PACKAGE}@1.0.0 share --dry-run --json)`,
        ),
        skillOptions,
      ),
      true,
    ],
    [
      'SR-32 no explicit registry',
      checkSkill(skill('1.0.0').replaceAll(' --registry=https://registry.npmjs.org/', ''), skillOptions),
      true,
    ],
    [
      'SR-32 no prefix',
      checkSkill(skill('1.0.0').replaceAll(' --prefix="$HOME/.keeprate/npx"', ''), skillOptions),
      true,
    ],
    [
      'SR-32 no prefix variable',
      checkSkill(skill('1.0.0').replaceAll('npm_config_prefix="$HOME/.keeprate/npx" ', ''), skillOptions),
      true,
    ],
    ['SR-32 body lacks a command', checkSkill(withBody(commands.install), skillOptions), true],
    [
      'SR-32 body runs npx',
      checkSkill(withBody(`${skillBody}\nnpx ${NPM_PACKAGE} --json`), skillOptions),
      true,
    ],
    ['SR-32 body other pin', checkSkill(withBody(`${skillBody}\n${NPM_PACKAGE}@latest`), skillOptions), true],
    ['SR-32 wrong version', checkSkill(skill('1.0.1'), skillOptions), true],
    ['SR-32 model invocation', checkSkill(skill('1.0.0', undefined, 'false'), skillOptions), true],
    [
      'SR-32 squattable name',
      checkSkill(skill('1.0.0').replaceAll(NPM_PACKAGE, 'keeprate'), skillOptions),
      true,
    ],
    ['SR-36 filtered in JavaScript', checkArtifactDownloads(action(jsFilter, download), 'a.yml'), false],
    ['SR-36 filtered in jq', checkArtifactDownloads(action(jqFilter, download), 'a.yml'), false],
    ['SR-36 same-run download', checkArtifactDownloads(downloadStep(false), 'w.yml'), false],
    ['SR-36 no filter', checkArtifactDownloads(action('gh run list --branch main', download), 'a.yml'), true],
    [
      'SR-36 filter only in comments',
      checkArtifactDownloads(action(`# ${jqFilter}`, download), 'a.yml'),
      true,
    ],
    [
      'SR-36 event only',
      checkArtifactDownloads(action('select(.event == "schedule")', download), 'a.yml'),
      true,
    ],
    [
      'SR-36 repository only',
      checkArtifactDownloads(
        action('select(.head_repository.full_name == env.GITHUB_REPOSITORY)', download),
        'a.yml',
      ),
      true,
    ],
    [
      'SR-36 pull_request accepted',
      checkArtifactDownloads(action(jqFilter, 'select(.event == "pull_request")', download), 'a.yml'),
      true,
    ],
    ['SR-36 run-id download', checkArtifactDownloads(downloadStep(true), 'w.yml'), true],
    [
      'SR-36 artifact zip',
      checkArtifactDownloads(action('gh api repos/a/b/actions/artifacts/$id/zip > a.zip'), 'a.yml'),
      true,
    ],
    ['SR-37 not persisted', checkWriteCheckouts(writeJob(noPersist), 'w.yml'), false],
    ['SR-37 read-only job', checkWriteCheckouts(writeJob('', 'contents: read'), 'w.yml'), false],
    ['SR-37 persisted by default', checkWriteCheckouts(writeJob(''), 'w.yml'), true],
    [
      'SR-37 persisted explicitly',
      checkWriteCheckouts(writeJob(noPersist.replace('false', 'true')), 'w.yml'),
      true,
    ],
    [
      'SR-37 only a comment',
      checkWriteCheckouts(writeJob('        # persist-credentials: false\n'), 'w.yml'),
      true,
    ],
    [
      'SR-37 top-level write',
      checkWriteCheckouts(
        `permissions:\n  contents: write\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@${sha} # v7.0.0\n`,
        'w.yml',
      ),
      true,
    ],
    ['SR-33 both envs', checkInvocationLogs(goodToml).errors, false],
    [
      'SR-33 top level only',
      checkInvocationLogs('[observability.logs]\ninvocation_logs = false').errors,
      true,
    ],
    [
      'SR-33 turned on',
      checkInvocationLogs(`${goodToml}\n[env.dev.observability.logs]\ninvocation_logs = true`).errors,
      true,
    ],
  ];

  return cases
    .filter(([, errors, expectError]) => errors.length > 0 !== expectError)
    .map(([label, errors, expectError]) => {
      const wanted = expectError ? 'errors' : 'none';
      return `${label}: expected ${wanted}, got ${JSON.stringify(errors)}`;
    });
}

// ---------------------------------------------------------------------------------------------------------

function main(argv) {
  if (argv.includes('--self-test')) {
    const failures = selfTest();
    for (const failure of failures) console.error(`FAIL ${failure}`);
    console.log(
      failures.length === 0 ? 'sr-checks self-test passed' : `${failures.length} self-test failures`,
    );
    return failures.length === 0 ? 0 : 1;
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { errors, warnings } = runChecks({ root });
  for (const warning of warnings) console.warn(`WARN ${warning}`);
  for (const error of errors) console.error(`FAIL ${error}`);
  console.log(
    errors.length === 0
      ? `sr-checks passed (${warnings.length} warnings)`
      : `sr-checks failed: ${errors.length} errors, ${warnings.length} warnings`,
  );
  return errors.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
