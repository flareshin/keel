### Changed

- `keel review prepare` refuses `priorFindings` when the review at `since` is not NEEDS_FIXES and says to run a plain delta. Before, the whole review ran and `write-review` refused its evidence at the end.
