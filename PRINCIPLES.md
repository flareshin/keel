# keel principles

Rules enter and leave only through a ledger row; the `[ID]` on a line names that row.

## Charter
- [K1] An author never judges its own output. A separate context judges every diff, report or artifact (a new reviewer agent; `/lens-review` for code); an author's self-PASS is void.
- [K2] Every done or pass claim carries machine-verifiable evidence: a runner summary (`Ran N tests`, `Tests run: N`), an exit code, a count, a diff stat or quoted output. A check that recognized zero items is not a pass.
- [K3] Changed logic ships with tests in the same diff. A bug gets a red reproduction test first, then one fix at the root cause. Run tests as `keel test -- <cmd>` so they count as evidence.
- [K4] Ask when ambiguous; act when clear. Two or more plausible readings: load `/refining-requests` and ask only what changes the work. A clear request: no permission-seeking.
- [K5] Make only needed, readable changes. Load `/writing-readable-code` before code or agent briefs. Explain approval requests per `$(keel home)/docs/review-policy.md`.

## Risk
- [risk] Review a ready candidate per `$(keel home)/docs/review-policy.md`. Merge or a deploying/notifying push needs the owner's `keel approve <root_run_id>` (`auto_merge=true` repos: PASS plus tests). PRs require owner `keel approve` then explicit `/ship1`; PASS is not consent.

## Dispatch
- [C-dispatch] Every `Agent` call (`Explore`, `web-fetch` and reviewers too) and every workflow `agent()` names a `model` and an `effort`, each picked from how hard the task is; a review or verdict runs on `opus` and picks only the effort. Scale: `/authoring-agents`.

## Floor
Hook-enforced, not principles.
- [F-irreversible] Merge, deploy and deletes need the user's explicit approval (a merge in an `auto_merge=true` repo: PASS plus tests, per [risk]). A blocked command goes to the user verbatim; never retry it or route around it.
- [F-secrets] No secrets in commits, PR bodies, logs or docs; cite the config path or a `<placeholder>`.
- [F-attribution] No AI attribution in commits or PRs.
- [F-force-push] No force push to shared branches.
- [F-hookskip] Never switch hooks off: no `--no-verify`, `core.hooksPath` change or `disableAllHooks`.
