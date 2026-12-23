### Changed

- `keel test` names who still holds the command's output when it ends with exit 8 (the output stayed open and silent): a second stderr line lists each process that has the output open for writing, with pid and file descriptors, or says that no process does. It reads `/usr/sbin/lsof` once, on that failure path only, and says the holders are unknown when lsof cannot run.
