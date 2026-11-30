# Regex & Cron Toolkit

Quick reference for common regular expressions, live regex pattern testing, and Cron expression parsing.

## Usage

- Commands: `regex` (`regex presets`, `common regex`), `regex test` (`regex tester`, `test regex`), and `cron` (`crontab`, `cron parser`, `cron schedule`). All three commands open the same workbench and can be switched via the top dropdown.
- Common Regex: 9 presets covering Chinese ID numbers, mobile phone numbers, Unified Social Credit Codes, license plates, landline numbers, bank card numbers, IPv4 addresses, port numbers, and email addresses, with matching and non-matching examples. `Enter` copies the pattern, `Cmd/Ctrl+Enter` (or `Cmd/Ctrl+T`) loads it into the tester, and `Cmd/Ctrl+C` copies the `/pattern/flags` notation.
- Regex Tester: Enter a pattern in the search box (supports `/pattern/flags`; defaults to `g` when flags are omitted), press `Enter` to edit the test text, and view every match and capture group on the right; `Cmd/Ctrl+Enter` copies the pattern. Matching stops automatically after 1 second; pattern length is capped at 2,000 characters, test text at 50,000 characters, and displayed matches at 200.
- Cron: Parses 5-field and 6-field Cron expressions and calculates the next 5 run times (in your local timezone; Quartz day numbering and `L`/`W`/`#` modifiers are not supported). 5-field uses Linux syntax (`minute hour day month weekday`), and 6-field uses Spring syntax with leading seconds. `Enter` copies the expression and `Cmd/Ctrl+Enter` copies the next 5 run times; common templates below can be calculated directly.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Works offline; no data is saved.
