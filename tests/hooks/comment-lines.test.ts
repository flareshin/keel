import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addedComments, commentLines } from "../../hooks/git-guard/comments.ts";

describe("commentLines", () => {
  it("commentLines_numbersEachLineOfASlashComment_andTheOneInsideAnOpenTemplate", () => {
    const text = "run(); // one\n/* two\n   three */\nconst t = `\n  plain text\n  // six\n`;\n";
    assert.deepEqual(commentLines("a.ts", text), [
      { line: 1, text: "// one" },
      { line: 2, text: "/* two" },
      { line: 3, text: "three */" },
      { line: 6, text: "// six" },
    ]);
  });

  it("commentLines_numbersDocstringLinesAndHashComments_butNotADataString", () => {
    const text = 'def f():\n    """Sums.\n    All of it.\n    """\n    x = """\n    data\n    """\n    return 1  # one\n';
    assert.deepEqual(commentLines("a.py", text), [
      { line: 2, text: '"""Sums.' },
      { line: 3, text: "All of it." },
      { line: 4, text: '"""' },
      { line: 8, text: "# one" },
    ]);
  });

  it("commentLines_skipsAHeredocBody_andNumbersTheCommentAfterIt", () => {
    assert.deepEqual(commentLines("a.sh", "cat <<EOF\n# body\nEOF\n# four\n"), [{ line: 4, text: "# four" }]);
  });

  it("commentLines_keepsDirectives_thatAddedCommentsLetsPass", () => {
    const text = "// eslint-disable-next-line no-undef\nrun(); // note\n";
    assert.deepEqual(commentLines("a.ts", text)?.map((comment) => comment.line), [1, 2]);
    assert.deepEqual(addedComments("a.ts", "", text), ["// note"]);
  });

  it("commentLines_isNull_forALanguageItDoesNotRead", () => {
    assert.equal(commentLines("a.yml", "# note"), null);
  });
});
