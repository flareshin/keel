import path from "node:path"

import type { JsonObject } from "../../../lib/measurekit/json.ts"

export interface ReadSeal {
  sealed_dir: string
  readable_roots: string[]
}

const PATH_END = String.raw`\s"'\`:,;()\[\]{}<>|\\`

export function sealArguments(seal: ReadSeal, writableDir: string): string[] {
  const settings = {
    permissions: { blockFileToolReadsOutsideWorkingDirectories: true },
    sandbox: {
      enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false,
      filesystem: { denyRead: [seal.sealed_dir], allowRead: seal.readable_roots, allowWrite: [writableDir] },
    },
  }
  return ["--settings", JSON.stringify(settings), ...seal.readable_roots.flatMap((root) => ["--add-dir", root])]
}

export function pathsPastSeal(record: JsonObject, seal: ReadSeal, homeDir: string): string[] {
  const text = JSON.stringify(record).replaceAll("~/", homeDir + "/")
  const cited = new RegExp(escapeRegExp(seal.sealed_dir) + `(?:/[^${PATH_END}]*)?(?![^${PATH_END}])`, "g")
  const paths = Array.from(text.matchAll(cited), (match) => match[0].replace(/[./]+$/, ""))
  return [...new Set(paths)].filter((cited) => !seal.readable_roots.some((root) => isWithin(cited, root))).sort()
}

function isWithin(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
