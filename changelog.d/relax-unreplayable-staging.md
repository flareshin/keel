### Changed
- git-guard no longer denies a commit only because it cannot replay how the call stages files (`cd x; git add …`, `python3 gen.py && git add -A && git commit`). The scan of the later push covers such a commit; the deny stays when the same call also pushes.
