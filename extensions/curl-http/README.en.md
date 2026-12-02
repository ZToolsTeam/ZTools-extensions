# Lightweight HTTP Client

Parse cURL commands copied from browser developer tools, send HTTP requests to inspect responses, or convert requests into Fetch, Axios, Python Requests, or Go code snippets.

## Usage

- Command: Type `curl`, `http`, `api`, `fetch`, or `rest client` in the launcher to open.
- Paste a cURL command or an `http` / `https` URL into the search box, or load it from the clipboard via the action panel. Recognizes `-X`, `-H`, `-d` / `--data*`, `--json`, `-b`, `-u`, `-A`, `-e`, `-G`, `-I`, and `--url` flags, as well as multiline line continuations using bash `\`, cmd `^`, or PowerShell backticks. Works with both "Copy as cURL (bash)" and "Copy as cURL (cmd)" from browser developer tools (including bash `$'...'` and cmd `^"` escapes). Unsupported flags such as proxies, timeouts, or certificate-skip options do not take effect and are listed in the UI; flags that read local files (`-d @file`, `-F` form uploads, `-T`) are not supported.
- Select the code generation language from the top dropdown: JavaScript Fetch, TypeScript Axios, Python Requests, or Go `net/http`.
- `Enter`: Send the request and view the status code, duration, and response body on the right (JSON is automatically formatted); `⌘/Ctrl+Enter`: Copy the generated code snippet; `⌘/Ctrl+K`: Open the action panel to copy the response body.
- Supports `GET`, `HEAD`, `POST`, `PUT`, and `DELETE` requests only. `DELETE` and `PUT` require confirmation before sending, and `DELETE` requests cannot include a request body; for other methods, copy the generated code and run it externally. Request timeout is 10 seconds, and maximum request body size is 768 KB. Connection-level headers such as `Connection` and `Content-Length` are handled automatically by the client and stripped before sending, and `Host` cannot be customized. Only the response body is shown (response headers are not displayed); bodies larger than 5 MB are truncated.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Sends requests only to the URL you enter, executed through the client. The plugin does not save requests or responses.
