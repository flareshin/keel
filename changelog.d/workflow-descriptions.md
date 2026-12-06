### Fixed

- The `lens-review` workflow description says when to run it (a ready candidate after green tests and the removing-comments pass) and that `keel review prepare` comes first. The `adversarial-audit` description marks it as called by lens-review, not for direct use, and names its confirmed, refuted and unverified findings, failed lenses and lens notes. The effort note in `review-lenses.json` now includes `low` for a trivial root diff, matching `lens-review.js`.
