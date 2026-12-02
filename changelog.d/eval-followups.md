### Fixed

- `measure/evals/eval` now reads the principles text it injects once, when it builds the plan, and both the `--append-system-prompt` value and `session_context_sha256` come from that one value. Before, `config.json` re-read `PRINCIPLES.md` and `PERSONAL.md` when it was saved after the runs, so an edit during a run recorded the hash of text the session never got.
- `measure/run`, `measure/smoke` and `measure/propose` no longer crash on a skill-enforced `evals:` row when the current config fingerprint cannot be read: a malformed `link-state.json` or an unreadable `PRINCIPLES.md` or `PERSONAL.md` now gives that row 0 items and an `error` naming the read failure, and `measure/propose` proposes `recheck` for it instead of stopping (a crash) or demoting. Smoke still stops on an unreadable `PRINCIPLES.md`, earlier, in its id-tagging check.

### Added

- `measure/evals/eval` records `skill_catalog_sha256` in the raw dir's `config.json` and on each `keel-evals.jsonl` line: a hash of the `(name, description)` pairs of every keel and config-dir skill, which is what a session sees when it picks a skill. It is not a config fingerprint key, so it never makes a pass stale; `measure/run` adds a `note` to a counted `evals:` pass whose catalog differs from the current one. Third-party plugin skills are not hashed. A `SKILL.md` that cannot be read stops the eval with exit 2 before any run.
