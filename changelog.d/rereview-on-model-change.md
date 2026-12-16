### Added

- `measure/propose` without flags now notices a working-model change itself. The working model is the one that started the most main sessions in the last 14 days (top-level session files only; temp-directory projects and `<synthetic>` skipped). Each in-force `evals:` row with no passing in-window run on that model gets a `rereview` proposal naming `measure/evals/eval --model <model> <id>`. With no session observed it proposes none and says so in a new `notes` list in the output. `--model-upgrade` is unchanged (docs/DESIGN.md, Expiry).
