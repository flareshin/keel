### Fixed
- git-guard: a push or `gh repo create --push` whose tracked directory is in no git work tree is now denied instead of passing unscanned. Before, `mkdir -p sub && cd sub && git push`, `cd -- . && git push` or a `cd` to a loop variable or command substitution let a commit holding a known value be pushed. Name the directory as `git -C /abs push`.
