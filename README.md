# Codex Loop

> Hand Codex a PRD. Get a working feature back. One story per subagent, fresh context every time.

Codex Loop is a [Codex](https://openai.com/codex/) skill for autonomous, story-by-story implementation. You write a `prd.json` listing the user stories you want shipped; Codex runs as the orchestrator, spawning a fresh Codex subagent for each story. Each subagent implements exactly one story, runs the right checks, commits the work, records durable learnings, and exits.

The runtime state of a run lives in `codex-loop/`. The skill code lives in `.codex/skills/codex-loop/` for project installs or `~/.codex/skills/codex-loop/` for global installs. There are no daemons and no external orchestrator.

## Why

Long autonomous coding sessions degrade when every implementation detail stays in one context. Earlier decisions get blurred, repeated mistakes become more likely, and the agent spends more time managing its own history than shipping work.

Codex Loop makes the context boundary explicit. The orchestrator keeps high-level state small and delegates each story to a fresh subagent. Durable memory persists through:

- **Git history** - every story produces a focused commit
- **`codex-loop/progress.txt`** - append-only learnings with a `## Codebase Patterns` section at the top
- **`AGENTS.md` files in the source tree** - per-module knowledge that Codex reads when working in those directories

The result is a repeatable loop for feature work that can resume cleanly and does not depend on one ever-growing chat context.

## Prerequisites

- Codex with skills enabled
- Codex subagent support available in the current environment
- A git repository for the project you want Codex to modify
- Recommended: a typecheck and/or test command
- Recommended for UI stories: the Codex in-app Browser plugin, Playwright, or another browser automation tool

## Install

**Per project:**

```bash
git clone https://github.com/aronprins/codex-loop.git .codex/skills/codex-loop
mkdir -p codex-loop
```

**Global:**

```bash
git clone https://github.com/aronprins/codex-loop.git ~/.codex/skills/codex-loop
```

For global installs, create `codex-loop/prd.json` in each project where you want to run the loop.

## Quick Start

1. Create `codex-loop/prd.json` at your project root. See [`prd.example.json`](./prd.example.json).
2. Open Codex in that project.
3. Say one of:
   - **"run the codex loop"**
   - "work through the prd"
   - "process codex-loop/prd.json"
   - "implement all the stories with Codex Loop"
4. Codex runs preflight, detects your stack, checks out the branch from `branchName`, and starts one subagent per story.
5. When all stories pass, the run archives itself to `codex-loop/archive/YYYY-MM-DD-<branchName>-complete/` and Codex emits `<promise>COMPLETE</promise>`.

## How It Works

```mermaid
flowchart TD
    Start([User: run Codex Loop]) --> Read[Read codex-loop/prd.json<br/>and progress.txt]
    Read --> Preflight[Preflight git, stack, checks,<br/>browser tools, subagent support]
    Preflight --> Setup[Detect stack<br/>check out PRD branch]
    Setup --> Check{Any stories with<br/>passes: false?}
    Check -->|Yes| Spawn[Spawn one Codex subagent<br/>for highest-priority story]
    Spawn --> Work[Subagent:<br/>implement, test, update state,<br/>commit, return]
    Work --> Verify{Orchestrator<br/>verifies commit and state}
    Verify -->|OK| Check
    Verify -->|Blocker| Stop([Stop and report])
    Check -->|No| Archive[Archive codex-loop state]
    Archive --> Done([Emit COMPLETE])
```

Two roles, one Codex session:

- **Orchestrator**: reads the PRD, manages the branch, detects commands, spawns subagents, verifies results, archives finished runs. It does not implement application stories itself.
- **Subagent**: one fresh worker per story. It reads the PRD and local guidance, implements one story, runs checks, updates state, commits, and returns.

Subagents run sequentially. Stories often touch overlapping files, and the PRD/progress log are shared state. Sequential execution keeps git and runtime state coherent.

## The PRD

`codex-loop/prd.json` is the task list. Minimal shape:

```json
{
  "project": "MyApp",
  "branchName": "feat/wagering-history",
  "description": "User Wagering History - Persist and display each user's past wagers",
  "userStories": [
    {
      "id": "WAGER-001",
      "title": "Add wagers table to database schema",
      "description": "As a developer, I need a database table to store wager records so we can persist user wagers across sessions.",
      "acceptanceCriteria": [
        "Migration creates a `wagers` table with id, userId, amount, outcome, createdAt",
        "Foreign key to users table",
        "Index on userId",
        "Typecheck passes"
      ],
      "priority": 1,
      "passes": false,
      "notes": ""
    }
  ]
}
```

Fields:

- `project` - short project name
- `branchName` - git branch for the work; Codex creates it from `main` or `master` if missing
- `description` - one-line feature summary
- `userStories[].description` - story requirement, usually "As a X, I want Y so that Z"
- `priority` - lower number runs first
- `passes` - starts `false`, changes to `true` after the story is implemented and committed
- `notes` - scratchpad for blockers or useful context
- `acceptanceCriteria` - explicit, testable requirements

The shape intentionally stays close to [Ryan Carson's Ralph](https://github.com/snarktank/ralph) `prd.json` so PRDs are portable.

## Runtime State

Keep these locations distinct:

| Location | What it is | Who writes to it |
|---|---|---|
| `.codex/skills/codex-loop/` | Skill code | Nobody during a run |
| `codex-loop/` | Runtime state: PRD, progress log, branch tracking, archive | Orchestrator and subagents |
| `AGENTS.md` files in source tree | Per-module guidance auto-read by Codex | Subagents when they discover reusable patterns |

Runtime state stays at the repo root rather than under `.codex/` because the loop rewrites `prd.json` and appends `progress.txt` on every story. The skill code under `.codex/skills/codex-loop/` should stay read-only while a loop is running.

A populated project looks like:

```text
your-project/
├── .codex/
│   └── skills/codex-loop/          # skill code, installed once
├── codex-loop/                     # runtime state
│   ├── prd.json
│   ├── progress.txt
│   ├── .last-branch
│   └── archive/
├── AGENTS.md
└── src/
    └── ...
```

## Key Principles

**Small stories.** Each story must fit in one subagent context. "Add a migration", "add a server action", and "build a list component" are good stories. "Build the whole dashboard" is not.

**Checks before commits.** Subagents should not commit broken code. Typecheck runs first; targeted tests run when relevant.

**Browser verification for UI.** If a story changes UI and browser tooling is available, the subagent verifies the change in a real browser and records what was checked.

**`AGENTS.md` is durable codebase memory.** When a subagent discovers a reusable convention or gotcha, it records it near the code that needs it.

**Sequential execution.** Codex Loop deliberately avoids parallel story execution because git, runtime state, and source files are shared.

## Stack Support

The orchestrator detects commands from common project signals and passes them to subagents:

| Project signal | Typecheck | Test |
|---|---|---|
| `package.json` + `tsconfig.json` | `npm run typecheck` or `npx tsc --noEmit` | `npm test` |
| `package.json` | none by default | `npm test` |
| `pyproject.toml` / `setup.py` | `mypy` if configured | `pytest` |
| `Cargo.toml` | `cargo check` | `cargo test` |
| `go.mod` | `go build ./...` | `go test ./...` |
| `Makefile` / `justfile` | inspect available targets | inspect available targets |

If your project has custom commands, add them to `AGENTS.md` or edit [`subagent-prompt.md`](./subagent-prompt.md) to hardcode the placeholders.

## When It Stops

- **All stories pass** - archive run state and emit `<promise>COMPLETE</promise>`.
- **Subagent blocker** - stop, summarize the blocker, and wait for direction.
- **Verification failure** - stop and report what is missing.
- **Manual interruption** - resume later; the next run starts from the next `passes: false` story.

Codex Loop does not silently auto-retry failed stories. A clear stop is better than compounding broken work.

## Git: What To Commit

Sensible defaults:

- Commit `.codex/skills/codex-loop/` if you want the skill shared with the project.
- Commit `codex-loop/prd.json` when the PRD belongs with the feature branch.
- Commit `codex-loop/progress.txt` and `codex-loop/archive/` when you want learnings shared.
- Gitignore `codex-loop/.last-branch`.

You can also gitignore `codex-loop/` entirely and treat it as personal runtime state.

## FAQ

**Why not just run one long Codex session?**
Fresh subagents keep each story focused. The orchestrator only carries high-level state.

**Why not run subagents in parallel?**
Stories frequently overlap in files and shared state. Sequential execution is slower but much more predictable.

**Can I resume after stopping?**
Yes. `codex-loop/prd.json` is the source of truth. Re-run the loop and Codex starts from the next pending story.

**Does this work without Codex subagents?**
No. Codex Loop is specifically an orchestrated subagent workflow. If subagents are unavailable, the skill should stop during preflight.

## Files

- [`SKILL.md`](./SKILL.md) - orchestrator instructions
- [`subagent-prompt.md`](./subagent-prompt.md) - worker prompt template
- [`prd.example.json`](./prd.example.json) - sample PRD
