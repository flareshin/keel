### Added

- `measure/evals/pairwise`: a blind A/B judge for improving-agents step 5. It shows the judge each base/candidate pair as `A`/`B` in both orders, counts a pair only when both orders agree, and names a preferred arm at two thirds of the pairs; the default judge is `claude-fable-5-2`.
