### Fixed

- ship-gate's `Stop` check also blocks when a review's evidence was lost because `keel evidence write-review` timed out, did not run or was skipped at the deadline, or because the KEEL-EVIDENCE line was not JSON. It used to report only refused writes. report-gate and the check now share the warn texts in `hooks/lib/hookkit/reviewwrite.ts`.
