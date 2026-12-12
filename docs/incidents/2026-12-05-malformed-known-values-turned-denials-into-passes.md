# 2026-12-05: a malformed known-values list turned unrelated git-guard denials into passes

- Rule: C-fail-closed.
- Event: review rv-20261205T002524Z-0657a3 found that git-guard masked known values only after a violation was found, so a malformed `git-guard/known-values.tsv` raised an error on the deny path and took the fail-open branch. A call such as `claude plugin uninstall keel`, denied by F-hookskip and needing no known value, passed. `64d202e3` fixed it; the fault matrix reproduces it at `4e3a517a`.
- Cost: a high finding and one more review round on the branch.
- Why the rule: a broken dependency of the guard must never turn a deny into a pass; one test over every denied call and every dependency fault decides that for the whole class.
