### Fixed

- `measure/evals/eval` now reads the principles text it injects once, when it builds the plan, and both the `--append-system-prompt` value and `session_context_sha256` come from that one value. Before, `config.json` re-read `PRINCIPLES.md` and `PERSONAL.md` when it was saved after the runs, so an edit during a run recorded the hash of text the session never got.
