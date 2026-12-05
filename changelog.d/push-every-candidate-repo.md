### Fixed
- A push after a `cd` that may not have moved this shell (in a subshell, a background job, a pipe, after `||`, in a function body, or a failed `cd` before `;`) is checked in every repository the shell may be in, not only the one the `cd` names.
