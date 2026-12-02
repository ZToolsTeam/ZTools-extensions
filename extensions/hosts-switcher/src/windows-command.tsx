import MacHostsCommand from './mac-command.js'

export interface HostsSwitcherCommandProps {
  featureCode?: string
}

/** Windows 已并入统一 hosts_manager 宿主 IPC，彻底移除旧 HostsSwitcherPlugin DLL 分支 */
export default function WindowsHostsCommand(props: HostsSwitcherCommandProps = {}) {
  return MacHostsCommand({ featureCode: props.featureCode })
}
