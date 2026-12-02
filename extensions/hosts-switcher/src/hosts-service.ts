/**
 * Hosts 管理服务统一出口：双端均走 `hosts_manager` 专用宿主 IPC，彻底移除旧 HostsSwitcherPlugin DLL 调用。
 */
export * from './mac-service.js'
export * from './mac-model.js'
