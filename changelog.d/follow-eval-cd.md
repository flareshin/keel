### Fixed
- A commit or push after `eval "cd <dir>"` or `builtin cd <dir>` is judged in that directory, so a repository that forbids commits denies it.
- `gh repo create --push` gets the same secret and attribution scan as `git push`.
