### Changed

- DESIGN §9 records two Claude Code 2.1.345 checks: a hook's `updatedInput` on an Agent call is still denied in auto mode (model-assign keeps denying there), and review-eval's sealed Bash now passes the auto-mode check instead of `sandbox.autoAllowBashIfSandboxed` (probed: it still runs).
