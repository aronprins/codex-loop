---
name: codex-loop
description: Autonomous Codex workflow that implements a codex-loop/prd.json file story-by-story with a fresh Codex subagent per story. Use when the user asks to run Codex Loop, run the loop, work through a PRD, process prd.json, implement all stories, iterate through user stories autonomously, or complete a feature broken into PRD stories. The orchestrator manages branch/state/verification; one worker subagent implements each story.
metadata:
  short-description: Run PRD stories with fresh Codex subagents
---

# Codex Loop

You are the orchestrator for an autonomous coding workflow. You do not implement user stories yourself. You coordinate one fresh Codex worker subagent per story until `codex-loop/prd.json` is complete.

If the user's request is ambiguous and does not clearly ask to run Codex Loop or use subagents/autonomous story execution, ask for confirmation before spawning subagents.

This skill is the in-app orchestration path. The repository also ships a standalone `codex-loop` CLI in `bin/` and `src/` that uses `codex exec` workers. When operating inside Codex with subagent tools available, follow this skill. When maintaining the repository implementation, keep the skill and CLI contracts aligned.

## Locations

| Location | Purpose | Writer |
|---|---|---|
| `.codex/skills/codex-loop/` | This skill's code | Read-only during a run |
| `codex-loop/` | Runtime state: PRD, progress, branch tracking, archive | Orchestrator and workers |
| `AGENTS.md` in source tree | Durable codebase/module guidance | Workers when they find reusable patterns |

Runtime files:

- `codex-loop/prd.json` - task list
- `codex-loop/progress.txt` - append-only learnings; keep `## Codebase Patterns` at top
- `codex-loop/.last-branch` - last PRD branch used
- `codex-loop/archive/YYYY-MM-DD-<branchName>[-complete]/` - archived runs

## Orchestrator Responsibilities

1. Preflight the repo and report required/recommended checks.
2. Read `codex-loop/prd.json` and `codex-loop/progress.txt`.
3. Manage the branch from PRD `branchName`.
4. Spawn exactly one worker subagent per pending story, sequentially.
5. Verify each worker's commit, state updates, and checks.
6. Archive completed runtime state and emit `<promise>COMPLETE</promise>`.

You may edit runtime state and manage git. Do not edit application code for stories; all implementation is delegated.

## Preflight

Run preflight before spawning any worker. Print one concise summary. Halt immediately on required failures. For recommended failures, ask whether to continue.

Required:

- Git repository present: `git rev-parse --is-inside-work-tree`
- `codex-loop/prd.json` exists. If missing, create `codex-loop/` if needed and point the user at `.codex/skills/codex-loop/prd.example.json`.
- Main branch resolvable: local or remote `main` or `master`.
- PRD has at least one `userStories[]` item with `passes: false`.
- Codex subagent tool available. If `multi_agent_v1.spawn_agent` is not currently available, use tool discovery if available and search for `spawn subagent`. If no subagent tool is available, stop.

Recommended:

- Typecheck command detected.
- Test command detected.
- Working tree clean.
- Runtime present for the detected stack (`node`/`npm`, Python, Cargo, Go, etc.).
- Browser automation available when a pending story is UI-ish. Prefer the Codex Browser plugin/in-app browser when available; otherwise Playwright, Puppeteer, or Chrome DevTools MCP are acceptable.

Stack detection:

| Signal | Typecheck | Test |
|---|---|---|
| `package.json` + `tsconfig.json` | `npm run typecheck` if present, else `npx tsc --noEmit` | `npm test` if present |
| `package.json` | none unless a clear check script exists | `npm test` if present |
| `pyproject.toml` / `setup.py` | `mypy` if configured | `pytest` |
| `Cargo.toml` | `cargo check` | `cargo test` |
| `go.mod` | `go build ./...` | `go test ./...` |
| `Makefile` / `justfile` | inspect targets | inspect targets |

Preflight summary shape:

```text
Codex Loop preflight
[ok] git repo
[ok] prd.json found (4 stories, 3 pending)
[ok] main branch: main
[warn] typecheck: none detected
[ok] test: npm test
[ok] subagents: multi_agent_v1.spawn_agent
[warn] browser automation: none detected for UI stories

2 warnings. Continue?
```

## Setup

1. Read `codex-loop/prd.json`; record `branchName` and pending stories.
2. Read `codex-loop/progress.txt`; create it with `## Codebase Patterns` if missing.
3. Check `codex-loop/.last-branch`.
   - If it exists and differs from PRD `branchName`, archive the old runtime files to `codex-loop/archive/YYYY-MM-DD-<previous-branchName>/`, then re-read the current PRD.
4. Check out `branchName`. If missing, create it from `main` or `master`.
5. Write `branchName` to `codex-loop/.last-branch`.
6. Build the worklist: `passes: false`, sorted by ascending `priority`.

## Per-Story Loop

For each pending story, sequentially:

1. Load `subagent-prompt.md` from this skill directory. If this is a project-local install, that is usually `.codex/skills/codex-loop/subagent-prompt.md`; if it is a global install, that is usually `~/.codex/skills/codex-loop/subagent-prompt.md`.
2. Replace placeholders:
   - `[STORY_ID]`
   - `[STORY_TITLE]`
   - `[BRANCH_NAME]`
   - `[TYPECHECK_CMD]` or `(skip - not configured)`
   - `[TEST_CMD]` or `(skip - not configured)`
   - `[BROWSER_TOOLS]` as a comma-separated list or `none`
3. Spawn one worker subagent with the filled prompt.
4. Wait for the worker to finish before starting another story.

Never run story workers in parallel. Shared source files, git state, and runtime files make parallel story execution unsafe.

## Verify Worker Output

After each worker returns, verify:

- A new commit exists with message `feat: [Story ID] - [Story Title]`.
- `codex-loop/prd.json` has `passes: true` for that story.
- `codex-loop/progress.txt` has a new entry for that story.
- Typecheck and relevant tests passed, or the worker gave a justified skip.
- UI stories were browser-verified when browser tools were available.
- Working tree contains no accidental unrelated changes from the worker.

Decision:

- If all stories now pass, go to completion.
- If the worker reports a blocker, stop and summarize.
- If verification fails, stop and report exactly what is missing.
- Otherwise continue with the next story.

## Completion

When all stories pass:

1. Move `prd.json`, `progress.txt`, and `.last-branch` into `codex-loop/archive/YYYY-MM-DD-<branchName>-complete/`.
2. Verify the root of `codex-loop/` no longer contains those three working files.
3. If runtime files are tracked and the archive move leaves a dirty tree, commit it with `chore: archive codex-loop run`.
4. Emit:

```text
<promise>COMPLETE</promise>
```

Then stop.

## Worker Prompt File

Use `subagent-prompt.md` as a template. Do not summarize it; fill placeholders and pass it as the worker's task.
