### Fixed
- `measure/evals/pairwise`: the judge child now runs with `--disallowedTools Bash,Edit,Write` beside `--tools Read`. It runs with hooks off, and git-guard accepts a hooks-off child only when Bash, Edit and Write are disallowed (F-hookskip); the same command typed by hand was denied. `runner.ts` already passed the flag.
