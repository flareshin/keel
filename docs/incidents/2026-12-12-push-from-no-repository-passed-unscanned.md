# 2026-12-12: a push whose tracked directory held no repository passed unscanned

- Rule: C-fail-closed.
- Event: a real-shell probe of the cd tracker found 42 of 248 calls that pushed a known value past git-guard. The independent review of that design found the cause: `checkPush` returned no violations when `findToplevel` found no repository (`hooks/git-guard/git-guard.ts:985-986` at `3c14d13d`), while a commit in the same state was denied. `mkdir -p sub && cd sub && git push` pushed the call's own repository unscanned.
- Cost: a high finding in the independent review of the cd-tracking design, after four review roots (a07779, 51508b, bf7eaa, 7f3087) had patched shell spellings one by one.
- Why the rule: every scan entry point must deny when it cannot find what it scans; the fault matrix now holds untrackable-push cells that fail in CI if one passes.
