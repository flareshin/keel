# 2026-12-05: the new-repository push scan failed open when the secret scanner could not run

- Rule: C-fail-closed.
- Event: review rv-20261205T024059Z-5c0841 found that the new `gh repo create --push` scan passed the call when the boundary scanner was missing or errored, while `git push` was denied in the same state. `02d915f3` fixed it; the fault matrix reproduces it at `b3de3630`, where the healthy call is denied and all three fault cells pass.
- Cost: a medium finding in review rv-20261205T024059Z-5c0841, the second fail-open of the guard found by review in one day.
- Why the rule: each new scan entry point had to rediscover fail-closed handling by review; the fault matrix makes a missing one fail in CI.
