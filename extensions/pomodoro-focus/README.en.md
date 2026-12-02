# Pomodoro & Countdown

25-minute Pomodoro focus timer paired with locally saved countdowns for important events, paydays, launch dates, and deadlines.

## Usage

- Commands: `pomodoro`, `focus`, `countdown`; `start focus` (`start pomodoro`) immediately starts a focus round while keeping any active or paused timer; `new countdown` (`add countdown`) opens the creation form directly.
- Select the Pomodoro item and press `Enter` to start, pause, or resume, or `Cmd/Ctrl+Enter` to cancel the active timer.
- Each 25-minute focus session automatically transitions into a 5-minute short break, or a 15-minute long break after every 4 completed rounds; when a break ends, start the next round manually.
- Timing is managed by the ZTools client and continues after you leave the plugin page; reopening ZTools restores state from the target end time and settles only the current elapsed round without backfilling extra focus counts. Notifications do not fire while the client is closed.
- Click "New Countdown" at the top to enter a title, date (`YYYY-MM-DD`), and category (Work, Finance, Life), with optional monthly recurrence that automatically adapts to 28-, 29-, 30-, and 31-day months. Press `Enter` on a countdown to edit, `Cmd/Ctrl+Enter` to copy a days-remaining summary, or use `Cmd/Ctrl+K` to delete (asks for confirmation).
- Storage read errors display a warning and preserve existing records instead of treating the state as a first launch; if countdowns were modified in another window, refresh before making changes.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools 1.1.8.5 or later.
- Sends system notifications when focus and break timers finish; visibility depends on your OS notification permissions and Do Not Disturb settings.

## Network & Data

- Works offline; data stays strictly on your local device.
