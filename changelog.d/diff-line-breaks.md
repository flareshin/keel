### Fixed
- The secret and boundary scans read the text of an added line after a carriage return, and every added line of a diff that holds context lines. The known-value check also reads the text after a form feed or another line separator. Both scans now use one diff parser.
