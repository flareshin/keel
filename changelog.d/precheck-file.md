### Added

- lens-review and `keel review prepare` take `precheckFile`, the absolute path of a precheck census, in place of an inline `precheck` that is too large to pass in one tool call. prepare reads the file, decides its survivors, pins a copy under the keel state directory and records a short digest; the review binds the precheck from that digest and hands the lenses the pinned path to read. `keel evidence gc` deletes a pinned copy not rewritten within the 14-day evidence lifetime.
