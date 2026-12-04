### Changed

- ship-gate's Stop reminder to call the advisor no longer fires on six or more tool calls alone. It now needs a file edited outside the temp directories through an edit tool, or a Bash command that can write files in a turn of six or more tool calls. The Bash check reads the command's text and errs toward counting. No turn that was silent before is blocked now.
