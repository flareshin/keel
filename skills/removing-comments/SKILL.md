---
name: removing-comments
description: The comment pass before formal review — a fresh read-only reviewer judges every comment in the files a diff changes against K5.14, and the author applies its kill list. Trigger; a candidate that changes a code file is about to go to review (`keel review prepare`, `/lens-review`), or the request says in any words that a review follows. Load it before `/lens-review`, never after; also "strip the comments" (with named files, those files are the scope), "no-comments the diff", `/removing-comments`. Do NOT use for a docs-only, smoke-only or trivial diff (at most 2 files and 10 changed lines in a smoke-only or standard tier repo; docs/review-policy.md), a fix delta after NEEDS_FIXES (the root candidate already had the pass), or files that neither the diff changes nor the request names.
---

# Removing comments

An author defends its own comments, so a context that did not write them decides which ones go. git-guard C-comments stops most new comments at write time; this pass catches the writes it does not parse and clears the pre-existing comments of every file the diff changes, before the review spends a round on them. Adapted from pstack's `no-comments` skill and Comment Sicko agent in [cursor/plugins](https://github.com/cursor/plugins) (at 4dd1d05, MIT), with keel's narrower K5.14 exceptions.

## How it works

1. **Scan, and spawn the reviewer only on `REVIEW`.** For a review base, run `keel comments scan --repo <absolute repo path> --base <review base>` first; it reads the reviewer's scope and changes nothing.
   - `CLEAN` (exit 0): the scope holds no comment a reviewer could remove. The pass ends here: dispatch no reviewer, and carry the `files=… · tree …` line (and the `no code file in scope` line, when it prints one) into step 6. It holds for that tree only: scan again when a file changes before the review.
   - `REVIEW` (exit 1), any other exit, a `keel` without this command, or a request that names files: dispatch the reviewer. The printed lines only say why a reviewer is needed; keep them out of its brief.

   Dispatch a `keel:comment-reviewer` agent (`comment-reviewer` under the link install; in Codex, a new reviewer context given `agents/comment-reviewer.md` under KEEL_HOME as its brief) with the repository's absolute path and the review base, or, for a request that names files, those files' absolute paths, and with `model: "opus"` and an `effort` named (`low` for a few files with few comments, `high` for a large or directive-heavy scope), since it is a reviewer and its brief carries no marker the model hook raises. Do not restate its rules or pre-judge any comment in the brief.

2. **Check the list, not the verdicts.** Reject a line only when it cites a file outside the scope, a file:line that holds no comment, a `KEEP` whose tool or notice does not exist, or a `MUST KILL` / `ENCODE` that names a symbol or check that is not there. Rerun the reviewer once with the rejected lines named; a second bad list is reported open in the reading guide. Disagreeing with a `DELETE` is not a ground: the comment goes, unless the request's own limit keeps it (step 3).

3. **Delete the comments.** First check the request for a limit on the change ("nothing else changes", "touch only X"). Under such a limit, and when the request does not itself ask for comments to go, the owner's words outrank this pass: delete only comments the change itself added, leave every pre-existing comment and its `MUST KILL` or `ENCODE` follow-up undone, and list those lines as open in step 6 for the owner to decide. Otherwise remove every accepted `DELETE` line and nothing else, as its own commit on the branch (`comments: remove <n> comments per the removing-comments pass`). With no way to commit, delete them in the working tree anyway and report that commit as open; never restore a deleted comment to keep it out of another commit. That commit is comment-only, so reviewers exempt it from the K5.7 diff signal (rule-checks still counts its lines: say so in the reading guide's Decisions); behavior changes stay out of it. A tool-consumed directive tagged `MUST KILL` (a lint or type-check suppression) changes tool behavior, so it stays out of this commit and goes in step 4.

4. **Fix each `MUST KILL`.** Rename, extract or retype the named symbol so the code says what the comment said, in the scope (the diff's files, or the files the request names); remove a `MUST KILL` directive in the same change, with the tool run that is red without the fix and green with it. That is a logic change: it ships with a test that fails without it (K3) and goes through the formal review with the rest. A reshape outside that scope is reported open, not done.

5. **Offer each `ENCODE`.** Ask the owner through `AskUserQuestion` whether to add the named type, test or lint rule. On yes, add it with its red-then-green test. On no, the comment stays deleted and the constraint goes open in the reading guide's Decisions with the source that backs it.

6. **Report into the reading guide.** Paste the reviewer's summary line, or the scan's when it printed `CLEAN`, and list the reshapes done, the encodings added or declined, and anything open, under Decisions. The review reads it there; a candidate without that line has not had the pass. A standalone cleanup request has no reading guide: put the same lines in the reply.

## Rules
- [K5.14] Every comment in a file in scope (the diff's files, or the files a request names) goes unless it is a legal notice or a tool-consumed directive; the reviewer's `DELETE` stands unless the line it cites is wrong. A request that limits the change keeps the pre-existing comments, reported open (step 3).
- [K1] The comment reviewer is a separate context from the author; the author's view that a comment helps is not a ground to keep it.
- [K3] A `MUST KILL` reshape or an `ENCODE` check is changed logic and ships with a test that fails without it.
- [K5.7] Comment deletions land as a comment-only commit, apart from reshapes and the requested change.
