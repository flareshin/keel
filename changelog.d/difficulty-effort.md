### Changed

- Agent dispatch guidance picks the model and the reasoning effort separately, each from the task's difficulty, on every model. model-assign's workflow deny picks both by difficulty instead of tying `medium` to implementation and `high` to review, and its auto-mode deny invites another effort, or a stronger model than the default one, when the task calls for it. `authoring-agents` no longer starts every dispatch at `sonnet` and `medium`, and `removing-comments` picks its reviewer's effort by scope. The values the hook fills in for a call that names none are unchanged.
