# Codex Loop Repository Guidance

- Keep this repository as a Codex skill: `SKILL.md` is the agent-facing workflow, `subagent-prompt.md` is the worker template, and `README.md` is human-facing documentation.
- Runtime state belongs in a user's project under `codex-loop/`; skill source belongs under `.codex/skills/codex-loop/` or `~/.codex/skills/codex-loop/`.
- When changing orchestration behavior, update both `SKILL.md` and `subagent-prompt.md` if the worker contract changes.
- Keep examples generic and portable. Do not assume a specific app framework unless the section is explicitly about stack detection.
