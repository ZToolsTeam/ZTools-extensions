# Docker Container Manager

Inspect local Docker container status, port mappings, and CPU/memory snapshots; start, stop, and restart containers; read the last 100 log lines; and remove stopped containers after confirming a checklist.

## Usage

- Commands: View all local Docker containers, port mappings, and recent logs (keywords such as `docker`, `containers`, `docker ps`), plus "Filter running containers and inspect CPU and memory usage" (`running containers`, `docker stats`) and "List and remove stopped containers after confirmation while keeping volumes" (`clean containers`, `prune docker`), which pre-filter for running or stopped containers upon opening.
- Selecting a container: If it is running and maps a common web port (`80`, `443`, `3000`, `8080`, etc.), `Enter` opens the corresponding local address in your browser; otherwise `Enter` opens logs. `⌘/Ctrl+Enter` starts or stops the container; `⌘/Ctrl+K` provides View Logs, Restart Container, and Copy Full Container ID.
- Resource metrics are single-point snapshots taken on refresh; read failures display the error reason rather than substituting zero values. Logs display stdout and stderr separately.
- **Clean Stopped Containers** displays a checklist first and, after confirmation, removes stopped containers one by one (up to 100 per batch) without removing images, mounted volumes, or host directories. Writable container layers are permanently deleted, so back up any data you need beforehand.
- You can click **Cancel** while an operation is running. After a failure, cancellation, or timeout, the container list refreshes to show the actual state; unconfirmed operations never report success.
- Requires Docker Desktop to be installed and running (on macOS, Colima or OrbStack with the Docker CLI and a local socket also works). The plugin uses your current Docker context without modifying Docker configuration; remote TCP/SSH contexts must be switched back to a local context in Docker first.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.5 or later.

## Network & Data

- Does not access the internet: communicates with the local Docker engine via the local Docker CLI (Unix socket or Windows named pipe).
- "Open Service Webpage" simply opens the container's locally mapped URL in your browser, such as `http://localhost:8080`.
