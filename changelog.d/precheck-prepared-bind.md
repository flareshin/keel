### Fixed

- lens-review refuses a root review whose `prepared` decided the precheck survivors from a different text than its `precheck` argument, or without that argument. Before, a `prepared` made from a precheck with disposition lines let the same census without them pass.
