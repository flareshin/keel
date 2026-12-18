import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { scanFile } from "../../lib/precheck/comment-scan.ts"

const ESCAPED_SLASH = ["\\", "002f"].join("u")

type Sample = [path: string, text: string]

const COMMENTS_AND_DOUBTS: Record<string, Sample[]> = {
  "json comments off the line start, and the package.json comment key": [
    ["tsconfig.json", "{\n  \"strict\": true, // note\n  \"a\": 1\n}"], ["a.json", "{\"a\": 1 /* why */}"], ["a.json", "{ // note\n}"], ["package.json", "{\"//\": \"note\"}"],
  ],
  "json comments, comment keys and json that does not parse": [
    ["a.json", "# note\n{}"], ["a.json", "{\"a\": [1, 2,]}"], ["a.json", "{\"#\": \"note\"}"], ["a.json", "{\"_note\": \"x\"}"], ["a.json", "{\"// a\": \"note\"}"], ["a.json", "{\"\\/\\/\": \"note\"}"],
    ["a.json", "{\"//\"\n: \"note\"}"], ["a.json", "{\"a\": {\"//\": \"note\"}, \"a\": 1}"], ["a.jsonl", "{\"a\": 1} // note"], ["a.jsonl", "// note\n{\"a\": 1}"], ["a.jsonl", "{\"a\": 1}\n{\"//\": \"note\"}"],
  ],
  "comment marks inside a table": [
    ["a.tsv", "1\tb # note"], ["a.tsv", "1\t// note"], ["a.tsv", "-- note\n1\t2"], ["a.csv", "1,b // note"], ["a.csv", "1,\"# note\""], ["a.csv", "1,/* note */"],
  ],
  "script strings that are statements": [
    ["a.ts", "run();\n'this waits for the lock';"], ["a.ts", "function f() { 'note'; return 1 }"], ["a.ts", "`\nnote\n`;"], ["a.ts", "('note');"], ["a.ts", "void 'note'"], ["a.ts", "if (a) 'note'"], ["a.ts", "'a' + 'b'"],
    ["a.tsx", "run()\n'note'\nrun()"], ["a.js", "'note';"], ["a.mjs", "class A { static { 'note' } }"], ["a.ts", "'use the cache here'"],
  ],
  "directives and shebang lines in a language whose tools do not read them": [
    ["a.sql", "#! note\nselect 1"], ["a.sql", "#!/bin/x note\nselect 1"], ["A.java", "/* #__PURE__ */ int x;"], ["A.java", "/// <reference types=\"node\" />"], ["a.css", "/* @__PURE__ */ a {}"], ["a.css", "/* @jest-environment node */"],
    ["a.ts", "#! this waits for the lock\nrun()"],
  ],
  "script comments": [
    ["a.ts", "// note"], ["a.ts", "/** Doc. */"], ["a.ts", "run() /* note */"], ["a.ts", "#!/usr/bin/env node\nrun() // note"],
    ["a.ts", "/* SPDX-License-Identifier: MIT */ run() // note"], ["a.ts", "<!-- old"], ["a.js", "--> old"],
    ["a.ts", "run() <!-- 'old'"], ["a.ts", "run('a') <!-- old"], ["a.ts", "const a = 'x'<!-- old"],
  ],
  "suppressions, and prose that opens with a directive's word": [
    ["a.ts", "// @ts-ignore"], ["a.ts", "// @ts-expect-error"], ["a.ts", "// eslint-disable-next-line no-undef"], ["a.ts", "// pragma was dropped"],
    ["a.ts", "// SPDX-License-Identifier: MIT because legal asked"], ["A.java", "int x = 1; // NOSONAR"],
  ],
  "comments after a slash the recognizer reads as a regex": [
    ["a.tsx", "const x = <b>a</b>; // note"], ["a.tsx", "const x = <b>a</b> // note"], ["a.tsx", "</div> {/* note */}"],
    ["a.tsx", "<b>a</b> \" \"/*c*/\" \""], ["a.tsx", "<b>a</b>5\"/*c*/\" "], ["a.tsx", "<b>a</b> \"/*c*/\"x"], ["a.ts", "r = i++ / / '/.exec(s) /* ' */"],
    ["a.tsx", "<Foo a={1} /> // note"], ["a.ts", "const half = i++ / 2 // half"], ["a.ts", "x = /a\\//* note */"],
  ],
  "comments after a quote left open or inside a template": [
    ["a.tsx", "<p>don't</p> {/* it's */}"], ["a.tsx", "<p>the 'a</p>{/*x', y*/}"], ["a.ts", "if (x) /[\"']/.test(y) // quote"], ["a.ts", "const t = `\ntext `//c` d"], ["a.ts", "const t = `a\n` // tail"],
    ["a.ts", "const t = `${a /* c */}`"], ["a.ts", "const t = `${a/*c*/}`"], ["a.ts", "const t = `\n ${a // c\n}`"],
    ["a.ts", "const a = \" \"/*c*/\" \""], ["a.ts", "\"a\"/*c*/+\"b\""], ["A.java", "char c = '\"'; // note"],
  ],
  "comments in an interpolation behind a stray backtick or a nested brace": [
    ["a.ts", "const q = '`'\nconst t = `\nsay '${a/*' */}\n`"], ["a.ts", "const q = '`'\nconst t = `\nit is ' ${a /* ' */}\n`"], ["a.ts", "const t = `${{}/*c*/}`"], ["a.ts", "const t = `${/}/.test(a)/*c*/}`"],
    ["a.tsx", "<p>cost '${a/*c*/}'</p>"], ["a.ts", "run('${a/*')"],
  ],
  "comments behind a quote inside a regex, or a quote an earlier line left open": [
    ["a.ts", "if (x) /('|x)/.test(y)/*'; */"], ["a.ts", "if (x) / '/.test(y)/*'; */"], ["a.ts", "r = i++ / /('|x)/.exec(s)/*'; */"], ["a.js", "if (x) /('|x)/.test(y)/*'; */"],
    ["a.ts", "const q = '`'\nconst t = `\na `+x/*c*/+` b`"], ["a.ts", "const q = '`' + `\na `+x/*c*/+` b`"], ["a.tsx", "<a t=\"b\nc \"/*d*/e=\" f\" />"],
    ["A.java", "String s = \"\"\"\n a \\\"\"\" x\n b \"\"\" + c /* \" */;"],
    ["a.sql", "select 'a\nb ';--c' d"], ["a.ts", "const a = {b: \"it's\", file://c\n 1}"],
  ],
  "comments a spaced string literal would seem to hold": [
    ["a.tsx", "<p>the 'a</p> {/* b' */}"], ["a.js", "<p>the 'a</p> {/* b' */}"], ["a.ts", "const t = `\nit is ' ${a /* ' */}\n`"], ["a.ts", "const t = `\nsay ' ` /* ' */"],
    ["a.ts", "const r = / ' /.test(x) /* ' */"], ["a.ts", "const s = 'abc \\\ndef ' // '"], ["a.ts", "const s = 'abc \\\ndef '//' "], ["a.ts", "run('a // b') // note"],
    ["A.java", "String s = \"\"\"\n a \"\"\" + b /* \" */;"],
  ],
  "comments that look like a URL": [["a.ts", "http://label"], ["a.tsx", "<a b='x'file:/*c*/d='e' />"], ["a.tsx", "<b>a</b>; <a b='x'file://c\nd='e' />"], ["a.tsx", "</b> http://c"], ["a.tsx", "<p>don't</p> http://c"], ["a.tsx", "</b>; function url(https://c\nstring) {}"], ["a.ts", "f('x'); http://c"], ["a.tsx", "run('a', <b>a</b>); http://c"]],
  "java text blocks and unicode escapes": [["A.java", "String s = \"\"\"\n  a\n  \"\"\"; // note"], ["A.java", "int x = 1; " + ESCAPED_SLASH + ESCAPED_SLASH + " note"]],
  "sql comments": [["a.sql", "select 'it\\'s'; -- note"], ["a.sql", "/* note */ select 1"], ["a.sql", "select 1 # note"], ["a.sql", "select 'b \\-- c'"], ["a.sql", "-- changeset of the rows"]],
  "style sheet comments": [["a.scss", "a { b: c; } // note"], ["a.less", "a { b: url(x) } // note"], ["a.css", "a {} /* note */"], ["a.css", "a { background: url(x/*n*/) }"]],
  "markdown comments": [["a.md", "# Title <!-- note -->"], ["a.md", "<!--\nnote\n-->"], ["a.md", "``` <!-- note"], ["a.md", "[//]: # (note)"], ["a.md", "[note]: <> (note)"]],
  "data files that carry comments": [["a.tsv", "# id\tname\n"], ["a.csv", "# id,name\n"], ["a.json", "{\n  // note\n}"], ["a.json", "{\"$comment\": \"note\"}"]],
}

const COMMENT_FREE: Sample[] = [
  ["a.ts", "const u = 'https://example.com/z'"], ["a.ts", "const t = `https://${host}/a`"], ["a.ts", "import a from '@/x/*'"], ["a.ts", "const t = `\ntext\n`\nrun('/*')"], ["a.tsx", "const t = `${a}/*`"], ["a.ts", "const t = `${scheme}://${host}`"],
  ["a.ts", "const r = /^https?:\\/\\//.test(u)"], ["a.ts", "const a = b / c / d"], ["a.tsx", "const u = 'https:/* c */'"], ["a.ts", "const a = b / 'c'.length\nconst t = `x/*`"], ["a.tsx", "<a t=\"b\" />\nconst u = 'a/*'"], ["a.tsx", "<p>don't</p>\nconst u = 'https://example.com'"], ["a.ts", "run('a // b', \"it's /* c */\")"], ["a.ts", "run('a // b')"], ["a.ts", "run('${a}/*')"], ["a.ts", "const t = `<a>/*`"],
  ["a.tsx", "const t = `see https://${host} now`"], ["a.tsx", "const t = 'see https://example.com now'"], ["a.tsx", "const t = \"see https://example.com now\""], ["A.java", "log('\"', \"a \\\" // b\")"], ["A.java", "http.antMatcher(\"/api/**\")"],
  ["a.css", "a { background: url(https://example.com/y.png) }"],
  ["a.sql", "select 1"], ["a.md", "# Title\n| `<!-- GENERATED` | `b` |\n[b]: #title"], ["a.json", "{\"a\": \"# x // y\", \"b\": \"comment\", \"noted\": 1}"], ["a.json", ""], ["a.jsonl", "{\"a\": \"https://example.com\"}\n\n{\"a\": 1}\n"], ["a.tsv", "id\thttps://example.com/y#z\tC#"], ["a.csv", "id,a--b\n"],
  ["a.ts", "'use client'\nrun()"], ["a.ts", "\"use strict\";\nconst a =\n  'x';"], ["a.tsx", "const a = <p>{'x'}</p>"], ["a.ts", "run(\n  'a'\n)"],
  ["a.json", "{\"a\": \"https://example.com\"}"],
]

const BINARY_EXTENSIONS = [
  "pdf", "gz", "zip", "xlsx", "png", "jpg", "jpeg", "gif", "webp", "ico", "icns", "tiff", "woff", "woff2",
]

const KEPT: Sample[] = [
  ["a.ts", "#!/usr/bin/env node\nrun()"], ["a.mjs", "#!/usr/bin/env node\nrun()"], ["a.ts", "const a = /* #__PURE__ */ run()"], ["a.ts", "/// <reference types=\"node\" />"],
  ["a.test.ts", "// @vitest-environment jsdom"], ["a.test.ts", "/** @jest-environment node */"], ["a.ts", "// SPDX-License-Identifier: Apache-2.0"], ["a.ts", "// SPDX-License-Identifier: MIT OR Apache-2.0"], ["A.java", "/* SPDX-License-Identifier: MIT */"], ["a.sql", "-- SPDX-License-Identifier: MIT\nselect 1"],
]

describe("scanFile", () => {
  for (const [construct, samples] of Object.entries(COMMENTS_AND_DOUBTS)) {
    it(`scanFile_leavesTheFileToTheReviewer_for_${construct}`, () => {
      for (const [path, text] of samples) assert.notDeepEqual(scanFile(path, Buffer.from(text)).findings, [], `${path}: ${text}`)
    })
  }

  it("scanFile_findsNothing_whenMarkersSitOnlyInUrlsRegexesAndLiterals", () => {
    for (const [path, text] of COMMENT_FREE) assert.deepEqual(scanFile(path, Buffer.from(text)), { kept: 0, findings: [] }, `${path}: ${text}`)
  })

  it("scanFile_findsNothing_inABinaryFormat", () => {
    for (const extension of BINARY_EXTENSIONS) assert.deepEqual(scanFile(`a.${extension}`, Buffer.from([0x78, 0xff])), { kept: 0, findings: [] }, extension)
  })

  it("scanFile_countsOneKeptComment_forADirectiveOrNoticeInItsWholeForm", () => {
    for (const [path, text] of KEPT) assert.deepEqual(scanFile(path, Buffer.from(text)), { kept: 1, findings: [] }, `${path}: ${text}`)
  })

  it("scanFile_namesEachLineOnceInOrder_whenCommentsAndDoubtsMix", () => {
    const text = "const a = <b>x</b> // one\nrun()\n/* two\n   three */\n"
    assert.deepEqual(scanFile("a.tsx", Buffer.from(text)).findings, [
      { line: 1, reason: "undecided: holds a comment marker that may sit inside a literal" },
      { line: 3, reason: "comment" },
      { line: 4, reason: "comment" },
    ])
  })

  it("scanFile_saysTheScanCannotDecide_forEveryLanguageOutsideItsTable", () => {
    assert.equal(scanFile("Dockerfile", Buffer.from("x")).findings[0]?.reason, "undecided: the scan cannot decide a file without an extension")
    for (const path of ["a.py", "a.pyi", "a.sh", "a.bash", "a.zsh", "CMakeLists.txt", "requirements.txt", "a.log", "a.vue", "a.svelte", "a.html", "a.yml", "a.xml", "a.properties", "a.kt", "a.go", "a.rs", "a.mdx", "Dockerfile", "Makefile", "a.constructor"]) {
      const [finding] = scanFile(path, Buffer.from("x")).findings
      assert.match(finding?.reason ?? "", /^undecided: the scan cannot decide a /, path)
      assert.equal(finding?.line, null)
    }
  })

  it("scanFile_namesTheLineOfACommentInAJsonLinesFileAndOfACommentKey_butNoLineWhenAJsonFileDoesNotParse", () => {
    const reason = "comment in a data file, or text that may be one"
    assert.deepEqual(scanFile("a.jsonl", Buffer.from("{}\n\n{} // note\n")).findings, [{ line: 3, reason }])
    assert.deepEqual(scanFile("a.json", Buffer.from("{\n\"a\": 1,\n\"//\": 2}")).findings, [{ line: 3, reason }])
    assert.deepEqual(scanFile("a.json", Buffer.from("{} // note")).findings, [{ line: null, reason: "undecided: not strict JSON, so it may hold a comment" }])
  })

  it("scanFile_isUndecided_whenTheBytesAreNotUtf8", () => {
    for (const path of ["a.ts", "a.tsv", "a.json"]) assert.deepEqual(scanFile(path, Buffer.from([0x78, 0xff])).findings, [{ line: null, reason: "undecided: not UTF-8 text" }], path)
  })
})
