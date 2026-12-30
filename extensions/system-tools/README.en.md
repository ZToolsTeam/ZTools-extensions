# System Commands

Consolidate common Windows system actions—lock screen, sleep, hibernate, restart, shut down, sign out, custom power scheduling (shutdown, lock, sleep, hibernate, restart by countdown or target clock time), exact system volume and mute, dark mode, hidden files, file extensions, empty Recycle Bin, and shared keep-awake—into one list with instant `no-view` commands for high-frequency actions.

## Usage

- **Direct `no-view` Commands**: Type `lock`, `sleep`, `dark mode`, or `hidden files` in the launcher and press `Enter` to run immediately without opening a list. Destructive actions (Shut Down, Restart, Log Out, Empty Recycle Bin) always stay in the list with confirmation.
- **Browse by Category**: Open via `system tools`, `shutdown timer`, `cancel timer`, `volume`, `file extensions`, `empty trash`, or `keep screen awake`, and filter by Power & Session, Power Schedule, System Audio, or Display & Maintenance.
- **Live Toggle States**: On open, the plugin reads current states for dark mode, hidden files, file extensions, and keep awake, dynamically updating titles (e.g., "Switch to Light Mode", "Disable Keep Awake") and showing neutral grayscale state tags. Keep Awake shares global session state with the Keep Awake plugin (showing remaining time for timed sessions) and resets when ZTools exits.
- **Custom Power Scheduling (3 Quick Ways)**:
  - Type natural time expressions in the search box: e.g. `45`, `30m`, `90s`, `1h30m`, `23:30` (expands to all 5 actions), or combine with an action such as `45 lock`, `23:30 sleep`, `shutdown 1h30m`, or `restart 23:00` (1 second to 24 hours; past clock times roll to tomorrow automatically).
  - Select Lock Screen, Sleep, Hibernate, Restart, or Shut Down in Power & Session and press `Ctrl+T` to open the Custom Schedule form; press `Ctrl+E` on any scheduled preset to customize it.
  - Select "Custom Power Schedule (Countdown / Target Time)" at the top of Power Schedule.
- **Active Plan Management & Replacement Protection**:
  - Scheduled tasks run in the ZTools background process after closing the plugin, and **cancel if ZTools exits**. Shutdown/restart tasks longer than 90 seconds show a system notification 1 minute before execution.
  - Scheduling any new plan while another is active prompts a confirmation specifying which plan will be replaced (merged into one dialog for shutdown/restart).
  - Active plans appear at the top with a live countdown: `Enter` cancels, `Ctrl+Enter` postpones by 10 minutes (within the 24-hour cap), `Ctrl+E` edits in the form while preserving clock/countdown mode, and `Ctrl+R` refreshes status.
  - "Cancel Timer" cancels both the active ZTools schedule and any pending Windows CLI shutdown timer, reporting the combined outcome; press `Ctrl+Enter` to copy `shutdown.exe /a`.
- **Exact System Volume**: Type `volume 30` or `vol 30` (integer 0–100) to set exact volume; Volume Up / Volume Down adjust volume by 10%.
- **Safety & Honest Feedback**: Destructive actions require confirmation before execution with no bypass option. Any host error is displayed verbatim instead of reporting false success.

## Platforms & Requirements

- Supported: Windows (requires ZTools 1.3.4.0 or later)

## Network & Data

- Offline only; data is stored locally only.
