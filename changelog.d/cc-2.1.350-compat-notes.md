### Changed

- DESIGN §9 records a Claude Code 2.1.350 check of review-eval's sealed Bash: the 2.1.349 sandbox changes (startup files in an empty folder, `-p` refusing variable-setting commands outside the sandbox) leave it running, since the seal allows no unsandboxed command (probed: git reads and `FOO=1 sh -c …` ran).
