import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  buildWorkerPrompt,
  completeRun,
  detectStack,
  fillTemplate,
  loadPrd,
  parseArgs,
  pendingStories,
  preflight,
  setupRuntime,
  validatePrd,
} from '../src/codex-loop.mjs';

test('parseArgs supports the main run options', () => {
  const parsed = parseArgs([
    'run',
    '-C',
    '/tmp/app',
    '--prd',
    'loop/prd.json',
    '--yes',
    '--dry-run',
    '--codex-bin',
    'codex-dev',
    '--model',
    'gpt-5',
    '--sandbox',
    'danger-full-access',
    '--max-stories',
    '2',
    '--no-archive-commit',
  ]);

  assert.equal(parsed.command, 'run');
  assert.equal(parsed.root, '/tmp/app');
  assert.equal(parsed.prdPath, 'loop/prd.json');
  assert.equal(parsed.yes, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.codexBin, 'codex-dev');
  assert.equal(parsed.model, 'gpt-5');
  assert.equal(parsed.sandbox, 'danger-full-access');
  assert.equal(parsed.maxStories, 2);
  assert.equal(parsed.archiveCommit, false);
});

test('validatePrd accepts the documented shape', () => {
  const prd = samplePrd();
  assert.doesNotThrow(() => validatePrd(prd));
});

test('validatePrd rejects duplicate story ids and missing fields', () => {
  const prd = samplePrd();
  prd.userStories.push({ ...prd.userStories[0], priority: 2 });

  assert.throws(
    () => validatePrd(prd),
    /duplicates STORY-001/
  );
});

test('pendingStories sorts by priority then id', () => {
  const prd = samplePrd();
  prd.userStories = [
    { ...story('STORY-003', 3), passes: false },
    { ...story('STORY-001', 1), passes: false },
    { ...story('STORY-002', 1), passes: false },
    { ...story('STORY-004', 4), passes: true },
  ];

  assert.deepEqual(pendingStories(prd).map((item) => item.id), [
    'STORY-001',
    'STORY-002',
    'STORY-003',
  ]);
});

test('detectStack finds npm scripts and TypeScript fallback', () => {
  const root = tempDir();
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    scripts: {
      typecheck: 'tsc --noEmit',
      test: 'vitest run',
    },
  }));

  assert.deepEqual(detectStack(root), {
    type: 'node',
    typecheck: 'npm run typecheck',
    test: 'npm test',
  });

  const fallback = tempDir();
  writeFileSync(join(fallback, 'package.json'), JSON.stringify({ scripts: {} }));
  writeFileSync(join(fallback, 'tsconfig.json'), '{}');
  assert.deepEqual(detectStack(fallback), {
    type: 'node',
    typecheck: 'npx tsc --noEmit',
    test: null,
  });
});

test('fillTemplate replaces all worker placeholders', () => {
  const output = fillTemplate('[STORY_ID] [STORY_ID] [TEST_CMD]', {
    STORY_ID: 'ABC-001',
    TEST_CMD: 'npm test',
  });
  assert.equal(output, 'ABC-001 ABC-001 npm test');
});

test('loadPrd reads and validates a PRD file', () => {
  const root = tempDir();
  writePrd(root, samplePrd());
  const loaded = loadPrd(root);
  assert.equal(loaded.project, 'Example');
});

test('preflight passes required checks for a dry-run git repo', () => {
  const root = tempGitRepo();
  writePrd(root, samplePrd());
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));

  const report = preflight(root, { dryRun: true, prdPath: 'codex-loop/prd.json' });

  assert.equal(report.failures.length, 0);
  assert.equal(report.checks.some((check) => check.label === 'git repo' && check.status === 'ok'), true);
  assert.equal(report.checks.some((check) => check.label === 'prd.json found' && check.status === 'ok'), true);
});

test('setupRuntime creates progress state and checks out the PRD branch', () => {
  const root = tempGitRepo();
  writePrd(root, samplePrd({ branchName: 'feature/story-loop' }));

  setupRuntime(root, { prdPath: 'codex-loop/prd.json' }, silentIo());

  assert.equal(currentBranch(root), 'feature/story-loop');
  assert.equal(existsSync(join(root, 'codex-loop', 'progress.txt')), true);
  assert.equal(readFileSync(join(root, 'codex-loop', '.last-branch'), 'utf8').trim(), 'feature/story-loop');
});

test('buildWorkerPrompt loads the packaged worker template', () => {
  const root = tempDir();
  const prd = samplePrd();
  const prompt = buildWorkerPrompt(
    root,
    prd,
    prd.userStories[0],
    { typecheck: 'npm run typecheck', test: 'npm test' },
    ['playwright']
  );

  assert.match(prompt, /STORY-001/);
  assert.doesNotMatch(prompt, /\[STORY_ID\]/);
  assert.match(prompt, /npm run typecheck/);
  assert.match(prompt, /playwright/);
});

test('completeRun archives runtime files without committing when disabled', () => {
  const root = tempGitRepo();
  writePrd(root, samplePrd({ branchName: 'feature/archive-me' }));
  writeFileSync(join(root, 'codex-loop', 'progress.txt'), '## Codebase Patterns\n\n## now - STORY-001\n');
  writeFileSync(join(root, 'codex-loop', '.last-branch'), 'feature/archive-me\n');

  completeRun(root, 'feature/archive-me', { archiveCommit: false }, silentIo());

  assert.equal(existsSync(join(root, 'codex-loop', 'prd.json')), false);
  assert.equal(existsSync(join(root, 'codex-loop', 'progress.txt')), false);
  assert.equal(existsSync(join(root, 'codex-loop', '.last-branch')), false);
  assert.equal(existsSync(join(root, 'codex-loop', 'archive', '2026-01-01-feature-archive-me-complete')), false);
  assert.equal(
    existsSync(join(root, 'codex-loop', 'archive')),
    true
  );
});

test('completeRun commits the archive by default', () => {
  const root = tempGitRepo();
  writePrd(root, samplePrd({ branchName: 'feature/archive-commit' }));
  writeFileSync(join(root, 'codex-loop', 'progress.txt'), '## Codebase Patterns\n\n## now - STORY-001\n');
  writeFileSync(join(root, 'codex-loop', '.last-branch'), 'feature/archive-commit\n');

  completeRun(root, 'feature/archive-commit', {}, silentIo());

  const subject = execFileSync('git', ['log', '-1', '--pretty=%s'], { cwd: root, encoding: 'utf8' }).trim();
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();

  assert.equal(subject, 'chore: archive codex-loop run');
  assert.equal(status, '');
});

function samplePrd(overrides = {}) {
  return {
    project: 'Example',
    branchName: 'feature/example',
    description: 'Example feature',
    userStories: [story('STORY-001', 1)],
    ...overrides,
  };
}

function story(id, priority) {
  return {
    id,
    title: `Story ${id}`,
    description: `Implement ${id}`,
    acceptanceCriteria: ['It works'],
    priority,
    passes: false,
    notes: '',
  };
}

function writePrd(root, prd) {
  execFileSync('mkdir', ['-p', join(root, 'codex-loop')]);
  writeFileSync(join(root, 'codex-loop', 'prd.json'), JSON.stringify(prd, null, 2));
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'codex-loop-test-'));
}

function tempGitRepo() {
  const root = tempDir();
  execFileSync('git', ['init', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'init'], { cwd: root });
  return root;
}

function currentBranch(root) {
  return execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).trim();
}

function silentIo() {
  return {
    stdin: { isTTY: false },
    stdout: { write() {} },
    stderr: { write() {} },
  };
}
