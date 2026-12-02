import assert from "node:assert/strict"
import { afterEach, beforeEach, describe, it } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { isConfigReadError } from "../../measure/evals/lib/evalkit/liveconfig.ts"
import { skillCatalogSha256 } from "../../measure/evals/lib/evalkit/skillcatalog.ts"

describe("skill catalog", () => {
  let root = ""
  let keel = ""
  let config = ""

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-catalog-"))
    keel = path.join(root, "keel")
    config = path.join(root, "config")
    fs.mkdirSync(path.join(keel, "skills"), { recursive: true })
    fs.mkdirSync(path.join(config, "skills"), { recursive: true })
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  const writeSkill = (skillsRoot: string, dir: string, frontmatter: string, body = "# Body\n"): string => {
    const file = path.join(skillsRoot, "skills", dir, "SKILL.md")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, frontmatter + body)
    return file
  }
  const skill = (name: string, description: string): string => `---\nname: ${name}\ndescription: ${description}\n---\n`
  const catalog = (): string => skillCatalogSha256(keel, config)

  it("skillCatalogSha256_staysTheSame_whenOnlyASkillBodyChanges", () => {
    writeSkill(keel, "refining-requests", skill("refining-requests", "Ask when ambiguous."))
    const before = catalog()
    writeSkill(keel, "refining-requests", skill("refining-requests", "Ask when ambiguous."), "# A rewritten body\n")
    assert.equal(catalog(), before)
  })

  it("skillCatalogSha256_changes_whenAKeelOrAConfigDirSkillDescriptionOrNameChanges", () => {
    writeSkill(keel, "refining-requests", skill("refining-requests", "Ask when ambiguous."))
    writeSkill(config, "owner-skill", skill("owner-skill", "Owner work."))
    const seen = new Set([catalog()])
    writeSkill(keel, "refining-requests", skill("refining-requests", "Ask first when ambiguous."))
    seen.add(catalog())
    writeSkill(config, "owner-skill", skill("owner-skill", "Owner work, rewritten."))
    seen.add(catalog())
    writeSkill(config, "owner-skill", skill("renamed-owner-skill", "Owner work, rewritten."))
    seen.add(catalog())
    assert.equal(seen.size, 4)
  })

  it("skillCatalogSha256_dependsOnTheSetOfPairs_notOnWhichFolderHoldsWhichSkill", () => {
    writeSkill(config, "a", skill("zed", "Last."))
    writeSkill(config, "b", skill("alpha", "First."))
    const before = catalog()
    writeSkill(config, "a", skill("alpha", "First."))
    writeSkill(config, "b", skill("zed", "Last."))
    assert.equal(catalog(), before)
  })

  it("skillCatalogSha256_countsAKeelSkillLinkedIntoTheConfigDirOnce", () => {
    writeSkill(keel, "refining-requests", skill("refining-requests", "Ask when ambiguous."))
    const unlinked = catalog()
    fs.symlinkSync(path.join(keel, "skills", "refining-requests"), path.join(config, "skills", "refining-requests"))
    assert.equal(catalog(), unlinked)
  })

  it("skillCatalogSha256_skipsADanglingLinkAndAFolderWithoutSkillMd", () => {
    writeSkill(keel, "refining-requests", skill("refining-requests", "Ask when ambiguous."))
    const before = catalog()
    fs.symlinkSync(path.join(root, "nowhere"), path.join(config, "skills", "gone"))
    fs.mkdirSync(path.join(config, "skills", "empty"))
    assert.equal(catalog(), before)
  })

  it("skillCatalogSha256_hashesTheIndentedLinesOfAMultiLineDescription", () => {
    writeSkill(config, "owner-skill", "---\nname: owner-skill\ndescription: >\n  First line.\n  Second line.\n---\n")
    const before = catalog()
    writeSkill(config, "owner-skill", "---\nname: owner-skill\ndescription: >\n  First line.\n  Second line, changed.\n---\n")
    assert.notEqual(catalog(), before)
  })

  it("skillCatalogSha256_ignoresAnUnindentedLineThatIsNotAField", () => {
    writeSkill(config, "owner-skill", "---\nname: owner-skill\ndescription: Ask first.\n---\n")
    const before = catalog()
    writeSkill(config, "owner-skill", "---\nname: owner-skill\ndescription: Ask first.\nstray text\n---\n")
    assert.equal(catalog(), before)
  })

  it("skillCatalogSha256_countsASkillMdWithoutFrontmatter_withoutFailing", () => {
    writeSkill(keel, "refining-requests", skill("refining-requests", "Ask when ambiguous."))
    const before = catalog()
    writeSkill(config, "bare", "", "# No frontmatter\n")
    assert.notEqual(catalog(), before)
  })

  it("skillCatalogSha256_throwsAConfigReadError_whenASkillMdCannotBeRead", () => {
    fs.chmodSync(writeSkill(config, "locked", skill("locked", "Unreadable.")), 0o000)
    assert.throws(catalog, (error) => isConfigReadError(error) && /EACCES/.test((error as Error).message))
  })
})

describe("isConfigReadError", () => {
  it("isConfigReadError_isFalse_forAnErrorThatDidNotComeFromReadingTheConfig", () => {
    assert.equal(isConfigReadError(new TypeError("x is not a function")), false)
    assert.equal(isConfigReadError(new Error("bug")), false)
    assert.equal(isConfigReadError("EACCES"), false)
  })
})
