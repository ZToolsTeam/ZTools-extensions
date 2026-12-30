# Table Format Converter

Convert tabular text from the clipboard or a text file offline. The plugin does not connect to databases. For Excel, copy cells first. Direct `.xlsx` import is unavailable.

The plugin reads the clipboard on open. Type a full format name such as JSON or CSV to put it first. Select a valid result and press `Enter` to copy, `Cmd/Ctrl+Enter` to paste into the active application, or `Cmd/Ctrl+S` to save a file. The preview shows up to 100 lines and 30,000 characters without limiting the copied output.

Choose “Edit Source” in the `Cmd/Ctrl+K` action panel to modify the text, input format, or SQL table name. The header dropdown applies to CSV, TSV, Markdown, HTML, and 2D JSON arrays. JSON object arrays and SQL use their own column names.

- Supports CSV, TSV, JSON arrays of objects or 2D arrays, Markdown tables, HTML text tables, and a single SQLite `INSERT INTO ... (columns) VALUES (...)` statement.
- CSV/TSV preserves line breaks inside quotes, spaces, empty strings, and trailing empty columns; mismatched quotes or inconsistent column counts halt conversion. Empty or duplicate headers are automatically named and flagged to prevent overwriting columns.
- JSON output preserves nested objects, arrays, strings, booleans, `null`, and missing keys in object arrays. Text columns convert only numbers that can round-trip safely and lowercase `true`/`false` to numbers or booleans; long integers, leading zeros, `-0`, and numbers with spaces remain strings. Bare numbers exceeding precision limits, `-0`, and duplicate keys in JSON input raise errors—quote exact numbers beforehand.
- CSV, TSV, Markdown, and HTML are plain-text tables and do not carry JSON types. On output, nested values become JSON strings, while `null` and missing keys render as empty cells; use JSON to preserve full types. Spreadsheet software may still interpret CSV values according to its own rules.
- Markdown input supports short GFM delimiter rows (such as `|-|-|` or `|:-:|`). Markdown output encodes formatting characters (`| * _ ` [ ]`) as numeric entities; only cells resembling URLs or email addresses additionally escape `. : @ ( )` to avoid auto-linking, leaving ordinary decimals and times untouched.
- HTML accepts only a single complete text table, supporting common inline tags, `<br>`, numeric entities, and `amp`/`lt`/`gt`/`quot`/`apos`/`nbsp`. Merged cells, nested or multiple tables, images, and other unsupported elements report explicit errors instead of being silently ignored.
- SQL input uses SQLite literals. Functions, expressions, comments, trailing statements, and MySQL backslash escapes are unsupported. Output supports SQLite, MySQL, and PostgreSQL with optional table creation statements. The plugin never executes SQL.

Read failures retain the previous input and show an error; parse failures retain the raw text for editing and retry. An empty clipboard clears old results without inserting sample data. If one output format fails, other formats remain available.

A single input is limited to 2,000,000 characters, 1,000 columns, 50,000 rows, and 200,000 cells; each output must stay within the 8 MiB clipboard limit. Output budgets are checked row by row, prompting you to split input if exceeded. Markdown column alignment pads up to 80 characters without truncating cell contents.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Offline only; data is stored locally only.

## Development Checks

Run from the plugin repository root:

```sh
node scripts/build-declarative.mjs table-converter
node --test extensions/table-converter/tests/*.test.mjs
```

The UI uses a list paired with live output previews and declarative forms for editing. Copy, paste, and error-feedback tests run in the declarative SDK runtime with a mocked host without touching the system clipboard.
