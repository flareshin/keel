### Changed

- `measure/run`'s `evals:<id>` metric no longer counts a pass that measured another config: on a skill-enforced row the newest passing line's fingerprint must match the current `SKILL.md`, `PRINCIPLES.md`, `CLAUDE.md` and link mode, else it counts 0 items (FAIL, or GRACE before `grace_until`) with an `error` naming the changed keys and the `measure/evals/eval` rerun command. Before, a pass stayed green for 60 days while the skill it measured kept changing; every eval-backed row had gone unrerun since 2026-11-08.
