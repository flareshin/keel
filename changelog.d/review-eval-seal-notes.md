### Changed
- review-eval also seals each review from the notes vault the overlay declares and from Claude memory (`<config dir>/projects/*/memory`), for Bash and the file tools, and `past_seal` lists citations of those dirs; the report's `seal` now carries `sealed_dirs`, and `--regrade` still reads raw dirs that recorded one `sealed_dir`.
