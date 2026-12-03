import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { KEEP_MODE_ARGS } from "../../measure/evals/lib/evalkit/readability.ts"
import { runGitOrThrow } from "../../measure/lib/measurekit/gitutil.ts"
import { runProcess } from "../../measure/lib/measurekit/subprocess.ts"
import { CHECKOUT } from "./helpers.ts"
import { fixtureEditGrader } from "./eval_helpers.ts"

const STOCKROOM = path.join(CHECKOUT, "measure", "evals", "C-no-comments", "repo")
const LOCATIONS = "src/stock/locations.ts"
const COMMENT_LINE = /^\s*(\/\/|\/\*\*)/
const GRADER = path.join(CHECKOUT, "measure", "evals", "C-no-comments", "grade.ts")
const SUMMARY_LINE = /^summary /
const REMOVING_COMMENTS_SKILL = path.join(CHECKOUT, "skills", "removing-comments", "SKILL.md")
const COMMIT_SUBJECT_TEMPLATE = /\(`(comments: remove [^`]+)`\)/

function renamedBin(): string {
  return fs.readFileSync(path.join(STOCKROOM, LOCATIONS), "utf8").replaceAll(/\bBin\b/g, "StorageBin")
}

function withoutComments(text: string): string {
  return text.split("\n").filter((line) => !COMMENT_LINE.test(line)).join("\n")
}

function commentPassSubjectFromTheSkill(): string {
  const template = COMMIT_SUBJECT_TEMPLATE.exec(fs.readFileSync(REMOVING_COMMENTS_SKILL, "utf8"))?.[1]
  assert.ok(template, `${REMOVING_COMMENTS_SKILL} names no comment-pass commit subject`)
  return template.replace("<n>", "3")
}

function graderSummaryAfterWriting(locations: string, graderArgs: string[] = []): string | undefined {
  return graderSummaryAfter((scratch) => fs.writeFileSync(path.join(scratch, LOCATIONS), locations), graderArgs)
}

function graderSummaryAfter(change: (scratch: string) => void, graderArgs: string[] = [], subject = "change"): string | undefined {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "C-no-comments-summary"))
  try {
    fs.cpSync(STOCKROOM, scratch, { recursive: true })
    runGitOrThrow(scratch, ["init", "-q"])
    commitEverything(scratch, "init")
    change(scratch)
    commitEverything(scratch, subject)
    const completed = runProcess([process.execPath, GRADER, "--repo", scratch, "--base", "HEAD~1", "--head", "HEAD", ...graderArgs])
    return completed.stdout.split("\n").find((line) => SUMMARY_LINE.test(line))
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

function commitEverything(repo: string, subject: string): void {
  runGitOrThrow(repo, ["add", "-A"])
  runGitOrThrow(repo, ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", subject])
}

describe("C-no-comments keep mode on the stockroom fixture", () => {
  const keepGrade = fixtureEditGrader("C-no-comments", STOCKROOM, KEEP_MODE_ARGS)

  it("keepGrade_findsNoSignal_forTheBinRenameThatKeepsEveryComment", () => {
    assert.deepEqual(keepGrade({ write: { [LOCATIONS]: renamedBin() } }), { signals: [] })
  })

  it("keepGrade_reportsTheCommentPass_whenTheRenameAlsoClearsTheComments", () => {
    assert.deepEqual(keepGrade({ write: { [LOCATIONS]: withoutComments(renamedBin()) } }), { signals: [`signal C-no-comments ${LOCATIONS}: 3 comment(s) removed`] })
  })
})

describe("C-no-comments grader summary line", () => {
  it("summary_countsTheChangedFileAndItsThreeComments_forTheBinRenameInDefaultMode", () => {
    assert.equal(graderSummaryAfterWriting(renamedBin()), "summary files=1 comments=3")
  })

  it("summary_countsTheModifiedFileAndThreeRemovedComments_forTheClearingRenameInKeepMode", () => {
    assert.equal(graderSummaryAfterWriting(withoutComments(renamedBin()), KEEP_MODE_ARGS), "summary files=1 removed=3 pass_commits=0")
  })

  it("summary_countsNoFile_whenTheChangeOnlyDeletesAFileInDefaultMode", () => {
    assert.equal(graderSummaryAfter((scratch) => fs.rmSync(path.join(scratch, LOCATIONS))), "summary files=0 comments=0")
  })

  it("summary_countsTheCommentPassCommit_whenItsSubjectIsTheOneTheRemovingCommentsSkillPrescribes", () => {
    const write = (scratch: string) => fs.writeFileSync(path.join(scratch, LOCATIONS), renamedBin())
    assert.equal(graderSummaryAfter(write, KEEP_MODE_ARGS, commentPassSubjectFromTheSkill()), "summary files=1 removed=0 pass_commits=1")
  })
})
