import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import process from 'node:process';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(MODULE_DIR, '..');
const DEFAULT_RUNTIME_DIR = 'codex-loop';
const DEFAULT_PRD_PATH = join(DEFAULT_RUNTIME_DIR, 'prd.json');
const PROGRESS_HEADER = '## Codebase Patterns\n\n';

export async function main(argv = process.argv.slice(2), io = defaultIo()) {
  const options = parseArgs(argv);

  if (options.help) {
    io.stdout.write(helpText());
    return;
  }

  if (options.version) {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    io.stdout.write(`${pkg.version}\n`);
    return;
  }

  const root = resolve(options.root ?? process.cwd());

  if (options.command === 'init') {
    initRuntime(root, options, io);
    return;
  }

  if (options.command === 'validate') {
    const prd = loadPrd(root, options.prdPath);
    io.stdout.write(formatPrdSummary(prd));
    return;
  }

  if (options.command === 'preflight') {
    const report = preflight(root, options);
    io.stdout.write(formatPreflight(report));
    if (report.failures.length > 0) {
      throw new Error('preflight failed');
    }
    return;
  }

  if (options.command !== 'run') {
    throw new Error(`unknown command: ${options.command}`);
  }

  await runLoop(root, options, io);
}

export function parseArgs(argv) {
  const out = {
    command: 'run',
    root: null,
    prdPath: DEFAULT_PRD_PATH,
    yes: false,
    dryRun: false,
    force: false,
    codexBin: process.env.CODEX_LOOP_CODEX_BIN || 'codex',
    model: null,
    sandbox: process.env.CODEX_LOOP_SANDBOX || 'workspace-write',
    bypassApprovals: false,
    maxStories: null,
    archiveCommit: true,
    help: false,
    version: false,
  };

  const commands = new Set(['run', 'preflight', 'validate', 'init']);
  const args = [...argv];
  if (args[0] && commands.has(args[0])) {
    out.command = args.shift();
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--version' || arg === '-v') {
      out.version = true;
    } else if (arg === '--root' || arg === '--project-root' || arg === '-C') {
      out.root = requireValue(args, ++index, arg);
    } else if (arg === '--prd') {
      out.prdPath = requireValue(args, ++index, arg);
    } else if (arg === '--yes' || arg === '-y') {
      out.yes = true;
    } else if (arg === '--dry-run') {
      out.dryRun = true;
    } else if (arg === '--force') {
      out.force = true;
    } else if (arg === '--codex-bin') {
      out.codexBin = requireValue(args, ++index, arg);
    } else if (arg === '--model') {
      out.model = requireValue(args, ++index, arg);
    } else if (arg === '--sandbox') {
      out.sandbox = requireValue(args, ++index, arg);
    } else if (arg === '--bypass-approvals') {
      out.bypassApprovals = true;
    } else if (arg === '--max-stories') {
      out.maxStories = Number(requireValue(args, ++index, arg));
      if (!Number.isInteger(out.maxStories) || out.maxStories < 1) {
        throw new Error('--max-stories must be a positive integer');
      }
    } else if (arg === '--no-archive-commit') {
      out.archiveCommit = false;
    } else {
      throw new Error(`unknown option: ${arg}`);
    }
  }

  return out;
}

function requireValue(args, index, name) {
  const value = args[index];
  if (!value || value.startsWith('--')) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

export async function runLoop(root, options, io = defaultIo()) {
  const report = preflight(root, options);
  io.stdout.write(formatPreflight(report));

  if (report.failures.length > 0) {
    throw new Error('preflight failed');
  }

  if (report.warnings.length > 0 && !options.yes && !options.dryRun) {
    const answer = await ask(io, `${report.warnings.length} warnings. Continue? [y/N] `);
    if (!/^y(es)?$/i.test(answer.trim())) {
      throw new Error('stopped before running workers');
    }
  }

  setupRuntime(root, options, io);
  let prd = loadPrd(root, options.prdPath);
  const stack = detectStack(root);
  const browserTools = detectBrowserTools(root);
  const pending = pendingStories(prd).slice(0, options.maxStories ?? undefined);

  if (pending.length === 0) {
    completeRun(root, prd.branchName, options, io);
    io.stdout.write('<promise>COMPLETE</promise>\n');
    return;
  }

  for (const story of pending) {
    io.stdout.write(`\n==> ${story.id}: ${story.title}\n`);
    if (options.dryRun) {
      io.stdout.write(`[dry-run] would spawn Codex worker for ${story.id}\n`);
      continue;
    }

    const beforeHead = git(root, ['rev-parse', 'HEAD']).stdout.trim();
    const prompt = buildWorkerPrompt(root, prd, story, stack, browserTools);
    runWorker(root, prompt, story, options);
    verifyWorker(root, beforeHead, story, options);
    prd = loadPrd(root, options.prdPath);
  }

  if (!options.dryRun && pendingStories(prd).length === 0) {
    completeRun(root, prd.branchName, options, io);
    io.stdout.write('<promise>COMPLETE</promise>\n');
  }
}

export function preflight(root, options = {}) {
  const checks = [];
  const warnings = [];
  const failures = [];
  const add = (status, label, detail = '') => {
    checks.push({ status, label, detail });
    if (status === 'fail') failures.push({ label, detail });
    if (status === 'warn') warnings.push({ label, detail });
  };

  const gitRepo = run('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root });
  if (gitRepo.status === 0 && gitRepo.stdout.trim() === 'true') {
    add('ok', 'git repo');
  } else {
    add('fail', 'git repo', 'not inside a git repository');
  }

  let prd = null;
  try {
    prd = loadPrd(root, options.prdPath ?? DEFAULT_PRD_PATH);
    add('ok', 'prd.json found', `${prd.userStories.length} stories, ${pendingStories(prd).length} pending`);
  } catch (error) {
    add('fail', 'prd.json found', error.message);
  }

  const mainRef = resolveMainRef(root);
  if (mainRef) {
    add('ok', 'main branch', mainRef);
  } else {
    add('fail', 'main branch', 'could not resolve main, master, origin/main, or origin/master');
  }

  if (!options.dryRun && prd && pendingStories(prd).length > 0) {
    if (commandExists(options.codexBin ?? 'codex', root)) {
      add('ok', 'codex worker command', options.codexBin ?? 'codex');
    } else {
      add('fail', 'codex worker command', `${options.codexBin ?? 'codex'} not found`);
    }
  } else {
    add('ok', 'codex worker command', options.dryRun ? 'skipped for dry-run' : 'no pending stories');
  }

  const stack = detectStack(root);
  if (stack.typecheck) {
    add('ok', 'typecheck', stack.typecheck);
  } else {
    add('warn', 'typecheck', 'none detected');
  }
  if (stack.test) {
    add('ok', 'test', stack.test);
  } else {
    add('warn', 'test', 'none detected');
  }

  const status = run('git', ['status', '--porcelain'], { cwd: root });
  if (status.status === 0 && status.stdout.trim() === '') {
    add('ok', 'working tree', 'clean');
  } else if (status.status === 0) {
    add('warn', 'working tree', 'not clean');
  }

  const browserTools = detectBrowserTools(root);
  if (browserTools.length > 0) {
    add('ok', 'browser automation', browserTools.join(', '));
  } else {
    add('warn', 'browser automation', 'none detected');
  }

  return { checks, warnings, failures };
}

export function loadPrd(root, prdPath = DEFAULT_PRD_PATH) {
  const fullPath = resolve(root, prdPath);
  if (!existsSync(fullPath)) {
    throw new Error(`${prdPath} does not exist`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
  } catch (error) {
    throw new Error(`${prdPath} is not valid JSON: ${error.message}`);
  }
  validatePrd(parsed, prdPath);
  return parsed;
}

export function validatePrd(prd, label = 'prd.json') {
  const errors = [];
  if (!prd || typeof prd !== 'object' || Array.isArray(prd)) {
    throw new Error(`${label} must be a JSON object`);
  }
  if (!isNonEmptyString(prd.project)) errors.push('project must be a non-empty string');
  if (!isNonEmptyString(prd.branchName)) errors.push('branchName must be a non-empty string');
  if (!isNonEmptyString(prd.description)) errors.push('description must be a non-empty string');
  if (!Array.isArray(prd.userStories) || prd.userStories.length === 0) {
    errors.push('userStories must be a non-empty array');
  } else {
    const ids = new Set();
    prd.userStories.forEach((story, index) => {
      const prefix = `userStories[${index}]`;
      if (!isNonEmptyString(story?.id)) errors.push(`${prefix}.id must be a non-empty string`);
      if (!isNonEmptyString(story?.title)) errors.push(`${prefix}.title must be a non-empty string`);
      if (!isNonEmptyString(story?.description)) errors.push(`${prefix}.description must be a non-empty string`);
      if (!Array.isArray(story?.acceptanceCriteria) || story.acceptanceCriteria.length === 0) {
        errors.push(`${prefix}.acceptanceCriteria must be a non-empty array`);
      }
      if (!Number.isInteger(story?.priority)) errors.push(`${prefix}.priority must be an integer`);
      if (typeof story?.passes !== 'boolean') errors.push(`${prefix}.passes must be a boolean`);
      if (story?.id) {
        if (ids.has(story.id)) errors.push(`${prefix}.id duplicates ${story.id}`);
        ids.add(story.id);
      }
    });
  }
  if (errors.length > 0) {
    throw new Error(`${label} validation failed: ${errors.join('; ')}`);
  }
}

export function pendingStories(prd) {
  return prd.userStories
    .filter((story) => story.passes === false)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
}

export function detectStack(root) {
  const packagePath = join(root, 'package.json');
  if (existsSync(packagePath)) {
    const pkg = safeJson(packagePath);
    const scripts = pkg?.scripts ?? {};
    const hasTsconfig = existsSync(join(root, 'tsconfig.json'));
    return {
      type: 'node',
      typecheck: scripts.typecheck ? 'npm run typecheck' : hasTsconfig ? 'npx tsc --noEmit' : null,
      test: scripts.test ? 'npm test' : null,
    };
  }

  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'setup.py'))) {
    return {
      type: 'python',
      typecheck: commandExists('mypy', root) ? 'mypy .' : null,
      test: commandExists('pytest', root) ? 'pytest' : null,
    };
  }

  if (existsSync(join(root, 'Cargo.toml'))) {
    return { type: 'rust', typecheck: 'cargo check', test: 'cargo test' };
  }

  if (existsSync(join(root, 'go.mod'))) {
    return { type: 'go', typecheck: 'go build ./...', test: 'go test ./...' };
  }

  if (existsSync(join(root, 'Makefile'))) {
    return { type: 'make', typecheck: null, test: null };
  }

  return { type: 'unknown', typecheck: null, test: null };
}

export function detectBrowserTools(root) {
  const tools = [];
  const packagePath = join(root, 'package.json');
  if (existsSync(join(root, 'node_modules', '.bin', 'playwright'))) tools.push('playwright');
  if (existsSync(join(root, 'node_modules', '.bin', 'puppeteer'))) tools.push('puppeteer');
  if (existsSync(packagePath)) {
    const pkg = safeJson(packagePath) ?? {};
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    if (deps.playwright || deps['@playwright/test']) pushUnique(tools, 'playwright');
    if (deps.puppeteer) pushUnique(tools, 'puppeteer');
  }
  if (process.env.CODEX_BROWSER) pushUnique(tools, 'codex-browser');
  return tools;
}

export function setupRuntime(root, options, io = defaultIo()) {
  const prd = loadPrd(root, options.prdPath);
  const runtimeDir = join(root, DEFAULT_RUNTIME_DIR);
  mkdirSync(runtimeDir, { recursive: true });
  ensureProgress(root);
  archiveStaleBranchState(root, prd.branchName, io);
  checkoutBranch(root, prd.branchName);
  writeFileSync(join(runtimeDir, '.last-branch'), `${prd.branchName}\n`);
}

function archiveStaleBranchState(root, branchName, io) {
  const runtimeDir = join(root, DEFAULT_RUNTIME_DIR);
  const lastBranchPath = join(runtimeDir, '.last-branch');
  if (!existsSync(lastBranchPath)) return;

  const previous = readFileSync(lastBranchPath, 'utf8').trim();
  if (!previous || previous === branchName) return;

  const archiveDir = nextAvailableArchiveDir(root, `${today()}-${sanitizePathPart(previous)}`);
  mkdirSync(archiveDir, { recursive: true });
  for (const file of ['progress.txt', '.last-branch']) {
    const source = join(runtimeDir, file);
    if (existsSync(source)) {
      renameSync(source, join(archiveDir, file));
    }
  }
  ensureProgress(root);
  io.stdout.write(`Archived previous Codex Loop state for ${previous} to ${archiveDir}\n`);
}

export function checkoutBranch(root, branchName) {
  const current = git(root, ['branch', '--show-current']).stdout.trim();
  if (current === branchName) return;

  if (gitOk(root, ['rev-parse', '--verify', branchName])) {
    git(root, ['switch', branchName], { inherit: true });
    return;
  }

  const remoteRef = `origin/${branchName}`;
  if (gitOk(root, ['rev-parse', '--verify', remoteRef])) {
    git(root, ['switch', '--track', remoteRef], { inherit: true });
    return;
  }

  const base = resolveMainRef(root);
  if (!base) throw new Error('cannot create branch because no main/master base was found');
  git(root, ['switch', '-c', branchName, base], { inherit: true });
}

export function buildWorkerPrompt(root, prd, story, stack, browserTools) {
  const templatePath = resolveTemplatePath(root);
  const template = readFileSync(templatePath, 'utf8');
  return fillTemplate(template, {
    STORY_ID: story.id,
    STORY_TITLE: story.title,
    BRANCH_NAME: prd.branchName,
    TYPECHECK_CMD: stack.typecheck ?? '(skip - not configured)',
    TEST_CMD: stack.test ?? '(skip - not configured)',
    BROWSER_TOOLS: browserTools.length > 0 ? browserTools.join(', ') : 'none',
  });
}

export function fillTemplate(template, values) {
  let output = template;
  for (const [key, value] of Object.entries(values)) {
    output = output.replaceAll(`[${key}]`, value);
  }
  return output;
}

export function resolveTemplatePath(root) {
  const local = join(root, '.codex', 'skills', 'codex-loop', 'subagent-prompt.md');
  if (existsSync(local)) return local;
  const packageTemplate = join(PACKAGE_ROOT, 'subagent-prompt.md');
  if (existsSync(packageTemplate)) return packageTemplate;
  throw new Error('subagent-prompt.md not found');
}

export function runWorker(root, prompt, story, options) {
  const logDir = join(root, DEFAULT_RUNTIME_DIR, 'worker-logs');
  mkdirSync(logDir, { recursive: true });
  const outputPath = join(logDir, `${sanitizePathPart(story.id)}-last-message.txt`);
  const args = ['exec', '--cd', root, '--output-last-message', outputPath];
  if (options.model) args.push('--model', options.model);
  if (options.bypassApprovals) {
    args.push('--dangerously-bypass-approvals-and-sandbox');
  } else if (options.sandbox) {
    args.push('--sandbox', options.sandbox);
  }
  args.push('-');

  const result = spawnSync(options.codexBin ?? 'codex', args, {
    cwd: root,
    input: prompt,
    encoding: 'utf8',
    stdio: ['pipe', 'inherit', 'inherit'],
  });

  if (result.status !== 0) {
    throw new Error(`Codex worker for ${story.id} exited with status ${result.status}`);
  }
}

export function verifyWorker(root, beforeHead, story, options = {}) {
  const afterHead = git(root, ['rev-parse', 'HEAD']).stdout.trim();
  if (afterHead === beforeHead) {
    throw new Error(`${story.id} did not create a commit`);
  }

  const subject = git(root, ['log', '-1', '--pretty=%s']).stdout.trim();
  const expectedSubject = `feat: ${story.id} - ${story.title}`;
  if (subject !== expectedSubject) {
    throw new Error(`${story.id} commit subject must be "${expectedSubject}", got "${subject}"`);
  }

  const prd = loadPrd(root, options.prdPath ?? DEFAULT_PRD_PATH);
  const freshStory = prd.userStories.find((candidate) => candidate.id === story.id);
  if (!freshStory || freshStory.passes !== true) {
    throw new Error(`${story.id} did not mark passes: true in ${options.prdPath ?? DEFAULT_PRD_PATH}`);
  }

  const progressPath = join(root, DEFAULT_RUNTIME_DIR, 'progress.txt');
  if (!existsSync(progressPath) || !readFileSync(progressPath, 'utf8').includes(story.id)) {
    throw new Error(`${story.id} did not append a progress entry`);
  }

  const status = git(root, ['status', '--porcelain']).stdout.trim();
  if (status) {
    throw new Error(`${story.id} left a dirty working tree:\n${status}`);
  }
}

export function completeRun(root, branchName, options = {}, io = defaultIo()) {
  const runtimeDir = join(root, DEFAULT_RUNTIME_DIR);
  const archiveDir = nextAvailableArchiveDir(root, `${today()}-${sanitizePathPart(branchName)}-complete`);
  mkdirSync(archiveDir, { recursive: true });

  for (const file of ['prd.json', 'progress.txt', '.last-branch']) {
    const source = join(runtimeDir, file);
    if (existsSync(source)) {
      renameSync(source, join(archiveDir, file));
    }
  }

  io.stdout.write(`Archived completed Codex Loop run to ${archiveDir}\n`);

  if (options.archiveCommit !== false) {
    git(root, ['add', DEFAULT_RUNTIME_DIR], { inherit: true });
    if (run('git', ['diff', '--cached', '--quiet'], { cwd: root }).status !== 0) {
      git(root, ['commit', '-m', 'chore: archive codex-loop run'], { inherit: true });
    }
  }
}

export function initRuntime(root, options = {}, io = defaultIo()) {
  const runtimeDir = join(root, DEFAULT_RUNTIME_DIR);
  const target = resolve(root, options.prdPath ?? DEFAULT_PRD_PATH);
  if (existsSync(target) && !options.force) {
    throw new Error(`${options.prdPath ?? DEFAULT_PRD_PATH} already exists; use --force to overwrite`);
  }
  mkdirSync(dirname(target), { recursive: true });
  const example = readFileSync(join(PACKAGE_ROOT, 'prd.example.json'), 'utf8');
  writeFileSync(target, example);
  mkdirSync(runtimeDir, { recursive: true });
  ensureProgress(root);
  io.stdout.write(`Created ${target}\n`);
}

function ensureProgress(root) {
  const progressPath = join(root, DEFAULT_RUNTIME_DIR, 'progress.txt');
  if (!existsSync(progressPath)) {
    mkdirSync(dirname(progressPath), { recursive: true });
    writeFileSync(progressPath, PROGRESS_HEADER);
  }
}

export function formatPreflight(report) {
  const lines = ['Codex Loop preflight'];
  for (const check of report.checks) {
    const status = check.status === 'ok' ? 'ok' : check.status;
    const detail = check.detail ? `: ${check.detail}` : '';
    lines.push(`[${status}] ${check.label}${detail}`);
  }
  lines.push('');
  if (report.failures.length > 0) {
    lines.push(`${report.failures.length} failures. Fix them before running Codex Loop.`);
  } else if (report.warnings.length > 0) {
    lines.push(`${report.warnings.length} warnings.`);
  } else {
    lines.push('Ready to run.');
  }
  return `${lines.join('\n')}\n`;
}

export function formatPrdSummary(prd) {
  const pending = pendingStories(prd);
  return [
    `PRD: ${prd.project}`,
    `Branch: ${prd.branchName}`,
    `Stories: ${prd.userStories.length}`,
    `Pending: ${pending.length}`,
    ...pending.map((story) => `- ${story.id} (${story.priority}): ${story.title}`),
    '',
  ].join('\n');
}

function helpText() {
  return `Usage: codex-loop [command] [options]

Commands:
  run         Run pending stories from codex-loop/prd.json (default)
  preflight   Validate repo, PRD, git, Codex command, and checks
  validate    Validate and summarize a PRD JSON file
  init        Create codex-loop/prd.json from prd.example.json

Options:
  -C, --root <dir>              Project root (default: current directory)
      --prd <path>              PRD path relative to root (default: codex-loop/prd.json)
  -y, --yes                     Continue through recommended preflight warnings
      --dry-run                 Show what would run without spawning workers
      --max-stories <n>         Run at most n pending stories
      --codex-bin <command>     Codex command to invoke (default: codex)
      --model <model>           Pass --model to codex exec
      --sandbox <mode>          Pass --sandbox to codex exec (default: workspace-write)
      --bypass-approvals        Pass Codex dangerous bypass flag to workers
      --no-archive-commit       Do not auto-commit completed runtime archive
      --force                   Allow init to overwrite an existing PRD
  -h, --help                    Show this help
  -v, --version                 Show package version
`;
}

function resolveMainRef(root) {
  for (const ref of ['main', 'master', 'origin/main', 'origin/master']) {
    if (gitOk(root, ['rev-parse', '--verify', ref])) return ref;
  }
  return null;
}

function commandExists(command, cwd) {
  const quoted = command.replaceAll("'", "'\\''");
  return run('sh', ['-lc', `command -v '${quoted}' >/dev/null 2>&1`], { cwd }).status === 0;
}

function gitOk(root, args) {
  return run('git', args, { cwd: root }).status === 0;
}

function git(root, args, options = {}) {
  const result = run('git', args, { cwd: root, inherit: options.inherit });
  if (result.status !== 0) {
    const detail = result.stderr || result.stdout || args.join(' ');
    throw new Error(`git ${args.join(' ')} failed: ${detail.trim()}`);
  }
  return result;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: options.inherit ? 'inherit' : 'pipe',
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function safeJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function pushUnique(values, value) {
  if (!values.includes(value)) values.push(value);
}

function sanitizePathPart(value) {
  return String(value).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'run';
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function nextAvailableArchiveDir(root, name) {
  const base = join(root, DEFAULT_RUNTIME_DIR, 'archive', name);
  if (!existsSync(base)) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`;
    if (!existsSync(candidate)) return candidate;
  }
}

async function ask(io, prompt) {
  if (io.stdin?.isTTY === false) return '';
  const rl = readline.createInterface({ input: io.stdin, output: io.stdout });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}

function defaultIo() {
  return { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
}
