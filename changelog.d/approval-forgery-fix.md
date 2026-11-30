### Security

- Approval and promote evidence are now signed with a Secure Enclave key that needs the owner's Touch ID. ship-gate, `keel evidence show` and activation accept an approval only when its signature verifies against the root-owned public key under `/Library/Application Support/keel/` (docs/DESIGN.md 5.6a). Until this change, any process running as the owner's user could write approval evidence ship-gate accepted, whatever spelling git-guard judged: `node -e` importing the writers module, a script file, a renamed CLI entry point, or python writing the file. Editing a genuine approval also passed, whether it moved `heads` to a later chain head or extended `expires_at`. So did rewriting the review it approved.
- Approval evidence also pins the digest of every review link in its chain (`chains`), so a review rewritten after approval no longer matches.

### Changed

- Install signing once with `bin/install-approver`, run in your own terminal. It compiles `lib/approver/keel-approve-signer.swift`, prints the source and binary sha-256, and asks before installing it with `sudo`. Until it is installed, `keel approve` refuses (3) with the install hint.
- `keel approve` and `keel approve --promote` now show a Touch ID prompt naming what is approved. Approval from a phone or a Remote Control session is no longer possible.
- Approvals written before this change carry no signature and stop counting: approve open chains again.
- Re-running `bin/install-approver` makes a new key, and every earlier approval stops counting.

Known limits, not closed here:
- A push or merge spawned from an interpreter passes both hooks.
- The keel checkout and the overlay registry are writable by the agent's user.
- Review evidence is unsigned, which matters in `auto_merge=true` repos.
