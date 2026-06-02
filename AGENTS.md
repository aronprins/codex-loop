# Codex Loop Repository Guidance

- Keep this repository usable both as a Codex skill and as a standalone CLI package. `SKILL.md` is the agent-facing in-app workflow, `subagent-prompt.md` is the worker template, `src/codex-loop.mjs` is the CLI runner implementation, and `README.md` is human-facing documentation.
- Runtime state belongs in a user's project under `codex-loop/`; skill source belongs under `.codex/skills/codex-loop/` or `~/.codex/skills/codex-loop/`.
- When changing orchestration behavior, update `SKILL.md`, `subagent-prompt.md`, `src/codex-loop.mjs`, and tests when the worker contract changes.
- Keep examples generic and portable. Do not assume a specific app framework unless the section is explicitly about stack detection.
- Run `npm run check` and `npm test` after implementation changes.
