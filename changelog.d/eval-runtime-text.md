### Fixed
- A push or commit after an `eval` whose text is only known at run time (`eval "$X"`, `eval "$(cat file)"`) or after a zsh `function name { … }` definition is denied unless it names its repository with `git -C /abs`.
