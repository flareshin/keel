### Fixed
- The secret scans of a commit and a push read every added line whatever git attributes, diff drivers, an external diff, `core.bigFileThreshold` or a replace ref say: binary files are read as text, and UTF-16 text is matched too.
- The known-value check also reads the names of added and changed files, and no deny of git-guard prints a known value that a file name holds.
- Forbidden paths are matched for file names that hold spaces or non-ASCII letters.
