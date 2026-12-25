# Shared review policy

Claude and Codex use the same review flow. The author never reviews its own
output. Auditors are separate contexts from the author; finding verifiers are
separate contexts from both the author and the auditor whose findings they judge.

## Candidate and scope

Finish the requested implementation and relevant tests before requesting formal
review. Pin the requirement, repository, Git base and candidate snapshot. Do not
run an ordinary review and then a second formal review of the unchanged candidate:
use the formal review as the independent review. Reuse recorded evidence while
its target and the gate's coverage and freshness requirements still hold.

Use one independent auditor for the complete lens set by default. Split auditors
by lens when risk or scope warrants separate contexts; coverage stays complete.
Each auditor reads the context needed for its lens and reports only actionable
failures within the requirement. A clean lens needs no verifier. In the Claude
workflow neither does a low finding: low never blocks, so the report lists it as
`not verified`; the Codex importer still needs a decision for every finding. A
source audit with medium or high findings gets separate verification of those
findings together. That verifier checks the cited evidence, reproduction and
relevant callers; it does not repeat the full audit. Every medium or high finding
needs an individual evidenced decision. Missing, duplicate or unavailable
decisions cannot establish a clean result for a finding that could block this
review (blocking impact plus a repro). In the Claude workflow one that could
not, such as a medium in a fix delta, is listed non-blocking and `not verified`;
the Codex importer still needs a decision for every finding.

A trivial diff is a root review (no `since`) whose `git diff --shortstat`
from the review base shows at most 2 files and at most 10 changed lines
(insertions plus deletions) in every repo, with a `smoke-only` or `standard` tier (an untiered repo is never trivial). Claude
audits it at `low` effort, and it skips the removing-comments pass; every other
gate (tests, lens-review evidence, owner approval) still applies. The limits are
`TRIVIAL_MAX_FILES` and `TRIVIAL_MAX_LINES` in `workflows/lens-review.js`.

Keep the required lenses, test obligations, immutable evidence and owner approval
gates. Batching is an execution change, not an exemption from those requirements.
Optional improvements remain non-blocking. Confirmed high/medium failures block.

Review and test PASS establish verification evidence only. Create PRs, including
drafts, only through an explicitly invoked `/ship1` after the owner has run plain
`keel approve <root_run_id>` for the current reviewed candidate. Both conditions
are required: PASS, approval alone, or an ordinary request to create a PR cannot
substitute for `/ship1`; `/ship1` without approval must stop before delivery.
`--read` is acknowledgement, not approval. Never run the owner's approval command;
a Claude PASS result carries it in `landing`, and the calling session gives it to the
owner to copy.
If `/ship1` is unavailable in the current runtime, report the ready state for the
owner to invoke it in a supported runtime; do not emulate its PR step. This applies
to keel's own changes too. Local approved activation does not require a PR, and
`/ship1` does not waive existing review, test or merge-approval gates.

[C-precheck] For a TS/JS diff that changes three or more non-test source files,
run `keel precheck run --repo <path> --base <review base>` after the tests are
green and before `keel review prepare`; run it in the background while writing
the reading guide. Skip it for smoke-only, docs-only and test-only diffs. After a
NEEDS_FIXES with tests findings, run it again before the delta review. Kill each
survived and no-test-reaches mutant with a test or dispose of it in one line, and
fix or note each consumer outside the diff. Pass the output verbatim as the
lens-review `precheck` argument, or, when it is too large to pass inline, write it
to a file and give that file's absolute path as `precheckFile` to both
`keel review prepare` and lens-review instead (never both arguments). lens-review refuses a single-repo root review
without it when the diff changes three or more non-test TS/JS sources in a repo
with tests `keel precheck run` can run (`keel precheck required` decides).

[C-precheck] A disposition line starts at column 0, directly under the census and
above any `rerun: survivors` line (so `keel precheck rerun` keeps it):
`disposed: <mutant> · <equivalent|unreachable|accepted> · <reason>`, where
`<mutant>` is the census line without its indent and without its `ran:`, `test:`
or `coverage unknown` column (`path:line:column  operator  change`, two spaces
between the columns), and `<reason>` is not empty. For example
`disposed: lib/a.ts:4:12  boundary  < → <= · equivalent · i equals length only after the loop exits`.
The reason must not claim the work is correct ("tests pass", "no regressions"):
lens-review refuses an author claim in its `precheck` argument.

[C-precheck] lens-review also refuses a single-repo root review whose precheck
binds to the reviewed tree and leaves a mutant undisposed: one the census lists as
survived or no-test-reaches that is neither killed in a `rerun: survivors` result
naming the reviewed tree nor named by a valid disposition line. A mutant the rerun
left not run, timed out or invalid is not killed. A disposition that names no census
mutant, or has another kind or an empty reason, is refused too. The refusal lists
each open mutant line and each refused disposition. `keel review prepare` decides
this as `precheck_survivors` and records the precheck text it read as
`survivors_precheck`, so such a review needs `prepared` made from the same text as
its `precheck` argument, and is refused when the two differ or the argument is missing; a census `not run`
line (the time budget ran out) is not refused and stays a reported line. A stale
precheck is dropped as before, and a delta review reuses the root precheck without
this check. Dispositions are author claims: the tests and contract lenses check each
against the code, and none is evidence.
The precheck runs only node:test files at keel's paths (`tests/**/*.test.ts`,
`codex/tests/*.test.ts`, `tests/workflows/*.test.mjs`). A repo with none of them,
such as a vitest, jest or Maven/Gradle JUnit repo, gets no mutation census:
`keel precheck run` refuses with the reason and records the refusal in
`keel-precheck.jsonl`, and `keel precheck required` adds the reason as
`unsupported`, which lens-review reports as `Precheck: unsupported: …`. Quote that
refusal or line in place of a census; neither counts as prechecked in the
C-precheck metric, and neither does a run whose baseline found no test to run.
`keel precheck run` first runs `tsc --noEmit` when the repo has a `tsconfig.json`
and refuses with tsc's first lines on a type error; after the census it appends
the writing-readable-code rule-checks lines (`rule-checks signal …`, and the summary as
`rule-checks totals …` so a review never counts it as its own rule-checks summary),
which are signals to fix or explain before review, not findings.
On a machine whose load is under its CPU count, baseline test files run at the same
time, one per three CPUs; when a file fails or times out beside others, the
checkout is restored and the whole baseline runs again one by one with its full time
budget, and only that run's result counts. `KEEL_PRECHECK_PARALLEL_FILES` sets the number.
It is an author claim for the
tests and contract lenses to check, not evidence: it adds no evidence kind, and
"all killed" is not a pass claim. The review reports the precheck as stale when a
non-test path changed after it or an existing test line changed; rerun it then.
After adding tests, `keel precheck rerun --repo <path> --base <ref> --census <file>`
runs only the census's survived and no-test-reaches mutants against the tests changed
since its tree, and prints the census with a `rerun: survivors` result; pass that
output as the `precheck` argument, or the review keeps those lines open. The result
holds only for its tree: any later change to the tree keeps those lines open until
you rerun it.

[C-no-comments] For every candidate that changes a code file, run `/removing-comments`
after the tests are green and before `keel review prepare`. It runs
`keel comments scan --repo <path> --base <ref>` first: `CLEAN` (exit 0) means every
changed file was decidable and holds no comment but tool directives and legal
notices, so the pass ends with the scan's summary line and no agent. On
`REVIEW` (exit 1) or any other exit, a
`comment-reviewer` agent judges every comment in the files the diff changes
against K5.14, and the author deletes what it lists as a comment-only commit,
reshapes each `MUST KILL` symbol with a test, and offers each `ENCODE` check to the
owner. When the request limits the change ("nothing else changes"), the author
leaves pre-existing comments in place and reports them open. The summary line and
anything left open go in the reading guide's Decisions. Skip it for docs-only,
smoke-only and trivial diffs (see Candidate and scope) and for a fix delta; a test-only diff still gets it, since K5.14 covers test code.

[C-ui-check] For a candidate that changes a non-test UI file (`.tsx`, `.jsx`,
`.vue`, `.svelte`, `.css`, `.scss`, `.sass`, `.less`, `.html`, `.htm`), open the changed
screens after the tests are green and before `keel review prepare`, and write a
ui check record:

```text
ui-check tree <keel snapshot tree of the checked working tree>
capture: <absolute image path> · viewport <W>x<H> · state <state>
flow: <user task, step by step> · <what the screen did>
```

Capture each changed screen in every state the change touches (loading, empty,
error, long content, selected, narrow viewport), and walk each user task the
change affects on the running screen: where focus goes, what the keyboard does,
what feedback each action gives, what an error says. A record needs at least
one `capture:` and one `flow:` line; when no screen can be opened (a sign-in the
agent may not use, no runnable environment), one `waived: <reason>` line takes
their place. A `flow:` or `waived:` line says what happened, never that the work
is correct ("works as expected" is refused). Which browser to use is in
`skills/writing-readable-code/references/web-verification.md`.

Pass the record as `uiCheck` (one text, or a list with one record per repository)
to lens-review, and to `keel review prepare` too when you pass its output as
`prepared`; without `prepared`, the workflow's prepare step runs `keel review
prepare` with it. Prepare binds each record to the
repository holding its tree, refuses it when a changed UI file's blob differs
between that tree and the reviewed end (capture again after a UI change), checks
each capture is a readable PNG, JPEG or WebP and pins a copy under
`state/keel/ui-check/` (swept by `keel evidence gc` with the precheck pins).
lens-review refuses a review whose prepared target says
`ui_check_required.required` with no bound record, and reports the record as
`UI check (author claims, not evidence): …`. For each target with a bound record the
review adds the built-in `ui-ux` lens (unless the caller passes its own `ui-ux` lens): it
reads the changed UI files' diff, opens each pinned capture, and reports a
changed screen or touched state no capture shows, a capture that contradicts the
code or the requirement, a visible defect (clipped or overlapping text, an
element outside its container, an empty area where content renders, unreadable
contrast, an unlabeled control), an affected user task with no flow or a flow
the code cannot produce, and a waiver that says a file renders nothing when it
does, or gives no reason a screen could not be opened. It
does not report taste. A capture cannot be proven to come from the reviewed
build; the lens judges what it shows against the reviewed code. A delta review
is judged on the UI files changed since its tree, so a fix that touches no UI
file needs no new record. A delta that passes a record (new captures for a
`ui-ux` finding) fires the lens again, pointed at the UI files of the whole
range. The record is an author claim: the review judges it, and it adds no
evidence kind.

## Test runs

The gate's test check (K3) asks for one passing `keel test` run whose recorded
content matches every outgoing changed file. It does not ask for the full suite.
Reviewers do not build the project or run its tests: that recorded run is the
test evidence, and a reviewer judges whether a test would fail on revert by
reading it. A rerun cost a measured standard company-repo review about 3 of its 8 audit
minutes.
Choose each run by what changed since the last passing run:

- While iterating and after each review fix, run `keel test --affected`
  (`--base <ref>` when the branch's base is not `origin/HEAD`). It runs every
  test file that imports, spawns or reads a path changed since the merge base,
  directly or through a helper, and leaves out the recorded parity replays
  unless a changed test file reaches them. When it finds no test, grep the tests
  for the changed file's name, and for the name of a script or module that reads
  it, such as `rule-checks.ts` reading `references/rules.md`:
  `keel test -- node --test <files>`.
- A smoke-only change (paths the overlay's risk rules class smoke-only, or a repo
  whose gate is smoke) needs no test run; the gate asks for smoke evidence
  instead. Every other change, docs, settings and `*.md` included, is standard
  at least: it needs one passing run on its tree, and a test path in the same
  range or the reviewer's `no_test_reason` in KEEL-EVIDENCE. For a docs-only
  change, run the tests that read the changed files, or the smallest test file
  that runs when no test reads them, and ask the reviewer to state the reason.
- Run `keel test --affected --with-replays` once per candidate when the
  change touches code a hook runs: `hooks/**`, `lib/**`, `measure/lib/**`,
  `measure/boundary*`, `codex/hooks/**`, `codex/lib/**`,
  `skills/writing-readable-code/scripts/**`, `githooks/**` or
  `settings/core.json`. The run adds every recorded parity and cross-implementation replay
  (`REPLAY_TESTS` in `lib/precheck/affected.ts`) to the tests the change
  reaches; every failed full suite on record failed in one of those replays.
  Start it in the background when you request the root review, not before:
  reviewers do not read it, so waiting for it first only adds its minutes to
  the review. It must pass before you hand the owner the approve command; the
  gate does not check it, since any covering passing run meets K3. A failure is
  fixed like a review finding, with a fix delta. The full suite
  (`keel test -- npm test`) is not required per candidate; run it when the
  owner asks for it.
- After the replay run passed, a fix delta reruns only the tests the fix
  reaches, on the new tree. Do not rerun the replays to confirm a passing
  focused run, or after a conflict-free merge of two passing sides; rerun the
  tests on the overlap.

## Explain before requesting approval

[K5] Before presenting an owner approval command, explain the candidate in the
owner's language so they can decide with an understanding of the code. Cover:

- The original problem and the behavior before and after the change.
- How a concrete input moves through the entry point, key decisions and side
  effects to its result, with links to the relevant files and lines.
- Why this structure and decision order were chosen, including the constraints
  they preserve and a relevant alternative's tradeoff. Do not invent alternatives
  or claim a comparison was tested when it was not.
- What the tests and independent review establish, their actual evidence, and
  remaining risks or unverified behavior.

Scale the explanation to the change: a trivial or documentation-only change
normally needs two or three sentences on rationale and effect; an ordinary logic
change needs one concrete example and a brief reason for its structure and
branches; a high-risk change also needs alternatives, failure conditions and
verification limits. Prioritize what changes the approval decision. In follow-up
requests for the same candidate, explain only new changes, changed evidence or
remaining questions and link the earlier explanation instead of repeating it.
If the earlier explanation is unavailable, give a brief self-contained recap.
Do not impose a token cap that would hide a material risk.
A file list, test PASS or approval command alone is insufficient. Explain
unfamiliar terms, distinguish intended behavior from verified results, and put
the explanation before the command. This supplements the writing-readable-code
human-understanding gate; it does not grant approval. When no approvable target exists, explain the limitation before
providing the permitted diagnostic command.

## Fixes and later changes

Use a delta from the recorded snapshot under the same requirement and base.
Review the changed lines and affected contracts, reading surrounding unchanged
code when needed. Include every unresolved prior finding in the brief and settle
each with evidence. An unresolved blocking finding still blocks even if its
line is outside the delta. Keep final candidate tests and coverage checks.

Start a full review when the requirement or review base changes, prior evidence
is missing or invalid, or the new scope cannot be assessed as a bounded delta.
Do not restart the entire review merely because a small fix was made.

In a Claude fix delta (a `since` review that carries `priorFindings`), only
impact high is merge-blocking. A prior finding the fix leaves unresolved comes
back at impact high and still blocks; a new medium finding is listed as
non-blocking and is recorded as a follow-up in the report. Each delta finds
fresh mediums, so letting them block kept chains running for many rounds. A
root review and a delta after a PASS keep high and medium blocking. The Codex
protocol keeps its existing blocking rule.

The bar is checked where the evidence is written, not taken from the caller. A
fix delta's `KEEL-EVIDENCE` carries `fix_delta: true`, and `keel evidence
write-review` refuses it unless the review at its `since` tree is NEEDS_FIXES.
A lens-review delta whose `since` review is NEEDS_FIXES must carry the flag, so
a fix cannot skip its prior findings by running as a plain delta. The flag is per
run and the check per repo, so a multi-repo delta whose repos' `since` reviews
differ in verdict runs as two deltas under the same `rootRunId`, one per side.
`keel review prepare` refuses `priorFindings` after a review that is not
NEEDS_FIXES before any audit runs; a lens-review call without `prepared` skips
that check, and only `write-review` refuses it at the end. A `write-review`
refusal is logged as a K1 warn in the fires log, and ship-gate at Stop then
blocks the turn with it: the chain head stays at the parent, which
`keel evidence check` shows. The check covers the precondition only: the
`priorFindings` text is still the caller's, and new code that rides inside a
real fix delta is judged at the high-only bar.

A prior finding is resolved only when its defect is fixed. A fix that makes the
finding stop applying by deleting, hiding, renaming or exempting the flagged
code, or by editing the check or test that caught it, leaves it unresolved
unless the change shows the finding was wrong; the fix-delta auditor is told so.
Adapted from Stageshow's rehearsal rule (github.com/benjitaylor/skills at
299140f, MIT, `stageshow/references/rehearse.md`).

Reviews do not report code comments, rule-checks K5.14 signals included:
git-guard C-comments denies new and changed comments on the write paths it
parses. The gaps the ledger row C-comments lists are accepted misses.

A Claude review chain that reaches its third NEEDS_FIXES ends its report with a
`Step back` line. Before another fix, reconsider the approach and tell the owner
what keeps failing. `keel review prepare` counts the earlier NEEDS_FIXES links
of the `rootRunId` chain. The line is a prompt for the author and owner; it does
not change the verdict or any gate.

A fix that applies a reviewer's exact replacement text
verbatim, and changes nothing else, closes that finding without a delta review.
The reviewer chose the text, so the author does not judge it. The text must come
from a finding that stands, not one a verifier adjusted or refuted. In the report,
name the finding, quote the reviewer's text and show the diff that applied it.
Do not report that finding as unresolved or not re-reviewed. A fix that
paraphrases the text, applies only part of it, applies only the idea, or touches
anything else still needs a delta review. A candidate whose review is recorded as
evidence for an exact tree still needs a delta for the new tree, and that delta
settles the finding.

## Runtime contracts

Claude uses `workflows/lens-review.js` and `workflows/adversarial-audit.js`;
the latter batches verification per source audit with findings. Existing snapshot delta and
report provenance contracts remain in force.

A Claude finding whose failure is already present at the review base is listed as
pre-existing and does not block, but only when the auditor and the verifier each
mark it pre-existing on their own read of the base. If either one does not, it
counts as introduced. A prior merge-blocking finding is introduced. The Codex
protocol records no origin, so its findings keep the existing blocking rule.

Codex uses the version 2 protocol in [codex-review.md](codex-review.md).
It records the completed native audit and verifier sessions. Old-format records
are refused; old registration is removed.

Agent-call counts demonstrate batching, not token or latency savings. Measure
actual usage before claiming a reduction in tokens or elapsed time.

## Mechanical work and context

For Claude, run `keel review prepare` with the workflow args as JSON on stdin and
pass its output as `prepared` to lens-review. This pins Git metadata without a
prepare agent. A call without prepared metadata falls back to a prepare agent that
also runs `keel review prepare` for the risk tier, except a root review that carries
a precheck: it ends in ERROR without `prepared`, because only the CLI decides which
survivors are undisposed. The reporter remains a low-effort transport required
by the current transcript-backed provenance contract; it performs no judgment.
Do not remove it without replacing that trusted registration path.

Prepare the same request that the workflow will receive, for example in zsh:

```sh
review_dir=$(mktemp -d)
cat > "$review_dir/request.json" <<'JSON'
{"diffs":[{"repo":"/absolute/repository","base":"origin/develop"}],"requirement":"The requested behavior"}
JSON
keel review prepare < "$review_dir/request.json" > "$review_dir/prepared.json"
echo "$review_dir"
```

Read both JSON files through the agent's file tool and call
`Workflow({name:'keel:lens-review', args:{...request, prepared}})` (name
`'lens-review'` under the link install) with their parsed
objects. Keep all request fields, including custom lenses and delta identifiers.
The CLI pins the candidate without an agent; review reads the pinned Git objects.

Claude audit and verification use `opus`. Their effort follows the change's risk
tier, which `keel review prepare` reports as `risk_class` from the repo's gated
row and risk rules (the heaviest across repos): `low` for a trivial
smoke-only or standard diff (above), `medium` for every other diff, heavy and
untiered included. A caller `effort` overrides the tier. Measured on two
standard keel diffs, `medium` caught every merge-blocking finding `high` caught
and dropped only low-impact ones. On the review-eval train split (2026-12-09,
19 untiered case repos × 3), `medium` matched `high` recall (46/48) and noise
(0/9) at 43% less median review time; on the holdout split (7 × 2) `medium`
hit 6/12 against 7/12 with no case dropping from 2/2 to 0/2. Heavy diffs were
not measured apart. Fallback preparation
and report transport default to `sonnet` / `low`; `mechanicalModel` overrides
their model independently of `model` and `effort`. Exact report/evidence checks
still reject altered reporter output. Review findings contain diagnosis, evidence,
reproduction and a concise fix direction; replacement patches belong to the
implementation step. Legacy supplied patches retain their existing adjustment
invalidation. Start a fresh Claude session after changing workflow files.

Use concise reviewer briefs with request, target and contracts. Load the code
checklist and relevant full sections, not every reference or legacy manual. Tests
judge regression sensitivity and meaningful failure boundaries, not a fixed count
per branch. Existing-comment cleanup outside the files the diff changes is a separate requested task. Create HTML
only for requested/required document deliverables; keep routine status in chat.

## Approved activation

The owner still approves, except in a repo whose registry row sets `auto_merge=true`, where a lens-review PASS and tests evidence for the exact content stand in for the approval record. A review whose report Claude Code flagged with a `SECURITY WARNING` line needs the owner's approval in every repo. New approval records additionally bind the current
candidate commit when its HEAD tree equals the reviewed tree. An agent may then
run only `git merge --ff-only <full-sha>` into a clean live checkout when the
exact commit binding, valid review provenance, final tests and the normal gate
all pass. Branch names, read acknowledgements, older approvals lacking a commit
binding, dirty/non-fast-forward targets and ordinary live edits stay blocked.
Hook trust changes, if any, remain an owner action.


## Mechanical comment deletion

A new tree does not require another model review when the only difference from
reviewed content is a mechanically verified deletion of whole ordinary-comment
lines. The gate checks this at consumption time for both review and test coverage;
it does not rewrite evidence, change its timestamp or approve a new chain.
Existing provenance, approval, expiry, base and mode checks remain in force.
Verified comment deletion alone adds no changed-logic test-path obligation.

The conservative built-in recognizer supports a bounded JavaScript, TypeScript and Java
lexical subset; a Python file is never comment-only, so any `.py` change needs fresh evidence. Code and string
bytes stay identical. It accepts whole ordinary prose comments only. It refuses
files with detected notices/directives or non-prose comment markers, inline edits,
docstring deletion, unsupported extensions, JSX, JS/TS slash expressions or angle
brackets, templates, Java Unicode escapes/text blocks, malformed strings/comments
or oversized input. Unsupported cases use the existing review path; this is not an arbitrary
semantic-equivalence waiver. Test code changes and tool-comment changes still
need independent review and appropriate test evidence. Exact-commit activation
approval remains a separate constraint and receives no comment-deletion exemption.

Notebook source/cell markers are tool inputs too; see the
[Databricks source format contract](https://docs.databricks.com/aws/en/notebooks/notebook-export-import).
