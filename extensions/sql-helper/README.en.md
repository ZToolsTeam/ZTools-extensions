# SQL Formatter & Converter

Perform SQL formatting, MyBatis log parameter verification, and `CREATE TABLE` field model generation locally in the client. Does not connect to any database or execute the input SQL.

Search `format sql`, `mybatis`, or `ddl to entity` to jump directly to the corresponding tool. Press `Enter` to load from the clipboard, or `⌘/Ctrl+Enter` to open the multiline editor; inside the editor, select the SQL dialect and press `⌘/Ctrl+Enter` to generate results. The search box filters output formats only; press `Enter` to copy the current result, and `Esc` to cancel editing. Each of the three tools retains its own input during the current session.

- **Format & Minify**: Adjusts only whitespace between lexical tokens while preserving casing, identifiers, strings, and comments. Line comments and existing line breaks in PostgreSQL are preserved, so minified output is not guaranteed to be a single line. This is not a database syntax validator.
- **MyBatis**: Paste the complete `Preparing` and `Parameters` lines from the same call. Mismatched counts, multiple log groups, continuation lines, unrecognized types, or ambiguities stop processing. Replaces only `?` placeholders in code while skipping strings and comments. Output is for verification reference only; logs have no lossless escaping protocol and are not an exact substitute for JDBC parameter binding. Dates, timezones, and custom types in particular require manual verification.
- **DDL Models**: Processes one table at a time, splitting fields by parenthesis depth and quotes, supporting single-line and multiline declarations, common types, and table-level primary keys. Generates TypeScript interfaces, Go structs with JSON/GORM column tags, and Java classes without Lombok. Actual field types depend on the SQL dialect and driver; generated output is an editable model skeleton, not a database migration validator. Unknown types are flagged clearly, and unrecognized structures do not produce partial output.
- `bigint` and exact decimals avoid precision loss via JavaScript `number`; nullable fields use `| null` in TS and pointers in Go. MySQL `tinyint(1)` / `BOOL` still map as integers, and `TIME` maps as a duration string. SQLite integers are treated as 64-bit; non-integer primary keys in regular tables remain nullable, while `INTEGER` rowid, `STRICT`, and `WITHOUT ROWID` tables are handled specifically.
- Column names that cannot be reliably represented in Go JSON/GORM tags (such as commas, semicolons, quotes, backslashes, or a standalone `-`) block generation; use explicit field aliases first. JSON key names are never silently altered and extra ORM settings are not injected.

Supports MySQL default backslash escaping, PostgreSQL standard strings, and SQLite lexical modes. When using different settings such as MySQL `NO_BACKSLASH_ESCAPES` / `ANSI_QUOTES` or PostgreSQL with `standard_conforming_strings` disabled, do not interpret literals directly with default mode. Vendor-specific extensions, stored procedures, and full constraint validation are outside the scope of field model extraction.

Input is limited to 256 KiB, up to 50,000 SQL tokens, 64 levels of parentheses, 500 MyBatis parameters, and 1,000 model columns. Failures display the reason; invalid edits do not overwrite existing valid content, and invalid clipboard input clears old output so stale results are not copied by mistake.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Offline only; data is stored locally only.

## Build & Verification

Run from the plugin repository root:

```sh
node scripts/build-declarative.mjs sql-helper
node --test extensions/sql-helper/tests/*.test.mjs
```

Tests use Node 22's built-in SQLite to execute synthetic SQL in an in-memory database and verify table structures, and the project TypeScript compiler checks generated models. When Go/JDK toolchains are present, tests also compile Go/Java code and verify Go JSON serialization; if a toolchain is missing, uncovered diagnostics are reported and must be verified in an environment with those toolchains before release. Tests never access user databases.

Lexical and type references: [PostgreSQL Lexical Structure](https://www.postgresql.org/docs/current/sql-syntax-lexical.html), [MySQL String Literals](https://dev.mysql.com/doc/refman/8.4/en/string-literals.html), [MySQL Numeric Types](https://dev.mysql.com/doc/refman/8.4/en/numeric-type-syntax.html), [SQLite CREATE TABLE](https://www.sqlite.org/lang_createtable.html), [MyBatis Logging Implementation](https://github.com/mybatis/mybatis-3/blob/master/src/main/java/org/apache/ibatis/logging/jdbc/BaseJdbcLogger.java).
