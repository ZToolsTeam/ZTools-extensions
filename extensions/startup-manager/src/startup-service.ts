/**
 * 启动管理服务统一出口：双端均走 `startup_manager` 专用宿主 IPC，彻底移除旧 StartupManagerPlugin DLL 调用。
 */
export * from './mac-service.js'
