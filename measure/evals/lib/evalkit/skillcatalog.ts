import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { isDir, isFile, readUtf8, resolveLinks, splitLines } from "../../../lib/measurekit/files.ts"

export const SKILL_CATALOG_KEY = "skill_catalog_sha256"

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const FIELD_LINE = /^([A-Za-z][\w-]*):\s*(.*)$/
const CONTINUATION_LINE = /^\s+\S/

type CatalogEntry = [name: string | null, description: string | null]

export function skillCatalogSha256(keelRoot: string | null, configDir: string): string {
  const keelSkillFiles = keelRoot === null ? [] : skillFilesUnder(keelRoot)
  const skillFiles = new Set([...keelSkillFiles, ...skillFilesUnder(configDir)].map(resolveLinks))
  const entries = [...skillFiles].map((file) => JSON.stringify(catalogEntry(readUtf8(file)))).sort()
  return createHash("sha256").update(entries.join("\n")).digest("hex")
}

function skillFilesUnder(root: string): string[] {
  const skillsDir = path.join(root, "skills")
  if (!isDir(skillsDir)) return []
  return fs.readdirSync(skillsDir).map((name) => path.join(skillsDir, name, "SKILL.md")).filter(isFile)
}

function catalogEntry(skillMd: string): CatalogEntry {
  const fields = frontmatterFields(FRONTMATTER.exec(skillMd)?.[1] ?? "")
  return [fields.get("name") ?? null, fields.get("description") ?? null]
}

function frontmatterFields(frontmatter: string): Map<string, string> {
  const fields = new Map<string, string>()
  let currentKey: string | null = null
  for (const line of splitLines(frontmatter)) {
    const field = FIELD_LINE.exec(line)
    if (field !== null) {
      currentKey = field[1] as string
      fields.set(currentKey, field[2] as string)
    } else if (currentKey !== null && CONTINUATION_LINE.test(line)) {
      fields.set(currentKey, `${fields.get(currentKey)}\n${line.trim()}`)
    }
  }
  return fields
}
