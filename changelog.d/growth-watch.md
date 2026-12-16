### Added

- `measure/smoke` has a `core-growth` check: it WARNs when `docs/DESIGN.md` bytes or non-test lines of code exceed the newest entry of `measure/core-size-baseline.json` by more than 10 %, naming current, baseline and percent for each. Before, `measure/weekly` printed `core_size` and nothing compared it to anything, so DESIGN.md grew from 67,868 B to about 175 KB and the code from 67 to 229 files with no flag. The baseline file is append-only; a new entry is a reviewed commit that says why.

### Changed

- The core size measure (`measureCoreSize`) moved from `measure/weekly` into `measure/lib/measurekit/core_size.ts`, so weekly and smoke count the same way.
