### Fixed

- The README `## Layout` rows for `bin/`, `lib/`, `measure/` and `docs/` now list every entry in the tree: `install-approver`, `lib/precheck/`, `lib/approver/`, `lib/node-preload.ts`, `measure/boundary-generic.tsv`, `measure/lib/`, `measure/metrics/` and `docs/incidents/` were missing.

### Added

- `tests/skills/skill-files.test.ts` checks the README `## Layout` rows for `bin/`, `lib/`, `measure/`, `skills/`, `workflows/`, `agents/` and `docs/` against the git-tracked tree in both directions: a listed entry that does not exist fails, and so does an entry the row leaves out. A `<name>.ts` beside a `<name>` launcher counts as that launcher. The `hooks/` row and the rows that describe rather than list are not checked.
