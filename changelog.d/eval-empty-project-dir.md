### Fixed

- `measure/evals/eval` no longer faults a run whose session left an empty project directory under the config dir. CLI 2.1.333 sometimes creates one at a session's end; the runner removes it the same way it removes a directory that holds only subagent meta files. A directory holding any session record still faults the run.
