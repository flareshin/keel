### Added

- config-guard, a ConfigChange hook on user, project and local settings that refuses a mid-session change loosening keel: `disableAllHooks: true`, `permissions.defaultMode: bypassPermissions`, an allow rule equal to a keel deny rule, keel's plugin switched off, or keel's hook entries or deny rules dropped from the linked user settings. It fails closed (`onFailure: block`) and records each refusal as an `F-hookskip` fire.
