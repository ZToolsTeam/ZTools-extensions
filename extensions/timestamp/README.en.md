# Timestamp

Convert between second/millisecond Unix timestamps and formatted date text, with a built-in world clock and timezone offset converter.

## Usage

- Commands: `timestamp` (keywords such as `unix time`, `epoch`, `ms to date`, `date to timestamp`) and `world clock` (`timezone`, `utc time`, `global time`).
- Enter a timestamp or date text (such as `2026-10-12 15:30:00`) to list second and millisecond timestamps, local time, Beijing time (UTC+8), ISO 8601 (UTC), and relative time (e.g., "3 hours ago") in real time. Numbers with an absolute value smaller than 10^11 are treated as seconds; otherwise as milliseconds.
- When the input is empty, the current time is shown and refreshed every second; copying captures the value at the moment you press copy.
- Strict parsing: accepts only second/millisecond timestamps, `2024-01-31 08:00:00` (separated by `-`, `/`, `.`, or Chinese year/month/day characters, optionally with milliseconds and timezone), ISO 8601, RFC 2822, `Date#toString`, and US `12/25/2023`. Everything else (such as `abc 1` or `Oct 21`), nonexistent dates, and times outside 1970–2200 report a parse error.
- Select a converted time with the arrow keys. Press `Enter` to copy it. Press `Cmd/Ctrl+Enter` or `Cmd/Ctrl+R` to clear the input and return to the current time. To paste the result into the active app, open the action panel with `Cmd/Ctrl+K` and select the paste action.
- World Clock: open via the `world clock` command or the action panel (`⌘/Ctrl+K`). Lists common cities by default and lets you search any IANA timezone; press `Enter` to copy that zone's local time. Use the dropdown to pick a reference timezone for offset comparison, or choose "Convert Specific Time..." to compare a given timestamp across zones.

## Platforms & Requirements

- Supported: Windows, macOS
- Built into the client; no separate installation required.

## Network & Data

- Offline only; data is stored locally only.
