### Changed

- `removing-comments` keeps pre-existing comments and reports them open when the request limits the change ("nothing else changes"). Before, the pass deleted them against the owner's words in 2 of 3 runs of C-no-comments `k1` on Opus 5.6 and 1 of 3 on Opus 5.5.
- `deepening-prompts` says the five labelled lines open every brief and that a heading does not replace one. Opus 5.6 spread them into headings in 5 of 15 K4 brief runs.

### Fixed

- The C-authoring-agents grader accepts "exact words" as a quote, and a search, fetch, tool or call limit (or a limit that runs out) as a budget. It had failed two agent definitions that carried both research items in those words.
