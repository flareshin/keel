### Added

- Ledger `status=observe` for git-guard rows. A violation of an observed row logs a `would-deny` fire and does not block; the call still blocks on any enforced row's violation. Charter and floor rows and `C-isolation` (which guards the live ledger) cannot observe, and the hook ignores an observed row that `validateRow` rejects. An unreadable or malformed ledger observes nothing. New rows enforce.
- `measure/weekly` reports `would_deny`: the rows the hook observes, and per rule the would-deny count, distinct sessions and the five newest examples in the metric window, for false-positive review.

### Changed

- A `would-deny` fire counts toward the row's `fires:` metric, and `measure/propose` gives an observed row the same expiry and model-upgrade proposals as an active one. Smoke `wired-fires` accepts a `would-deny` from an observed row's bad fixture.
