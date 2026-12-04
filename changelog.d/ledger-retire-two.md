### Changed

- Ledger: F-force-push is measured by its `.bad.json` hook fixture existing on the live checkout instead of by counted denies, so smoke no longer fails when no force push was attempted in 60 days. The deny itself is unchanged.

### Removed

- Ledger: C-authoring-agents and C-improving-agents are retired because neither cites two incidents. The `authoring-agents` and `improving-agents` skills and their behavior evals stay.
