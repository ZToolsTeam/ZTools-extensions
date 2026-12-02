# Recent IDE Projects

Search `projects` or `recent projects` in ZTools to view local folders and workspaces recently opened across supported editors in one place.

- `Enter`: Open the project in the editor recorded for that entry.
- `⌘/Ctrl+Enter`: Open the project folder in terminal (workspace files use their parent directory).
- Action panel: Copy project path or Git branch.
- Top dropdown: Filter by VS Code family or JetBrains; search matches project name, path, editor, and branch.
- "Hide Invalid Projects" affects only the current list and can be toggled back anytime without deleting editor history or project files.

## macOS

Reads local history saved in default configuration locations for VS Code, VS Code Insiders, Cursor, Trae, Windsurf, and JetBrains. Supports VS Code-family SQLite recent project records as well as newer shared history databases, and JetBrains `recentProjects.xml`. Custom `--user-data-dir` locations are not scanned automatically.

Recent standalone files are not listed as projects; remote projects cannot be opened as local paths, and the scan reports how many were skipped. History entries without saved timestamps do not show a fabricated "just opened" time. Git branch detection covers worktrees and project subdirectories.

Read failures display the source and error reason instead of appearing as having no projects. Opening checks both the path and the corresponding editor: missing paths, uninstalled editors, or system rejections report an error. Once launched, the editor itself may still prompt for project loading or workspace trust.

Both scanning and opening can be canceled; already launched editors or terminal windows are not force-closed.

## Windows

Reads the same editors and history formats as macOS: editor configs reside under `%APPDATA%` (`%APPDATA%\JetBrains` for JetBrains), and newer shared history databases reside in the user directory. When opening a project, it searches common installation paths (`%LOCALAPPDATA%\Programs`, Program Files, and JetBrains subdirectories therein) and launches the editor executable directly without going through a command shell; if missing, it reports that no installation location was found. "Open in Terminal" launches Command Prompt with the project directory as its working directory; network share paths are temporarily mapped to a drive letter, and paths containing `& | < > ^ % !` are rejected.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools client 1.1.8.5 or later.
- Windows implementation is pending verification on a physical machine.
