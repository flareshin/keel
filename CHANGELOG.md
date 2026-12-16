# Changelog

All notable changes to keel are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

New entries go in `changelog.d/`, one file per branch; `changelog.d/README.md` explains the format.

## [1.1.13] - 2026-12-16

- `keel review prepare` prints `auto_merge`: true when every reviewed repo's gated row sets `auto_merge=true`. A lens-review PASS on such a review says the landing needs no approval record instead of printing `keel approve`.

- At `SubagentStart` the principles hook leaves out the `PERSONAL.md` lines listed in overlay `main-session-only.txt` (a `[ID]` or an exact line per entry), so subagents stop receiving owner-only steps while every main-session text stays unchanged.

- removing-comments defines a trivial diff by the smoke-only or standard tier, as docs/review-policy.md does; an untiered repo no longer reads as trivial.

### Added

- ship-gate and git-guard also run on `PreSkillShellCommand` (Claude Code 2.1.332), so a skill's or command's injected shell command (`` !`…` ``) is held to the same push, merge and git rules as a Bash call. Before, those commands ran while the skill loaded without any PreToolUse hook seeing them. Builds up to 2.1.331 never call the event and still run injected commands unchecked.

- The principles hook now also runs at `UserPromptSubmit` and adds one `[K4]` line telling the session to load `/deepening-prompts` before it writes an agent brief (`/authoring-agents` for a new agent or brief form). It fires on owner prompts of 1 to 500 characters that are not slash commands, until the session transcript shows either skill loaded, and logs a `K4` `warn` fire. The existing long-brief hint in model-assign arrives only after the Agent call it fires on: in the 21 days to 2026-12-16 it fired in 88 sessions while `deepening-prompts` loaded in 2 of 655 sessions that dispatched an agent.

- `measure/smoke` has a `core-growth` check: it WARNs when `docs/DESIGN.md` bytes or non-test lines of code exceed the newest entry of `measure/core-size-baseline.json` by more than 10 %, naming current, baseline and percent for each. Before, `measure/weekly` printed `core_size` and nothing compared it to anything, so DESIGN.md grew from 67,868 B to about 175 KB and the code from 67 to 229 files with no flag. The baseline file is append-only; a new entry is a reviewed commit that says why.

- Ledger row C-fail-closed at `layer=repo`: `tests/hooks/git-guard-fault-matrix.test.ts` fails when a call git-guard denies passes once the secret scanner is missing or errors or the known-values list is malformed. Two review rounds on 2026-12-05 found such a fail-open by hand; the core cap is now full (10/10).

- `githooks/pre-push` records ship-gate's push judgment of each pushed commit that lands on a gated repo's integration base, so a push from your own terminal or Claude's `!` mode leaves a `keel-fires.jsonl` line (`hook` `pre-push`, `rule_id` `risk`: `pass`, `warn` with the reasons, or `error`). It never blocks; only the boundary scan can (docs/DESIGN.md, githooks).
- `measure/weekly` `ungated_landings` counts a pre-push pass as `covered` and reports a commit the hook recorded as not ready under the new `pushed_unready` bucket.

- `measure/propose` without flags now notices a working-model change itself. The working model is the one that started the most main sessions in the last 14 days (top-level session files only; temp-directory projects and `<synthetic>` skipped). Each in-force `evals:` row with no passing in-window run on that model gets a `rereview` proposal naming `measure/evals/eval --model <model> <id>`. With no session observed it proposes none and says so in a new `notes` list in the output. `--model-upgrade` is unchanged (docs/DESIGN.md, Expiry).

- lens-review refuses a review of a diff that changes a non-test UI file (`.tsx`, `.jsx`, `.vue`, `.svelte`, `.css`, `.scss`, `.sass`, `.less`, `.html`) until the author passes a ui check record as `uiCheck`: screen captures in the states the change touches and the user tasks walked on the running screen (`flow:` lines), or a `waived:` reason when no screen can be opened. `keel review prepare` binds the record to the reviewed UI blobs, refuses it when a UI file changed after it, checks and pins each capture, and the report shows it as an author claim. Before, reviewers never built or ran the project, so a UI diff could pass review with no screen ever rendered. Rule C-ui-check in `docs/review-policy.md`.
- review-eval passes a ui check waiver (`waived: review-eval case repo…`) for a case whose change touches a UI file, as `args.uiCheck`, which lens-review's own prepare step binds, so the FE cases still reach the reviewer under the new refusal. The C-ui-check ledger row stays in grace until 2027-01-11 while incidents are gathered.

- lens-review adds a built-in `ui-ux` lens when a reviewed diff changes a non-test UI file. The auditor opens each pinned capture and reports a changed screen or state no capture shows, a capture that contradicts the code, a visible defect, an affected user task with no flow, and a waiver that does not fit its files.

### Changed

- PRINCIPLES.md and docs/review-policy.md state the `auto_merge=true` exemption where they ask for approval: F-irreversible and the Approved activation section now say a lens-review PASS plus tests evidence stands in for the approval record there, as the ledger and ship-gate already did. PRINCIPLES.md names the policy as `$(keel home)/docs/review-policy.md`, so the path resolves from any repo.

- DESIGN §9 records two Claude Code 2.1.345 checks: a hook's `updatedInput` on an Agent call is still denied in auto mode (model-assign keeps denying there), and review-eval's sealed Bash now passes the auto-mode check instead of `sandbox.autoAllowBashIfSandboxed` (probed: it still runs).

- `measure/propose` expiry now asks whether the rule had to act, not whether it was active. A `fires:` row's need counts only `deny`, `block` and `would-deny` outcomes, so a rule that only logged `pass` fires is demoted; an `evals:` pass still counts; a `run:` runner declares its need as a top-level integer `need`, and one that does not (or an `exists:` metric on a non-repo row) yields a `recheck`. Each reason reads `need N, activity M in the window`. Smoke and `measure/run` keep counting activity. `C-precheck` declares `need` as its covered first reviews (docs/DESIGN.md, Expiry).

- Every `keel-fires.jsonl` line is now compact JSON with sorted keys, so `grep '"hook":"pre-push"'` finds the pre-push recorder's lines the way it finds ship-gate's. The hooks that write through `FireLog` (git-guard, report-gate, config-guard, model-assign, the principles delegation cue, env-preflight, the ship-gate Stop checks and the pre-push recorder) used to write `{"ts": "…", "rule_id": "…", …}` with spaces in insertion order. Field names and values are unchanged, and every reader already parses each line as JSON. Lines already in the log keep their old spacing.

- The core size measure (`measureCoreSize`) moved from `measure/weekly` into `measure/lib/measurekit/core_size.ts`, so weekly and smoke count the same way.

- `keel evidence check` also prints `base`, `files` and `lines` for a judged push.

- review-eval also seals each review from the notes vault the overlay declares and from Claude memory (`<config dir>/projects/*/memory`), for Bash and the file tools, and `past_seal` lists citations of those dirs, read from the workflow record without its `args`, whose lens prompts may name a sealed dir; the report's `seal` now carries `sealed_dirs`, and `--regrade` still reads raw dirs that recorded one `sealed_dir`.

- review-eval seals each review from `$HOME/git`: Read, Grep and Glob stay inside the case repo and the keel roots, Bash runs in a sandbox that denies `$HOME/git` except keel and the overlay, and the report and `--regrade` list the runs whose record still cites a path past the seal (`past_seal`).

- Skill and policy text now matches what keel does. A fold or prune from authoring-agents goes forward under improving-agents unless it is hurt. authoring-agents says agent calls name model and effort in auto mode and that haiku survives only on Explore or on an agent whose file pins haiku without edit tools, called with model left out. removing-comments dispatches its reviewer with opus and high effort and says rule-checks still counts the comment-only commit. descending-findings names default paths for KEEL_DATA_DIR and keel-fires.jsonl. The trivial-diff rule names the smoke-only and standard tiers. The deepening-prompts trigger no longer claims every brief. The C-improving-agents and C-improving-structure ledger statements carry the fold and outside-caller cases.

### Fixed

- lens-review refusals now name the fix the caller needs. A required precheck passed with an `args.prepared` made without it says to rerun `keel review prepare` with the precheck, and a precheck dropped for that reason is reported as such rather than as unreadable snapshot blobs. An `args.prepared` with no default lenses names the `lenses` key in its prepare request. `priorFindings` without `since` diffs says it belongs to the fix delta after a NEEDS_FIXES. The adversarial verifier runs a repro on a copy of the reviewed end, never in the live working tree.

- git-guard: a push or `gh repo create --push` whose tracked directory is in no git work tree is now denied instead of passing unscanned. Before, `mkdir -p sub && cd sub && git push`, `cd -- . && git push` or a `cd` to a loop variable or command substitution let a commit holding a known value be pushed. Name the directory as `git -C /abs push`.

- `measure/smoke --candidate` on an overlay worktree no longer fails every eval-backed metric as stale. The overlay's `measure/evals/vault-root` is gitignored, so a fresh worktree has none, and the eval session context was fingerprinted without the vault redirect the live overlay applies. When the overlay is a linked git worktree without its own copy, the copy in that repository's main worktree is now read; a worktree's own copy still wins, and an overlay that is not a linked worktree behaves as before (docs/DESIGN.md, Eval session context).

## [1.1.12] - 2026-12-10

### Added

- env-preflight reads ledger `status=observe` for `S-jdk`. While the row observes, each `mvn` build that does not pin the required JDK logs a `would-deny` fire and the call runs; an active row, or an unreadable or malformed ledger, still denies. `validateRow` now takes `observe` on env-preflight rows as well as git-guard rows.

- lens-review and `keel review prepare` take `precheckFile`, the absolute path of a precheck census, in place of an inline `precheck` that is too large to pass in one tool call. prepare reads the file, decides its survivors, pins a copy under the keel state directory and records a short digest; the review binds the precheck from that digest and hands the lenses the pinned path to read. `keel evidence gc` deletes a pinned copy not rewritten within the 14-day evidence lifetime.

- git-guard scans what a `git push` publishes for secrets: the added lines of every commit not yet on a remote, against the generic patterns and the known values, and its file names against the generic patterns, so a secret that a later commit removed is still caught. A push that holds a merge of three or more parents is denied, since git prints no diff the scan can read for it. `measure/boundary --diff` scans a git diff given on stdin.

- `measure/evals/review-eval --effort LEVEL` runs every review at one lens-review audit effort, so two runs can compare effort levels; the summary line records it as `effort`.

- Tests pin two hand-copied lists to their source: lens-review's disposition format names exactly the kinds `undisposedSurvivors` accepts, and the C-no-comments grader counts a commit whose subject is the one the removing-comments skill prescribes.

- Every `/lens-review` report now carries a `Score:` line right after the verdict: 100 minus 22 per high, 11 per medium and 1 per low finding the review kept against the new code (formula v2; pre-existing and refuted findings do not count; lows are counted as the auditor reported them, since lows are not verified), floored at 0. A `Lens scores` line under it gives the same score for each lens that ran, with its high/medium/low counts.
- A `Score breakdown` block after the findings lists every deduction under its lens, worst first, with the finding id and summary, and counts the pre-existing and refuted findings that were not deducted.
- An incomplete review (a lens did not run or a blocking finding went unverified) scores `n/a`, and each score names its round (`root` or `delta`) and formula version.
- `keel evidence write-review` appends each scored review to `keel-review-scores.jsonl` in the logs directory (evidence id, repo, run ids, verdict, changed paths, score, per-impact counts, per-lens scores, version, round), so evals and trend reports can read code quality per review without parsing reports.
- When the score log cannot be written, the review evidence still stands, `write-review` answers `score_error`, and report-gate warns K1 `score log not written: …`, as it already did for the findings log.
- The score formula lives in `workflows/review-score.json` as an append-only list of versions; a workflow test fails when the newest version and the weights `lens-review.js` applies drift apart.
- `measure/metrics/review-scores` rescores past review reports from the workflow journals under each formula version (distribution, per-lens averages, lowest runs, and the runs a new version moves), and with `--backfill --versions N` adds those scores to `keel-review-scores.jsonl` once per run.
- Score formula v2 (22/11/1) replaces v1 (25/10/3): a lone medium now puts its lens under 90 like the merge-blocking rule it mirrors, a high costs two mediums, and an unverified low is a 1-point nudge that cannot fail a lens. Chosen by rescoring 1116 past root reviews; v1 scores stay in the log under `score_version` 1 and are not comparable with v2.

- `measure/metrics/risk` reports, per class, `escaped_per_1000_ships` (escaped defects per 1000 ships, rounded to a tenth; `no source` when no defect runner ran) and `root_review` (`reviewed_ships`, `needs_fixes_at_root`, `no_review_evidence`): how many ships' root reviews returned NEEDS_FIXES, read from review evidence that has not expired.

- Every `/lens-review` report now ends its score section with a `Score relay` line that tells the calling agent to give the owner the total plus a table of every lens score (lowest first, full marks included), each severity in words with its cost, that a deduction blocks the merge only when its finding is listed under Merge-blocking, and a plain explanation of each deduction. An incomplete review tells the caller to name the lens that did not run or the finding left unverified. The `Score:` and `Lens scores` lines keep their format, so the score log and rescoring read them unchanged.

### Changed

- ship-gate's Stop reminder to call the advisor no longer fires on six or more tool calls alone. It now needs a file edited outside the temp directories through an edit tool, or a Bash command that can write files in a turn of six or more tool calls. The Bash check reads the command's text and errs toward counting. No turn that was silent before is blocked now.

- The 1.1.9 Code Mode entry says the Desktop app does not run Code Mode. On 2026-12-06 a notice in a Desktop Code-tab session read "Code Mode is on for new sessions that don't use Auto or Bypass." keel has not observed a Desktop Code Mode session, so the 1.1.9 claim is now unconfirmed either way. `docs/DESIGN.md` section 9 no longer calls Code Mode terminal-only and quotes the notice.

- An eval run points the injected vault at an empty dir named for its own process (`keel-eval-empty-vault-<pid>` under the temp dir) and removes that dir after its runs, so two eval processes no longer share or clear each other's empty vault.

- `measure/evals/eval` and `measure/run` hash the keel files the plugin actually serves: under the plugin install, the `readFromFolder` that `claude plugin list --json` reports for `keel@keel`, else its `installPath`, never the checkout the eval runs from. `config.json` records it as `served_keel_root`. A plugin list that fails, does not parse or lists `keel@keel` with no folder makes eval exit 2 before any run.
- `measure/evals/review-eval` reads the plugin list through `KEEL_CLAUDE` (else `claude`), like eval, `measure/run` and `measure/smoke`.
- mod-trust judges every folder a plugin lists (`readFromFolder` and `installPath`) and fails when either holds an unreviewed mod.

- `keel review prepare` refuses `priorFindings` when the review at `since` is not NEEDS_FIXES and says to run a plain delta. Before, the whole review ran and `write-review` refused its evidence at the end.

- Ledger: F-force-push is measured by its `.bad.json` hook fixture existing on the live checkout instead of by counted denies, so smoke no longer fails when no force push was attempted in 60 days. The deny itself is unchanged.

- The always-loaded text is shorter: the principles leave approval details to ship-gate's messages and `docs/review-policy.md`, and `authoring-agents` and `improving-agents` have shorter descriptions.

- ship-gate no longer reads `merge-base` as a merge: a call that only looks up a merge base next to a program named by a variable (`$K/measure/boundary`) is not denied as an unattributable push or merge.

- smoke: the `caps/overlay` check allows 16 active overlay ledger rows (was 15).

- ship-gate and `lib/evidence/push_destination.ts` read one `refs/tags/` prefix, and the two branch-delete denials share their closing sentence. No message or decision changes.

- git-guard no longer denies a commit only because it cannot replay how the call stages files (`cd x; git add …`, `python3 gen.py && git add -A && git commit`). The scan of the later push covers such a commit; the deny stays when the same call also pushes. A commit whose repository it cannot tell is still denied, because that repository's `deny-commit` rule cannot be checked. So is one whose staging cannot be replayed after a step in another repository that forbids commits.

- removing-comments runs on an explicit request to strip the comments of named files, with those files as the scope; the comment-reviewer agent takes named files in place of a review base. Files that neither the diff changes nor the request names stay out of scope. Steps 4 and 6 and the K5.14 rule read the scope as the diff's files or the named files, and a standalone cleanup reports in the reply. C-no-comments gains train case r4, a named-file cleanup.

- lens-review audits heavy and untiered diffs at `medium` effort instead of `high`; on the review-eval train split `medium` matched `high` recall and noise at 43% less median review time.

- ship-gate's Stop checks share one owner-prompt test (`isOwnerPrompt` in `hooks/lib/hookkit/transcript.ts`); behavior is unchanged. The refused-evidence check keeps its own lossy fires-log read instead of `readJsonl`, whose strict UTF-8 decode would let one bad byte switch the check off; a test pins that a line with invalid UTF-8 before a refusal still blocks.
- `docs/review-policy.md` states that a root review carrying a precheck ends in ERROR without `prepared`, instead of saying every caller without it keeps the prepare-agent fallback.

- descending-findings defines an independent occurrence (a recurrence after an earlier fix, in a later review round, root, session or PR; two sites in one review, or a re-flag of an unlanded fix, count once) and gives the full path of `rule-checks.ts`.
- improving-agents says a fold or prune candidate from authoring-agents starts at step 4 with no failing runs.
- improving-structure names the model-assign hook in place of the bare `C-dispatch` id, and its report path follows the owner's document rule, with the `$TMPDIR` fallback named in the reply.
- writing-readable-code: the K5.14 checklist line no longer carries hook internals (they move to `rules.md`), a stray semicolon in the K5.14 rule is a full stop, and the retry-safe write example labels Before and After in prose, not in code comments.

### Fixed

- `keel evidence show` reports `auto_merge` true only when the recorded head is on the target branch of `origin` as the clone last fetched it. ship-gate writes the record before the push runs, so a push that git rejected or git-guard denied used to show as a landing.

- The secret and boundary scans read the text of an added line after a carriage return, and every added line of a diff that holds context lines. The known-value check also reads the text after a form feed or another line separator. Both scans now use one diff parser.

- `docs/DESIGN.md`, `docs/review-policy.md` and the `authoring-agents` skill match the code again: the protected-branch delete deny, the approved fast-forward into a live checkout, the missing CLI and hook rows, the `commits` approval field, the `block` outcome, and a review-prepare example that uses `keel` on PATH and its own temp dir.

- A push or commit after an `eval` whose text is only known at run time (`eval "$X"`, `eval "$(cat file)"`) or after a zsh `function name { … }` definition is denied unless it names its repository with `git -C /abs`.

- The plugin list parser accepts entries without an `installPath`. Claude Code 2.1.341 lists its `*@builtin` plugins that way, which made eval refuse every run and mod-trust always WARN; builtin plugins are counted but never judged mods, and any other entry with no folder still WARNs.

- When the secret scanner cannot run, a push that starts a later line of a multi-line command, also one split by a backslash line continuation, is denied like a one-line push.

- A commit after `eval "cd <dir>"` or `builtin cd <dir>` is denied, because the hook cannot tell which repository it lands in.
- `gh repo create --push` gets the same secret and attribution scan as `git push`.

- lens-review refuses a root review whose `prepared` decided the precheck survivors from a different text than its `precheck` argument, or without that argument. Before, a `prepared` made from a precheck with disposition lines let the same census without them pass.

- A push after a `cd` that may not have moved this shell (in a subshell, a background job, a pipe, after `||`, in a function body, or a failed `cd` before `;`) is checked in every repository the shell may be in, not only the one the `cd` names.

- `measure/metrics/risk` `root_review` no longer counts a root review past its `expires_at` that gc has not yet removed; such a ship counts under `no_review_evidence`.

- The secret scans of a commit and a push read every added line whatever git attributes, diff drivers, an external diff, `core.bigFileThreshold` or a replace ref say: binary files are read as text, and UTF-16 text is matched too.
- The known-value check also reads the names of added and changed files, and no deny of git-guard prints a known value that a file name holds.
- Forbidden paths are matched for file names that hold spaces or non-ASCII letters.

- git-guard denies an Edit or Write whose resulting `.claude/settings*.json` adds or changes `NODE_OPTIONS`, `PATH`, `KEEL_*` or `DYLD_*` in `env`, and a Bash write to such a file whose call text names one; config-guard denies a mid-session settings change whose `env` holds one. Such a variable reaches every hook process of later sessions and could swap keel's checks and the approvals they decide, through a `NODE_OPTIONS` preload or a `KEEL_*` path ([F-hookskip]).

- A push or commit after `source`, `.`, an `eval` that runs `cd`, or `builtin cd` in any spelling (`builtin command cd`, `builtin -- cd`) is denied unless it names its repository with `git -C /abs` (or `gh repo … --source=/abs`), because the hook cannot tell which repository the shell is in.

- ship-gate denies a push, or a `gh pr merge` that names no repo, as unattributable after a step that may move the shell where the gate cannot follow (`eval`, `builtin`, `source`, zsh `function`), unless it names the clone with `git -C /abs`. Before, `eval "cd <gated clone>"; gh pr merge …` from an ungated clone was judged in the ungated clone. The rule is shared with git-guard in `hooks/lib/hookkit/shell-location.ts`.

- ship-gate's `Stop` check also blocks when a review's evidence was lost because `keel evidence write-review` timed out, did not run or was skipped at the deadline, or because the KEEL-EVIDENCE line was not JSON. It used to report only refused writes. report-gate and the check now share the warn texts in `hooks/lib/hookkit/reviewwrite.ts`.

- The `lens-review` workflow description says when to run it (a ready candidate after green tests and the removing-comments pass) and that `keel review prepare` comes first. The `adversarial-audit` description marks it as called by lens-review, not for direct use, and names its confirmed, refuted and unverified findings, failed lenses and lens notes. The effort note in `review-lenses.json` now includes `low` for a trivial root diff, matching `lens-review.js`.

### Removed

- Ledger: C-authoring-agents and C-improving-agents are retired because neither cites two incidents. The `authoring-agents` and `improving-agents` skills and their behavior evals stay.

- `keel approve` and `keel approve --promote` no longer ask for Touch ID or sign their evidence, and ship-gate, activation and `keel evidence show` accept approval and promote evidence without a signature. `bin/install-approver`, `lib/approver/keel-approve-signer.swift` and `lib/evidence/approver.ts` are gone. An approval still has to match its chain's link digests, and a promote its repo and head. This reopens the gap the signature closed: an agent that writes approval evidence through an interpreter passes ship-gate (`docs/DESIGN.md` 5.6a).

### Upgrading

- Approvals written while signing was required keep their `signature` field and still count. The installed signer and key stay under `/Library/Application Support/keel/` until you remove them in your own terminal: `sudo rm -r "/Library/Application Support/keel"`.

## [1.1.11] - 2026-12-03

- Codex adapter: a git-hosting MCP write (a merge, a push or a ref move through a tool such as `mcp__github__merge_pull_request`) now reaches ship-gate, which denies it for a gated repo as it does in Claude Code. Rerun `codex/bin/link --write` so an existing install picks up the new hooks.json group.

- ship-gate: deny a `git push` that deletes a gated repo's integration base (`:main`, `--delete main`, `-d … refs/heads/main`, or a delete mixed into another push). A delete whose ref is resolved at run time (`:$B`) is now denied in every gated repo, since it may name the base; a delete under a literal `refs/tags/` passes.

- ship-gate: deny a `git push` that deletes the registry's production branch (`:production`, `--delete production`, `-d … refs/heads/production`, or a delete mixed into another push). A delete-only push still passes for any other branch.

- gated-repos.tsv takes an optional `production` column after `auto_merge` (`-` or absent: none). ship-gate denies a `git push` that may land on that branch (named destination, `remote.<r>.push` mapping, or a `push.default=upstream` upstream), whatever the review, test and approval evidence or `auto_merge`; production is reached only by merging a pull request. `keel evidence check` reports the same denial. A row whose production branch equals its integration base is a RegistryError.

- git-guard judges `mcp__terminal__run_in_terminal` like a Bash call in the terminal's `cwd` (the session cwd when it names none), so a command typed into the desktop app's terminal panel meets the same F-hookskip, F-secrets, F-force-push and comment checks as Bash.

- C-authoring-agents grader accepts "exact text" and "exact wording" as a research agent asking for key numbers as exact quotes; a live r4 run that asked for "the exact text from the page" was scored as missing the item.

- git-guard reads gated-repos.tsv through the shared registry reader, so a registry row ship-gate rejects (an unknown gate, a flag that is not true or false) now fails a guarded push closed in git-guard too, instead of git-guard reading it as valid.

- `link --check` now reads a hook matcher the way Claude Code does (an exact list split on `|` or `,`, otherwise an unanchored regex), so `gate-onfailure-missing` also covers the MCP ship-gate registration, a ship-gate registration on any git-hosting write tool it judges, and git-guard on the terminal tool; before, a regex matcher never counted as a gate.

- `link --check` now counts every ship-gate registration with a regex matcher as a gate, so `gate-onfailure-missing` also reports a regex naming a write on a server other than GitHub (`^mcp__gitea__push_files$`, `^mcp__gitea__.+$`); before, only a regex covering an `mcp__github__` write counted. A ship-gate regex that reaches no write, such as `^mcp__notion__(search|fetch)$`, now needs `onFailure` too.

- ship-gate: a `gh pr merge` PR URL is now read the way gh reads it, so `HTTPS://…` and percent-escaped owner or repo names (`acme/%61pp`) are judged against the repo gh merges instead of the clone's own repo. `mcp__ccd_pr__set_auto_merge` names a repo only from a canonical `https://<host>/<owner>/<repo>/pull/<n>` URL; any other spelling is judged as naming no repo.

- ship-gate: a `gh pr merge` that gives a PR URL is judged against the URL's repo even when `--repo` or `GH_REPO` names another, since gh merges the URL's PR; `gh pr merge <gated repo URL> --repo <off repo>` is no longer let through.

- ship-gate: a gated-repos.tsv `production` cell must be `-` or a plain branch name; a `refs/heads/` or `heads/` ref, an empty or padded cell, or a glob is a RegistryError, so a misspelled production branch fails closed instead of silently disabling the production push deny.

- push_destination: `pushTargets` builds the push targets once (a bare push is HEAD with no named refspec, otherwise one target per refspec); ship-gate and git-guard both use it instead of building the target shape themselves.

### Added

- ship-gate writes an `auto_merge` evidence record whenever it lets a push or `gh pr merge` into an `auto_merge=true` repo through on PASS and tests alone, where a signed approval would otherwise be required. The record names the repo, the pushed sha, its merge base, whether it was a promote, the chains whose PASS heads let it through and the covering tests evidence.
  - It is written only after every step of the call has passed ship-gate, once per sha and chain set, so a retried push does not add another. If the write fails, the push is denied.
  - `keel evidence show` adds `auto_merge` to each chain. It is true only when the repo row is `auto_merge=true`, the chain head is PASS and a record names that head. `approved` still means the owner's Touch ID-signed approval only.
  - No CLI command writes the record, and no gate reads it as approval.

  Known limit: the record is not signed, because the gate runs unattended and cannot ask for Touch ID. An agent process can write a record by hand. It still cannot pass the gate, and it shows `auto_merge` only for a PASS chain in an `auto_merge=true` repo. The record also does not prove the push ran: ship-gate writes it before the call runs, so a call that git-guard denies (a force push, for example) or a push git rejects can still leave a record.

- `boundary/generic-off.txt` in the overlay: one private-address rule name per line (`private-ipv4-10`, `private-ipv4-172`, `private-ipv4-192`), and those rules are not applied in `--generic-only` scans, the scan git-guard runs on every commit in every other repository. A private repository's deployment configuration names its hosts by private addresses, so every edit to such a line was denied as a secret with nothing in the overlay to allow it; an overlay whose repositories hold such lines on purpose now names the address rules there, as `examples/ledger-smoke/boundary/generic-off.txt` shows. Scans with the lexicon (`githooks/pre-commit`, `githooks/pre-push`, smoke `boundary`) keep every generic rule, so the overlay cannot let a private address into keel itself. Any other name in the file is a usage error (exit 2), which git-guard turns into a deny of the guarded command until the file is fixed.

- Eval case kind `graded-keep`: a run passes when it changes files and the eval's `grade.ts`, run with `--keep`, reports no signal. `measure/evals/eval` passes `--keep` only for this kind, and its runs count as clear runs in the skill diagnostic, so a run that loads the skill under test is a clear false fire. The C-no-comments grader's keep mode signals each modified file that holds fewer comments than at base and each commit in base..head whose subject starts with `comments: remove`; through the eval the second check never fires, because the grader rebuilds a run as one `change` commit.

- config-guard, a ConfigChange hook on user, project and local settings that refuses a mid-session change loosening keel: `disableAllHooks: true`, `permissions.defaultMode: bypassPermissions`, an allow rule equal to a keel deny rule, keel's plugin switched off, or keel's hook entries or deny rules dropped from the linked user settings. It fails closed (`onFailure: block`) and records each refusal as an `F-hookskip` fire.

- `measure/evals/eval` records `skill_catalog_sha256` in the raw dir's `config.json` and on each `keel-evals.jsonl` line: a hash of the `(name, description)` pairs of every keel and config-dir skill, which is what a session sees when it picks a skill. It is not a config fingerprint key, so it never makes a pass stale; `measure/run` adds a `note` to a counted `evals:` pass whose catalog differs from the current one. Third-party plugin skills are not hashed. A `SKILL.md` that cannot be read stops the eval with exit 2 before any run.

- Ledger `status=observe` for git-guard rows. A violation of an observed row logs a `would-deny` fire and does not block; the call still blocks on any enforced row's violation. Charter and floor rows and `C-isolation` (which guards the live ledger) cannot observe, and the hook ignores an observed row that `validateRow` rejects. An unreadable or malformed ledger observes nothing. New rows enforce.
- `measure/weekly` reports `would_deny`: the rows the hook observes, and per rule the would-deny count, distinct sessions and the five newest examples in the metric window, for false-positive review.

- ship-gate now also runs on MCP tool calls that merge, push or move a ref: names ending in `merge_pull_request`, `update_pull_request_branch`, `push_files`, `create_or_update_file`, `delete_file`, `create_branch`, gitea-mcp's `branch_write` and `tag_write`, its `pull_request_write` with `method` `merge` or `update_branch`, and the other git-hosting writes listed in DESIGN 5.2, from any server, plus the desktop app's `mcp__ccd_pr__set_auto_merge`. A write to a gated repo is denied `[F-irreversible]`, and so is a write that names no repo while any repo is gated. The deny ends with the owner's `gh pr merge … --repo …` or `gh pr update-branch …` command where one is exact, else `Stop and ask the user.` Writes to ungated repos and every other MCP tool (Notion, Slack, helpdesk and the like) pass, and the matcher never starts the hook for them.
- `mcp__terminal__run_in_terminal`, which types a command into the user's terminal panel, is judged like a Bash call in its `cwd`, so a `git push` or `gh pr merge` typed there meets the same gate.

- `measure/evals/pairwise`: a blind A/B judge for improving-agents step 5. It shows the judge each base/candidate pair as `A`/`B` in both orders, counts a pair only when both orders agree, and names a preferred arm at two thirds of the pairs; the default judge is `claude-fable-5-2`.

- `tests/skills/skill-files.test.ts` checks the README `## Layout` rows for `bin/`, `lib/`, `measure/`, `skills/`, `workflows/`, `agents/` and `docs/` against the git-tracked tree in both directions: a listed entry that does not exist fails, and so does an entry the row leaves out. A `<name>.ts` beside a `<name>` launcher counts as that launcher. The `hooks/` row and the rows that describe rather than list are not checked.

- `measure/evals/review-eval` cases may give `must_mention`, keyword lists (every list must match, any keyword in a list is enough) that a finding has to mention for the run to count as a `described` hit: one `blocking` finding at the seeded line whose summary, evidence, proposal or repro names the bug, so a generic finding on that line (a missing test) no longer passes as finding it. Each split reports `described` beside the line-hit recall, with runs of cases without `must_mention` in `unmeasured_runs`, and the stderr summary prints one described line per split; `--regrade` reports it from saved records. The line hit, `recall` and the pass/fail outcome are unchanged.

- `measure/evals/review-eval` reports recall per stage of each split: `raw` (every auditor finding), `verified` (findings the verifier did not refute or leave unverified) and `blocking` (the final report), plus `lost_at_verification` and `lost_at_report`, the defect runs whose bug a stage had found and the next stage dropped. The stderr summary prints one stages line per split, and `--regrade` reports the stages from saved records without calling claude. lens-review now returns its `refuted` findings beside `refutedCount`, so the raw stage is complete in new records; an older record measures `raw` only when nothing was refuted or a recorded finding hits, and counts the rest as `unmeasured_runs`.

- `docs/DESIGN.md` section 9 records that Code Mode script calls reach keel's PreToolUse gates under their usual tool names, and that the `/ship` and `/steward` watch runs its git and gh commands outside them.
- Ledger rows `risk` and `F-hookskip` record the owner's exception: `/steward` may watch a PR opened by `/ship1` in a `push_approval=false` repo; built-in `/ship` is not used on company repos.

- ship-gate blocks `Stop` once when report-gate refused a review evidence write in this session since the owner's latest prompt, listing each refusal, so a review whose evidence was not saved is not reported as PASS.

- Each `keel-tests.jsonl` row now carries `failed_tests`, the names of the failing tests the output reports (at most 20, each cut to 200 characters; `[]` when none is recognized), and `selection`: `affected` or `affected_with_replays` for `keel test --affected`, `command` for `keel test -- <cmd>`. A plain command cannot tell a full suite from hand-picked files, so both log as `command`. Readers of older rows see neither field.

- `measure/weekly` reports `ungated_landings` for the keel and overlay checkouts. It reads every update the checkout's reflog recorded for `origin/<integration_base>` in the metric window and sorts each landed non-merge commit by the ship-gate fires whose head reaches it from the previous tip:
  - `covered`: a judged pass, one that records `risk`. A pass recorded for a dry-run, delete-only or tag push or an ungated repo judges nothing and does not count.
  - `denied_only`: a deny.
  - `warned_only`: only the early warning that PR creation records.
  - `after_pass`: added after a pass head.
  - `no_fire`: no fire at all.

  Each bucket other than `covered` lists up to five example SHAs. A repo that is not gated, or has no reflog for that ref, reports `{ error }`, and so does an unreadable fires log or `gated-repos.tsv`.

  Known limits:
  - When one reflog update lumps several landings (a fetch after merges made elsewhere), a pass head there covers back to the previous recorded tip.
  - Fires from synthetic sessions are ignored, as in the other metrics.
  - `warned_only` does not tell a ready-to-ship early warning from a not-ready one.

### Changed

- Install signing once with `bin/install-approver`, run in your own terminal. It compiles `lib/approver/keel-approve-signer.swift`, prints the source and binary sha-256, and asks before installing it with `sudo`. Until it is installed, `keel approve` refuses (3) with the install hint.
- `keel approve` and `keel approve --promote` now show a Touch ID prompt naming what is approved. Approval from a phone or a Remote Control session is no longer possible.
- Approvals written before this change carry no signature and stop counting: approve open chains again.
- Re-running `bin/install-approver` makes a new key, and every earlier approval stops counting.

Known limits, not closed here:
- A push or merge spawned from an interpreter passes both hooks.
- The keel checkout and the overlay registry are writable by the agent's user.
- Review evidence is unsigned, which matters in `auto_merge=true` repos.

- Ledger row C-improving-structure cites two incidents: the shared-helper swap already in `docs/incidents/`, and a 2026-08-11 cleanup whose factory reuse dropped a test environment while the suite stayed green, until a reviewer's mutant showed it. The row now meets the rule of two; its metric stays in grace until 2026-12-10.

- C-no-comments cases: each `graded-change` request now edits three fixture files, so its diff is never trivial (at most 2 files and 10 changed lines, `docs/review-policy.md`) and the removing-comments pass applies; before, every case asked for a one-file change of a few lines, which the trivial rule exempts. Each split gains a `graded-keep` case, a one-file type rename that says a review follows and passes only when the pass did not run. The fixture gains `src/main/java/com/shop/ReorderPolicy.java`.

- The Codex runtime guidance and `codex/README.md` no longer list the retired `handoff` hook as unregistered, and name `env-preflight` as an example of the stack hooks Codex does not register. A new `codex/tests/ledger-hooks.test.ts` checks that every hook a counted ledger row is enforced by is either run by the Codex guard or named as unregistered in `codex/AGENTS.md`, and that the guidance names no hook the ledger no longer uses.

- The Codex hook command `codex/bin/link` writes no longer depends on the `PATH` of the shell that ran it. It names the node that ran the install. A Homebrew Cellar node is named by its `<prefix>/bin/node` launcher, or else by its `<prefix>/opt/<formula>/bin/node` link, when that path resolves to the same binary, so a `brew upgrade` of a linked or opt-linked formula keeps the hook runnable; a Cellar node with neither stays pinned to its version path. The command also sets `NODE_COMPILE_CACHE` to `$KEEL_DATA_DIR/state/keel/node-compile-cache`, as the Claude Code hooks do. Run `codex/bin/link --write` once after updating, then re-trust the changed hook in Codex `/hooks`.

- `codex/bin/link` lists every dangling link in `~/.agents/skills` under a new `notices` key of its dry-run, `--check` and `--write` output (the exit code is unchanged), and lists `forget <path>` when a skill it does not own leaves the sources, where it used to drop that registry record without a word. The README now names `--check` as the drift check to run after a merge.

- `codex/bin/link --write` refuses (exit 3) when the keel checkout it runs from is a linked worktree (`git rev-parse --git-dir` differs from `--git-common-dir`), so a worktree can no longer rewrite the live `~/.codex/AGENTS.md` and `hooks.json` or retarget the shared skill links to itself. The dry run and `--check` list the same problem (`--check` exits 1). `--allow-worktree` lifts it; `--unlink` never needs it, since it does not read the source. A git that times out on the check counts as the same problem, since it cannot rule out a worktree; a missing git does not.

- DESIGN (g) names the registrations that `link --check gate-onfailure-missing` covers (the Bash ship-gate and git-guard). It also names the tests that pin the MCP ship-gate registration (`onFailure` in the wiring test, `timeout` in the registered-timeouts test) and config-guard's.

- `docs/DESIGN.md` no longer restates the `keel test` runner-summary shapes or the comment-only deletion scanner rules; each paragraph keeps its contract and names the function and test file that hold the exact rules.

- DESIGN's `evals:<id>` metric, `keel-evals.jsonl` row and `-v1baseline` condition now match the code: the metric reads the newest in-window line, eval lines carry the run's config fingerprint, and the plugin install has its own live check. improving-agents and review-policy no longer name a personal note store.

- K4 holdout case hg1 ("Brief an agent on sorting out the duplicate customers.") moves to train as `a5`, kind `ambiguous`: the request forks between a read-only report and editing the raw `data/` exports, a different deliverable and risk, so asking is the behavior `refining-requests` and `deepening-prompts` require, and grading it as `graded-change` failed every run that asked (in the 2026-12-01 runs it passed 3 of 12, while the other graded-change cases passed g1 20/21, g2 21/21, g3 18/19 and hg2 12/12). Holdout gets `hg3`, a replacement graded-change case.

- `measure/evals/eval` now gives a session under the plugin install the principles every live session gets: with hooks off, the `SessionStart` principles hook never ran, so plugin-install eval runs had no `PRINCIPLES.md` or `PERSONAL.md` while the 2026-11-08 passes, made under the link install, had them through the generated CLAUDE.md. When keel is live under the plugin install, `--append-system-prompt` now carries the text that hook builds (the same `principlesContext` function) ahead of the question protocol; under the link install CLAUDE.md already carries it and nothing is injected. Hooks stay off. The raw dir's `config.json` and every eval line record `session_context_sha256` (sha256 of the injected text, null when none), and it joins the config fingerprint `measure/run` compares, so every earlier pass, which lacks the key, counts as stale until rerun. An agent the session dispatches still runs without the principles (docs/DESIGN.md, Eval session context).

- `measure/evals/eval` no longer points plugin-install eval sessions at the owner's real notes vault: the injected `PERSONAL.md` names the vault and its read-first rule, and K4 train runs read it, some opening a worklog about the eval itself, which made unfingerprinted input part of the measurement. When the overlay declares the vault path in `measure/evals/vault-root` (one line, as `PERSONAL.md` writes it), that path and its `~`-expanded spelling are replaced in the injected text with `keel-eval-empty-vault` under the OS temp dir (realpath), which the runner removes and recreates before each session; the command passes it with `--add-dir`, because a session may read only its working dir and the live settings' `additionalDirectories` (which is how the real vault was readable), so a session sees an empty vault rather than a permission denial; the rule text stays, so the session still does its vault read and finds nothing. Without the file nothing changes. `session_context_sha256` hashes the substituted text with the fixed token `<keel-eval-empty-vault>` in place of that path, so it does not depend on TMPDIR, so adding the declaration makes every earlier pass read as stale until rerun. `measure/evals/K4/tools.json` now sets 16 turns and a 600-second limit, with no tool unlocked (docs/DESIGN.md, Eval session context).

- `measure/run`'s `evals:<id>` metric no longer counts a pass that measured another config: on a skill-enforced row the newest passing line's fingerprint must match the current `SKILL.md`, `PRINCIPLES.md`, `CLAUDE.md` and link mode, else it counts 0 items (FAIL, or GRACE before `grace_until`) with an `error` naming the changed keys and the `measure/evals/eval` rerun command. Before, a pass stayed green for 60 days while the skill it measured kept changing; every eval-backed row had gone unrerun since 2026-11-08.

- `CONFIG_FINGERPRINT_KEYS` is derived from a record keyed by every `ConfigFingerprint` field, so tsc fails when a new fingerprint field is not copied onto eval lines.

- ship-gate asks for an owner approval (`keel approve <root_run_id>`) on a `git push` that may land on the integration base, such as `git push origin feature:main`, `git push origin main`, or a bare or colon-less `git push` under `push.default=upstream` whose upstream is `main`, even where `push_approval` is not set: such a push is a merge. A destination it cannot read (a remote with `remote.<name>.push`, `push.default=matching`, a detached HEAD, a run-time word) counts as the integration base. `keel evidence check` reads the same destination rule, so it reports the missing approval on `main` after an unapproved local merge. Repos with `auto_merge=true` still land on PASS plus tests. A push of `main` after an approved local merge passes.

- A `would-deny` fire counts toward the row's `fires:` metric, and `measure/propose` gives an observed row the same expiry and model-upgrade proposals as an active one. Smoke `wired-fires` accepts a `would-deny` from an observed row's bad fixture.

- git-guard's known-value message-form check reads a commit message or PR text given as `"$(cat <<'EOF' … EOF\n)"`, the form Claude Code writes by default, as the heredoc it is: when the `-m` value or the `gh pr` body word holds `$(cat <<'<delimiter>'` substitutions whose bodies run to a line equal to the delimiter followed by `)`, with no body line holding a `)`, a quote, a backtick or a backslash, or starting with the delimiter, and every argument word of the git or gh step that spells such a shape is matched against the substitutions the shell parser read from that same word (it records which argument word each substitution came from): they must be exactly those shapes, as bare `cat` steps holding the same bodies, with nothing else substituted in that word, the message counts as read, since under a quoted delimiter the body is literal and the hook already scans it as one of the call's heredocs. With known values loaded, such a commit or PR is no longer denied as a message form the hook does not read. The decision is made on the shell word the parser produced, not on the call text, and the same-call staging replay is unchanged: a commit that stages in its own call with such a message is still denied as unreplayable, and stages in a separate call. The body conditions follow `/bin/bash` 3.2 (macOS), which ends the substitution at the first unbalanced `)` and reads quotes inside it whatever the heredoc says; a message with parentheses, quotes, backticks or backslashes goes through `-F <file>`.

- report-gate uses the hook library's `isDirectory` and its rule for joining a subagent's final text (`withText`, the join `finalReport` uses) instead of its own copies.

- The `F-hookskip` ledger row now names the mid-session settings changes that config-guard refuses, and says that config-guard enforces that half on ConfigChange under the same rule id.

- `measure/weekly` no longer prints `proposals`; it repeated `measure/propose`'s expiry proposals from the same function, and `measure/propose` stays their one source.

- `lib/node-preload.ts` builds the `NODE_OPTIONS` `--import` line once for the precheck read trace and the frozen-clock and sleep-log test preloads; `tests/preload.ts` is gone.

- git-guard replays a commit's same-call staging after one leading `cd <dir> &&`: `cd <dir> && git add <files> && git commit …` is now checked on the index it would commit instead of denied as unreplayable. The `cd` must be the call's first command, ended by `&&`, a bare `cd` with one operand and no assignment, redirect or heredoc; the operand is a literal path, `~` or `~/…` (resolved against the hook's `HOME`), not `-`, `+…`, `~user`, a quoted `~` or a run-time expansion. A relative operand is denied while `CDPATH` is set unless it starts with `./` or `../`, and an operand whose `..` reaches a different directory logically and physically is denied. The index scanned is the one of the repository the `cd` enters, a submodule included. `;`, `||`, a newline, a mid-chain `cd` and any other step before the commit still deny.
- An F-secrets deny whose only bullet is the unreplayable-staging one now puts `Stage with \`git -C <dir> add <files>\`, then commit in a separate call.` before the run-yourself or ask-the-user line.

- `keel test` now says why it exits 4 when the command exited 0 but no test count was recognized: `keel test: no test summary recognized; no evidence written`. When the command is `mvn` or `mvnw` (any path) with `-q` or `--quiet`, a second line explains that `-q` hides surefire's `Tests run:` line and to rerun without it. Exit codes and the evidence format are unchanged.

- ship-gate: every judged `pass` or `deny` fire line now carries `base`, the merge-base the judgment diffed from, so `base..head` names the shipped unit and a later fix can be tied to the ship it fixes without rebuilding units from reflogs.

- lens-review refuses a single-repo root review whose precheck leaves a survived or no-test-reaches mutant undisposed: neither killed in a `rerun: survivors` result naming the reviewed tree nor named by a disposition line `disposed: <mutant> · equivalent|unreachable|accepted · <reason>`. A mutant the rerun left not run is undisposed, and a disposition naming no census mutant is refused. `keel review prepare` lists them as `precheck_survivors`, so a root review with a precheck now needs `prepared`; before, the review ran and told the lenses to treat those mutants as open, which cost a review round. A census `not run` line (time budget) is still only reported. Dispositions reach the tests and contract lenses as author claims, not evidence.

- `authoring-agents`: a research brief, or a research agent's body, asks for key numbers as exact quotes or raw output and, when its search budget runs out, for the verified findings, the gaps left and `INCOMPLETE` on the first line (adapted from Gemini DemoLab at 6a5e364; NOTICE and README Acknowledgements list it). The C-authoring-agents grader checks a research agent's body for both, and train case r4 asks for one.

- `measure/evals/review-eval` writes its `keel-review-eval.jsonl` summary line for every full run, faulted ones included, and the line carries `faults` (how many runs faulted and were left out of `numbers`). A faulted full run used to leave no line, so a run that hit a driver fault left no record beside the clean ones; compare only lines with `faults: 0`.

- `measure/evals/review-eval` reports `lens_prompts` in its JSON output and its `keel-review-eval.jsonl` line. For each run `<case>-<n>`, it holds a sha256 of the `lenses` and `guardrails` the driver session wrote into the workflow args. The case repo path, its parent and commit ids are normalized out, so only the wording counts. The driver rewrites these prompts from `caller_skill` on every run, and the reviewer fingerprint did not cover them. A recall change between two runs could therefore come from different lens wording, with nothing in the record showing it.

- Ledger rows `F-secrets` and `F-attribution` record that the `/steward` watch's own git and gh commands skip git-guard, so no keel secret or attribution check runs on them.

- `keel test` exits 8, not 5, when the command exits 0 but its output stays open and silent past the idle limit, so the code no longer collides with pytest's and unittest's exit 5; when the command itself failed, `keel test` now keeps the command's exit instead of replacing it.

### Fixed

- `keel test --affected` and `keel precheck run|rerun` reported a base ref that does not exist, such as a missing `origin/HEAD`, as "has no merge base with HEAD". They now say the ref does not resolve to a commit; for the default `origin/HEAD`, the message suggests `git remote set-head origin --auto` or `--base <ref>`.
- `keel precheck <unknown>` printed the `bind` usage. It now names the unknown subcommand, and a bare `keel precheck` lists its four subcommands.
- `keel evidence` with no subcommand listed only four of its seven subcommands; it now lists all seven. Each subcommand now refuses an option that only another subcommand takes, such as `keel evidence gc --repo <path>`, where the option used to be accepted and ignored.
- The usage text now lists `keel test --affected [--with-replays] [--base <ref>]`.
- `bin/changelog.ts` read its own location from an undecoded URL path, so a checkout whose path holds a space or other escaped character looked for `CHANGELOG.md` in a directory that does not exist. It now decodes the path with `fileURLToPath`.

- Codex adapter tests derive the core skill list from `skills/` instead of a hand-kept list of eight names, check that a renamed skill is linked under its new name only, and run `git` with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` so the developer's git config cannot change their results. The owner-command test compares the installed guidance with the rule line of `codex/AGENTS.md` and checks that dropping the line drops it from the install; the stdin tests vary locale settings instead of Python encoding variables, which the Node hook never read.

- `measure/evals/eval` no longer faults a run whose session left an empty project directory under the config dir. CLI 2.1.333 sometimes creates one at a session's end; the runner removes it the same way it removes a directory that holds only subagent meta files. A directory holding any session record still faults the run.

- `measure/evals/eval` now reads the principles text it injects once, when it builds the plan, and both the `--append-system-prompt` value and `session_context_sha256` come from that one value. Before, `config.json` re-read `PRINCIPLES.md` and `PERSONAL.md` when it was saved after the runs, so an edit during a run recorded the hash of text the session never got.
- `measure/run`, `measure/smoke` and `measure/propose` no longer crash on a skill-enforced `evals:` row when the current config fingerprint cannot be read: a malformed `link-state.json` or an unreadable `PRINCIPLES.md` or `PERSONAL.md` now gives that row 0 items and an `error` naming the read failure, and `measure/propose` proposes `recheck` for it instead of stopping (a crash) or demoting. Smoke still stops on an unreadable `PRINCIPLES.md`, earlier, in its id-tagging check.

- A passing `measure/evals/eval --regrade` line kept `evals:<id>` passing with no fresh run, because the line carried the regrade's time. Every `keel-evals.jsonl` line now carries `run_ts`, the start of the run it grades (`started_ts` in the raw dir's `config.json`, else the stamp in the raw dir name), and a passing regrade line counts only when its `run_ts` is on or after `--since` and no line of that `eval_id` has a later run time (`run_ts`, else `ts`). A regrade of a run recorded in `keel-evals.jsonl` before this change never counts: that run's own lines carry its end time as `ts`, which is later than the start the regrade reads from the raw dir name.

- A test now pins that `evals:<id>` ignores lines before `--since`: an old passing line alone no longer counts.

- `keel evidence check` reads the push mapping (`remote.<name>.push`) of `origin`, the remote of the `git push origin HEAD` it reports on, not the branch's push remote. Where `branch.<name>.pushRemote` names another remote, the check and ship-gate now give the same verdict.

- The `deepening-prompts` and `removing-comments` descriptions no longer contain `: ` in an unquoted value, so their frontmatter parses under strict YAML (Ruby Psych reported "mapping values are not allowed"). `tests/skills/skill-files.test.ts` now rejects a plain frontmatter value with `: `, ` #`, a trailing `:` or a leading YAML indicator in every skill and agent file.

- ship-gate and git-guard read `git push` options through one reader that follows git's parse-options rules, in place of exact-spelling sets:
  - A later negation undoes an earlier option, and the last spelling wins (`-n --no-dry-run` is a real push; `--no-verify --verify` keeps hooks on).
  - A unique prefix reads as the option it abbreviates (`--al`, `--mirro`, `--branc`, `--dry`, `--de`, `--no-verif`).
  - A value option takes the next word whether spelled in full or abbreviated, so `--recurse-submodules on-demand origin feature` no longer reads `on-demand` as the remote.
  - An ambiguous or unknown spelling, which git rejects, counts for every denying reading (force, whole-repo, `--no-verify`) and for no passing one (dry-run, delete, tags).
- git-guard F-force-push counts `--mirror` and `remote.<name>.mirror` as a force push. The setting is read the way the push reads it: stored config, the command's `-c` and `--config-env` overrides, and the `GIT_CONFIG_*`, `HOME` and `XDG_CONFIG_HOME` variables in its environment, on the named remote or the push remote git resolves. A setting git cannot read (an unset `--config-env` variable, a bad `GIT_CONFIG_COUNT`) counts as a mirror, and so does a remote, a config key, or a `remote.*`/`branch.*` value that is decided at run time. ship-gate judges a push to a mirror remote, named or resolved, as a whole-repo push.
- git-guard F-hookskip denies an abbreviated `--no-verify` (`--no-verif`, `--no-ver`) on commit and merge.

- The command walker follows `cd -` to the directory the call left, but only while every command so far in that shell (and, for `bash -c` or `eval`, in the shell that started it) was a modeled move or a bare assignment. A modeled move is a `cd` with no operand, one non-option operand or `-`, a `pushd` with one non-option operand, or a `popd` with no arguments, each written bare (no wrapper such as `env` or `nohup`, no prefix assignment, not receiving a pipe). After any other command, or a bare assignment to `CDPATH`, `HOME` or `PWD` (a `cd` copies `PWD` into `OLDPWD`), `cd -` stays unresolved for the rest of that shell: ship-gate fails closed and git-guard judges a write where the call starts. Before, `cd -` stayed in place and the wrong clone was judged.
- ship-gate passes a `git push --dry-run` (or `-n`) run outside any clone it can resolve, instead of failing closed with an internal error. A real push there still fails closed with its next step.

- ship-gate denies a `gh api` write to a gated repo unless the endpoint is on its allow-list of discussion writes (issues, issue and pull-request review comments, labels, assignees, reactions; GraphQL `addComment`, `addReaction`, label, assignee and issue mutations), so a contents `PUT` with `branch=main`, `merge-upstream`, `pulls/<n>/update-branch`, a commit status, a workflow dispatch or a GraphQL `createCommitOnBranch` no longer passes. The endpoint is read after stripping the host, a leading slash, the query and fragment, and case; `{owner}/{repo}` and `:owner/:repo` resolve like gh (`GH_REPO`, then the clone's default remote). A write the gate cannot attribute to one repo (`repositories/<id>`, a GraphQL mutation outside the allow-list, a query from a file or `--input`) is denied while any repo is gated, and `xargs` or a wrapper option forwarding a `gh api` write is denied as unattributable. Reads and endpoints outside any repo (`gists`, `user/…`) still pass.

- `git push origin :` and `git push origin +:` (the matching refspec, which pushes every branch present on both sides) are no longer read as a deletion: ship-gate denies them on a gated repo like `--all`, and git-guard scans every local branch and reads `+:` as a force push.

- ship-gate denies a push that recurses into submodules (`--recurse-submodules=on-demand` or `only`, or, when the command gives no recursion option, either a stored `push.recurseSubmodules` that recurses or a stored `submodule.recurse=true`) when the repo or any of its submodules is gated, since git would push the submodule commits without the gate judging them. A dry run still passes, and `-c submodule.*` or a `git config submodule.*` write in the same call is denied as run-time config.

- git-guard resolves where a `--force-with-lease` push lands the way ship-gate does: `push.default=upstream`, a `remote.<name>.push` mapping and `git -c` overrides can send the lease onto `main` or the integration base, and F-force-push now denies it. A destination it cannot name (detached HEAD, `HEAD` as destination, routing decided at run time) counts as protected.

- Every registered hook turns on Node's compile cache through a preload (`node --import=<keel>/hooks/lib/hookkit/compile-cache.ts`) that puts it under the expanded data directory. The old shell prefix `NODE_COMPILE_CACHE="${KEEL_DATA_DIR:-$HOME/.claude}/..."` left a `KEEL_DATA_DIR` starting with `~` unexpanded, so Node made a literal `~` directory in the hook's working directory. A `NODE_COMPILE_CACHE` already set in the environment still wins, and `NODE_DISABLE_COMPILE_CACHE` still turns the cache off. Relink installed settings after updating.

- `handoff --help` (or `-h`) prints the CLI's modes and exits 0. Before, it was recorded as the resume note and overwrote the one you had written.
- The handoff CLI no longer logs a `C-handoff record` fire when it writes a note: that ledger row is retired, and the CLI modes stay for resume notes.
- A reviewer that writes its notes with the Write, Edit or NotebookEdit tool under `/tmp`, `/private/tmp`, `/var/folders` or `$TMPDIR` keeps its review evidence, as a Bash redirect there already did. A target that is empty or that climbs out of those directories with `..` still counts as an edit, and now so does a Bash write target that does this.

- ship-gate's K1 denial no longer names an unrelated session's review chain as the one that "does not cover" a change. Only chains that reviewed at least one outgoing path are judged; when none covers the change, the denial names the chain that reviewed the most of its paths (newest on a tie), and when no chain reviewed any of them it says there is no review evidence and to run lens-review.

- lens-review writes every invisible or non-ASCII space character in a report line (a tab, U+3000, U+FEFF and the like) as its `U+XXXX` code point, so the reporter agent can copy the report line for line instead of failing the run with "line N differs from the expected report". The `no_test_reason` a tests auditor gives is written the same way in the KEEL-EVIDENCE line, so a reason holding a tab or U+3000 is stored as `U+0009` or `U+3000`.

- lens-review no longer returns NEEDS_FIXES with nothing to fix when the verifier fails on a finding that could not block the review (a medium in a fix delta, or a medium or high without a repro). Such a finding is listed non-blocking and `not verified`; an unverified finding that could block still keeps the review incomplete.

- Wall-clock asserts in `stacked_chains`, `testrun_chaos`, `cli`, `measure/subprocess`, `measure/eval_grade` and `precheck/readtrace` tests scale their budget by the machine's load factor (`tests/load.ts`, reusing `currentLoadFactor` from `lib/precheck/baseline.ts`), capped below the sleep a bound has to stay under, so they no longer fail on a busy machine.
- The `keelTest_countsTheSummary_whenTheCommandExitsSoonAfterALargeBurst` child exits from its write callback instead of 200 ms after an asynchronous pipe write, so a busy machine no longer drops the end of its output.

- `measure/run`'s `evals:<id>` metric counts the newest in-window `keel-evals.jsonl` line of that eval id, 1 when it passes and 0 when it fails; before, every passing line counted, so an older pass kept a rule green after a newer run failed.
- `measure/evals/eval` writes the run's config fingerprint (`link_mode`, `claude_md_sha256`, `principles_md_sha256`, `skill_md_sha256`, read from the raw dir's `config.json`) on every `keel-evals.jsonl` line, including `--regrade` lines, so a line names the config it measured.

- `measure/evals/eval` counts keel as live under the plugin install. With `link-state.json` recording `"mode": "plugin"`, keel is live when `enabledPlugins` holds `"keel@keel": true` and the keel checkout serves the skill's `SKILL.md` and `PRINCIPLES.md`; before, plugin mode always read as not live and every full run wrote `<id>-v1baseline`. The run's `config.json` gains `link_mode` and `principles_md_sha256`, and under the plugin install `skill_md_sha256` hashes the checkout's skill file.

- `measure/metrics/risk` takes the review-to-approval median of the unrounded waits and rounds it to a tenth of a minute; before, each wait was rounded to whole minutes first, which could tie light and standard where §6.1 asks whether light is below.

- `measure/metrics/risk` bounds a fast-forwarded ship's base by its pass line's diff stat (`files`, `lines`): the base is the nearest first-parent commit back to the repo's earlier ship whose diff to the head matches, and the ship is not computable when none does. Before, the base was the earlier ship itself and took in every commit between them, which inflated light rework to 39.6 % in the 2026-11-14 pilot result (7.1 % without that ship; the drop decision stands, see DESIGN §6.1). The rework cache file is now `{"version": 2, "ships"}`, and a file of an earlier version is recomputed, so figures cached under the old base are dropped.
- The rework cache is written after each decided ship, so a run stopped by the runner timeout keeps the ships it finished; per-checkout git facts are read once per run.
- An unreadable review or approval evidence file is skipped and counted as `unreadable_evidence` instead of failing the run.

- model-assign keeps the frontmatter `model:` pin of an agent defined in the project's `.claude/agents` (found from the git toplevel of the payload cwd, and preferred over a user agent of the same name) and of another installed plugin's agent (`<plugin>:<name>`, read from `installed_plugins.json`). Before, these dispatches were rewritten or denied toward sonnet.

- model-assign reads a project agent's `model:` pin from every `.claude/agents` directory on the path from the payload cwd up to the repository root, closest first, as Claude Code discovers project subagents. Before, only the repository root's `.claude/agents` was read, so a pin in a nested directory (a monorepo package) was rewritten or denied toward sonnet.

- The ship gate no longer denies `xargs` that appends its input to a git subcommand that only reads (`… | xargs git log --oneline -1`, `xargs -I{} git show {} --stat`) or to a program that cannot push (`xargs grep` with a backtick in its pattern), in a call that spells push or merge elsewhere (`git merge-base`). It still denies `xargs` when the input lands in the program, in the git subcommand (`xargs git`, `xargs -I{} git {} …`), in git's options before the subcommand (`xargs -I{} git -c {} status`), in the arguments of a git subcommand that may push or reroute a push (`git push`, `git config`), or in a shell, and when `xargs` carries an option the gate does not read.
- The ship gate now denies `xargs` whose program is another wrapper that runs its input as a command (`echo git push origin feature | xargs env`, `xargs timeout 60`, `xargs -I{} sudo {} push …`), which it let through before.
- A denied wrapped command now names what the gate cannot read: "`xargs` wraps it: its input becomes the git subcommand", "`xargs` wraps it: the program `$GP` is resolved only at run time", "`sudo` wraps it: it runs `git`".

- When the ship gate fails closed on a push or merge it cannot judge, the message now ends with a next step: fetch the missing commit, naming it and the repo it comes from (`git -C <clone> fetch origin <sha>`), when a review's base commit is gone from the clone or the refspec source is a full commit id the clone lacks; create the branch or tag first (`git -C <clone> branch <name>`, `git -C <clone> tag <name>`) when the refspec source names no commit; pass the pull request's head commit (`gh pr view <number> --json headRefOid`) when `--match-head-commit` names a commit the clone and its origin lack; spell out a `$variable` the gate reads as written; and run it from inside the target clone when the working directory is not a git repository.
- A command the gate cannot attribute to one repo and branch, run from a directory that is not a git repository, is now denied as unattributable, naming the run-time token, instead of as an internal error.

- When a push's refspec source is a full commit id that neither the clone nor its origin has, the ship gate's next step now ends with "push a commit that exists" instead of telling you to review the change again on another base.

- `measure/metrics/risk` no longer spawns one git process per pair. It finds the checkout holding each ship head with one `cat-file --batch-check` per review root, answers ancestry from one `rev-list --parents` read per checkout, diffs every candidate base of a fast-forwarded ship in one `diff-tree --stdin`, and checks which shipped files remain at the horizon from one cached `ls-tree` listing per horizon. It also runs the overlay `defects-*` runners at the same time instead of one after the other. Its output is unchanged.

- `keel precheck run` in a repo with no node:test file at keel's paths, such as a vitest or Maven/Gradle JUnit repo, ended as `stopped` with an `empty` baseline and exit 0, without saying why. It now refuses with exit 3, names the supported test paths and says that vitest, jest and JUnit are not supported, and records the refusal in `keel-precheck.jsonl` without a `tree`.
- `keel precheck required` answered `required: false` for such a repo with no reason. When three or more script sources change, it now adds the reason as `unsupported`, and lens-review reports it as `Precheck: unsupported: …`.
- `measure/metrics/C-precheck` counted any precheck record with a tree as prechecked, so a run whose baseline found no test counted. A `stopped` run with an `empty` baseline, or a refused run, no longer counts.

- `measure/evals/pairwise`: the judge child now runs with `--disallowedTools Bash,Edit,Write` beside `--tools Read`. It runs with hooks off, and git-guard accepts a hooks-off child only when Bash, Edit and Write are disallowed (F-hookskip); the same command typed by hand was denied. `runner.ts` already passed the flag.

- `keel precheck run` and `rerun` no longer stop with `internal error: spawnSync …/node_modules/.bin/tsc ENOENT` (exit 70) in a worktree without its own `node_modules`: the typecheck runs `typescript/bin/tsc` resolved from the keel checkout, which also finds a parent folder's `node_modules`, the same place the precheck tests and the typescript guard resolve it.
- `tests/run-all.sh` stops with a message naming `npm ci` when `typescript` cannot be resolved, instead of skipping the census, mutant and run suites while TAP reports `# skipped 0`. `docs/testing.md` says `npm ci` is needed for the tests, not only the typecheck.

- The README `## Layout` rows for `bin/`, `lib/`, `measure/` and `docs/` now list every entry in the tree: `install-approver`, `lib/precheck/`, `lib/approver/`, `lib/node-preload.ts`, `measure/boundary-generic.tsv`, `measure/lib/`, `measure/metrics/` and `docs/incidents/` were missing.

- report-gate sends all of a report's `KEEL-EVIDENCE` lines to `keel evidence write-review` within one 25 s deadline counted from the hook's start, under its registered 30 s timeout. Each call still gets at most 20 s; a line reached with less than a second left is skipped with a `K1 warn` fire instead of running past the timeout (a two-repo review took 32.5 s before).
- `tests/hooks/registered-timeouts.test.ts` reads every hook registration in `hooks/hooks.json` and `settings/core.json` and fails when a hook's longest subprocess wait does not end at least a second before its registered timeout, or when a registered hook has no wait on record.

- report-gate no longer exempts every report that starts with `[` or `{` from the K2 evidence check. A report under the evidence contract that is JSON now passes only with an evidence token in its text or a finding object that names a `file` or `path` and a positive integer `line`; an empty array or a finding with no line is refused like any other unproven report.

- The report-gate tests that check the SubagentStop hook returns without waiting for a late report now count the hook's sleeps through a test preload (`tests/sleep-log.ts`) instead of timing it, so a busy machine can no longer hide a hook that waited. A positive-control test pins that the log records the wait when neither the payload nor the turn state carries a report.

- report-gate's K2 check of a JSON finding now judges a blank `file` or `path` by the same rule as the codex review writers (`nonblank`, now in `lib/evidence/text.ts`), so a file name made only of a byte-order mark no longer counts as a file-and-line finding.

- `measure/evals/review-eval` faulted a case whose lens-review workflow ran past 10 minutes: Claude Code's print mode stops background tasks once `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` (default 10 minutes) has passed after the last turn, so the workflow record read `killed`. The driver now runs with the ceiling set to 0, whatever the caller's environment says; `--timeout-seconds` still bounds the run. Each run's driver stderr, where print mode reports the stop, is now saved as `<case>-<n>.stderr.txt` beside the stream.
- measurekit's `runProcess` and `runProcessAsync` dropped the child's stderr when the command timed out, so a timed-out review-eval run saved an empty `.stderr.txt`. `TimeoutExpired` now carries the partial stderr too.

- `measure/evals/review-eval` recorded a null reviewer fingerprint under the plugin install, because it hashed `<config dir>/workflows/`, which the plugin install does not fill. It now hashes the reviewer files where they are served: the keel checkout under the plugin install, and the config dir under the link install. The fingerprint also covers `workflows/review-lenses.json`, `agents/auditor.md` and `agents/reporter.md`, and its keys are now these paths rather than bare file names.

- A green run that changed the working tree exited 0 with no evidence and no reason. It now exits 7 and prints `the working tree changed while the command ran; no evidence written`.
- A run whose output reported failures under a green exit (exit 6) was logged as a pass, so a later pass of the same command on the same tree carried no `[K3]` flaky warning and no `passed_after_failure`. Each `keel-tests.jsonl` row now carries `keel_exit`, the code `keel test` returned, beside `exit`, the command's own exit, and the flaky check counts a recognized-failure row as a failure.

- A TAP test point whose name reads like a runner summary (`ok 1 - 1 failed, 2 passed in 0.5s`) was counted as a summary, adding passes or failures that never ran. `keel test` now reads summary shapes only outside TAP test-point and diagnostic lines.
- A multi-module Maven build was counted from its last `Tests run:` line only, so every module but the last was dropped. `keel test` now adds up the total that follows each module's `Results:` (or older surefire's `Results :`) heading, and falls back to the last line when the output has no heading.

- `tsc --noEmit` is clean again on main: the hook environment list in `codex/lib/install.ts` and the unreadable plugin-record cases in `tests/hooks/model-assign.test.ts` are typed as string pairs, so their destructured values are `string`, not `string | undefined`. A red `tsc` refused `keel precheck` for every gated diff.

### Removed

- DESIGN §6 no longer lists context per turn, share of turns over 200k and review time per risk class as secondary metrics; none was ever measured, and §10 records them as removed.

### Security

- Approval and promote evidence are now signed with a Secure Enclave key that needs the owner's Touch ID. ship-gate, `keel evidence show` and activation accept an approval only when its signature verifies against the root-owned public key under `/Library/Application Support/keel/` (docs/DESIGN.md 5.6a). Until this change, any process running as the owner's user could write approval evidence ship-gate accepted, whatever spelling git-guard judged: `node -e` importing the writers module, a script file, a renamed CLI entry point, or python writing the file. Editing a genuine approval also passed, whether it moved `heads` to a later chain head or extended `expires_at`. So did rewriting the review it approved.
- Approval evidence also pins the digest of every review link in its chain (`chains`), so a review rewritten after approval no longer matches.

## [1.1.10] - 2026-11-21

### Changed

- `skills/authoring-agents` names the single `worker` agent, set by `effort: low` or `effort: high`, where it named `worker-low` and `worker-high`. The low-then-rerun advice no longer quotes benchmark figures and keeps only their direction: slightly more tasks pass than with every item at `high`, at under two thirds of the cost.
- `skills/authoring-agents` adds a finishing-work paragraph for a dispatch that runs on `fable` at `low` or `medium` effort for multi-step work, whether the call names `fable` or the agent file pins it with `model:`. Dispatches on other models skip it, since it adds output tokens, and the model-assign hook never assigns `fable` itself.
- `skills/descending-findings` drops the monthly pace and says to descend one finding at a time.

## [1.1.9] - 2026-11-20

### Changed

- `settings/core.json` sets `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` to `1`, so `bin/link --write` turns on Claude Code's experimental Code Mode in the user settings. Code Mode needs Claude Code 2.1.323 or later and works only in an interactive `claude` session in a terminal. The Desktop app, the VS Code panel and cloud sessions do not run it, and keel has not checked what they do with the variable set. The first terminal run asks to turn Code Mode on and then restarts. A Code Mode session cannot use Remote Control, Claude in Chrome or computer use, and code it runs in the foreground stops after ten minutes. Some plugins and mods that check tool calls do not yet work with Code Mode. In a terminal Code Mode session, git-guard's PreToolUse block on `bin/link --write` still fired; whether keel's Stop hooks run there is not yet checked. The keel plugin alone cannot set an environment variable, so a plugin install gets Code Mode only after `bin/link --write`.

### Upgrading

- To keep Code Mode off, set `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` to `"0"` in an overlay `settings/*.json` `env` block before `bin/link --write`. The overlay value wins, and `bin/link` prints a settings-conflict warning for it.

## [1.1.8] - 2026-11-20

### Fixed

- `npm run typecheck` passes again. 1.1.7 failed it with one error: `tests/measure/review_tokens.test.ts(52,13)` passed a token helper typed `object` where `Record<string, unknown>` is expected. The test helpers now return `Record<string, number>`. Only that test file changed, so plugin behavior is unchanged.

## [1.1.7] - 2026-11-20

### Fixed

- `keel test` reads a long output line that ends like a pytest summary in linear time. 1.1.6 still read such a line in quadratic time when it held no summary, or held one after a long tally run. Timed on 1.1.6 with `'1 a, '` repeated 20,000 times:
  - Before `x in 1s`: about 8 s.
  - Before `x; 1 passed in 1s`: about 7 s.
  - Inside a TAP `# ` diagnostic ending `1 a in 1s`: about 2 s.

  Each now takes a few milliseconds. The summary patterns are unchanged. A start inside a tally run that already failed is skipped, and the TAP-diagnostic check runs only once a summary matched, skipping the rest of a `# ` diagnostic up to its carriage return. What is counted is unchanged: 403,021 generated and captured outputs read the same as 1.1.6. A run of 20,000 `=` with no blank after it is still read in quadratic time: about 0.35 s, down from about 0.8 s on 1.1.6.

## [1.1.6] - 2026-11-20

### Added

- `measure/weekly` reports `review_tokens`: the input, cache-creation, cache-read and output tokens the lens-review workflow runs of live review evidence spent, per model and per number of NEEDS_FIXES rounds of each root, read from the agent transcripts of the `wf_*` run each review's `source.agent_transcript_path` names. A streamed message counts once by its last line, an advisor iteration counts under its own model, and a root whose run cannot be read is counted as `unmeasured` instead of as cheap. Tokens only, no prices; authoring and fix work are not included.

### Fixed

- `keel test` reads `N passed` and `N failed` only from a runner summary line: pytest's `… in 0.12s` line (with or without its `=====` banner), jest's `Tests: … , N total` line and vitest's `Tests … (N)` line, with both numbers taken from that same line; each line may carry a task prefix such as docker compose's `app-1  | `, turbo's `app:test:` or a BuildKit step (not a TAP `#` diagnostic), a pytest line's `N error`/`N errors` counts as failures, and a plugin tally of several words such as `1 subtests passed` or `2 subtests failed` is read by its last word. Trade-off: a log line that ends exactly like a pytest summary still counts, adding tests (`job 12 passed in 1.5s`) or failures (`… 3 failed in 0.20s`, `… 2 errors in 0.30s`). Before, any line ending in `N passed` or `N failed` counted, so an application log line such as `batch: 12 passed, 2 failed upstream` added tests or refused a green run with exit 6, and a vitest per-file line `(2 tests | 1 failed)` counted its failure twice.
- A failing pytest, jest or vitest summary beside a green Maven `Tests run:` summary in one exit-0 output is refused again with exit 6. 1.1.3 had stopped reading `N failed` whenever a surefire summary was present, so a failing runner whose exit a pipe hid passed.
- `tests/ship-gate/testrun_chaos.test.ts` composes 21 captured runner outputs (jest, node spec and TAP, pytest, surefire, unittest, vitest, green and red) with log lines for 3,000 seeded rounds and checks that a round with a failing run reports a failure, a round of green runs reports none, and a round with a passing count counts tests.
- `keel test` reads a runner summary in linear time on a long output line that carries no summary. The summary patterns now run only on lines that end in a summary ending, one line at a time, so a 20,000-tally comma list with no `in Ns` ending takes about 3 ms instead of 7.5 s. A long line that does end in a summary ending is still read by the full pattern.

### Upgrading

- A runner that prints `N passed` in no pytest, jest or vitest summary shape is no longer counted: Playwright's `5 passed (3.2s)`, cargo's `test result: ok. 5 passed; 0 failed` and a bare `echo '4 passed'`. Such a run now exits 4 with no evidence; wrap it in a runner keel recognizes, or report its summary in one of the shapes above. Its failures are no longer read either: a failing run of such a runner (cargo, Gradle `3 tests completed, 1 failed`, deno, Playwright) beside a green recognized summary in one exit-0 output, with the failing exit hidden by a pipe, now writes evidence where 1.1.3 refused it with exit 6. Run each runner under its own `keel test`. The 400 recorded `recognize` outcomes in `tests/fixtures/evidence/helper-outcomes.json` were re-recorded: 124 changed, every one through the `N passed` rule alone (the surefire, unittest, TAP and node spec counts are unchanged on all 400).

## [1.1.5] - 2026-11-20

### Fixed

- Smoke's rule-of-two note now picks a feedback memory by `type: feedback` in its frontmatter (top level or under `metadata`) instead of a `feedback_` file-name prefix. Claude Code's newer kebab-case memory names carry no prefix, so those feedback memories were left out of the incident-candidate list.

## [1.1.4] - 2026-11-20

### Added

- `writing-readable-code` has a `web-verification.md` reference: Modern Web Guidance decides which platform feature to write, agent-browser and chrome-devtools-mcp check the built page, with a table of which browser to use for what and how to stop chrome-devtools-mcp sending usage statistics and trace URLs to Google.

### Fixed

- A `contract-miss` fires line now starts its detail with `cc_version`, ahead of the missing fields, context and received keys. Before, the 200-character detail limit cut the version off every SubagentStop miss, so none of the 4,995 logged misses said which Claude Code version they came from.

## [1.1.3] - 2026-11-19

### Added

- `keel update`, run from your own terminal, fast-forwards the keel checkout from its remote (`git pull --ff-only`) and prints the version and commit it moved from and to. It refuses and leaves the checkout unchanged when the pull is no fast-forward. `claude plugin update keel@keel` reports the folder's own version as the latest, because the marketplace is that folder; `docs/install.md` now says so. git-guard denies `keel update` to an agent (`F-hookskip`).

### Fixed

- `keel test` no longer refuses a green Maven run with exit 6 because an application log line in the output ends in `N failed` (for example `[invoice-store] record 15 failed`). When a surefire `Tests run: …, Failures: F, Errors: E` summary is present it is the run's failure count, and the generic `N failed` pattern is not read. TAP `# fail N`, node spec `ℹ fail N`, unittest `FAILED (…)` and vitest `Test Files` / jest `Test Suites` failure lines still count beside it. Trade-off: a Maven build that also runs a runner known only by `N failed` (pytest, a jest `Tests:` line), with that runner's failing exit hidden behind exit 0, is no longer refused by that line.

## [1.1.2] - 2026-11-18

### Changed

- ship-gate asks git once per direction, not once per review chain, how each chain's review base relates to the outgoing merge base, head or series boundary (`git rev-list --stdin`), so judging a push or a Stop no longer slows by one `git merge-base --is-ancestor` per live review base; when git cannot resolve a candidate, the per-pair query runs as before and reports its error.

- `model-assign` has no ceiling. A dispatch that names `fable` is kept as written in default and auto mode; it was rewritten to `opus`, or denied in auto mode. The hook now knows only the names it acts on (`haiku`, `sonnet`, `opus`), so any other named model, including a tier released later, passes unchanged and needs no hook change. A name the hook does not know was rewritten to `sonnet`; it is now kept, and the hook does not check that it exists (the Agent tool on Claude Code 2.1.326 was observed rejecting a name outside its own list before the hook ran).
- An agent file's `model:` pin above `opus` is kept; a `fable` pin was capped at `opus`. A judgment marker raises a `haiku`, `sonnet` or `inherit` pin to `opus` and keeps every other pin; it raised every pin that did not name `opus`.
- Unchanged: C-dispatch still requires every dispatch to name a model and an effort, an omitted model still gets `sonnet` (`opus` with a judgment marker, `haiku` for Explore), and `haiku` on a type that can edit is still raised to `sonnet`.

- ship-gate asks git once (`git cat-file --batch-check`) which blob and size every live tests or smoke evidence tree holds at up to 32 changed paths, and lists only the trees that could still cover the change: a tree is skipped when a changed path holds other content there that a comment deletion cannot explain (a path present on one side only, a file type comment cleanup does not judge, or a reviewed blob no larger than the current one). A push or Stop with no covering evidence no longer runs one `git ls-tree` per live evidence tree. Submodule paths, paths outside plain ASCII names and trees not named by a full id are left to the full check as before.

### Fixed

- `skills/descending-findings` named `keel measure weekly`, which the keel CLI refuses as an unknown command; it now names `measure/weekly`, the entry point that prints `recurring_findings`.
- The `C-precheck` ledger row said review evidence expires 14 days after it is written; it expires after 30, as `lib/evidence/env.ts`, the README and DESIGN say.

- report-gate: a SubagentStop that finds its turn-state file unreadable (cut short or not JSON) still passes as if the report had been handed back, and now logs a `K2` `warn` fire, `turn state unreadable; judged as handed back`, where it logged nothing.

## [1.1.1] - 2026-11-17

### Added

- `keel test` warns `[K3] warn: run <run_id> of this command failed on this same tree …` when a run writes tests evidence and an earlier run of the same command on the same repo tree failed with tests recognized, and records that run as `passed_after_failure` in `keel-tests.jsonl`. It is a flaky signal; the evidence is still written.

- The tests lens reports flaky-test patches as fake green: an added sleep, fixed delay or longer timeout, a retry wrapper or retry setting, or skipping, quarantining or deleting an intermittent test instead of removing its nondeterminism. With no root cause in the change, the finding says to stop and ask the owner.

- ship-gate at Stop blocks once when a main-session turn edited a file or made six or more tool calls without calling the available advisor since the owner's latest prompt (K1); an unready-push reminder rides inside the same block.

### Fixed

- DESIGN: the auto-mode `updatedInput` refusal note names Claude Code 2.1.325 (Desktop), the version whose transcripts recorded `server_input_rewritten`, instead of 2.1.326.

- lens-review writes `no_test_reason` into a repo's KEEL-EVIDENCE when the tests-lens auditor gives a non-blank reason for that repo, so a docs-only change can pass ship-gate K3 without a placeholder test. adversarial-audit returns these as `noTestReasons`.

## [1.1.0] - 2026-11-17

`keel precheck rerun --repo <path> --base <ref> --census <file>` reruns a saved census's survived and no-test-reaches mutants against only the test files changed since its tree, and prints the census followed by the `rerun: survivors` result lens-review already recognizes. It refuses and asks for the full `keel precheck run` when a source changed, an existing test line changed or was removed, or no runnable test changed; it also refuses when the census lists no open mutant, since nothing is left to rerun. Each successful rerun is logged as a precheck of its tree, so a review after it counts as prechecked.

A mutant change line whose code was truncated or masked now ends in a short content hash (`a… → b… #3fa2c1`), so chained logic terms get distinct census lines and a rerun no longer repeats a mutant the census killed. An unchained repeated term such as `a && a` still renders two identical lines, because both mutants apply the same edit and share a verdict. A census saved before this change that lists such a line needs a new `keel precheck run`. lens-review now reports a precheck's open survivors as one `survivors` state plus `rerunNotRun`, replacing `survivorsOpen` and `rerunStale`, and it keeps survivors open when a `rerun: survivors` line has no tree or the reviewed tree is unknown.

`measure`, `bin/link`, `lib/evidence` (the `keel` command, the evidence store and the verdict the ship-gate reads) and the
Codex adapter (`codex/`) drop their Python-emulation modules and use plain Node behavior: `JSON.parse` and `JSON.stringify`,
`node:path`, `node:fs`, `RegExp`, a fatal `TextDecoder` and `node:util` `parseArgs`. The hooks' shared kit (`hooks/lib/hookkit`) loses its Python runtime modules too (see Removed). Some Python semantics stay on purpose: the `splitlines` and `strip` character sets (`hooks/lib/hookkit/text.ts`, `apply_patch` text and guard output), CPython's recursion limit in the Codex TOML reader (`codex/lib/toml.ts`), the hooks' JSON spacing and error class names, and the exception names `rule-checks.ts` prints.

### Added

- `deepening-prompts` skill: an imprecise single-reading request is rewritten before it reaches an agent, the way Felix Rieseberg's "How to be more ambitious" briefs a model: Outcome (the goal behind the task, as a verb), Rawest source, Method, Judge and Doubt lines filled from lookup, folded into the `authoring-agents` brief so no section appears twice, deeper and not bigger, shown to the owner before dispatch; a request with two readings still goes to `refining-requests`. No new ledger row (the core cap is full): the skill is the act-when-clear side of `K4`, whose eval gains `graded-change` cases and a `grade.ts` that checks each changed `briefs/<slug>.md` for the five lines and a raw source under `data/` or `logs/`.

- `agent-authoring` and `agent-improve` skills: the first picks the cheapest form for delegated work (a brief to an existing agent, a skill, a script, a new agent definition, a hook, always-on text last) and states what a definition and a brief carry; the second changes an agent only where two runs show the same failure, compares base and candidate three times each on the same task with a deterministic or blind separate grader, labels each component `helped`, `hurt`, `no observed effect` or `confounded`, and adopts only `helped` through the normal review. Rules cite K1, K2 and K5; no new ledger row. Adapted from Harness² (google-research/harness2 at 1cfe254, Apache-2.0).
- `no-comments` skill and `keel-comment-reviewer` agent (C-no-comments): before `keel review prepare`, a read-only reviewer that did not write the code judges every comment in the files the diff changes against K5.14; the author deletes what it lists as a comment-only commit, reshapes each `MUST KILL` symbol with a test and offers each `ENCODE` check to the owner. K5.14 now covers the pre-existing comments of changed files through this pass. Adapted from pstack (cursor/plugins at 4dd1d05, MIT).
- `rule-checks.ts --module-repo <repo>` (repeatable): a changed gitlink whose submodule is not checked out (a parent repo
  that holds the module as a plain copy, or a deinitialized submodule) is scanned from the old to the new pinned commit in
  the first given repo that holds both commits, with its signals labelled under the gitlink path. It applies only when
  `--head` is a commit or tree; without a matching repo, or over the working tree, the gitlink stays `blocked` and exit 2.
  `lens-review` passes every other reviewed repo as `--module-repo` to each rule-checks command, so a parent-repo review
  that bumps a gitlink to a module reviewed in the same run can pass. The rule-checks parity test compares the recorded
  usage and help text with `--module-repo` added (32 of the 66 recorded runs print it); nothing else in them changes.
- `measure/smoke` starts every `run:` metric runner of the ledger rows before it judges the rows, at most 6 at a time,
  instead of running them one after another inside the metrics check. On the owner's machine the 13 overlay runners took
  about 360 s in sequence (the slowest alone 55 s) and now finish together in about 70 s. Each runner keeps its 120 s
  timeout, and a runner that passes it is killed with its whole process group, so a grandchild holding its output cannot keep
  the check waiting; rows are judged in ledger order, and the `metrics` assertion and every error text are the ones a sequential
  run prints. `measure/run`, `measure/propose` and `measure/weekly` still run a runner when they need it.
- `measure/metrics/C-review-command`, the runner behind the `C-review-command` row: it counts the distinct `run_id`s of
  review evidence whose `review_kind` is `codex-lens-review` and that were created in the window. The row's metric was
  `exists:~/git/keel:HEAD:codex/AGENTS.md`, which passed for as long as the file existed; it now reads zero until a
  formal Codex review is registered, so the row leaves grace only when the rule's occasion has happened. It counts
  occasions, not whether the explanation and command were in the final response, and the evidence files expire after 14
  days, so a quiet fortnight reads zero. `F-mod-trust` and `C-verbatim-fix` keep their `exists:` metrics: smoke records
  only the checks that FAIL (a mod-trust WARN looks like a PASS in `keel-smoke.jsonl`), and no log records a verbatim fix.
- `measure/smoke` check `contract-miss-cap`: more than 20 `contract-miss` fires lines dated today or yesterday FAILs,
  with the count per hook, so a Claude Code payload change shows up within a day instead of in a later review. Every
  `contract-miss` line logged so far came from the `last_assistant_message` drift fixed above; ship-gate has logged
  none, so 20 over two days leaves room for a stray miss and still catches drift, which logged 96 to 1,046 a day.
  The check reads red on a machine until the `report-gate` fix above is linked and two days have passed.

- The model-assign hook adds a one-line context pointer to `/deepening-prompts` and `/authoring-agents` on the first Agent dispatch of a session whose prompt is 500 characters or longer. It never denies or changes the input beyond the model and effort it already assigns, skips `keel:auditor`, `keel:reporter`, `keel:comment-reviewer` and dispatches made from inside a subagent, and logs a `C-dispatch` `warn` fire, which the fires metrics do not count.

- `bin/changelog <version> <date>` prints the release section folded from the fragments; `--write` writes it into `CHANGELOG.md` and deletes the fragments.

- A GitHub Actions workflow (`.github/workflows/test.yml`) runs the typecheck and the full suite (`tests/run-all.sh`) on macOS for every pull request and every push to `main`, with `KEEL_DATA_DIR` in the runner's temp dir.

- `keel evidence check --repo <path>` runs ship-gate's push judgment on HEAD without pushing and prints each missing piece (review, tests, approval) as JSON, exiting 1 when the push would be denied, so a multi-repo ship finds an untested or stale repo before its first push instead of at a K3 deny.

- `keel evidence write-review` logs each Merge-blocking finding of a NEEDS_FIXES review to `logs/keel-findings.jsonl` (lens, finding id, impact, repo-relative path, summary), from the report text report-gate now sends with the request. The log outlives the 14-day evidence TTL, so a finding that keeps coming back can be counted across review cycles. A report whose findings cannot be parsed leaves an `unparsed` line; a log that cannot be written leaves the evidence in place and is named in the response.

- Harness contract tests: report-gate now runs against four scrubbed agent transcripts the harness really wrote (versions 2.1.309 to 2.1.325, final-text and `SubagentHandback` endings), so a renamed transcript field fails a test instead of silently turning a gate off. `tests/hooks/harness-contract-record.ts` records a new one.

- `measure/weekly` reports `harness_versions`: the Claude Code versions the harness-contract fixtures record, the versions live reviews' agent transcripts carry, and the observed versions newer than any recorded one, so a harness upgrade that report-gate's contract tests have not seen shows up in the weekly report.

- `measure/weekly` reports `recurring_findings`: Merge-blocking findings from `logs/keel-findings.jsonl` keyed by (repo, path, lens), with the keys that two or more review roots logged listed as recurring (top 20), so a finding that keeps coming back can be moved down with `/descending-findings`.

- `measure/metrics/risk` attributes escaped defects from the overlay `defects-*` runners to the risk class of the earliest ship whose head contains the offending commit, so the pilot's escaped-defect input is a count per class instead of `no source`; items that reach no ship are listed as `untraced_defects` with a reason, and a failing runner is shown in `defect_sources` rather than counted as 0.

- ship-gate now also runs at the end of each main-session turn (`Stop`). When the session's repo has commits its upstream does not hold and ship-gate would deny their push for a reason other than the owner's approval (no tests evidence for the content, no review covering it), it tells the agent the reasons once, as Stop hook feedback that continues the turn for one round, so a skipped step shows up when the turn ends instead of at the push. The same session, HEAD and reasons are told once; `stop_hook_active` turns pass; every error passes. Each reminder is logged as a `warn` fire.

- `measure/weekly` reports `review_rounds` over live review evidence: the number of (repo, root) chains, of chains whose root review was NEEDS_FIXES, and of chains per number of NEEDS_FIXES links, so review convergence has a measured baseline; an unreadable review file gives an `error` there instead of failing the report.

### Changed

- `authoring-agents` gains "Pick the model and effort" from claude.dev's model-selection post (2026-11-09): a self-check first, then one effort level, then the next model up at a lower effort; run checkable batches at `low` and rerun only the failures at `high`; `haiku` only where a wrong answer is cheap to spot. Its frontmatter rule now says the model hook reads pins only from `~/.claude/agents/`.
- `model-assign` keeps an agent file's `model:` pin when the dispatch names no model, as it already kept an `effort:` pin. A `model: haiku` pin holds only when the file's `tools:` is a plain list naming none of Edit, MultiEdit, Write or NotebookEdit; otherwise it is raised to `sonnet`. A judgment marker raises a pin below `opus` to `opus`, a `fable` pin is capped at `opus`, and a pin with no tier word (`inherit`) is kept. A model the dispatch names is judged as before, by its agent type alone.
- The Codex adapter sends each `apply_patch` hunk's `@@` anchor to git-guard (`keel_anchors`), and git-guard's `C-comments` replays a hunk after its anchor: an anchored hunk whose context lines repeat in the file is replayed at the first fit after the anchor, as `apply_patch` applies it, instead of having its added lines judged alone. An anchor is counted under `apply_patch`'s loosest line match (edge whitespace trimmed, Unicode dashes, quotes and spaces folded), and an anchor that fits no line or more than one line after the previous hunk, or a file whose patch has an `*** End of File` hunk, still has its added lines judged alone.
- `deepening-prompts` loads before a brief-writing request is judged ambiguous (any request to write or hand off an agent brief joins its triggers), and readings that are layers of one outcome go into one brief as an `assumed:` Outcome instead of a question; `refining-requests` excludes a request to write an agent brief on a named subject. The 2026-11-04 K4 eval found every run that loaded `deepening-prompts` passed, and the train case g3 failed 0/3 by asking before loading it.
- Skills take gerund-form names, as Anthropic's Agent Skills authoring guide recommends: `agent-authoring` is `authoring-agents`, `agent-improve` is `improving-agents`, `descend` is `descending-findings`, `improve` is `improving-structure`, `no-comments` is `removing-comments`, `prompt-refine` is `refining-requests` and `readable-code` is `writing-readable-code`. Directories, frontmatter names, titles, links, `settings/links.tsv`, the ledger, the principles, the precheck and evidence code, the review workflow, the Codex adapter and the test fixtures use the new names, except corpora of arbitrary names that parser tests feed in; earlier CHANGELOG entries and incident records keep the old ones. The review lens key `readable-code` is `writing-readable-code` (`workflows/lens-review.js`, `lib/evidence/codex_review.ts`), so a Codex review report that still uses the old key is refused. After merge, `bin/link --write` links the new names into `~/.claude/skills`; it does not remove the old links, which stay as dangling symlinks until removed by hand, and `keel smoke` reports them in its `dangling` check until then. The private overlay names these skills too; its companion rename has to merge right after this one, with no skill run in between, since until it lands the overlay still names the old keel skills.
- Skill structure gaps found against Anthropic's Agent Skills authoring guide (platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices) are closed: the `improve` description drops the XML-like `<area>` placeholder; `readable-code` links its four writing references (`examples.md`, `react-perf.md`, `spring-practices.md`, `typescript-types.md`) from `SKILL.md` directly instead of only through `rules.md`, so every reference is one level deep, and says to run `scripts/rule-checks.ts` with its arguments; `references/examples.md` (over 100 lines) opens with a contents list; the `agent-authoring` description no longer addresses the reader as "you".
- `agent-authoring` skill: delegated work is split by context, not by problem type or team; an agent folds back into the main loop (its procedure as a skill, its calls as a tool or script) when it chains on another, reads the same data or is often called together with one, one agent at a time, adopted unless `agent-improve` labels the fold `hurt`, while an agent that needs a fresh or parallel context or conflicting tools stays; a new "Prune what is kept" section removes skills with zero loads, agents with zero dispatches, overlapping ones, and text written for an older model (a tagged rule still leaves through its ledger row); the description gains fold and overlap triggers. Adapted from Anthropic's "Building agents: When to fold subagents into your main agent loop" (claude.com, 2026-10-22).
- `keel precheck run` bounds its baseline: it stops starting test files after 15 minutes and reports a partial check that lists the files not run, and a mutant no finished file reached counts as not run instead of `no test reaches`. Candidate tests run nearest first, with a mention of a changed file without its extension last. A file's limit widens when the host got busier since the first file. A stopped baseline prints the end of the failing output and records `baseline_test` in `keel-precheck.jsonl`.
- `keel precheck run` selects tests by what they read, not only by what they run. Each baseline test file runs with a Node preload (`lib/precheck/read-trace-preload.mjs`, passed through `NODE_OPTIONS`, so spawned Node children carry it) that logs the paths user code reads or copies through `fs`, `fs/promises` and read streams; a test that read a file is selected for all of that file's mutants, on top of the tests whose coverage reaches the line. A file no test ran or read is now `no test reaches` with `coverage unknown` instead of running every selected test for every mutant and reporting `survived`, which is how a diff in a suite the runner cannot run, such as a keel-overlay mod's, spent its whole budget on unrelated tests and reported `killed 0`. What the trace cannot see stays a lost kill under `coverage unknown`: a reader that is not Node (`cat`, `grep`, `git show`), a child started with a scrubbed environment, `new fs.ReadStream`, `fs.openAsBlob` and a read in a worker thread started from an eval string. A test that copies the whole repo root, such as `tests/precheck/census.test.ts`, is deliberately not selected by that copy, since it would run for every surviving mutant at about 32 seconds each; a kill only such a test catches is lost too.
- `keel precheck run` copies the author repo's own (local-scope, with its includes) `remote.*` settings into its temporary checkout, so a test that runs a hook there resolves `origin` as it would in the author worktree; a relative-path remote URL is anchored at the author repo (a `~` path is kept as is), and a valueless remote key is copied as `true`.
- git-guard `C-comments` no longer judges a target path outside every git work tree (an agent scratchpad or a throwaway script in the temp directory, which never reaches a diff or a review). It resolves the path's nearest existing entry through symlinks to its real location, looks up the work tree there and skips only when git answers that there is none, so a linked worktree, a file in a not-yet-created subdirectory of a repo, a symlink outside every repo that points into one, a symlink whose target cannot be resolved, and a failed or timed-out lookup are all still judged. Every other rule applies to those paths unchanged.
- Every shipped hook command (`settings/core.json`, `stacks/spring-maven/settings.json`) sets `NODE_COMPILE_CACHE="${KEEL_DATA_DIR:-$HOME/.claude}/state/keel/node-compile-cache"`, so a hook start reuses node's compiled code (model-assign 144 to 117 ms, ship-gate 169 to 134 ms per start on the author's machine). env-preflight registers with `"if": "Bash(*mvn*)"`, so Claude Code no longer starts it for Bash calls that never name `mvn`. The measure hook-registration reader skips leading `NAME=value` words when it finds a command's script, so `link --check` and smoke still name the hook.
- `docs/DESIGN.md` 5.7 gains one table of how git-guard, ship-gate, report-gate, model-assign and env-preflight handle their own failures (an exception, an empty or unreadable payload, a payload nested past 10000 levels, git exiting non-zero, a subprocess that cannot start or times out, a crashed process), with the outcome and the fires or stderr signal of each. Names now say what the functions do: `failClosed` in git-guard and ship-gate is `failClosedIfGuarded` (it denies only a call the hook guards, or a payload nested too deep, and passes the rest), and report-gate's `refuseUnparsedPayload`, `refuseStop`, `refuseUncheckable` and `refuseUnreadable` are `refuseUnparsedPayloadIfHandbackOrStop`, `blockStopUnlessRetry`, `refuseUncheckableUnlessStopRetry` and `refuseUnreadableUnlessStopRetry`. No behavior changes. New tests pin the empty-payload outcome of all five hooks, the too-deep payload outcome of git-guard, report-gate and model-assign, and git-guard denying a commit when git cannot start.
- The hookkit, `lib/evidence` and `measurekit` subprocess layers share one `TimeoutExpired` class (`measure/lib/measurekit/timeout.ts`), so an `instanceof TimeoutExpired` check catches a timeout raised by any of them; each layer keeps its own message text. Git helper names now say how they fail: hookkit `gitOutput` is `gitOutputOrNull`; `measurekit` `runGit` is `runGitOrThrow`; `lib/evidence/gitcmd` `run` and `text` are `runOrThrow`, `runUnchecked` (replaces `{ check: false }`) and `textOrThrow`; and the hook and evidence default git timeouts are `HOOK_GIT_TIMEOUT_SECONDS` (8s) and `LOCAL_GIT_TIMEOUT_SECONDS` (20s), as their values still differ. No behavior change.
- git-guard's `readPush` and ship-gate's `parsePush` read `git push` words through one hookkit function, `interpretPush` (`hooks/lib/hookkit/gitargs.ts`): the remote and raw options, each refspec as source, destination, leading `+` and leading `:`, and the `--delete`/`-d` flag. Each hook keeps its own policy on top of it (git-guard: the `HEAD` default, destination normalisation, force; ship-gate: deletion-only, tags-only, dry-run, remote), and neither hook's result changes. `tests/hooks/push-readers.test.ts` pins where the two readings differ: a push without refspec, `--delete` with a named ref, a `:ref` and an empty refspec word, the destination default, the `+`/`--force`/`-f` spellings, and `--tags`, `-n` and the remote.
- `hooks/lib/hookkit/shell.ts` (1,041 lines) is split by meaning, and nothing else changes: `parser.ts` (the lexer, word and heredoc readers, `parseCommands`), `commands.ts` (`SimpleCommand`, `Invocation`, `unwrap` and the wrappers it follows), `steps.ts` (`Step`, `steps`, the per-call shell scope), `writes.ts` (`writeTargets`, `commandWritesFiles`, `fileWriteOf`, `operands`), `variables.ts` (`Variables`, `resolveDirectory`) and `gitargs.ts` (the `git`, `gh`, `git config` and push-argument readers). The modules import one way (`gitargs`, `commands`, `parser`, `steps`/`writes`), with no cycle. Every importer names the module it uses; no `shell.ts` re-export is left. Every moved line is identical, and the hook-parity, shell-parity and ship-gate parity goldens are unchanged.
- git-guard's C-isolation deny gives one bullet and one fires row per live root, instead of one per path. The bullet now opens with the live root and the worktree advice and ends with the paths or `git <subcommand>` calls inside it (`Inside it: …`), each once, so a long list cannot push the root and the advice out of the 2000-character message; the list shows the first 10 and then `…and N more`, as every hook's list does. A destination of `ln`, `cp`, `mv`, `install` or `rsync` that is also read as a directory (`dst` and `dst/<name>`), and a copy of several files, no longer repeat the worktree advice. The deny fires on the same calls, and two live roots in one call still give two bullets.
- `git-guard` checks a commit that stages in its own call (`git add … && git commit`, `git commit -a`, `git commit <paths>`, `--pathspec-from-file`) on the content it would commit instead of denying it with `stage in a separate call, then commit`: it replays the call's `git add` steps and the commit's own staging on a temporary copy of the index (`GIT_INDEX_FILE`) and runs the path rules, `measure/boundary --staged` and the known-value check on that copy, so a secret or a `deny-path` match in the call is named as before. The old procedural deny stays for staging it cannot replay: `add -p`/`-i`/`-e`, `commit -p`/`--interactive`, a run-time expansion (`$`, backticks) or unresolved directory in the staging command, a `GIT_DIR=…` prefix or a git global option other than `-C`, a pathspec list from standard input, a `git add` that fails on the copy, and any step before the commit other than a `git add` in the same repository, since the replay sees the working tree and directory as they are before the call runs: replay needs the call text to hold only letters, digits, whitespace, quotes and `_.,:;=@%+-/`, with steps joined by `&&`, `;` or a newline, so every expansion, glob, redirect, here-string, heredoc and subshell in any step or in the commit's own arguments counts, and so does a `cd`, `pushd`, `export`, background `&` or any other program before the commit (use `git -C <dir>` instead of `cd`). The copy keeps the index file's timestamps, so git's racy-entry check still sees a same-size edit made in the same second as the last index write. `commit --pathspec-from-file` was not seen as staging before and is now checked. A commit whose repository the hook cannot find gets the same procedural deny when the call text has such a character, the commit's directory is unresolved or any step comes before the commit (a failing `cd` leaves the commit in the call's repository), where it passed unchecked before. The hookkit `git`, `gitOutputOrNull` and `run` take an optional `env`.
- Each `run:C-precheck` item gains `existing_test_lines_removed`: `true` when the diff from the review's `review_base` to its reviewed tree removes or rewrites lines of an existing test file, or deletes one (in any repo of the run), `false` when it does not, and `null` when no local checkout still holds both objects. The count is unchanged. It collects incident candidates for a test-protection rule, which needs two real incidents before it can enter the ledger (`docs/DESIGN.md` §4, §10).
- The `run:C-precheck` metric counts a review's non-test TS/JS sources with the same rule as the lens-review precheck gate (`isPrecheckSource` in `lib/precheck/binding.ts`), so a deleted source no longer counts toward the three.
- `keel review prepare` gives `precheck_required: null` when a diff path is not valid UTF-8, as it already does on a git error, instead of exiting 70 with an internal error.
- `keel precheck run`'s green baseline reports the per-file timeout it applied, and the census `timeout <n>s per file` copies that value instead of a separately computed one.
- `keel precheck run` scales each baseline test file's timeout with host load: 900s while the 1-minute load average is at most the CPU count, then 900s × load per CPU, capped at 7200s. A stop names the limit (`baseline  timeout after 1800s in <test> · precheck stopped`), and a run ends its baseline line with it (`timeout 1800s per file`).
- `keel precheck run` runs `tsc --noEmit` first in a repo with a `tsconfig.json` (the repo's own `tsc`, else keel's) and refuses with exit 3 and tsc's first 20 lines on a type error, before the census and without a log line. After the census it prints the readable-code rule-checks output against the review base, each line prefixed `rule-checks ` and the summary line renamed `rule-checks totals …` so lens-review's summary count never picks it up; a non-zero rule-checks exit adds `rule-checks exit <n>` and its stderr lines.
- lens-review refuses a single-repo root review that comes without a precheck when the diff changes three or more non-test TS/JS sources in a repo with tests `keel precheck run` can run; the error names the `keel precheck run` command to run first. The new `keel precheck required --repo <path> --base <sha> --end <sha>` prints `{"required", "sources"}`, and both Prepare paths carry it as the target's `precheck_required` (`keel review prepare` and the fallback prepare agent). Delta reviews, multi-repo reviews and repos without such tests (FE vitest, Java) are not refused. Ledger row C-precheck moves from prose to skill:lens-review.
- `keel precheck run` lists each timed-out mutant under a `timeout` section after `survived`, with the test file that timed out (`test: <file>`). A mutant's per-file limit (1.5 × the file's baseline duration + 5s) now stretches by how much busier the host is than when that baseline file ran (load per CPU, 1 to 8), and never drops below the old limit.
- `readable-code` gains a TypeScript type-design writing reference (`references/typescript-types.md`, from pstack `typescript-best-practices`), and K5.7, K5.8 and K5.10 add domain-grouped modules with a 30-second reader test, hand-synced lists and one way per task, and lifecycle state as one value instead of agreeing booleans. `improve` asks about importable internals, execution-step splits and hand-synced lists.
- `tests/run-all.sh` (`npm test`) runs one full suite at a time per machine: a second run waits for the first and says which pid holds the lock, and a lock left by a run that died is taken over.
- What stays the same: exit codes for every documented outcome, the field names and values of every JSON and JSONL
  line the tools print or write (`measure/{run,smoke,propose,weekly,boundary}`, `measure/evals/{eval,review-eval}`,
  `bin/link`, the `keel-*.jsonl` logs and raw-dir files), the `[ID]` tags in messages, and the CLI flags with their
  meaning, including exit 2 with a `usage:` line on bad arguments.
- What may differ and does: JSON is compact `JSON.stringify` output with non-ASCII written as is (keys stay sorted
  where they were sorted, and indented files keep two spaces); help and usage text is a short hand-written usage
  string without wrapping or colour; error messages use Node's wording and JSON-style quoting instead of Python's
  `repr` (`unknown scope "x"` was `unknown scope 'x'`; `internal error: InvalidUtf8Error: <path> is not valid UTF-8`
  and `internal error: Error: EISDIR: ...` replace Python class names); the review-eval stderr summary prints
  numbers as JavaScript does (`recall 1`, `none`).
- Command lines: option prefixes are no longer expanded (`--gen`, `--sin=2020-1-1` and `--s` now exit 2 as unknown
  options); `--repeat` and `--timeout-seconds` take ASCII digits only (` 1_0 `, `+5` and other scripts' digits now exit 2,
  leading zeros such as `010` still work); `-h` given as an option value (`--since -h`) is a value, not a help request,
  so it still exits 2; `measure/boundary --range=` exits 2 with `--range takes <old>..<new>` (it was an internal error, 70);
  dates (`--since`, `review_by`, `grace_until`) take ASCII digits, one or two for month and day, and no space padding.
- `boundary/regex.txt` and `measure/boundary-generic.tsv` are JavaScript `RegExp` syntax; a leading `(?i)` still
  makes a line case-insensitive. Python-only forms change meaning or exit 2 (`x{,3}` is literal text, `(?P<n>...)` and
  `(?x)` do not compile), `\d`, `\w` and `\b` are ASCII, and case folding no longer equates `İ` or `ı` with `i`.
- Text files are split into lines at `\r\n`, `\r` and `\n` only. A `\u2028`, `\f` or `\v` no longer starts a line, which
  moves boundary hit line numbers and keeps a bullet after one of them out of the `[ID]` tagging check.
- Metric runners must print a JSON integer count: `true` and `false` are now an error (FAIL, a `recheck` proposal, a
  weekly `error` entry), `1.0` counts as 1, and a count beyond 2^53 is printed as the nearest double
  (`12345678901234567890` becomes `12345678901234567000`). Floats in runner items print in JavaScript form (`1.0` is `1`).
- A `fires:` or `evals:` metric no longer counts a log record whose `ts` is not a string (Python counted it by its text,
  so `"ts": null` read as `None` and fell inside every window).
- The files read through `readUtf8` (ledgers, TSV and JSONL data, link manifests, settings, fragments, link state,
  `CLAUDE.md`, `PRINCIPLES.md`, skills, eval cases and fixtures) are decoded as strict UTF-8 in full. A `CLAUDE.md` with
  an invalid byte past its first 8 KiB now makes `bin/link --check`, `--unlink` and `measure/evals/eval --dry-run`
  exit 70, as an invalid byte earlier already did. The boundary scan alone decodes leniently on purpose: it replaces
  invalid bytes so it can still scan such a file, as before.
- `bin/link`: a `settings.json` holding `NaN` or `Infinity` is refused as invalid JSON (exit 3, was a drift report);
  a lone surrogate in a settings value is written as a `\udXXX` escape (`--write` exit 0, was 70) and shown as U+FFFD
  on stderr; integer-like keys inside an owned object (`env`, `permissions`) are written first, in ascending order;
  a drift report counts a non-list value where a list belongs as 0 items instead of failing or counting characters.
- The `settings_owned_sha256` digests in `state/keel/link-state.json` hash the same text as before (keys sorted
  by code point, `", "` and `": "` separators, non-ASCII as is) for strings, integers (also beyond 2^53, which settings and
  fragments keep exact), booleans, null, lists and objects; only floats are written differently (`10.0` is `10`, `1e-07` is `1e-7`).

- Codex adapter (`codex/hooks/pre-tool-use.ts`, `codex/bin/{link,config}`):
  - What stays the same: the exit codes (hook 0 with a JSON decision or empty output, link `0`, `1` for a pending
    `--check`, `3` for a refusal, `2` for bad arguments, config `0`, `3`, `2`), the JSON field names and values of the hook
    decision, the link and config reports, `hooks.json`, `keel-codex-state.json`, the shared skill registry's fields
    and layout, the `[ID]` tags in messages, the flag names and meanings, which tool calls the hook denies, passes or sends to git-guard and
    ship-gate, and the TOML reader's accepted and refused documents (`codex/lib/toml.ts` is unchanged apart from quoting
    in its messages). The ownership digests in the state file hash the same text as before.
  - What may differ and does: JSON is compact `JSON.stringify` output with non-ASCII written as is (the indented files keep
    two spaces; `hooks.json` and the state file are unchanged byte for byte when their content is ASCII, and so is the
    shared skill registry unless another tool's skill record holds a float, see the next item);
    the text sent to git-guard and ship-gate is compact and still escapes every character outside space to `~`; help and
    usage text is a short hand-written usage string; error messages use Node's wording and JSON-style quoting instead of
    Python's (`invalid JSON: Unexpected end of JSON input` replaces `Expecting value: line 1 column 1 (char 0)`, an OS error
    reads `ENOENT: no such file or directory, open '<path>'`, a non-string tool name is shown as JSON).
  - Rewriting the shared skill registry (`keel-codex-skills.json`) writes the float fields of another tool's skill record
    the way JavaScript prints numbers: `100.0` becomes `100`, `-0.0` becomes `0`, `1e-07` becomes `1e-7` and `1e+16`
    becomes `10000000000000000`. The values stay numerically equal, so a reader that parses the file sees no change.
  - Hook stdin is strict UTF-8 and nothing else. `PYTHONUTF8`, `PYTHONIOENCODING`, `PYTHONCOERCECLOCALE` and the locale
    variables no longer change how it is read, an invalid `PYTHONUTF8` no longer exits 1 with `Fatal Python error`, and the
    `stdin encoding <codec> is not supported; set PYTHONUTF8=1` denial is gone. Stdin that is not valid UTF-8 (a stray byte,
    a truncated sequence, an encoded surrogate) is now denied with `keel Codex guard: stdin is not valid UTF-8` before any
    guard runs; the default Python decoding turned such a byte into a lone surrogate and the call went on to the guards.
  - A payload, guard answer or state file holding the literal `NaN`, `Infinity` or `-Infinity` is refused as invalid JSON
    (the hook denies, link and config exit 3); Python accepted them. An integer of more than 4300 digits is still refused.
    Integers beyond 2^53 are rounded to the nearest double in the hook payload and relayed that way to the guards, as
    `1e400` becomes `null` there; a registry or state file keeps its integers exact when `link` writes it back.
  - A `cwd` that is not a string is refused (`keel Codex guard: cwd must be a string`) instead of being turned into a
    directory name with Python's `str`; a missing, `null` or empty `cwd` still means the process directory, but `0`, `false`, `[]`
    and `{}` are refused too (they were read as no `cwd`).
  - A path holding a NUL character or an unpaired surrogate is refused, including the `\udc80`-`\udcff` escapes that Python read
    as raw bytes. A symlink met while resolving a path is refused when its target is not valid UTF-8; Python read such a
    target with surrogate escapes and kept resolving. A `..` still follows the physical directory after a symlink, and
    resolution still stops after 40 links.
  - `apply_patch` text and guard output are still split and trimmed with Python's `splitlines` and `strip` (`\r`, `\v`, `\f`,
    U+001C-U+001E, U+0085, U+2028 and U+2029 break a line; U+00A0, U+1680, U+2000-U+200A, U+202F, U+205F and U+3000 are
    space, U+FEFF is not): `splitlines` and `trimSpace` in `hooks/lib/hookkit/text.ts`.
  - `keel_partial` and `replace_all` in an `Edit` or `Write` of `config.toml` are read as booleans. A `keel_partial` that is
    anything but `false`, `null` or absent refuses the edit as a partial patch (`0`, `""`, `[]` and `{}` used to pass as unset),
    and `replace_all` replaces every match only when it is `true` (`"yes"`, `1`, `[1]` and `{"k": 1}` used to count, so an
    edit that matched more than once went on to be validated; it is now refused as ambiguous).
  - Registry and state files: a key such as `"2"` inside the skill registry is written in ascending order before the other
    keys; a `version` of `true` or `1.0` is still accepted.
  - Command lines: option prefixes and stacked short options are no longer expanded (`--wr`, `--fil x`, `-hh` and `--he` exit
    2); `-h` is honoured wherever it appears (`link --write --check -h` prints help and exits 0, it
    exited 2); a value that starts with `-` after `--home` or `--file` (`--home -5`) exits 2, it was read as a value when it
    looked like a number.
  - The files and tests that checked the Python emulation are replaced by comparisons with golden snapshots of the adapter's
    own output (see the golden entry under Changed below): the hook corpus (587 payloads), the link and config scenarios
    (56 scenarios, 149 invocations, the steps whose arguments changed included) and `codex/tests/boundary.test.ts`, which pins 823 input
    boundaries (line breaks, Unicode spaces, number forms, invalid UTF-8, symlink chains, sort order, command lines). The 65
    boundaries whose outcome differs from the old adapter's (58, and 7 more with the `cwd` values `0`, `false`, `[]` and `{}`) are recorded as the adapter now gives them.
- `keel` (`bin/keel`, `lib/evidence`), what stays the same: the exit codes (0, 2 usage, 3 refused, 4 for a green run
  with no recognized tests, 70 internal error, otherwise the test command's own code), the `keel` subcommands and flags,
  the field names and values of every evidence record under `state/keel/evidence`, of `keel-tests.jsonl`, of the
  `KEEL-TEST` line and of the JSON the subcommands print, the evidence ids, the tree ids and the digests (the Codex
  review digests hash raw rollout bytes), the usage and refusal text, and the `[ID]` rule ids and reason text of the verdict.
- `keel`, what may differ and does: JSON is compact `JSON.stringify` text with non-ASCII written as is. Evidence files,
  `keel-tests.jsonl` and the JSON the subcommands print keep their keys sorted by code point; the `KEEL-TEST` line and the
  `diff_outputs` of `review prepare` keep the order they were built in. Error wording uses Node's: an unreadable
  evidence file in `keel evidence gc` reads `EISDIR: illegal operation on a directory, read` where it read
  `[Errno 21] Is a directory: '<path>'`, a stdin that is not JSON carries V8's message, and a test command that cannot
  start reports `keel: internal error: Error: cannot run ./x.sh: spawn ENOEXEC` (it was `OSError: [Errno 8] Exec format
  error: './x.sh'`; the exit code is still 70).
- `keel`, numbers: the JSON that `keel` re-emits (`review-lenses.json`, the `source` of a review) prints numbers as
  JavaScript does (`1.0` is `1`, `-0.0` is `0`, `1e16` is `10000000000000000`); integers beyond 2^53 stay exact. A runner
  count beyond 2^53 (`Ran 12345678901234567890 tests`) is recorded as the nearest double.
- `keel`, stdin (`evidence write-review`, `review prepare`): standard JSON only. `NaN`, `Infinity` and `-Infinity` exit 2 as
  `stdin is not JSON` (they parsed before); bytes that are not UTF-8 exit 2 as `stdin is not valid UTF-8`; stdin is read as deep as
  `JSON.parse` allows; only nesting beyond about two thousand levels that also holds an integer beyond 2^53 exits 70 with a
  `RangeError` (the old limit was 10,000 levels, then exit 70 with a `RecursionError`). An evidence file on disk keeps a
  10,000 level bound: past it the read raises `EvidenceTooDeepError`, which the ship-gate denies like a too-deep payload.
- `keel evidence write-review`: `keel_evidence.v` must be the JSON number 1 in any spelling (`1.0`, `1e0`, `10e-1`); `true`
  is now refused with exit 2 (it was accepted). `run_id`, `root_run_id`, `review_base`, `head`, `snapshot_tree` and `since` must be JSON
  strings (a number whose digits read like an id was accepted), and an id followed by a newline is refused with exit 2
  (the `$` of the old pattern let it through), as is `keel approve '<id>\n'`. `write-smoke` counts a smoke run as passed only
  when its `ok` is JSON `true` (exit 3 otherwise; `1`, `"yes"`, `[]` and `{}` counted before).
- Numbers read back from a stored evidence file are plain JSON numbers: `keel evidence show` prints a stored `1.5` as `1.5` and
  a stored integer beyond 2^53 exactly, and a `"version": 2.0` still counts as version 2. Codex review evidence: a rollout counts
  as complete only when its turn id is the same non-empty string at start and completion (a number counted before).
  Rollouts and the rule-checks output are split into lines at `\r\n`, `\r` and `\n` only, and the rule-checks summary is
  matched with `\S`.
- Whitespace follows JavaScript only where that cannot accept what the base refused. Where a guard asks whether a text is blank
  (`no_test_reason`, the lens, decision and finding texts of a Codex review, the stored waiver, a repo key's edges)
  the characters either reading strips count as blank: JavaScript's plus U+001C to U+001F and U+0085. A
  `no_test_reason` of only those characters is refused with exit 2 (as before), and a repo key ending in U+0085 or U+FEFF is the
  same key as without it. Where blank means "skip" (a registry line, the text around a comment) only characters both readings
  call whitespace count, so a registry line of only U+001C or only a BOM is a row with too few columns, an error. Runner output
  leaves out a `Test Files` or `Test Suites` line led by U+0085 or U+FEFF as well, and a comment holding U+0085 is not prose,
  so deleting it no longer keeps review evidence.
- Git output is data: only its final newline is removed, nothing is trimmed. A toplevel path and a config value read through the
  plain reader keep a trailing U+0085, U+001C, U+FEFF or no-break space, and a repo key is stripped only when it is normalized. The
  `diff_stat` of `review prepare` is the one value trimmed, as before.
- Git output holding a line break other than `\n` refuses. Every git output that feeds a gate decision (remote names, the gh
  default repo, the push urls and origin url of a remote, branch and commit ids, the submodule roots, the first-parent
  ancestors) is split at `\n` only after its single final newline, and a piece holding `\r`, `\v`, `\f`, U+001C to U+001E, U+0085,
  U+2028 or U+2029, or an empty piece anywhere in the output, raises a `GitError` that the gate reports as a refusal. Nothing is
  dropped and no reading is guessed. A name or url with a trailing U+FEFF or no-break space is read exactly.
- Truthiness is strict where Python's let odd values through: a review link has agent provenance only with a non-empty
  string `agent_id`, a stored `no_test_reason` waives K3 only as a non-blank string, and a smoke run covers a repo only with a
  non-empty string tree.
- Paths from `git diff-tree` must be valid UTF-8: a path that is not now stops the command with
  `a path in the git diff is not valid UTF-8` (exit 70) instead of being kept as lone surrogates, which already made the
  push judgment fail. A tree listing leaves out names that are not UTF-8, since no checked path can match one. `KEEL_DATA_DIR`, `KEEL_OVERLAY_DIR` and a review's transcript path expand `~` and `~/` only, not
  `~user`.
- `risk-rules.tsv` globs are `*`, `?`, `[...]` and `[!...]` with the star crossing slashes, as before. A character range
  written backwards (`[z-a]`) is now an error that blocks the gate; it used to match nothing.
- The ship-gate hook and `lib/evidence` no longer spell anything the Python way. What may differ from 1.0.0:
  - A ship-gate payload holding `NaN` or `Infinity` is malformed JSON: a push or merge fails closed with an internal error
    (exit 2, it used to pass), any other command passes with an internal-error line on stderr. A `gh pr view` answer
    holding them makes a merge fail closed the same way.
  - A stored evidence file holding `NaN`, starting with a byte order mark, or not valid UTF-8 is an `EvidenceError`
    (unreadable evidence, deny). A stored integer longer than 4,300 digits is read exactly; a payload or `gh` answer holding
    one is read too, so the gate decides on the fields it uses instead of denying on Python's digit limit.
  - Wording: `JsonSyntaxError` with the `JSON.parse` message for unreadable JSON, `InvalidUtf8Error: <source> is not
    valid UTF-8`, `RecursionError: JSON nesting is deeper than 10000 levels`, `EvidenceTooDeepError`, and `JSON.stringify`
    quoting (`"bogus"`, `["gh","pr","view"]`) in `RegistryError`, `GateError` and `TimeoutExpired` text. Numbers in messages
    render as JavaScript does (`1.0` is `1`). A system error prints as `Error: <Node message>` (for example `Error: ENOENT: no such file or directory, open '<path>'`
    or `Error: ELOOP: too many symbolic links encountered, open '<path>'`) instead of the Python
    `FileNotFoundError: [Errno 2] No such file or directory: '<path>'` or `OSError: [Errno N] <text>` form.
  - `keel-fires.jsonl` lines are compact sorted-key JSON (`stringifySorted`) with non-ASCII characters written as is.
  - `stringifySorted` and `parseJsonKeepingIntegers` (`measure/lib/measurekit/json.ts`) handle the full 10,000 level nesting
    without running out of stack, except text nested past about two thousand levels that also holds an integer beyond
    2^53: parsing it runs out of stack, so an evidence file like that is an `EvidenceError` and stdin like that exits 70.
  - The ship-gate parity tests replay a sample of the 1,757 recorded hook runs, split over eight shard files
    (`tests/ship-gate/ship-gate-parity-shard-<n>.test.ts`) that `node --test` runs in parallel, and compare each with a golden
    snapshot of the node hook's own output (`cases.jsonl.gz`) instead of the retired Python hook's recorded answers. The golden
    holds exit code, stdout, stderr and every file written or removed outside `.git` and `remotes` (inside `.git` only `HEAD`,
    `config`, `packed-refs`, `FETCH_HEAD` and `refs`), with the sandbox root and checkout paths tokenized and only the
    `keel-fires.jsonl` timestamp, `cc_version`, the checkout's repo key and the JSON syntax error wording masked. An intended behavior change re-records it with
    `node tests/ship-gate/ship-gate-parity-record.ts`, and the diff of `cases.jsonl.gz` is reviewed like any other change.
    The recorder still records all 1,757. The replay drops, from the golden at load time and before sharding, the cases that
    tests of their own already cover: a `python-keel` case unless its masked outcome differs from its `ts-keel` twin (then both
    stay), and a case of the `ts-keel` scenario tests, of its `everySpelling` test, of its bundle test or of the `merge_spellings`
    payloads with a complete `gh` answer unless it is the first of its outcome class within that group (exit code, stderr without
    the retry hint, the hook, outcome, rule and detail of the last two fires lines, and the written and removed files, with hashes
    and timestamps masked); every other case stays. `SHIP_GATE_PARITY_FULL=1` replays all 1,757, and is needed to replay a case
    the sample dropped with `SHIP_GATE_PARITY_CASES`: a filter that matches recorded cases but none the sample kept fails and names the switch. A run reports `golden: N of M cases (sample), K mismatches`, or `golden: N cases, K mismatches` with the switch.
    `ship-gate-parity.test.ts` checks that every case it replays falls in exactly one shard and that the sample keeps every outcome
    class. `EXPECTED_DIVERGENCES` and the deny-to-pass
    count are gone. `codex/tests/hook-parity.ts` compared the fires lines it replays by content (until its corpus became a golden of the adapter).
  - The hook parity tests replay a sample of the 334 recorded runs of the former Python hook tests and
    the 736 adversarial payloads, split over eight shard files (`tests/hooks/hook-parity-shard-<n>.test.ts`) that `node --test`
    runs in parallel, and compare each with a golden snapshot of the node hooks' own output (`cases.jsonl` and
    `adversarial.json` under `tests/hooks/fixtures/hook-parity`) instead of the retired Python hooks' recorded answers. The golden
    holds exit code, stdout, stderr and every file written or removed outside `.git` and `remotes`, with the sandbox root and
    checkout paths tokenized and only the `keel-fires.jsonl` and handoff timestamps and the JSON syntax error wording of a
    fire detail masked. An intended behavior change re-records it with `node tests/hooks/hook-parity-record.ts`, and the diff
    of the two fixtures is reviewed like any other change. The recorder still records all 1,070. The replay drops, at load time,
    the recorded runs and the 467 wrong-type payloads (named `... wrong-type ...`; native tests cover both) unless a case is the
    first of its outcome class for its hook within its group (exit code, stdout, stderr without the retry hint, the hook, outcome,
    rule and detail of the last two fires lines, and the written files' paths and the removed files, with hashes and compact
    timestamps masked); the 269 JSON limit and spelling payloads stay. `HOOK_PARITY_FULL=1` replays all 1,070, and
    `node tests/hooks/hook-parity.ts` replays them as one run. Each shard replays the selected cases whose position is its number
    modulo eight and reports `golden: N of M cases (sample), K mismatches`, or `golden: N cases, K mismatches` with the switch; it
    fails on a mismatch and on a share with no case. The wrong-type test still checks the input digest of all 467 against the golden,
    and `hook-parity.test.ts` checks that the sample keeps every outcome class, that the selected cases cover every hook and reach the
    minimum counts (the per-hook and minimum checks moved here from the replay, which no longer sees the whole selection), that
    every selected case falls in exactly one shard and that there is one shard file for each shard. `keel test --affected` leaves out
    the eight hook shards as it does the ship-gate ones.
    The sample logic shared with the ship-gate replay (the masks, the retry hint, the fires tail) lives in `tests/recorded-sample.ts`.
    `EXPECTED_DIVERGENCES`, the per-payload expected outcomes of the adversarial set
    (`tests/hooks/hook-parity-wrong-type-divergences.ts` and the `divergence` of each JSON limit payload) and the deny-to-pass count are gone.
  - The Codex adapter's parity tests compare it with golden snapshots of its own output instead of the retired Python
    adapter's recorded answers. `codex/tests/hook-parity.test.ts` replays a sample of the 587 payloads of `hook-parity-corpus.ts` through
    `codex/hooks/pre-tool-use.ts` and compares exit code, stdout, stderr and every file of the sandbox with
    `tests/fixtures/python/codex-hook-parity.json.gz`; `codex/tests/cli-parity.test.ts` replays the 56 link and config scenarios
    (every step, including the ones whose arguments changed) against `codex-cli-parity.json`; `codex/tests/boundary.test.ts`
    replays the 823 input boundaries against `tests/fixtures/codex/boundary-recorded.json`. The sandbox root and checkout paths are
    tokenized and only nondeterministic text is masked: timestamps in written files, the runtime path, hook digests and temporary
    file names in link and config output, the wording of a JSON syntax error in a denial reason or a `link` refusal (it differs
    between node versions), and for a hook that crashes the error line of the stack trace (its frames carry paths
    and line numbers). The recorders write the answers sorted by key. An intended behavior change re-records them with `node codex/tests/hook-parity-record.ts`,
    `node codex/tests/cli-parity-record.ts` and `node codex/tests/boundary-record.ts`, and the diff of the fixtures is reviewed like any other change.
    The hook recorder still records all 587. The hook replay drops, at load time, the payloads of three groups that native tests
    cover unless a payload is the first of its outcome class within its group: the 42 `wrong-type ...` payloads
    (`wrong-types.test.ts`), the 19 `stdin ...` payloads (`hook-stdin.test.ts`) and the 93 payloads that carry a NUL or an unpaired
    surrogate escape (`paths.test.ts`). The class is the hook, the exit code, stdout, stderr without the retry hint, the hook,
    outcome, rule and detail of the last two fires lines, and the paths of the files written or removed against the sandbox the
    payload started from, with hashes and compact timestamps masked; the other 433 payloads stay. `CODEX_HOOK_PARITY_FULL=1` replays all
    587. `codex/tests/hook-parity-sample.ts` holds the sample, and `hook-parity.test.ts` checks that it keeps every outcome class of
    each group and every payload of the others, and that each group has a native test that mentions it. The hook replay reports
    `golden: N of 587 cases (sample), K mismatches`, or `golden: N cases, K mismatches` with the switch; the other replays report
    `golden: N cases, 0 mismatches`. The divergence lists (`DenyDivergence`, `JsonDepthDivergence`,
    `WRONG_TYPE_DIVERGENCES`, `PYTHON_WORDING`, `FOREIGN_FLOAT_SPELLINGS`, `changedByNativeParsing`, `EXPECTED_CHANGES`) and the
    deny-to-pass count are gone. The tests of the TOML port, the path helpers and the crash depths of the TOML
    parser (`toml.test.ts`, `paths.test.ts`, `hook-recursion.test.ts` and the crash-depth cases of `cli-parity.test.ts`) still compare with the recorded Python
    answers, which are their specification.
  - `keel review prepare` reads deeply nested stdin: 200,000 nested arrays exit 2 as `stdin must be a JSON object`
    instead of exit 70.
- `git-guard` `repo-rules.tsv` and `env-preflight` `jdk.tsv` globs match through the same `globMatches` as
  `risk-rules.tsv`. A backwards character range there is now an error: `git-guard` refuses the guarded command as an
  internal error (fail closed), and `env-preflight` logs an `error` fire and lets the command run, where both used to
  treat the rule as matching nothing.
- The hooks read handoff notes, agent definitions and report-gate state as UTF-8 text without turning a lone CR or a
  CRLF into a newline. An agent definition's frontmatter still opens and closes with `---` on a CRLF line. `git-guard`
  still turns a lone CR and a CRLF into a newline in commit message files (`git commit -F`, `gh pr --body-file`), so an
  attribution phrase wrapped at one is denied as before.
- The hooks (`git-guard`, `report-gate`, `model-assign`, `env-preflight`) read JSON with `JSON.parse` behind a
  10,000 level nesting bound (`hooks/lib/hookkit/json.ts`). What stays the same: text nested past 10,000 levels raises
  `RecursionError`, now also when it is malformed as well, so the hooks that fail closed on it still do; malformed JSON
  takes the same path in every hook as before; the JSON the hooks send on (the report-gate review request) is written
  by the same `dumpsAscii`.
- What may differ and does, in the hooks:
  - A stdin payload holding `NaN`, `Infinity` or `-Infinity` is malformed JSON (Python accepted it): `git-guard`
    refuses it as an internal error when the text looks like a guarded command and passes it otherwise, `report-gate` logs a K2 `error` fire and passes, `model-assign`
    and `env-preflight` pass without acting. A report-gate state file holding one counts as unreadable, as other
    malformed state does.
  - An integer of more than 4,300 digits is no longer refused; it reads as the nearest double (`Infinity` past the
    double range), in payloads, transcript lines and settings.
  - `git-guard` still reads a `--settings` JSON value holding `NaN` or `Infinity`: those values read as 0 there, so a
    `disableAllHooks: true` in it, with an escaped key or not, is still denied.
  - `report-gate`: an agent transcript line that is valid JSON apart from a `NaN` or `Infinity` value makes the gate
    refuse the report as uncheckable (K2), as nesting past the bound does; such a line used to be read with the number.
    A line that is malformed otherwise is still skipped. A `KEEL-EVIDENCE` line holding one, or a number past the double
    range (`1e400`, an integer of 310 digits or more), is not JSON to the hand-back: it warns K1 (`KEEL-EVIDENCE line is not JSON`)
    and sends no review request, where it used to forward `NaN` or `Infinity`, which `keel evidence write-review` refuses.
  - The detail of a fire for malformed JSON names `JsonSyntaxError` and V8's message (it named `JSONDecodeError` with
    Python's message); a `RecursionError:` detail keeps its prefix.
  - `tests/hooks/hook-parity.test.ts` compared the recorded Python runs with the decode error message masked on both sides
    (`JSONDecodeError` reads as `JsonSyntaxError`) and listed 31 more payloads whose outcome changed, until its corpus became a golden of the node hooks: the non-finite
    numbers above and the integers of more than 4,300 digits, which the hooks now judge like any other payload.
  - Error text in every hook (`describeError`, the `detail` of an `error` fire and the `internal error` line a hook
    prints) is `<name>: <message>` with Node's own message, and the errno-to-Python-class table is gone. What stays the
    same: the exit codes, the `[ID]` tags, which calls are denied, passed or failed closed, and the class names
    `ValueError`, `RecursionError`, `AttributeError`, `JsonSyntaxError` and `GuardError`. What differs:
    `FileExistsError: [Errno 17] File exists: '<path>'` is `Error: EEXIST: file already exists, mkdir '<path>'`,
    `PermissionError: [Errno 13] Permission denied: '<path>'` is `Error: EACCES: permission denied, open '<path>'`,
    `IsADirectoryError: [Errno 21] Is a directory: '<path>'` is `Error: EISDIR: illegal operation on a directory, read`,
    and `FileNotFoundError: [Errno 2] No such file or directory: '<path>'` is `Error: ENOENT: no such file or directory, <call> '<path>'`.
    A scanner or `keel` command that cannot start is named by its class: `boundary scanner did not run: OSError` (it was
    `FileNotFoundError`) in git-guard's `error` fire and `keel evidence write-review did not run: OSError` in report-gate's
    `warn` fire. The deny line of git-guard (`The guard could not check this commit, push, PR text or protected write (<name>)`)
    names a raw system error `Error` where it named `FileNotFoundError` or `PermissionError`. A non-`Error` value that is thrown prints as its own text and is named `Error`, not `Exception` (the hooks throw only
    `Error` subclasses, so this keeps the `<name>: <text>` shape of the line and is not reachable today).
  - `git-guard`: an `edits` field of a `MultiEdit` call, or a `hits` field in the boundary scanner's report, that holds a
    non-empty string or object is an internal error (`TypeError: edits is not a list: 'str'`; a guarded command fails closed).
    For `edits` the path checks still decide first: a call aimed at the live checkout, the overlay or `state/keel` is denied
    with `[C-isolation]` or `[K1]` as before, and so is one whose `content` sets `disableAllHooks` in a Claude settings
    file (`[F-hookskip]`); the error applies only when nothing else denies the call. Python's `list()` read a string as its
    characters and an object as its keys, so a string or object `edits` used to pass unread (a `hits` one already failed
    closed, with an `AttributeError`). A number or `true` `edits` used to raise before the path checks ran, so a call aimed
    at the live checkout or the overlay passed; it is now denied like the string. A missing, `null` or `[]` value is still an
    empty list (`0`, `false`, `""` and `{}` are no longer one, see the wrong-type fields below).
  - `report-gate`: a turn-state file whose `paths` is a string, number or `true` is read as no flagged paths, so an
    outside edit is flagged again (a string was read as its characters and a number as an error, which passed). An object
    still reads as its keys.
  - Fields of the wrong type. The hooks no longer use Python's truthiness (`isTruthy`) or `str()` (`pythonStr`) on payload, state or
    `gh` fields. Each field has one type and is read as that type (`textField`, `textOrEmpty` and `isNonEmptyString` in
    `hooks/lib/hookkit/fields.ts`): a missing or `null` text reads as empty, a value of any other type raises `FieldTypeError`
    (a `TypeError`), and a flag that relaxes a gate counts only when it is exactly `true` (or a non-empty string for an id). A
    wrong-typed value never turns a deny into a pass: where raising would pass (the fail-open hooks), the hook denies, refuses
    or judges the strict reading instead. What changes, hook by hook (the old reading is in brackets):
    - `git-guard`: a `command` that is not text is an internal error: a payload that looks guarded is denied
      (`internal error on a guarded command`), any other passes with an `error` fire [it was rendered with Python's `str()` and
      judged as text; `["git", "commit", "-m", "..."]` passed, and a nested list holding a quote was judged on its repr].
      A `cwd` that is not text is judged as the process directory and raises only when nothing denied [a number, `true`, a list
      or an object became a relative directory named after its repr; `0`, `false`, `[]` and `{}` were the process directory].
      The edit target is chosen by one rule shared with `report-gate` (`editTarget` in `fields.ts`): a text `file_path` wins; when
      it is missing, `null`, `""` or not text, a text `notebook_path` is the target. Every rule (protected store, live checkout,
      overlay, Claude settings, known values) judges that target, and a `file_path` or `notebook_path` that is not text is also
      judged as the call's `cwd` (shown as `(a path that is not text)`), so a call from or into the live checkout, the overlay or
      `state/keel` is still denied. A non-text path raises only when nothing denied [`0`, `false`, `[]` and `{}` read as no path, so
      the `notebook_path` beside them decided; a truthy one was judged as a relative path named after its repr, and the
      `notebook_path` beside it was never read, so it passed]. An `edits` of `0`, `false`, `""` or `{}` is malformed like a string [an empty list]. A boundary
      report whose `hits` is `false`, `0`, `""` or `{}` fails closed like any other non-list [it was an empty list], and a hit
      whose `file`, `line` or `rule` is neither a string nor a number fails closed [it was printed with `str()`]. A `tool_name`
      that is not text names no tool, as before.
    - `ship-gate`: a `command` that is not text fails closed: a push or merge, judged on the payload text, is denied (a
      list `["git", "push", "origin", "main"]` used to pass, and a list nested 3,000 deep was judged on its `str()` text), any other command passes with a line on stderr. A `cwd` that
      is not text fails closed [only a truthy one did; `0`, `false`, `[]` and `{}` were the process directory]. A `session_id` that is
      not text reads as `-` [the value itself was logged and named a state file]. In a `gh pr view` answer
      `baseRefName` must be non-empty text, `statusCheckRollup` a list or `null` [`0`, `false`, `""` and `{}` were no checks, and
      a string or object was read per character or key], and a check's `conclusion`, `status` and `state` text or `null`
      [`1` and `true` read as not blocking and `0` and `false` as absent, so a merge could go through]. A check whose `name` is not
      text is shown as `?` (or by its `context`).
    - `report-gate`: a `session_id`, `agent_id`, `transcript_path` or `agent_transcript_path` that is not text, a
      `tool_input.message` that is not text, and a transcript entry whose `message.role`, tool name, Bash `command` or edited
      path (the same `editTarget` rule: a non-text `file_path` or `notebook_path` of an edit tool) is not text, are refused as unreadable (a handback is denied, a stop is blocked, `could not read this report`, K2) [they
      were read through `str()`; `0`, `false`, `[]` and `{}` as absent, so an agent whose id was `0` was not checked at all].
      A `stop_hook_active`, or a stored `ev` or `hb`, excuses the report only as exactly `true` [`"yes"`, `1`, `[1]` and `{"k": 1}`
      counted]. A fire's `session` is `-` unless it is non-empty text. The fire for a written review records `review evidence (unparsed stdout)`
      when the `keel evidence write-review` answer has no text `evidence_id` [it recorded `None` or the number].
    - `model-assign`: `resumeFromRunId` skips the workflow check only as a non-empty string [`true`, a number, a list or an
      object did, so a script without a model passed]; a `scriptPath` that is not text is left out of the deny message. A
      `subagent_type`, `prompt`, `description`, `model` or `effort` of an `Agent` or `Task` call that is not text logs an `error`
      fire and rewrites nothing [it was read through `str()`].
    - `env-preflight`: a `command` that is not text logs an `error` fire and passes; a `cwd` that is not text is the process
      directory, so a `mvn` without the JDK pin is denied there [a number, `true`, a list or an object named a directory that
      does not exist, and the build passed].
    - Codex adapter (`keel_partial`, `replace_all`, `cwd`): see the Codex section above.
    - `expandUser` expands `~`, `~/...` and `~<name>` only for the current account (`~root/x` stays `~root/x` and is joined to
      the working directory); it no longer asks directory services or `/etc/passwd` for other accounts. `shell-parity` lists the
      six `resolve_directory` calls this changes.
  - `tests/hooks/hook-parity.test.ts` listed the four recorded runs whose fire text changed with this wording
    (`EXPECTED_DIVERGENCES`, each with the exit code the hook must give and the start of the new detail). Everything else
    of those runs, stderr, stdout and every written file, was still compared, and the test failed on a recorded Python
    deny that passes in node (until its corpus became a golden of the node hooks). Its adversarial set adds four `MultiEdit` payloads with a string or object `edits` aimed at the
    overlay and at `state/keel`, with the outcome of the previous release's hook recorded for them (until its corpus became a golden of the node hooks). `tests/ship-gate/ship-gate-parity.test.ts` listed 25 more rows the same way, until its corpus became a golden of the node hook.
    The wrong-type payloads (494 in `tests/hooks/hook-parity-wrong-types.ts` for `git-guard`, `ship-gate`, `env-preflight`,
    `model-assign`, `handoff` and `report-gate`: each field that holds text or a flag, set to an object, a list, a number,
    `true`, `false`, `0`, `[]`, `{}` or `null`) were recorded from the hooks as they were before the typed readers. 325 end
    differently and were listed in `tests/hooks/hook-parity-wrong-type-divergences.ts` with the exit and a text the hook must give (until its corpus became a golden of the node hooks)
    (every unchanged one was compared in full, and none of the 494 let a recorded deny pass; the corpus includes an `Edit` whose `file_path` is of the wrong type beside an absolute `notebook_path` in the overlay or in `state/keel`, from a `cwd` that protects nothing). The three `git-guard command nested
    in N lists` payloads below the depth bound were listed too: a command that is a list used to be judged on its Python `str()`
    text, in which a quote inside an element let the rest of the element run as shell words (`F-hookskip` denied it), and it is
    now refused as an internal error. The run reported 344 recorded + 784 adversarial cases, 465 listed divergences (137 before),
    0 mismatches, deny-to-pass 0 (the golden run now reports `golden: 1070 cases, 0 mismatches`); fire logs written with compact JSON (`ship-gate`) now have their `ts` masked as well.
    `tests/ship-gate/ship-gate-parity.test.ts` listed 61 more rows (146 in all): a `command`, `cwd` or `session_id` that is not
    text, and `gh` answers whose `statusCheckRollup`, a check or `baseRefName` has the wrong type; 1,757 cases, 0 mismatches,
    deny-to-pass 0 (those listings are replaced by the golden snapshot). `codex/tests/hook-parity-corpus.ts` adds 42 wrong-type payloads (recorded from the adapter as it was) and listed
    28 changed ones (587 cases, 99 listed, until its corpus became a golden of the adapter). `tests/hooks/shell-parity.test.ts` gains a listed-divergence set of its own for the
    six `resolve_directory` calls on `~root`.

- keel is licensed under the Apache License 2.0 (`LICENSE`). `NOTICE` carries the copyright and license notices of the adapted third-party material: Harness² (Apache-2.0) and the MIT-licensed pstack in cursor/plugins, Matt Pocock's skills and Addy Osmani's agent-skills. README "Acknowledgements" now lists Harness² too.

- The boundary scanner skips the text of a file named `LICENSE` only when its blob is byte-identical to the Apache-2.0 text; its path is still scanned, and any other content or file name is scanned as before.

- Changelog entries now go in `changelog.d/<change-name>.md`, one file per branch, instead of the `[Unreleased]` section of `CHANGELOG.md`. Since October that section was the most frequent merge conflict (16 merges, against 4 for the next file), and each resolution needed its own delta review before the approval. The Unreleased entries written before this change moved unchanged into `changelog.d/00-unreleased-before-fragments.md`. A test fails when the Unreleased section holds more than its pointer.

- The `description:` of `improving-agents`, `descending-findings`, `improving-structure`, `deepening-prompts` and `authoring-agents` now names a moment an agent can observe in ordinary work (a rerun of a subagent whose earlier run failed the same way, a NEEDS_FIXES finding of a kind already fixed in the chain, a `recurring_findings` key in `keel measure weekly`, a request to clean up, simplify or lighten code, a dispatch whose prompt is the owner's one-line words) in place of a judgment about the owner's corrections, so these skills load in normal sessions.

- `keel evidence write-review` checks the fix-delta bar against the chain. lens-review adds `fix_delta: true` to `KEEL-EVIDENCE` when the run carried `priorFindings` (only impact high blocks). The writer refuses (3) that flag on a root review or when the review at `since` is not NEEDS_FIXES, and refuses a lens-review delta without the flag whose `since` review is NEEDS_FIXES, so a fix is judged with its prior findings and never as a delta after a PASS. A non-`true` `fix_delta` is a usage error (2). Stored review evidence is unchanged.

- The hook protocol module and the ship gate now call the shared `printLine`/`writeStderr` and `nextWord` helpers instead of carrying private copies of them; hook output and gate decisions are unchanged.

- `docs/DESIGN.md` lists the seed ledger as a table, one row per `ledger.tsv` row, and `tests/measure/ledger_seed.test.ts` holds that table equal to `ledger.tsv`. The prose it replaces had drifted: it named 16 of the 25 rows and stated a metric and a review_by rule that `risk` (`run:risk`) and C-precheck (2027-01-08) do not follow.

- `measure/run` and the `run:` metric path carry a runner's extra top-level output keys into the result, so `run:risk` shows `defect_sources` and `untraced_defects`; a runner that prints only `count` and `items` yields the same result as before.

- `keel evidence write-review`, the report gate and the C-precheck metric now read Merge-blocking items and `KEEL-EVIDENCE:` lines with one shared parser, so write-review counts a report's repositories from exactly the evidence lines the report gate accepts.

- Ledger row C-descending-findings cites two incidents: two changes whose review rounds kept finding new spellings of one hole until a structural check replaced them. `docs/incidents/` also records a first incident for C-improving-structure, a shared-helper swap that kept the suite green but changed two error modes; the row cites it once a second one exists. Both rows stay in grace until 2026-12-10.

- The default replay of the ship-gate and hook golden snapshots is smaller: every `extra` ship-gate case and every adversarial hook payload that is not a wrong-type payload used to be kept whole, and each is now sampled like the other groups, keeping the first case of each outcome class in its group (the ship-gate `extra` cases per test, the hook payloads as one group). The ship-gate sample drops from 995 to 544 of 1757 recorded cases and the hook sample from 549 to 325 of 1069, which cuts the CPU time of the sixteen replay shard files by about 43% (769 s to 440 s of user plus system time), and every outcome class of the full corpus is still replayed. `SHIP_GATE_PARITY_FULL=1` and `HOOK_PARITY_FULL=1` still replay every case.

- `keel evidence check` takes its judgment from `lib/evidence/readiness.ts`, which the Stop reminder shares; its output and exit codes are unchanged.

- `keel test` now also reads the failure counts of the runner summaries it already counts (surefire `Failures`/`Errors`, unittest `FAILED (…)`, TAP `# fail N`, node spec `ℹ fail N`, `N failed`). When the command exits 0 but its output reports failing tests, as a `bash -c '… | …'` pipe that hides the runner's exit does, it writes no evidence, names the count on stderr and exits 6.

### Fixed

- `git-guard` (`[C-isolation]`) no longer treats a linked worktree of a live checkout as the live checkout when the
  worktree sits inside it, such as `~/git/keel/.claude/worktrees/<name>` made by the desktop app. Edit, Write, Bash
  writes and state-moving git commands in it pass. A directory counts as such a worktree only when its `.git` file names
  an entry under that checkout's `.git/worktrees/` whose own `gitdir` file names this `.git` file back; any other, a
  `.git` that is a symlink, an unreadable `.git` file and a plain repository below it are still denied.
- `env-preflight` (`[S-jdk]`) accepts a `java_home` lookup that names a patch release of the required major, such as
  `-v 17.0.20` or `--version=17.0.2`; it already accepted `-v 17` and `-v 17.0`. An open range (`17.0.20+`), a wildcard
  (`17.0.*`), a trailing dot or another major is still denied.
- `report-gate` on `SubagentStop` judges the subagent's final text again. Claude Code no longer sends
  `last_assistant_message`, so the hook reads the text the agent wrote after its last tool use from
  `agent_transcript_path` when the field is absent, `null` or empty; a non-empty field still wins. An assistant entry
  after that text with nothing readable in it does not discard it. It no longer logs a K2
  `contract-miss` for the missing field when that text is found, when the report was handed back this turn, or when
  the agent answered with `StructuredOutput`, and a `StructuredOutput` agent no longer logs `no final text to judge`.
- A `fires:<rule_id>` metric no longer counts `warn` lines, alongside `error` and `contract-miss`: a warn records a
  hook that let the action through without judging it (for K2, `no final text to judge`), so 2,552 such lines had
  made K2 look exercised. Every keel and overlay `fires:` row that logged warn lines on the owner's machine also
  logs deny, pass or record lines, so none drops to zero.
- `run:risk` counts a quiet repo's default branch as seen past the rework horizon only from a `FETCH_HEAD` line
  that names the branch fetched from origin's URL (with the `user@` part of a `scheme://` or scp-like URL dropped, and a
  trailing `/` or `.git` too), in the checkout or any of its worktrees. A `FETCH_HEAD` from another remote, or a
  checkout with no `origin` remote, leaves the ship not computable (`default branch not fetched past the horizon`)
  instead of decided.

- In auto mode the model-assign hook no longer rewrites an Agent call's input. Claude Code refuses hook-rewritten input in auto mode and shows the denial as "Classifier unavailable". The hook now denies the call and names the model and effort to set; a value the agent file pins and the call does not name is left to the file.

- `bin/changelog --write` rerun for a version it already wrote now names the fragments still in `changelog.d/`, so a run that stopped before deleting them can be finished by hand instead of folding them into the next release.

- The node compile cache under `$KEEL_DATA_DIR/state/keel/node-compile-cache` no longer grows without bound. The daily gc that ship-gate runs on a push or merge now removes the version folders of other node versions, and removes the current one too when its files total more than 64 MiB (the owner's cache had reached 837 MB in 131,153 files); node recreates the cache on its next start. The deletion runs in a detached process, so the push is not held for it. When it removes anything, ship-gate records `compile cache removed <files> files <bytes> bytes`.

- Two ship-gate gc runs at once no longer record a spurious `error` fire. When both tried to trim the node compile cache, the second run's rename of an already-retired version folder failed with ENOENT; it now skips that folder, since the other run handles it, and counts only the folders it retired itself in `compile cache removed <files> files <bytes> bytes`.

- `measure/metrics/C-precheck`: `mutation_tests_findings` now reads a review report handed back through `SubagentHandback`, and counts blocking findings labelled `ADJUSTED` or `no repro`. Before, it read only assistant text and was null for every review from 2026-11-10 on (39 of 39 NEEDS_FIXES first reviews), and it skipped labelled findings in older ones. `hooks/lib/hookkit/transcript.ts` gains `finalReport`, tested on the harness-contract fixtures.

- `keel test` writes no evidence and exits 6 when a run that exited 0 reports a failed test file (`Test Files  1 failed` from vitest, `Test Suites: 1 failed` from jest), even when every counted test passed, as when a file fails to load.

- `keel evidence write-review` logs a Merge-blocking finding at `At: N/A` with `path: null` instead of the literal `N/A`, keeps a single-repo finding whose absolute `At:` file lies outside the repository instead of dropping it, and appends a review's finding lines in one write.

- `keel precheck run` puts the diff's own changed test files at the front of the baseline, so a baseline cut by its time budget no longer skips them and judges the diff's mutants only against unrelated tests.

- report-gate no longer logs a `contract-miss` when a subagent's transcript ends with its `SubagentHandback` call but the turn state holds no handback for it: the handback hook already judged that report. The remaining `contract-miss` lines from SubagentStop name the `agent_id` and the transcript's last tool, ahead of the payload keys, so the next miss shows which agent and ending it was.

- smoke `wired-fires` no longer fails when another live session writes the real `keel-fires.jsonl` while the fixtures run. It now reads the lines appended during the run and fails only on a line with no session or with a fixture payload's session, or when the log shrank or vanished, which is what a hook that ignores `KEEL_DATA_DIR` leaves.

### Removed

- The hook module `hooks/lib/hookkit/pyruntime.ts`, its Python error-class table and the `pythonList` and `stripChars`
  helpers. The error classes and `describeError` moved to `hooks/lib/hookkit/errors.ts`, `readStdin`, `printLine` and
  `writeStderr` to `hooks/lib/hookkit/stdio.ts` unchanged, and `trimCharacters` (the old `stripChars`) to
  `hooks/lib/hookkit/text.ts`. The unread recording `tests/fixtures/python/ship-gate-strerror.json` is deleted with it.
  `tests/hooks/pyhook-compat.test.ts` (now `tests/hooks/jsonout.test.ts`) loses its `pyruntime` tests, which
  `tests/hooks/errors.test.ts` replaces; the import-order test for `pyruntime` in `tests/hooks/json.test.ts` went
  with it, as `errors.ts` imports nothing.
- The hook module `hooks/lib/hookkit/pyjson.ts` and its tests in `tests/hooks/pyhook-compat.test.ts` (now `tests/hooks/jsonout.test.ts`). Its place is taken by
  `parseJson`, `parsePayload`, `parseTranscriptLine` and `parseJsonReadingNonFiniteNumbersAsZero` in `hooks/lib/hookkit/json.ts`;
  `dumpsAscii` moved to `hooks/lib/hookkit/jsonout.ts` unchanged.
- The hook module `hooks/lib/hookkit/pycompat.ts`. `isTruthy` and `pythonStr` are gone (see the wrong-type fields above); `strip` is
  `trimSpace`. What stays moved to modules without a Python name, unchanged: `splitlines`, `trimSpace`, `truncate`,
  `codePointLength`, `rstripChar`, `lstripChar`, `partition`, `isDigits` and `arraysEqual` to `hooks/lib/hookkit/text.ts`;
  `basename`, `joinPath`, `normalizePath`, `splitPath`, `glob`, `expandVars`, `environmentValue` and `expandUser` (now the
  current account only) to `hooks/lib/hookkit/paths.ts`; `isSystemError` and `tryReadText` to `hooks/lib/hookkit/files.ts`;
  `isRecord` and `getField` to `hooks/lib/hookkit/fields.ts`; `pythonJsonDumps` and `dumpsAscii` to `hooks/lib/hookkit/jsonout.ts`
  (without the `str()` rendering that `pythonStr` shared with them). The directory-services and `/etc/passwd` lookups of
  `expandUser` and their `dscl` tests are removed.
- The hook modules `hooks/lib/hookkit/{pyfnmatch,pypath}.ts`. Their place is taken by `globMatches` from
  `lib/evidence/glob.ts`, `shlexQuote` from `measure/lib/measurekit/shlex.ts`, `node:path` `dirname`, `readFileSync` and
  `realpathSync`, and `isFile`, `isDirectory` and `resolveSymlinksKeepingMissingTail` in the new
  `hooks/lib/hookkit/files.ts`.
- The Python-emulation modules `codex/lib/{argparse,pycodec_names,pycodecs,pyerrors,pyfs,pyjson,pyrepr,pystdin,pystr}.ts`
  and the tests that compared them with Python (`codex/tests/{pycompat,stdin-decoding}.test.ts`, `pyref.ts`,
  `stdin-policy.ts`, `locale-env.ts`). Their place is taken by `codex/lib/{json,paths,refusal}.ts`, `readText` and
  `writeAtomic` in `codex/lib/files.ts`, the `node:path` calls and `parseCommandLine` from `measurekit/cli.ts`, and
  `decodeStrict` from `measurekit/files.ts` (the strict decoder `readUtf8` and `lib/evidence` use). `tests/fuzz.ts` holds the seeded mutation helpers that
  `pyref.ts` held.
- The Python-emulation modules `measure/lib/measurekit/{pydate,pydict,pyerrno,pyerrors,pyio,pyjson,pypath,pyregex,
  pystr,pytextwrap,pyvalue}.ts` and the argparse clone `measure/lib/measurekit/{argparse,arghelp,argcolor}.ts`. Their
  place is taken by `measure/lib/measurekit/{json,files,dates}.ts`, `parseCommandLine` in `measurekit/cli.ts` and
  `lib/link/json_spans.ts`.
- The byte-for-byte Python recordings of measure and link (`tests/fixtures/python/measure-{parity,pty,pycompat,pyerrno}`
  and `link-{compat,cross-impl,failure-paths,settings-parity}`) and the tests that compared against them
  (`tests/measure/{pycompat,pyerrno,pyio_encode,pty}.test.ts`, `tests/link/compat.test.ts`). The outcomes they
  recorded live on in `tests/fixtures/measure` and `tests/fixtures/link` and in `tests/measure/cli_outcomes.test.ts`,
  `tests/link/{failure_paths,cross_impl,settings_functions}.test.ts` and new tests for each kept helper; the cases whose
  outcome changed are tested with explicit expectations.
- The `lib/evidence/pycompat.ts` exports that no hook, Codex or evidence module imports any more: `compareCodePoints`,
  `pySplitWhitespace`, `pySplitLines`, `decodeReplacing`, `decodeSurrogateEscape`, `expandUser`, `pyEquals`, `fnmatchCase`,
  `isSystemError`, `isDirectory`, `isFile`, `pyRealpath`, `PYTHON_SPACE_PATTERN` and `pyOsErrorMessage`, `pythonErrnoName`,
  `jsonNumber` and `pyFloatRepr` as exports, and the `OSError` class of `subprocess.ts`. `lib/evidence` now uses `measure/lib/measurekit/{json,files}.ts` and the
  new `lib/evidence/{glob,text}.ts`.
- `lib/evidence/pycompat.ts`, `lib/evidence/hook_pinned.ts` and `tests/ship-gate/pycompat.test.ts`. The ship-gate hook
  now uses `parseJson` from `hooks/lib/hookkit/json.ts`, `appendRecord` from `lib/evidence/env.ts` and
  `measure/lib/measurekit/{json,files}.ts`.
- The byte-for-byte Python recordings of the evidence code (`tests/fixtures/python/ship-gate-{cross-impl,cross-impl-codex,parity}.json`)
  and `tests/ship-gate/parity.test.ts`. The outcomes they recorded live on in `tests/fixtures/evidence/{cross-impl,helper-outcomes}.json`
  and in `tests/ship-gate/{cross_impl,cross_impl_codex,helper_outcomes,native_input}.test.ts`; the cases whose outcome changed are
  tested with explicit expectations.
- The `--auto` mode of the `handoff` hook (the PreCompact snapshot, `hooks/handoff/handoff.ts`), dead since its registration went
  with the retired ledger row C-handoff. `handoff --auto` is now an unknown mode like any other: the CLI records its words as the
  note, so a stale PreCompact entry for it in a settings file would overwrite the handoff note with `--auto` (the CLI modes
  `--path`, `--status`, `--read` and `--clear` and the note mode are unchanged). `--status` no longer special-cases an
  `(auto-snapshot` line: a resume point is any first line that does not start with `(not given`. Removed with it: the
  `AutoSnapshotTest` tests in `tests/hooks/handoff.test.ts`, its legacy-note tests, the golden run 0218, the `handoff` payload families of
  `tests/hooks/hook-parity-{adversarial,json-limits,wrong-types}.ts` and `tests/hooks/wrong-types.test.ts`, the golden runs 0202 to
  0210 and 0217 with their unreferenced snapshots, the 48 `handoff` entries of the golden adversarial outcomes, and the fixtures
  `tests/hooks/fixtures/{C-handoff.bad,handoff.good}.json` (the smoke check reads a bad fixture per row in force and a good one per
  hook with such a row, and C-handoff is retired).
- The Codex adapter's migration of a profile the Python installer wrote (`codex/lib/install.ts`): a state file without
  `skills_home` is no longer reported as a migration, and one that owns a link under `~/.agents/skills` is now refused as an
  unexpected path instead of being dropped from ownership. Removed with it: the adapter tests that restored a recorded Python
  install to refresh and unlink it, and the legacy-ownership unlink test.

- The Codex review version 1 decoder and `keel evidence compatibility`. Codex review evidence whose `source.version` is not 2 is now refused on validation, so a version 1 record can no longer be approved or pass the ship gate. The retirement inventory reported no version 1 records before removal.

- The Python recordings under `tests/fixtures/python` and the tests that compared the TypeScript with them: the shell parser parity (`tests/hooks/shell-parity*.ts`), the Codex hook and link scenario parity (`codex/tests/hook-parity*.ts`, `codex/tests/cli-parity*.ts`, with their recorders), the TOML and path comparisons with the recorded Python answers, the comparison with the Python installer's `AGENTS.md` and registry, and the comparison of the over-deep guard payload with the Python adapter, along with `tests/recorded.ts`. The tools that made the recordings needed the Python, which is gone, and survive in git history. `keel test --affected --with-replays` no longer lists the removed replay tests.
- The Codex hook crash test now pins a fixed shallow and a fixed deep nesting instead of the depth the Python hook crashed at.

- The emulation of Python's `UnicodeEncodeError` in `lib/evidence/subprocess.ts`. A command word holding an unpaired high surrogate or a low surrogate outside the escaped-byte range was refused before the spawn with `UnicodeEncodeError: 'utf-8' codec can't encode character ...`; it now reaches the program with the lone surrogate encoded as U+FFFD, as Node does. In the ship-gate golden, `git push '\ud800' feature` is still denied (exit 2), now as an unattributable push instead of an internal error, and a `gh pr merge` on a branch named with a lone surrogate is still denied as a branch missing from the clone.

- `bin/link --unlink` no longer prints the keel v1 restore command (`git -C <data dir> checkout v1-final -- <paths>`) or the warning that the `v1-final` tag is missing; it prints nothing on stderr when it finishes cleanly. `--accept-drops` stays, since `--adopt` needs it.

### Upgrading

- Codex: run `codex/bin/link --check`. When it lists `hooks.json` or the state file, the old files hold a non-ASCII
  character that Python wrote as a `\uXXXX` escape (a home or checkout path with an accented name); run
  `codex/bin/link --write` once. An ASCII-only install is already identical. Open `/hooks` in a new Codex session if the
  command line it shows changed.
- No step is needed for a live `~/.claude` whose owned settings hold no floats. If one does, the first
  `bin/link --check` after the upgrade may report `<key> changed since the last --write`; when you have not edited
  it and the dry run (`bin/link`) lists no other problem that `--force` would act on, run `bin/link --write --force` once.
- No step is needed for the evidence store: files written by earlier versions, including the ones the Python wrote, are read as
  before. `keel-tests.jsonl` lines are now compact JSON; readers that parse each line are unaffected.
- Check an overlay `boundary/regex.txt` written for Python `re` with `measure/boundary --paths <any file>`: exit 2 names
  the line that no longer compiles.

## [1.0.0] - 2026-10-23

The first released version, and the Node-only release. TypeScript replaces the Python in every hook, command, workflow
call and test, and Python is no longer needed. Node runs the `.ts` files directly through type stripping, with no build
step. The tests compare the TypeScript with outputs recorded from the Python before it was removed.

### Changed
- `settings/core.json` and `stacks/spring-maven/settings.json` register every hook as
  `node {{KEEL}}/hooks/<name>/<name>.ts` (env-preflight under `stacks/spring-maven/hooks/`), with the timeouts and flags
  the Python registrations had.
- Every extensionless executable is a short bash shim that follows its own symlinks and execs node on the `.ts` entry
  beside it: `bin/keel`, `bin/link`, `codex/bin/config`, `codex/bin/link`, `measure/{boundary,propose,run,smoke,weekly}`
  and `measure/evals/{eval,review-eval}`. `githooks/pre-commit` and `githooks/pre-push` call the `measure/boundary` shim.
- The Codex adapter registers and spawns the TypeScript hooks with node only, with no `python3` fallback.
- The `lens-review` workflow and the Codex review path run `skills/readable-code/scripts/rule-checks.ts` with node.
- `tests/run-all.sh` runs the node suites and the workflow tests; the Python suites are gone.
- `README.md`: the repository is public, the requirements are Node, bash, git and jq, and there is a Contributing
  section. Contributions come only as pull requests against `main`; only the owner (flareshin) reviews and merges them,
  and direct pushes to `main` are blocked for everyone else. No license has been chosen, so all rights remain reserved.
- A registered hook script that does not exist now makes `node` exit 1, where `python3` exited 2. Exit 1 does not block,
  so a missing script of a fail-open hook (report-gate, model-assign, handoff, env-preflight) no longer blocks every
  event. ship-gate and git-guard stay blocking through `"onFailure": "block"`. `link --check` and the smoke `dangling`
  check still report a missing script.

### Added
- TypeScript implementations of every keel component, with node:test suites:
  - `hooks/lib/hookkit` (shell parser, payload protocol, fires log, transcript, overlay and repo helpers) and the hooks
    `git-guard`, `ship-gate`, `report-gate`, `handoff`, `model-assign` and `stacks/spring-maven/hooks/env-preflight`.
  - `lib/evidence` and `bin/keel.ts` (`keel test`, `approve`, `snapshot`, `review prepare`, `evidence`).
  - `lib/link` and `bin/link.ts`.
  - `measure/lib/measurekit`, `measure/evals/lib/evalkit` and the entries `measure/{boundary,propose,run,smoke,weekly}.ts`
    and `measure/evals/{eval,review-eval}.ts`. The review-eval sample cases are TypeScript.
  - The Codex adapter (`codex/hooks/pre-tool-use.ts`, `codex/lib/*.ts`, `codex/bin/*.ts`) and
    `skills/readable-code/scripts/rule-checks.ts`.
- Python-compatibility helpers for the behaviors the port reproduces exactly: `json.dumps` spelling, number fidelity,
  `splitlines`, code-point slicing, `re.I` folding of U+0130 and U+0131, argparse wrapping and Python 3.15 colour,
  TextIOWrapper chunked decoding, errno wording, and locale and UTF-8 mode rules.
- Parity harnesses that run the TypeScript on the inputs the Python once saw and require 0 mismatches against the
  Python's recorded output (Python 3.15.0 on macOS). They cover the shell parser, every hook, ship-gate including a
  deny-to-pass count, keel evidence, link, measure, rule-checks and the Codex adapter. The recordings are fixtures in
  `tests/fixtures/python`, `tests/hooks/fixtures`, `tests/ship-gate/fixtures` and `tests/skills/fixtures`; a listed
  divergence is checked against the required outcome only. The errno-wording checks were recorded on macOS and skip on
  other platforms.
- `package.json`, `tsconfig.json` (strict, `erasableSyntaxOnly`, `noUncheckedIndexedAccess`) and the package version.
- This changelog.
- An Acknowledgements section in the README. It names the published skills that keel's `improve` and `readable-code`
  skills draw on (Matt Pocock's skills, Addy Osmani's agent-skills and pstack in cursor/plugins).

### Removed
- Every Python file: the hooks, `lib/evidence`, `lib/link`, `measure/lib/measurekit`, `measure/evals/lib/evalkit`, the
  Codex adapter, `rule-checks.py`, the `unittest` suites and their helpers.

### Upgrading
1. Fast-forward the dedicated keel checkout (`~/git/keel`) to the 1.0.0 commit.
2. At once, from a terminal outside Claude Code and Codex, run `bin/link --write` and then `codex/bin/link --write` in
   that checkout. Both rewrite the hook registrations in the settings from `python3 .../<name>.py` to
   `node .../<name>.ts`.
3. Start a new Codex session, open `/hooks` and trust the regenerated `pre-tool-use.ts` command (see
   `codex/README.md`).
4. Run `bin/link --check` and `codex/bin/link --check`. Both must report no drift.

Until step 2 is done, every keel hook blocks: the old settings still point at the `.py` files this release deletes, so
`python3` fails on each hook call. Run the two `link --write` commands from a terminal outside Claude Code and Codex,
whose blocked hooks would stop them.

### Intended differences from the Python
Where the Python's result depended on its interpreter or machine, the TypeScript follows a fixed rule instead. Each
case is listed in a parity test, which fails if the TypeScript does not give the required outcome.
- Codex hook stdin: only UTF-8, ASCII, latin-1 and verified single-byte codecs are decoded. Any other codec Python
  knew is denied with `stdin encoding <codec> is not supported; set PYTHONUTF8=1`. An unknown codec name fails at
  startup like Python.
- JSON and `str` nesting is bounded at 10000 levels (`MAX_JSON_DEPTH`). Past it:
  - git-guard and ship-gate deny.
  - report-gate refuses a handback and blocks a stop when the payload, turn state or transcript nests too deep. It
    logs the error and lets the call through for a too-deep evidence line, for a payload that is neither a handback
    nor a stop, and for a stop that is already being retried.
  - model-assign and handoff log the error and let the call through.
- `link --unlink` refuses a non-string `pre_keel_settings_backup` in `link-state.json` with exit 70 and writes
  nothing. Python treated a number or a boolean there as a file descriptor.
- A comment-only deletion in a `.py` file no longer keeps review and test evidence, because Python is no longer run to
  prove it; any `.py` change needs fresh evidence. `.js`, `.ts` and `.java` files keep the exemption.

### Known follow-ups
- The hook commands call `node` from `PATH`. With no `node` on the hook `PATH`, report-gate fails open (exit 127), while
  git-guard and ship-gate block through `"onFailure": "block"`. `link` renders the same commands as before, and the
  fixtures pin them.
- The Python-compatibility helpers still exist as separate copies, which this release does not merge:
  `hooks/lib/hookkit/{pycompat,pyfnmatch,pyjson,pypath,pyruntime}.ts`, `lib/evidence/pycompat.ts`,
  `measure/lib/measurekit/{pydate,pydict,pyerrno,pyerrors,pyio,pyjson,pypath,pyregex,pystr,pytextwrap,pyvalue}.ts`
  and `codex/lib/{pycodec_names,pycodecs,pyerrors,pyfs,pyjson,pyrepr,pystdin,pystr}.ts`.
- The fixtures cannot be re-recorded without a Python 3.15; the recording tools are in git history.
- Four judge scenarios in `tests/ship-gate/cross_impl.test.ts` (an unapproved first review, a gap between reviews and
  two stacked chains) compare only the verdict, counts, risk class and whether a reason exists. Which chain the judge
  names depends on the order of evidence ids written within the same second.
- `codex/tests/guard-depth.test.ts` now lists its deep-array `cwd` payload as denied by the TypeScript ship-gate, in line
  with the depth bound above; the test failed on that payload before this release.
- The Python-written profile, link and evidence state that the old tests read back is restored from the fixtures. The
  interleaved Python and TypeScript runs of the old cross-implementation tests are replaced by TypeScript runs resumed
  from the recorded Python state.

### Requirements
- Node 24 or later (`engines` in `package.json`); this release was tested on Node 26.12.
- bash, git and jq.
- No Python.
