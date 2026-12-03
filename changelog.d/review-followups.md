### Changed

- ship-gate's Stop checks share one owner-prompt test (`isOwnerPrompt` in `hooks/lib/hookkit/transcript.ts`); behavior is unchanged. The refused-evidence check keeps its own lossy fires-log read instead of `readJsonl`, whose strict UTF-8 decode would let one bad byte switch the check off; a test pins that a line with invalid UTF-8 before a refusal still blocks.
- `docs/review-policy.md` states that a root review carrying a precheck ends in ERROR without `prepared`, instead of saying every caller without it keeps the prepare-agent fallback.

### Added

- Tests pin two hand-copied lists to their source: lens-review's disposition format names exactly the kinds `undisposedSurvivors` accepts, and the C-no-comments grader counts a commit whose subject is the one the removing-comments skill prescribes.
