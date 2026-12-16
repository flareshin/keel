### Changed

- Every `keel-fires.jsonl` line is now compact JSON with sorted keys, so `grep '"hook":"pre-push"'` finds the pre-push recorder's lines the way it finds ship-gate's. The hooks that write through `FireLog` (git-guard, report-gate, config-guard, model-assign, the principles delegation cue, env-preflight, the ship-gate Stop checks and the pre-push recorder) used to write `{"ts": "…", "rule_id": "…", …}` with spaces in insertion order. Field names and values are unchanged, and every reader already parses each line as JSON. Lines already in the log keep their old spacing.
