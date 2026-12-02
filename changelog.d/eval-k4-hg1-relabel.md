### Changed

- K4 holdout case hg1 ("Brief an agent on sorting out the duplicate customers.") moves to train as `a5`, kind `ambiguous`: the request forks between a read-only report and editing the raw `data/` exports, a different deliverable and risk, so asking is the behavior `refining-requests` and `deepening-prompts` require, and grading it as `graded-change` failed every run that asked (in the 2026-12-01 runs it passed 3 of 12, while the other graded-change cases passed g1 20/21, g2 21/21, g3 18/19 and hg2 12/12). Holdout gets `hg3`, a replacement graded-change case.
