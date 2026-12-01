### Added

- Eval case kind `graded-keep`: a run passes when it changes files and the eval's `grade.ts`, run with `--keep`, reports no signal. `measure/evals/eval` passes `--keep` only for this kind, and its runs count as clear runs in the skill diagnostic, so a run that loads the skill under test is a clear false fire. The C-no-comments grader's keep mode signals each modified file that holds fewer comments than at base and each commit in base..head whose subject starts with `comments: remove`; through the eval the second check never fires, because the grader rebuilds a run as one `change` commit.

### Changed

- C-no-comments cases: each `graded-change` request now edits three fixture files, so its diff is never trivial (at most 2 files and 10 changed lines, `docs/review-policy.md`) and the removing-comments pass applies; before, every case asked for a one-file change of a few lines, which the trivial rule exempts. Each split gains a `graded-keep` case, a one-file type rename that says a review follows and passes only when the pass did not run. The fixture gains `src/main/java/com/shop/ReorderPolicy.java`.
