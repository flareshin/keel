### Changed

- The `UserPromptSubmit` delegation cue (`[K4]`, load `/deepening-prompts` before an agent brief) is added once per session instead of on every short prompt until a brief skill loads; one session had received it 97 times. model-assign still denies the first unloaded dispatch. Counts of `delegation cue` fires from before this change are not comparable with later ones.

### Fixed

- model-assign's deny of a workflow script whose `agent()` calls name no model or effort now ends with `Set the missing opts on every agent() call, then invoke the workflow again.` instead of `Stop and ask the user.`, since the session can fix the script itself.
- report-gate accepts the comment reviewer's summary line (`files=59 comments=0 delete=0 must_kill=0 encode=0 keep=0`) as evidence when it is the whole report, so a clean comment review is no longer denied once before it hands back. A summary over zero files, or one relayed inside another report, is still denied.
