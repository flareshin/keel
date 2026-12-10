import path from "node:path"

import { dataLines } from "./datafiles.ts"
import { InvalidUtf8Error, isFile, isSystemError, readUtf8, resolveLinks } from "./files.ts"
import { GitError, runGitOrThrow } from "./gitutil.ts"
import { isJsonObject, parseJson } from "./json.ts"
import type { JsonValue } from "./json.ts"
import { FAIL, PASS, WARN } from "./metrics.ts"
import { isUnder, mainWorktreeOverlay } from "./overlay_checkout.ts"
import { installedPlugins, pluginListCli, PluginListUnavailable } from "./plugin_list.ts"
import type { Plugin } from "./plugin_list.ts"
import { assertion, firstItems } from "./smoke_context.ts"
import type { Assertion, SmokeContext } from "./smoke_context.ts"

const REVIEWED_MODS_FILE = "reviewed-mods.txt"
const BUILTIN_SUFFIX = "@builtin"

export function checkModTrust(ctx: SmokeContext): Assertion[] {
  let plugins: Plugin[]
  try {
    plugins = installedPlugins(pluginListCli())
  } catch (error) {
    if (error instanceof PluginListUnavailable) return [assertion("mod-trust", "all", WARN, `mod check could not run: ${error.message}`)]
    throw error
  }
  const pathless = plugins.find((plugin) => listedFolders(plugin).length === 0 && !plugin.id.endsWith(BUILTIN_SUFFIX))
  if (pathless !== undefined) return [assertion("mod-trust", "all", WARN, `mod check could not run: ${pathless.id} is listed without readFromFolder or installPath`)]
  const reviewedFile = path.join(ctx.overlayDir, REVIEWED_MODS_FILE)
  const reviewedIds = reviewedIdsIn(reviewedFile)
  const mainOverlay = mainWorktreeOverlay(ctx.overlayDir)
  const mods = plugins.flatMap(modFolders)
  const unreviewed = mods
    .filter((mod) => !reviewedIds.has(mod.id) && !mod.folders.every((folder) => isCommittedOverlayMod(folder, mainOverlay)))
    .map((mod) => mod.id)
  if (unreviewed.length > 0) {
    const detail = `unreviewed mods: ${firstItems(unreviewed)}; read each with \`claude plugin validate <dir>\`, then add its id to ${reviewedFile} or uninstall it`
    return [assertion("mod-trust", "all", FAIL, detail)]
  }
  return [assertion("mod-trust", "all", PASS, `no unreviewed mod among ${plugins.length} plugins (${mods.length} mods)`)]
}

function reviewedIdsIn(reviewedFile: string): Set<string> {
  if (!isFile(reviewedFile)) return new Set()
  return new Set(dataLines(reviewedFile).map(([, line]) => line.trim()))
}

function listedFolders(plugin: Plugin): string[] {
  return [...new Set([plugin.readFromFolder, plugin.installPath].filter((folder) => folder !== undefined))]
}

function modFolders(plugin: Plugin): { id: string; folders: string[] }[] {
  const folders = listedFolders(plugin).filter(isMod)
  return folders.length > 0 ? [{ id: plugin.id, folders }] : []
}

function isMod(installPath: string): boolean {
  if (!isFile(path.join(installPath, "hooks", "hooks.json"))) return false
  const modules = listedModules(installPath)
  return modules === null || modules.length > 0
}

function listedModules(installPath: string): string[] | null {
  let hooks: JsonValue
  try {
    hooks = parseJson(readUtf8(path.join(installPath, "hooks", "hooks.json")))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof InvalidUtf8Error || isSystemError(error)) return null
    throw error
  }
  if (!isJsonObject(hooks)) return null
  const modules = "modules" in hooks ? hooks["modules"] : []
  if (!(Array.isArray(modules) && modules.every((module) => typeof module === "string"))) return null
  return modules as string[]
}

function isCommittedOverlayMod(installPath: string, overlay: string | null): boolean {
  const mod = resolveLinks(installPath)
  const modules = listedModules(mod)
  if (overlay === null || !isUnder(mod, new Set([overlay])) || modules === null) return false
  const moduleFiles = new Set(modules.map((module) => path.relative(overlay, resolveLinks(path.join(mod, "hooks", module)))))
  const pathspec = ":(literal)" + (path.relative(overlay, mod) || ".")
  let tracked: Set<string>
  let changes: string
  try {
    tracked = new Set(runGitOrThrow(overlay, ["ls-files", "-z", "--", pathspec]).split("\0"))
    tracked.delete("")
    changes = runGitOrThrow(overlay, ["status", "--porcelain", "--", pathspec])
  } catch (error) {
    if (error instanceof GitError || isSystemError(error)) return false
    throw error
  }
  return tracked.size > 0 && changes.trim() === "" && [...moduleFiles].every((file) => tracked.has(file))
}
