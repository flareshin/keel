### Fixed

- A review whose report Claude Code's auto mode flagged (`SECURITY WARNING: …`) no longer passes the gates on its recorded PASS. Pushes, merges, `keel evidence check` and the live fast-forward ask for the owner's `keel approve <root_run_id>`, also in `auto_merge=true` repos, and `keel approve` prints the warning it accepts.
