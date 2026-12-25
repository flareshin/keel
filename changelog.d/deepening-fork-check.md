### Fixed
- `deepening-prompts` checks for a fork after lookup, before it loads `authoring-agents` or writes the brief: when the owner's words still allow two deliverables and lookup did not settle which, it loads `refining-requests` and asks. An `assumed:` line covers an inferred outcome, never a chosen deliverable or scope.
