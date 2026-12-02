### Changed

- An eval run points the injected vault at an empty dir named for its own process (`keel-eval-empty-vault-<pid>` under the temp dir) and removes that dir after its runs, so two eval processes no longer share or clear each other's empty vault.
