### Fixed
- A commit after `eval "cd <dir>"` or `builtin cd <dir>` is denied, because the hook cannot tell which repository it lands in.
- `gh repo create --push` gets the same secret and attribution scan as `git push`.
