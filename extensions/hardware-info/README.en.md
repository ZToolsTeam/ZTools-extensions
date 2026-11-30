# Hardware Info

Inspect your computer's CPU model and load, physical memory, OS version, disk capacity, displays, and power status, view rule-based estimates for 4 common usage scenarios, and copy a hardware configuration report in Markdown, JSON, or TXT format.

- **Architecture**: Built with `@ztools/declarative-ui` view descriptors using Layout 1 (single-column list + right detail pane).
- **Data Sources**: Uses generic host system APIs (`system_get_hardware_summary`, `get_system_info`, `system_get_cpu_usage`, `system_get_memory_usage`, `system_get_battery_status`, `screen_get_all_displays`, `system_list_volumes`) without native DLL dependencies.
- **Read Failures**: If any API fails, the affected field displays a read-failure state with an error prompt instead of substituting default values; load headroom and scenario estimates are calculated only when all required data is available.
- **Power Status**: Displays "No battery" only when the system explicitly reports no battery; unknown charge level (system reports `255`) displays "Unknown charge" or "Battery status unknown"; read failures display a power status error with the reason.
- **Disk Capacity**: When some volumes fail to read, readable volumes are still shown while the status bar and report note partial volume read failure along with the reasons.
- **Capacity Units**: Memory uses binary units (1024-based). Disk capacity uses decimal units (1000-based) on macOS (matching Finder and About This Mac) and binary units (1024-based) on Windows (matching File Explorer). Volumes sharing an APFS container are counted only once in the total.
- **CPU Load**: Sampled twice ~0.4 seconds apart to show load over that interval; the host reports only the average since the previous read, so a single read may reflect a long-term average.
- **Actions**: Top bar actions "Refresh" and "Copy Markdown Report" apply to the whole machine; individual selected items can copy a summary or detailed specs; the "Export Hardware Report" dropdown copies Markdown, JSON, or TXT.
- **Load Headroom**: Defined as the smaller unused percentage of CPU and memory, i.e., `100 - max(CPU usage, memory usage)`, and does not indicate hardware lifespan or fault status. Exported as `loadHeadroomPercent` in JSON (`null` if either usage metric is missing).
- **Scenario Estimates**: Rule-based estimates using only thread count and memory capacity, with disk free space used solely as a storage warning. No benchmarks are run, and software compatibility, game frame rates, or model inference speeds are not guaranteed. JSON reports mark `assessment.performanceMeasured: false` to distinguish estimates from measurements.
- **Not Provided**: Temperature/fan sensors, GPU, motherboard, memory SPD, and disk SMART data (no cross-platform host APIs are available yet).

## Platforms & Requirements

- Supported: Windows, macOS
- Requires client version 1.1.8.3 or later.
- Windows implementation is pending physical-device verification.

## Network & Data

- Offline only; all data stays on your device.
