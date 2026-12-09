### Added

- Every `/lens-review` report now ends its score section with a `Score relay` line that tells the calling agent to give the owner the total plus a table of every lens score (lowest first, full marks included), each severity in words with its cost and whether it blocks the merge in this round, and a plain explanation of each deduction. An incomplete review tells the caller to name the lens that did not run or the finding left unverified. The `Score:` and `Lens scores` lines keep their format, so the score log and rescoring read them unchanged.
