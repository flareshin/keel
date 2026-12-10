import { isSystemError } from "./files.ts"
import { isJsonObject, parseJson } from "./json.ts"
import type { JsonObject, JsonValue } from "./json.ts"
import { stderrExcerpt } from "./metrics.ts"
import { runProcess } from "./subprocess.ts"
import { TimeoutExpired } from "./timeout.ts"

const PLUGIN_LIST_TIMEOUT_SECONDS = 60

export class PluginListUnavailable extends Error {}

export interface Plugin {
  id: string
  installPath?: string
  readFromFolder?: string
}

export function pluginListCli(): string {
  return process.env["KEEL_CLAUDE"] || "claude"
}

export function installedPlugins(cli: string): Plugin[] {
  let completed
  try {
    completed = runProcess([cli, "plugin", "list", "--json"], { stdin: "ignore", timeoutSeconds: PLUGIN_LIST_TIMEOUT_SECONDS })
  } catch (error) {
    if (error instanceof TimeoutExpired || isSystemError(error)) throw new PluginListUnavailable(`${cli} plugin list --json: ${(error as Error).message}`)
    throw error
  }
  if (completed.returncode !== 0) {
    throw new PluginListUnavailable(`${cli} plugin list --json exited ${completed.returncode}: ${stderrExcerpt(completed)}`)
  }
  let plugins: JsonValue
  try {
    plugins = parseJson(completed.stdout)
  } catch (error) {
    if (error instanceof SyntaxError) throw new PluginListUnavailable("plugin list output is not JSON")
    throw error
  }
  if (!isPluginList(plugins)) throw new PluginListUnavailable('plugin list output is not [{"id", "installPath"?, "readFromFolder"?}, ...]')
  return plugins
}

function isPluginList(value: JsonValue): value is JsonObject[] & Plugin[] {
  return Array.isArray(value) && value.every((plugin) => isJsonObject(plugin) && typeof plugin["id"] === "string" &&
    isAbsentOrString(plugin["installPath"]) && isAbsentOrString(plugin["readFromFolder"]))
}

function isAbsentOrString(value: JsonValue | undefined): boolean {
  return value === undefined || typeof value === "string"
}
