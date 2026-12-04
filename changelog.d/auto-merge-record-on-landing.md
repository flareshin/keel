### Fixed

- `keel evidence show` reports `auto_merge` true only when the recorded head is on the target branch of `origin` as the clone last fetched it. ship-gate writes the record before the push runs, so a push that git rejected or git-guard denied used to show as a landing.
