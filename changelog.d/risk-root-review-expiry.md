### Fixed

- `measure/metrics/risk` `root_review` no longer counts a root review past its `expires_at` that gc has not yet removed; such a ship counts under `no_review_evidence`.
