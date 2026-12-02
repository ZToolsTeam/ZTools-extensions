import MacStartupCommand from './mac-command.js'

/** Windows 已并入统一 startup_manager 宿主 IPC，保留薄导出兼容历史入口引用 */
export default function WindowsStartupCommand(props: { featureCode?: string } = {}) {
  return MacStartupCommand({ featureCode: props.featureCode, platform: 'windows' })
}
