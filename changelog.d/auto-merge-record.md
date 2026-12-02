### Added

- ship-gate writes an `auto_merge` evidence record whenever it lets a push or `gh pr merge` into an `auto_merge=true` repo through on PASS and tests alone, where a signed approval would otherwise be required. The record names the repo, the pushed sha, its merge base, whether it was a promote, the chains whose PASS heads let it through and the covering tests evidence.
  - It is written only after every step of the call has passed ship-gate, once per sha and chain set, so a retried push does not add another. If the write fails, the push is denied.
  - `keel evidence show` adds `auto_merge` to each chain. It is true only when the repo row is `auto_merge=true`, the chain head is PASS and a record names that head. `approved` still means the owner's Touch ID-signed approval only.
  - No CLI command writes the record, and no gate reads it as approval.

  Known limit: the record is not signed, because the gate runs unattended and cannot ask for Touch ID. An agent process can write a record by hand. It still cannot pass the gate, and it shows `auto_merge` only for a PASS chain in an `auto_merge=true` repo. The record also does not prove the push ran: ship-gate writes it before the call runs, so a call that git-guard denies (a force push, for example) or a push git rejects can still leave a record.
