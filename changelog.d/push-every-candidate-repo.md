### Fixed
- A push after a `cd` that may not have run in this shell (in a subshell, a background job, a pipe, after `||`, or in a function body) is scanned in every repository the shell may be in, not only the one the `cd` names.
