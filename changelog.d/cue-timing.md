### Changed

- The `[K4]` delegation cue (load `/deepening-prompts` before writing an agent brief) moved from `UserPromptSubmit` to `PreToolUse` of `Agent` and `Workflow` in the main session, so it reaches only sessions that delegate instead of nearly every short owner prompt. It stays a cue, never a deny, and stays silent once the transcript shows `deepening-prompts` or `authoring-agents` loaded. At this moment it cannot change the brief of the call it fires on, only the next one. The principles hook no longer runs at `UserPromptSubmit`.

### Added

- `hooks/ship-gate/advisor-cue.ts` (`PreToolUse` of `Bash`, `Edit`, `Write`, `NotebookEdit`): on a turn's first write outside the temp directories, while the advisor is available and not called since the owner's latest prompt, it adds one line, `[K1] ship-gate: advisor not called yet this turn; call advisor() before writing the deliverable.`, with a `K1` `warn` fire. It never blocks, stays silent inside subagents, and cues at most once per turn, judged from the transcript. The Stop block for an unadvised turn is unchanged.

### Upgrading

- Link installs: run `bin/link --write` to register `advisor-cue` in `settings.json`. Plugin installs pick up both changes with the plugin update.
