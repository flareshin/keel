### Fixed

- `measure/smoke --candidate` on an overlay worktree no longer fails every eval-backed metric as stale. The overlay's `measure/evals/vault-root` is gitignored, so a fresh worktree has none, and the eval session context was fingerprinted without the vault redirect the live overlay applies. When the overlay is a linked git worktree without its own copy, the copy in that repository's main worktree is now read; a worktree's own copy still wins, and an overlay that is not a linked worktree behaves as before (docs/DESIGN.md, Eval session context).
