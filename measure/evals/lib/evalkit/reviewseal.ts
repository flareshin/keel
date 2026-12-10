import path from "node:path"

import type { JsonObject } from "../../../lib/measurekit/json.ts"

export interface ReadSeal {
  sealed_dirs: string[]
  readable_roots: string[]
}

const PATH_END = String.raw`\s"'\`:,;()\[\]{}<>|\\`
const ONE_SEGMENT = "*"

export function sealArguments(seal: ReadSeal, writableDir: string): string[] {
  const fileToolDenied = seal.sealed_dirs.filter((sealed) => !seal.readable_roots.some((root) => isUnder(root, sealed)))
  const settings = {
    permissions: { blockFileToolReadsOutsideWorkingDirectories: true, deny: fileToolDenied.map((sealed) => `Read(/${sealed}/**)`) },
    sandbox: {
      enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false,
      filesystem: { denyRead: seal.sealed_dirs, allowRead: seal.readable_roots, allowWrite: [writableDir] },
    },
  }
  return ["--settings", JSON.stringify(settings), ...seal.readable_roots.flatMap((root) => ["--add-dir", root])]
}

export function pathsPastSeal(record: JsonObject, seal: ReadSeal, homeDir: string): string[] {
  const { args: _workflowInput, ...reviewerOutput } = record
  const text = JSON.stringify(reviewerOutput).replaceAll("~/", homeDir + "/")
  const paths = seal.sealed_dirs.flatMap((sealed) => {
    const rootsInside = seal.readable_roots.filter((root) => isUnder(root, sealed))
    const cited = new RegExp(sealedPattern(sealed) + `(?:/[^${PATH_END}]*)?(?![^${PATH_END}])`, "g")
    return Array.from(text.matchAll(cited), (match) => match[0].replace(/[./]+$/, ""))
      .filter((citedPath) => !rootsInside.some((root) => isWithin(citedPath, root)))
  })
  return [...new Set(paths)].sort()
}

function isUnder(candidate: string, sealed: string): boolean {
  return new RegExp(`^${sealedPattern(sealed)}(?:/|$)`).test(candidate)
}

function sealedPattern(sealed: string): string {
  return sealed.split(ONE_SEGMENT).map(escapeRegExp).join(`[^/${PATH_END}]+`)
}

function isWithin(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
