### Fixed

- git-guard denies an Edit, Write or Bash write that sets `NODE_OPTIONS`, `PATH`, `KEEL_*` or `DYLD_*` in a `.claude/settings*.json` `env`, and config-guard denies a mid-session settings change whose `env` holds one; such a variable reaches every hook process of later sessions and could swap the approval verifier key through a `NODE_OPTIONS` preload ([F-hookskip]).
