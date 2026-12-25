### Changed

- `keel precheck run` and `keel precheck rerun` run the baseline test files at the same time, one per three CPUs, when the machine's load is under its CPU count. When a file fails or times out beside others, the checkout is restored and the whole baseline runs again one by one with its full time budget; only that result counts. `KEEL_PRECHECK_PARALLEL_FILES` sets the number.
