### Changed
- review-eval seals each review from `$HOME/git`: Read, Grep and Glob stay inside the case repo and the keel roots, Bash runs in a sandbox that denies `$HOME/git` except keel and the overlay, and the report and `--regrade` list the runs whose record still cites a path past the seal (`past_seal`).
