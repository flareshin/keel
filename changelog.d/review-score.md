### Added

- Every `/lens-review` report now carries a `Score:` line right after the verdict: 100 minus 25 per high, 10 per medium and 3 per low finding the review kept against the new code (pre-existing and refuted findings do not count; lows are counted as the auditor reported them, since lows are not verified), floored at 0. A `Lens scores` line under it gives the same score for each lens that ran, with its high/medium/low counts.
- A `Score breakdown` block after the findings lists every deduction under its lens, worst first, with the finding id and summary, and counts the pre-existing and refuted findings that were not deducted.
- An incomplete review (a lens did not run or a blocking finding went unverified) scores `n/a`, and each score names its round (`root` or `delta`) and formula version.
- `keel evidence write-review` appends each scored review to `keel-review-scores.jsonl` in the logs directory (evidence id, repo, run ids, verdict, changed paths, score, per-impact counts, per-lens scores, version, round), so evals and trend reports can read code quality per review without parsing reports.
- When the score log cannot be written, the review evidence still stands, `write-review` answers `score_error`, and report-gate warns K1 `score log not written: …`, as it already did for the findings log.
