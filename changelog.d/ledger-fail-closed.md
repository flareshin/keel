### Added

- Ledger row C-fail-closed at `layer=repo`: `tests/hooks/git-guard-fault-matrix.test.ts` fails when a call git-guard denies passes once the secret scanner is missing or errors or the known-values list is malformed. Two review rounds on 2026-12-05 found such a fail-open by hand; the core cap is now full (10/10).
