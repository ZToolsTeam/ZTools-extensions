# Linux & HTTP Cheatsheet

Offline quick reference for common Linux command examples, HTTP status code meanings and troubleshooting steps, and default ports for common services.

## Usage

- Commands: `linux` (keywords such as `tldr`, `shell commands`, `tar`), `http status` (`status code`, `502`, `403`), and `ports` (`default ports`, `3306`, `8080`) open each category respectively; use the dropdown next to the search box to switch categories.
- Includes practical examples and option descriptions for 10 Linux command groups (`tar`, `unzip`, `find`, `lsof`, `ss`, `netstat`, `grep`, `awk`, `systemctl`, `du` / `df`); meanings, common causes, and troubleshooting steps for 13 HTTP status codes (`200`, `301`, `304`, `400`, `401`, `403`, `404`, `429`, `499`, `500`, `502`, `503`, `504`); and 12 common ports (`22`, `53`, `80`, `443`, `3306`, `5432`, `6379`, `8080`, `8848`, `9092`, `9200`, `27017`).
- Search supports command names, scenario descriptions, status code numbers, port numbers, or service names.
- Linux commands: `Enter` copies the first example, `Cmd/Ctrl+Enter` copies all examples. Status codes: `Enter` copies the troubleshooting summary, `Cmd/Ctrl+Enter` copies only the status code number. Ports: `Enter` copies the port number, `Cmd/Ctrl+Enter` copies the Linux `ss -tulpn | grep :<port>` inspection command, with corresponding macOS (`lsof`) and Windows (`netstat`) commands available in the action panel. Command examples target Linux (GNU tools); some options are unavailable on the BSD tools built into macOS. Press `Cmd/Ctrl+K` to open the action panel.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Works offline; all content is bundled inside the plugin.
