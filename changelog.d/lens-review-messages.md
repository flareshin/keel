### Fixed

- lens-review refusals now name the fix the caller needs. A required precheck passed with an `args.prepared` made without it says to rerun `keel review prepare` with the precheck, and a precheck dropped for that reason is reported as such rather than as unreadable snapshot blobs. An `args.prepared` with no default lenses names the `lenses` key in its prepare request. `priorFindings` without `since` diffs says it belongs to the fix delta after a NEEDS_FIXES. The adversarial verifier runs a repro on a copy of the reviewed end, never in the live working tree.
