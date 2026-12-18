import '@ztools/declarative-ui'

declare module '@ztools/declarative-ui' {
  interface WorkbenchFieldItem {
    action?: {
      label: string
      icon?: unknown
      onAction: () => void | Promise<void>
    }
  }
}
