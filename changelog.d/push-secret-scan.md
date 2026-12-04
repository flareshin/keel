### Added
- git-guard scans what a `git push` publishes for secrets: the added lines and file names of every commit not yet on a remote, against the generic patterns and the known values, so a secret that a later commit removed is still caught. `measure/boundary --diff` scans a git diff given on stdin.
