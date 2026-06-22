# Codex Loop Repository Guidance

- This repository is a Codex skill package only. It is not a standalone CLI or npm package.
- `SKILL.md` is the agent-facing orchestration workflow. `subagent-prompt.md` is the sequential worker contract. `parallel-subagent-prompt.md` is the worktree-isolated parallel worker contract. `README.md` is human-facing documentation.
- Runtime state belongs in a user's project under `codex-loop/`; skill source belongs under `.agents/skills/codex-loop/` or `$HOME/.agents/skills/codex-loop/`.
- When changing orchestration behavior, update `SKILL.md`, the affected subagent prompt templates, `prd.example.json`, and `README.md` when the public contract changes.
- Keep examples generic and portable. Do not assume a specific app framework unless the section is explicitly about stack detection.
- There are no npm checks in this repository. Verify changes with `git diff --check` and by reviewing the skill/docs for internal consistency.
