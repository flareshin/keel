### Changed
- removing-comments runs on an explicit request to strip the comments of named files, with those files as the scope; the comment-reviewer agent takes named files in place of a review base. Files that neither the diff changes nor the request names stay out of scope.
