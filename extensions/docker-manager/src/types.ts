export type ContainerStatusFilter = 'all' | 'running' | 'exited'
export type DockerPlatform = 'win32' | 'darwin' | 'other'
export type DockerFailureCode =
  | 'DOCKER_CLI_NOT_FOUND'
  | 'DOCKER_DAEMON_OFFLINE'
  | 'DOCKER_PERMISSION_DENIED'
  | 'DOCKER_REMOTE_CONTEXT'
  | 'DOCKER_INVALID_CONTEXT'
  | 'DOCKER_CONTEXT_ENDPOINT_UNAVAILABLE'
  | 'DOCKER_REQUEST_TIMEOUT'
  | 'DOCKER_REQUEST_CANCELLED'
  | 'DOCKER_OUTPUT_TOO_LARGE'
  | 'DOCKER_SERVICE_STOPPED'
  | 'DOCKER_OPERATION_IN_PROGRESS'
  | 'DOCKER_DAEMON_INVALID_IDENTITY'
  | 'DOCKER_TOO_MANY_SESSIONS'
  | 'DOCKER_SESSION_EXPIRED'
  | 'DOCKER_CONTEXT_CHANGED'
  | 'DOCKER_CONTAINER_NOT_IN_LIST'
  | 'DOCKER_CONTAINER_STATE_UNVERIFIABLE'
  | 'DOCKER_CONTAINER_STATE_CHANGED'
  | 'DOCKER_CONTAINER_STATE_UNSUPPORTED'
  | 'DOCKER_CONTAINER_STATE_UNCONFIRMED'
  | 'DOCKER_INVALID_CONTAINER_LIST'
  | 'DOCKER_REMOVE_NOT_STOPPED'
  | 'DOCKER_CLIENT_UPGRADE_REQUIRED'
  | 'DOCKER_UNKNOWN'
export interface DockerFailure {
  code: DockerFailureCode
  /** 若存在与当前语言匹配且来自外部/旧宿主的精准文案（无 hostCode），优先保留展示；已知 hostCode 则按当前语言实时翻译 */
  customMessage?: string
  /** 仅用于 DOCKER_UNKNOWN 或附加详情的兜底文案 */
  fallbackMessage?: string
  /** 远程上下文名（用于 DOCKER_REMOTE_CONTEXT） */
  context?: string
  /** 容器当前状态（用于 DOCKER_CONTAINER_STATE_UNCONFIRMED） */
  state?: string
}
export interface ContainerSummary {
  id: string; name: string; image: string; state: string; status: string; ports: string; createdAt: string
  cpu: string | null; memory: string | null
}
export interface DockerSnapshot { sessionId: string; context: string; containers: ContainerSummary[]; statsError: string | null }
export interface DockerLogs { stdout: string; stderr: string }
export const isStopped = (c: ContainerSummary) => ['created', 'exited', 'dead'].includes(c.state)
