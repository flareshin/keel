### Changed

- lens-review returns the landing line (`Owner approval … keel approve <root_run_id>`, or that an `auto_merge` PASS needs no approval record) as `landing` beside the report instead of inside it, and the reporter's brief says whose verdict it carries.

### Fixed

- lens-review no longer asks the reporter again after Claude Code's auto mode flags its hand-back. It ends in ERROR with the warning quoted, so a clean second copy can no longer hide the flag.
