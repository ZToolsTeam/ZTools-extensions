# JWT & URL Inspector

Inspect JWT headers, payloads, and time claims offline, verify or sign HS256 signatures, and parse URLs and query parameters.

## Usage

- **Commands**: `jwt`, `token`, `url`, `urlencode`, `urldecode`, `querystring`.
- **Mode Switching**: Switch between JWT and URL modes using the dropdown on the right of the search box, then paste content into the search box to inspect (JWTs may include a `Bearer ` prefix). In JWT mode, "Re-read Token from Clipboard" in the action panel reads the clipboard and automatically switches modes based on its content.
- **JWT Inspection**: Select the overview row and press `Enter` to copy Payload JSON or `⌘/Ctrl+Enter` to copy Header JSON. Time status updates every second; "Not expired" describes only the time claims and does not guarantee signature or authorization validity. `exp` / `nbf` / `iat` are parsed in seconds—values that appear to be in milliseconds are flagged as invalid time claims.
- **Signature Verification**: Copy the secret to your clipboard first, then press `⌘/Ctrl+K` on the overview row and choose "Verify HS256 Signature with Clipboard Secret". Spaces inside the secret are included verbatim; re-verify after modifying the token.
- **Signing JWTs**: In JWT mode, choose "Sign JWT" in the action panel, enter the Payload, Header, and secret, and press `⌘/Ctrl+Enter` to sign and copy. Only HS256 is supported; `crit` and `b64` extensions are not supported, no expiration claim is added automatically, and secrets are never saved. If copying fails, the form stays open for retry.
- **URL Inspection**: Supports full URLs, host/path strings, and query strings such as `?a=1` or `a=1&b=2`. Press `Enter` to copy the full URL (preserving encoding) or `⌘/Ctrl+Enter` to copy Query parameters as JSON (duplicate keys are preserved as arrays). Queries are decoded once for read-only preview.
- **Security Notes**: A matching signature proves only that the token matches the supplied secret—it does not verify issuer, audience, or authorization policies. Inputs render verbatim as plain text and are never loaded as Markdown images or links.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Offline only; all data stays on your device.
