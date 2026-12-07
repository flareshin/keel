### Removed

- `keel approve` and `keel approve --promote` no longer ask for Touch ID or sign their evidence, and ship-gate, activation and `keel evidence show` accept approval and promote evidence without a signature. `bin/install-approver`, `lib/approver/keel-approve-signer.swift` and `lib/evidence/approver.ts` are gone. An approval still has to match its chain's link digests, and a promote its repo and head. This reopens the gap the signature closed: an agent that writes approval evidence through an interpreter passes ship-gate (`docs/DESIGN.md` 5.6a).

### Upgrading

- Approvals written while signing was required keep their `signature` field and still count. The installed signer and key stay under `/Library/Application Support/keel/` until you remove them in your own terminal: `sudo rm -r "/Library/Application Support/keel"`.
