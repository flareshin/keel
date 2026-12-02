export interface PullRequestUrl {
  authority: string;
  repo: string;
  number: string;
  tail: string;
}

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const WEB_SCHEMES: ReadonlySet<string> = new Set(["http", "https"]);
const PULL_PATH = /^\/([^/]+)\/([^/]+)\/pull\/([0-9]+)([^\n]*)$/;
const MALFORMED_ESCAPE = /%(?![0-9A-Fa-f]{2})/;
const PERCENT_BYTE = 0x25;

export function parsePullRequestUrl(text: string): PullRequestUrl | null {
  if (CONTROL_CHARACTER.test(text)) return null;
  const withoutFragment = text.split("#", 1)[0]!;
  const scheme = SCHEME.exec(withoutFragment);
  if (scheme === null || !WEB_SCHEMES.has(scheme[1]!.toLowerCase())) return null;
  const rest = withoutFragment.slice(scheme[0].length).split("?", 1)[0]!;
  const { authority, rawPath } = splitAuthority(rest);
  if (!rawPath.startsWith("/")) return null;
  const path = unescapePath(rawPath);
  const parts = path === null ? null : PULL_PATH.exec(path);
  if (parts === null) return null;
  return { authority, repo: `${parts[1]}/${parts[2]}`, number: parts[3]!, tail: parts[4]! };
}

function splitAuthority(rest: string): { authority: string; rawPath: string } {
  if (!rest.startsWith("//")) return { authority: "", rawPath: rest };
  const slash = rest.indexOf("/", 2);
  return slash === -1
    ? { authority: rest.slice(2), rawPath: "" }
    : { authority: rest.slice(2, slash), rawPath: rest.slice(slash) };
}

function unescapePath(rawPath: string): string | null {
  if (MALFORMED_ESCAPE.test(rawPath)) return null;
  const encoded = Buffer.from(rawPath, "utf8");
  const bytes: number[] = [];
  for (let index = 0; index < encoded.length; index++) {
    const isEscape = encoded[index] === PERCENT_BYTE;
    bytes.push(isEscape ? Number.parseInt(encoded.toString("latin1", index + 1, index + 3), 16) : encoded[index]!);
    if (isEscape) index += 2;
  }
  return Buffer.from(bytes).toString("utf8");
}
