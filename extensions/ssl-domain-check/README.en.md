# SSL & Domain Diagnostics

Inspect the trust status, hostname match, validity period, and certificate chain of a domain's HTTPS (port 443) certificate, and query its DNS records.

## Usage

- Commands: `ssl` (also `tls`, `cert`, `dns`, `dig`, `nslookup`, `domain check`).
- Enter a domain or URL (such as `example.com`) in the search box and press `Enter` to query. Only port 443 is queried; if the URL includes another port, you will be prompted to remove it.
- Certificate results show trust verification, hostname match, TLS protocol, valid-from and expiration dates, issuer, Subject Alternative Names (SANs), SHA-256 fingerprint, and the certificate chain (up to 8 items). Certificates expiring within 14 days are marked as expiring soon. Select the certificate and press `Enter` to copy the diagnostic summary.
- DNS queries `A`, `AAAA`, `CNAME`, `MX`, and `TXT` records; filter by record type in the top dropdown, and select any record and press `Enter` to copy its value.
- Certificate and DNS checks run independently: if one fails, the other still displays normally alongside the failure reason. Queries can be canceled while in progress.

## Platforms & Requirements

- Supported: Windows, macOS
- Requires ZTools client 1.1.8.5 or later.

## Network & Data

- Certificate: the client connects directly to port 443 of the domain you enter to read the certificate.
- DNS: queries Cloudflare's DNS over HTTPS service (`cloudflare-dns.com`), which sends the domain name you entered to that service.
- No query history is saved.
