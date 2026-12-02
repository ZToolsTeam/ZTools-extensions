# SSH & Dev Proxy Helper

Read host aliases from your local SSH config to connect or start local port forwarding in a terminal, inspect and update proxy settings in Git and NPM user configs, or open a new terminal with proxy environment variables set.

## Usage

- Commands: `ssh` (also `proxy`, `ssh hosts`, `dev proxy`); proxy only: `toggle proxy`, `terminal proxy`; port forwarding: `port forward`, `ssh tunnel`.
- The host list comes from explicit `Host` aliases in your SSH config and its `Include` files (wildcard rules are not listed individually). Only config files are read—private key contents are never read. Config locations:
  - Windows: `%USERPROFILE%\.ssh\config`, system-wide `%ProgramData%\ssh\ssh_config`
  - macOS: `~/.ssh/config`
- Select a host and press `Enter` to connect in a new terminal, or `⌘/Ctrl+Enter` to start local port forwarding (these two actions are swapped when opened via `port forward`). Use `⌘/Ctrl+K` to copy the connection command. Port forwarding listens only on `127.0.0.1` and stays active while the terminal remains open; press `Ctrl+C` to stop it.
- Git and NPM proxy: set a local HTTP proxy port or clear the proxy. Before writing, a diff preview is shown for confirmation, the original file is backed up, and the file is read back to verify. Switch to "Modified Backups" in the top dropdown to preview and restore previous configs. Only the user config files listed in the UI are modified; repository-level configs or environment variables may still override them.
- Proxied new terminal: opens a new terminal window with proxy environment variables set; already open terminals are unaffected. The plugin does not start your proxy software for you.
- macOS opens connections in the Terminal app. Windows uses the built-in OpenSSH client (`System32\OpenSSH\ssh.exe`), prompting you to install it via "Settings > System > Optional features" if missing; modifying the Git proxy requires Git for Windows to be installed.
- If reading or updating fails, the actual error reason is shown without pretending changes took effect.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools client 1.1.8.5 or later.
- Windows implementation is pending verification on a physical machine; behavior may vary across different terminal environments, proxy tools, and Git configurations.

## Network & Data

- The plugin itself makes no network requests; SSH connections and port forwarding are performed by the system `ssh` client in your terminal against your configured hosts.
- Backups created before modifying Git or NPM configs are stored locally.
