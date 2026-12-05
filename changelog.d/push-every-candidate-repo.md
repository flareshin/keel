### Fixed
- A push after a `cd` that may not have run in this shell (in a subshell, a background job, a pipe, after `||`, or in a function body) also has its pushed commits scanned for secrets in every other repository the call visited, not only in the one the `cd` names.
