### Fixed
- A push or commit after `source`, `.`, an `eval` that runs `cd`, or `builtin cd` in any spelling (`builtin command cd`, `builtin -- cd`) is denied unless it names its repository with `git -C /abs` or a later `cd /abs &&`, because the hook cannot tell which repository the shell is in.
