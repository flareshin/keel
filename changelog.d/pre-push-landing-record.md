### Added

- `githooks/pre-push` records ship-gate's push judgment of each pushed commit that lands on a gated repo's integration base, so a push from your own terminal or Claude's `!` mode leaves a `keel-fires.jsonl` line (`hook` `pre-push`, `rule_id` `risk`: `pass`, `warn` with the reasons, or `error`). It never blocks; only the boundary scan can (docs/DESIGN.md, githooks).
- `measure/weekly` `ungated_landings` counts a pre-push pass as `covered` and reports a commit the hook recorded as not ready under the new `pushed_unready` bucket.

### Changed

- `keel evidence check` also prints `base`, `files` and `lines` for a judged push.
