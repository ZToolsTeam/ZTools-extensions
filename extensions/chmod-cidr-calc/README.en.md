# CIDR & Chmod Calculator

Calculate IPv4 CIDR subnet masks, usable host ranges, and 32-bit binary masks, and convert between Linux `chmod` octal and symbolic permissions—completely offline.

## Usage

- Command: Calculate IPv4 CIDR subnet ranges or convert Linux `chmod` permissions (keywords such as `cidr`, `chmod`, `subnet`, `ipcalc`, `netmask`, `permissions`).
- Type directly into the search box and the mode switches automatically based on input: inputs like `755`, `rwxr-xr-x`, or `chmod 755` switch to permission calculation, while inputs containing `.` or `/` switch to CIDR calculation. You can also switch modes on the right side of the search box.
- On a CIDR result, press `Enter` to copy the usable IP range or `Cmd/Ctrl+Enter` to copy the subnet mask. On the split preview, these keys copy all subnets and the new subnet mask respectively.
- On a permission result, press `Enter` to copy the `chmod` command or `Cmd/Ctrl+Enter` to copy the octal value. Press `Enter` on a preset to load it.
- Press `Cmd/Ctrl+K` for options such as copying the network address/CIDR or symbolic permissions. Check the active app and insertion point before choosing Paste.
- CIDR supports `/0` through `/32` and defaults to `/24` when the prefix is omitted. You can also enter a subnet mask such as `192.168.1.5 255.255.255.0`, `192.168.1.5/255.255.255.0`, or the hexadecimal mask format from macOS `ifconfig` (`192.168.1.5/0xffffff00`); masks must be contiguous. IPv4 addresses must be four decimal octets without leading zeros. `/31` is counted as 2 addresses for point-to-point links and `/32` represents a single host, neither having a separate broadcast address. Usable host counts are mathematical values and do not exclude special-purpose addresses within the range.
- Displays the address classification (private, loopback, link-local, documentation, multicast, reserved, etc., based on the IANA IPv4 Special-Purpose Address Registry); classification applies only to the entered IP and does not probe reachability.
- Permissions support 3–4 digit octal values (e.g., `755`, `4755`, `1777`), 9-character symbolic strings (e.g., `rwxr-xr-x`, `rwsr-xr-x`, `rwxrwxrwt`), and `ls`-style strings with a leading file type character (e.g., `drwxr-xr-x`, optionally ending with macOS `@` / `+` or Linux `.` markers), distinguishing `s`/`S` and `t`/`T`. You can also enter `chmod 755` or `chmod -R 755`, but trailing filenames are not accepted and will report a format error. Replace `<file>` in the copied command template yourself; the plugin never executes commands.
- Warns when world-writable permissions are set. Does not evaluate ACLs, file flags, user identity, or other runtime access controls.

## Platforms & Requirements

- Supported: Windows, macOS

## Network & Data

- Works offline; all calculations run locally.
