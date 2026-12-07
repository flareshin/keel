### Fixed

- git-guard denies an Edit or Write whose resulting `.claude/settings*.json` adds or changes `NODE_OPTIONS`, `PATH`, `KEEL_*` or `DYLD_*` in `env`, and a Bash write to such a file whose call text names one; config-guard denies a mid-session settings change whose `env` holds one. Such a variable reaches every hook process of later sessions and could swap keel's checks and the approvals they decide, through a `NODE_OPTIONS` preload or a `KEEL_*` path ([F-hookskip]).
