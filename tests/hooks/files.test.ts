import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { isDirectory, isFile, linesFromEnd, resolveSymlinksKeepingMissingTail } from "../../hooks/lib/hookkit/files.ts";
import { Sandbox } from "./helpers.ts";

describe("hookkit files", () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.close();
  });

  it("isFile and isDirectory follow links and answer false for a missing path", () => {
    const directory = join(sandbox.root, "dir");
    mkdirSync(directory);
    writeFileSync(join(directory, "f"), "");
    symlinkSync(directory, join(sandbox.root, "dir-link"));
    assert.deepEqual([isFile(join(directory, "f")), isDirectory(directory), isDirectory(join(sandbox.root, "dir-link")), isFile(directory)], [true, true, true, false]);
    assert.deepEqual([isFile(join(sandbox.root, "absent")), isDirectory(join(sandbox.root, "absent"))], [false, false]);
  });

  it("resolveSymlinksKeepingMissingTail resolves a link before applying .. and keeps the missing tail", () => {
    const real = join(sandbox.root, "real");
    mkdirSync(join(real, "inner"), { recursive: true });
    symlinkSync(join(real, "inner"), join(sandbox.root, "link"));
    const resolvedRoot = resolveSymlinksKeepingMissingTail(sandbox.root);
    assert.equal(resolveSymlinksKeepingMissingTail(sandbox.root + "/link/../y/z"), join(resolvedRoot, "real", "y", "z"));
  });

  it("resolveSymlinksKeepingMissingTail follows a link whose target does not exist yet", () => {
    const real = join(sandbox.root, "real");
    mkdirSync(real);
    symlinkSync(join(real, "not-yet"), join(sandbox.root, "dangling"));
    const resolvedRoot = resolveSymlinksKeepingMissingTail(sandbox.root);
    assert.equal(resolveSymlinksKeepingMissingTail(join(sandbox.root, "dangling", "file")), join(resolvedRoot, "real", "not-yet", "file"));
  });

  it("resolveSymlinksKeepingMissingTail stops at a link loop and keeps the rest of the path", () => {
    symlinkSync(join(sandbox.root, "b"), join(sandbox.root, "a"));
    symlinkSync(join(sandbox.root, "a"), join(sandbox.root, "b"));
    const resolvedRoot = resolveSymlinksKeepingMissingTail(sandbox.root);
    assert.equal(resolveSymlinksKeepingMissingTail(join(sandbox.root, "a", "x")), join(resolvedRoot, "a", "x"));
  });

  it("linesFromEnd yields every line newest first across chunk boundaries, multibyte characters and long lines", () => {
    const path = join(sandbox.root, "lines.jsonl");
    const lines = ["first", "", "café üñ😀", "x".repeat(17), "last"];
    for (const chunkBytes of [1, 2, 3, 7, 1 << 20]) {
      writeFileSync(path, lines.join("\n") + "\n");
      assert.deepEqual([...linesFromEnd(path, chunkBytes)], ["", ...[...lines].reverse()], `chunk ${chunkBytes}`);
      writeFileSync(path, lines.join("\n"));
      assert.deepEqual([...linesFromEnd(path, chunkBytes)], [...lines].reverse(), `chunk ${chunkBytes}, no final newline`);
    }
  });

  it("linesFromEnd yields one empty line for an empty file and throws ENOENT for a missing one", () => {
    const path = join(sandbox.root, "empty");
    writeFileSync(path, "");
    assert.deepEqual([...linesFromEnd(path)], [""]);
    assert.throws(() => [...linesFromEnd(join(sandbox.root, "absent"))], { code: "ENOENT" });
  });

  it("linesFromEnd releases its descriptor when read to the end and when the reader stops early", () => {
    const path = join(sandbox.root, "lines.jsonl");
    writeFileSync(path, "a\nb\nc\n");
    const freeDescriptor = openSync(path, "r");
    closeSync(freeDescriptor);

    assert.equal([...linesFromEnd(path)].length, 4);
    const stoppedEarly = linesFromEnd(path, 1);
    stoppedEarly.next();
    stoppedEarly.return(undefined);
    const nextDescriptor = openSync(path, "r");
    closeSync(nextDescriptor);

    assert.equal(nextDescriptor, freeDescriptor);
  });
});
