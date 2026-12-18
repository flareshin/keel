### Added

- `keel comments scan --repo <path> --base <ref>` says whether the files a candidate changes hold any comment a reviewer has to judge. `CLEAN` (exit 0) prints the reviewer's summary line with the scanned tree; `REVIEW` (exit 1) lists each comment and each line or file it cannot decide. It reads the same files as the comment-reviewer, and anything it cannot place goes to the reviewer: suppressions, languages outside its table (Python, shell and `.txt` among them), comment markers that may sit inside a literal, string statements in JS/TS, JSON that does not parse or has a comment key, and comment marks in `.tsv`, `.csv` and `.md`. It needs typescript, like `keel precheck run`.

### Changed

- The `removing-comments` pass runs the scan first and dispatches the `comment-reviewer` agent only on `REVIEW`.
