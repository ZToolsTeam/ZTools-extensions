// 精简离线 MAC OUI 厂商前缀字典（只读匹配真实扫描到的 MAC 前 3 字节，未知返回 null）
const OUI_VENDORS: Record<string, string> = {
  // Apple
  '00:03:93': 'Apple', '00:0A:27': 'Apple', '00:0A:95': 'Apple', '00:0D:93': 'Apple',
  '00:11:24': 'Apple', '00:14:51': 'Apple', '00:16:CB': 'Apple', '00:17:F2': 'Apple',
  '00:19:E3': 'Apple', '00:1B:63': 'Apple', '00:1C:B3': 'Apple', '00:1D:4F': 'Apple',
  '00:1E:52': 'Apple', '00:1E:C2': 'Apple', '00:1F:5B': 'Apple', '00:1F:F3': 'Apple',
  '00:21:E9': 'Apple', '00:22:41': 'Apple', '00:23:12': 'Apple', '00:23:32': 'Apple',
  '00:23:6C': 'Apple', '00:23:DF': 'Apple', '00:24:36': 'Apple', '00:25:00': 'Apple',
  '00:25:4B': 'Apple', '00:25:BC': 'Apple', '00:26:08': 'Apple', '00:26:4A': 'Apple',
  '00:26:B0': 'Apple', '00:26:BB': 'Apple', '28:CF:E9': 'Apple', '3C:07:54': 'Apple',
  '40:30:04': 'Apple', '54:26:96': 'Apple', '60:03:08': 'Apple', '68:5B:35': 'Apple',
  '70:56:81': 'Apple', '78:31:C1': 'Apple', '80:E6:50': 'Apple', '88:63:DF': 'Apple',
  '98:01:A7': 'Apple', 'A4:5E:60': 'Apple', 'A8:20:66': 'Apple', 'AC:BC:32': 'Apple',
  'B8:E8:56': 'Apple', 'BC:52:B7': 'Apple', 'C8:2A:14': 'Apple', 'D0:03:4B': 'Apple',
  'DC:2B:2A': 'Apple', 'E0:AC:CB': 'Apple', 'F0:18:98': 'Apple', 'F4:5C:89': 'Apple',
  // Synology & QNAP (NAS)
  '00:11:32': 'Synology', '90:09:D0': 'Synology',
  '00:08:9B': 'QNAP', '24:5E:BE': 'QNAP',
  // Xiaomi
  '04:CF:8C': 'Xiaomi', '0C:1D:AF': 'Xiaomi', '10:2A:B3': 'Xiaomi', '14:F6:5A': 'Xiaomi',
  '18:59:36': 'Xiaomi', '28:6C:07': 'Xiaomi', '34:80:B3': 'Xiaomi', '38:A4:ED': 'Xiaomi',
  '50:64:2B': 'Xiaomi', '58:44:98': 'Xiaomi', '64:09:80': 'Xiaomi', '64:B4:73': 'Xiaomi',
  '68:DF:DD': 'Xiaomi', '74:23:44': 'Xiaomi', '78:02:F8': 'Xiaomi', '7C:1D:D9': 'Xiaomi',
  '8C:BE:BE': 'Xiaomi', '98:FA:E3': 'Xiaomi', '9C:99:A0': 'Xiaomi', 'AC:C1:EE': 'Xiaomi',
  'B0:E2:35': 'Xiaomi', 'C4:0B:CB': 'Xiaomi', 'D4:97:0B': 'Xiaomi', 'F0:B4:29': 'Xiaomi',
  'F8:A4:5F': 'Xiaomi',
  // Huawei & Honor
  '00:18:82': 'Huawei', '00:1E:10': 'Huawei', '00:25:68': 'Huawei', '00:25:9E': 'Huawei',
  '00:46:4B': 'Huawei', '04:02:1F': 'Huawei', '04:BD:70': 'Huawei', '08:19:A6': 'Huawei',
  '10:1B:54': 'Huawei', '14:B9:68': 'Huawei', '20:08:ED': 'Huawei', '24:09:95': 'Huawei',
  '28:31:52': 'Huawei', '34:6B:D3': 'Huawei', '48:46:FB': 'Huawei', '54:89:98': 'Huawei',
  '60:DE:44': 'Huawei', '70:72:3C': 'Huawei', '80:B6:86': 'Huawei', '88:CE:FA': 'Huawei',
  '9C:28:EF': 'Huawei', 'AC:E2:15': 'Huawei', 'C8:D1:5E': 'Huawei', 'E0:24:7F': 'Huawei',
  'F4:C7:14': 'Huawei',
  // TP-Link
  '00:27:19': 'TP-Link', '14:CC:20': 'TP-Link', '14:CF:92': 'TP-Link', '18:A6:F7': 'TP-Link',
  '1C:3B:F3': 'TP-Link', '30:B5:C2': 'TP-Link', '50:C7:BF': 'TP-Link', '54:C8:0F': 'TP-Link',
  '60:E3:27': 'TP-Link', '64:70:02': 'TP-Link', '74:DA:88': 'TP-Link', '84:16:F9': 'TP-Link',
  '90:F6:52': 'TP-Link', '98:DA:C4': 'TP-Link', 'A0:F3:C1': 'TP-Link', 'B0:4E:26': 'TP-Link',
  'C0:25:E9': 'TP-Link', 'D8:07:B6': 'TP-Link', 'E8:94:F6': 'TP-Link', 'F4:F2:6D': 'TP-Link',
  // Intel & Realtek & Broadcom
  '00:02:B3': 'Intel', '00:03:47': 'Intel', '00:0E:0C': 'Intel', '00:13:02': 'Intel',
  '00:15:17': 'Intel', '00:1B:21': 'Intel', '00:1E:67': 'Intel', '00:21:6A': 'Intel',
  '00:24:D7': 'Intel', '3C:A9:F4': 'Intel', '48:51:B7': 'Intel', '60:57:18': 'Intel',
  '68:05:CA': 'Intel', '7C:7A:91': 'Intel', '80:86:F2': 'Intel', '8C:8D:28': 'Intel',
  'A0:36:9F': 'Intel', 'B4:96:91': 'Intel', 'D4:3D:7E': 'Intel', 'F4:8C:50': 'Intel',
  '00:E0:4C': 'Realtek', '52:54:00': 'QEMU/KVM', '00:0C:29': 'VMware', '00:50:56': 'VMware',
  '08:00:27': 'VirtualBox', '00:15:5D': 'Microsoft Hyper-V',
  // Raspberry Pi & Espressif
  'B8:27:EB': 'Raspberry Pi', 'DC:A6:32': 'Raspberry Pi', 'E4:5F:01': 'Raspberry Pi', '28:CD:C1': 'Raspberry Pi',
  '24:0A:C4': 'Espressif', '30:AE:A4': 'Espressif', 'A4:CF:12': 'Espressif', 'C4:4F:33': 'Espressif',
  // Samsung
  '00:12:FB': 'Samsung', '00:16:32': 'Samsung', '00:1A:8A': 'Samsung', '00:1D:25': 'Samsung',
  '00:21:19': 'Samsung', '00:23:39': 'Samsung', '00:26:37': 'Samsung', '18:3A:2D': 'Samsung',
  '34:23:BA': 'Samsung', '50:01:BB': 'Samsung', '78:47:1D': 'Samsung', '84:25:DB': 'Samsung',
  'A0:82:1F': 'Samsung', 'BC:14:85': 'Samsung', 'CC:07:AB': 'Samsung', 'E4:92:FB': 'Samsung',
  // ASUS / Dell / Lenovo / HP / Netgear / Cisco / Ubiquiti / Google
  '00:11:D8': 'ASUS', '04:92:26': 'ASUS', '10:BF:48': 'ASUS', '1C:87:2C': 'ASUS',
  '2C:56:DC': 'ASUS', '38:D5:47': 'ASUS', '50:46:5D': 'ASUS', '74:D0:2B': 'ASUS',
  'AC:22:0B': 'ASUS', 'B0:6E:BF': 'ASUS', 'D8:50:E6': 'ASUS', 'F8:32:E4': 'ASUS',
  '00:14:22': 'Dell', '00:1A:A0': 'Dell', '14:FE:B5': 'Dell', '18:03:73': 'Dell',
  '24:B6:FD': 'Dell', '5C:26:0A': 'Dell', 'B8:AC:6F': 'Dell', 'F0:1F:AF': 'Dell',
  '00:06:1B': 'Lenovo', '28:D2:44': 'Lenovo', '50:7B:9D': 'Lenovo', '60:D9:C7': 'Lenovo',
  '8C:16:45': 'Lenovo', 'C8:DD:C9': 'Lenovo',
  '00:17:A4': 'HP', '00:21:5A': 'HP', '10:60:4B': 'HP', '3C:D9:2B': 'HP', '9C:8E:99': 'HP',
  '00:09:5B': 'Netgear', '00:14:6C': 'Netgear', '20:4E:7F': 'Netgear', '28:C6:8E': 'Netgear', 'C0:3F:0E': 'Netgear',
  '00:00:0C': 'Cisco', '00:1B:D5': 'Cisco', '00:26:0B': 'Cisco',
  '00:15:6D': 'Ubiquiti', '04:18:D6': 'Ubiquiti', '24:A4:3C': 'Ubiquiti', '44:D9:E7': 'Ubiquiti', '78:8A:20': 'Ubiquiti',
  '00:1A:11': 'Google', '3C:5A:B4': 'Google', '54:60:09': 'Google', 'F4:F5:D8': 'Google',
  '00:0D:3A': 'Microsoft', '28:18:78': 'Microsoft', '7C:1E:52': 'Microsoft',
  '00:1C:B0': 'H3C', '38:22:D6': 'H3C', '00:D0:F8': 'Ruijie', 'C8:3A:35': 'Tenda', 'D8:32:14': 'Tenda'
}

export function lookupOuiVendor(mac: string | null | undefined): string | null {
  if (!mac || typeof mac !== 'string') return null
  const normalized = mac.trim().toUpperCase().replace(/-/g, ':')
  const match = normalized.match(/^([\dA-F]{2}:[\dA-F]{2}:[\dA-F]{2})/)
  if (!match) return null
  return OUI_VENDORS[match[1]] ?? null
}

const PORT_SERVICE_NAMES: Record<number, string> = {
  22: 'SSH',
  80: 'HTTP',
  443: 'HTTPS',
  445: 'SMB',
  3389: 'RDP',
  5900: 'VNC',
  8080: 'HTTP-Alt',
  8443: 'HTTPS-Alt'
}

export function formatPortLabel(port: number): string {
  const svc = PORT_SERVICE_NAMES[port]
  return svc ? `${port} (${svc})` : String(port)
}
