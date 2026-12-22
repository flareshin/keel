### Changed

- Agent dispatch guidance picks the model and the reasoning effort separately, each from the task's difficulty, on every model. model-assign's workflow deny no longer ties `medium` to implementation and `high` to review, and its auto-mode deny calls the values it names fallbacks. `authoring-agents` no longer starts every dispatch at `sonnet` and `medium`, and `removing-comments` picks its reviewer's effort by scope. The values the hook fills in for a call that names none are unchanged.
