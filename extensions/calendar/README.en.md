# Local Calendar

Record and view events inside ZTools, open video meeting links from events in your browser, and export schedules as ICS calendar files.

## Usage

- Command: Search for "Local Calendar" in the launcher to open.
- Top dropdown filters: All Events (from today onward), Upcoming (within 24 hours), With Video Meeting Link, and Past Events. The search box matches title, location, notes, and calendar name; titles also support pinyin search (pinyin search is not supported under the "Upcoming" filter).
- `Enter`: Opens the meeting link in your browser if present, otherwise copies the event summary; `⌘/Ctrl+Enter`: Copies the meeting link if present, otherwise exports the event as an ICS file; `⌘/Ctrl+K`: Opens the action panel.
- `⌘/Ctrl+N` creates a new event; `⌘/Ctrl+E` exports the current list as an ICS file; reload is available in the action panel (`⌘/Ctrl+R` is intentionally unbound because it maps to the client's Reload menu shortcut on macOS); `⌘/Ctrl+C` copies the event summary; `⌘/Ctrl+Shift+Backspace` deletes an event (requires confirmation and cannot be undone). You can also copy the list as ICS text from the action panel.
- Creating an event requires a title, date (`YYYY-MM-DD`), and start/end times (`HH:MM`); for multi-day events, write the end time as `YYYY-MM-DD HH:MM`. Meeting links accept only `http` or `https` URLs, automatically prepending `https://` if no scheme is given.
- Events are stored in the client's local database and neither read from nor write to system calendars (such as Apple Calendar or Outlook). Up to 500 events are loaded at a time; if exceeded, the status bar notifies you.
- If loading fails, the reason is shown while keeping the previous list; choose "Reload Events" in the action panel to retry (or press `Enter` directly when the list is empty).

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- The plugin itself works offline and stores events locally only; "Join Video Meeting" opens the event's meeting URL in your system browser.
