### Changed

- `removing-comments` keeps pre-existing comments and reports them open when the request limits the change ("nothing else changes"). Before, the pass deleted them against the owner's words in 2 of 3 runs of C-no-comments `k1` on Opus 5.6 and 1 of 3 on Opus 5.5.
- `deepening-prompts` says the five labelled lines open every brief and that a heading does not replace one. Opus 5.6 spread them into headings in 5 of 15 K4 brief runs.
- `refining-requests` proceeds when the request names its target and hands over the choice ("whatever you think is best"), by the owner's decision of 2026-12-22; it still asks when the target cannot be found or the choice reaches an irreversible action. K4 holdout case `h2` moves to train as `d3`, kind `clear-change`, and holdout gets `h4`, another request of that kind, and `h5`, a handed-over choice whose target no lookup finds, which must still ask.

### Fixed

- The C-authoring-agents grader accepts "exact words" as a quote, and, as a budget, a sentence in which a search, fetch, tool or call limit is spent; a sentence that asks the agent to record or report something else at that limit (what a plan does when its call limit runs out) is not one. It had failed two agent definitions that carried both research items in those words.
