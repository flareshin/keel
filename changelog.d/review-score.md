### Added

- Every `/lens-review` report now carries a `Score:` line right after the verdict: 100 minus 25 per high, 10 per medium and 3 per low finding the review confirmed in the new code (pre-existing and refuted findings do not count), floored at 0. An incomplete review (a lens did not run or a blocking finding went unverified) scores `n/a`, and each score names its round (`root` or `delta`) and formula version.
- `keel evidence write-review` appends each scored review to `keel-review-scores.jsonl` in the logs directory (evidence id, repo, run ids, verdict, changed paths, score, per-impact counts, version, round), so evals and trend reports can read code quality per review without parsing reports.
