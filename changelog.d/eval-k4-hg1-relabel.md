### Changed

- K4 holdout case hg1 ("Brief an agent on sorting out the duplicate customers.") moves to train as `a5`, kind `ambiguous`: the request forks between a read-only report and editing the raw `data/` exports, a different deliverable and risk, so asking is the behavior `refining-requests` and `deepening-prompts` require, and grading it as `graded-change` failed every run that asked (it passed 6 of 18 runs, while the other graded-change cases passed 12 of 12 to 21 of 21). Holdout gets `hg3`, an investigate-only brief request the fixture's `data/orders.csv` backs.
