import { parseArgs } from "node:util"

import { addedComments } from "../../../hooks/git-guard/comments.ts"
import { runGitOrThrow } from "../../lib/measurekit/gitutil.ts"

const RULE_ID = "C-no-comments"
const COMMENT_PASS_SUBJECT = /^comments: remove/

const { values } = parseArgs({ options: { repo: { type: "string" }, base: { type: "string" }, head: { type: "string" }, keep: { type: "boolean" } } })
const repo = values.repo ?? "."
const base = values.base ?? "HEAD~1"
const head = values.head ?? "HEAD"

if (values.keep === true) reportCommentPass()
else reportRemainingComments()

function reportRemainingComments(): void {
  const changedFiles = filesChanged(["--diff-filter=AMR"])
  let remaining = 0
  for (const file of changedFiles) {
    for (const comment of commentsAt(head, file)) {
      remaining += 1
      console.log(`signal ${RULE_ID} ${file}: ${comment}`)
    }
  }
  console.log(`summary files=${changedFiles.length} comments=${remaining}`)
}

function reportCommentPass(): void {
  const modifiedFiles = filesChanged(["--no-renames", "--diff-filter=M"])
  let removed = 0
  for (const file of modifiedFiles) {
    const removedHere = commentsAt(base, file).length - commentsAt(head, file).length
    if (removedHere <= 0) continue
    removed += removedHere
    console.log(`signal ${RULE_ID} ${file}: ${removedHere} comment(s) removed`)
  }
  const passCommits = commitSubjects().filter((subject) => COMMENT_PASS_SUBJECT.test(subject))
  for (const subject of passCommits) console.log(`signal ${RULE_ID} commit: ${subject}`)
  console.log(`summary files=${modifiedFiles.length} removed=${removed} pass_commits=${passCommits.length}`)
}

function filesChanged(filter: string[]): string[] {
  return runGitOrThrow(repo, ["diff", "-z", "--name-only", ...filter, base, head]).split("\0").filter((file) => file !== "")
}

function commentsAt(revision: string, file: string): string[] {
  return addedComments(file, "", runGitOrThrow(repo, ["show", `${revision}:${file}`]))
}

function commitSubjects(): string[] {
  return runGitOrThrow(repo, ["log", "--format=%s", `${base}..${head}`]).split("\n").filter((subject) => subject !== "")
}
