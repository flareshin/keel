### Changed

- `keel precheck run` and `keel precheck rerun` run the baseline test files at the same time, one per three CPUs, when the machine's load is under its CPU count. A baseline whose file fails beside others but passes alone runs again one by one. `KEEL_PRECHECK_PARALLEL_FILES` sets the number.
