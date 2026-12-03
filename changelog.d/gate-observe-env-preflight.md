### Added

- env-preflight reads ledger `status=observe` for `S-jdk`. While the row observes, each `mvn` build that does not pin the required JDK logs a `would-deny` fire and the call runs; an active row, or an unreadable or malformed ledger, still denies. `validateRow` now takes `observe` on env-preflight rows as well as git-guard rows.
