export type GitHelperMode = 'emergency' | 'commit' | 'gitignore'

export type ShellSyntax = 'powershell' | 'posix'

export interface GitEmergencyStep {
  title: string
  cmd: string
  explain: string
}

export interface GitEmergencyItem {
  id: string
  title: string
  category: 'commit' | 'branch' | 'merge' | 'reset' | 'stash' | 'tag'
  categoryLabel: string
  tags: string[]
  pinyinKeywords: string[]
  safetyLevel: string
  safetyKind?: 'safe' | 'caution' | 'danger'
  difficulty: string
  primaryCommand: string
  steps: GitEmergencyStep[]
  principle: string
  dangerWarning?: string
  minGitVersion?: string
}

export interface CommitTypeItem {
  type: string
  chineseMeaning: string
  description: string
  examples: string[]
}

export interface ConventionalCommitOptions {
  type: string
  scope?: string
  subject: string
  body?: string
  footer?: string
  breaking?: boolean
  breakingDescription?: string
  shellSyntax?: ShellSyntax
}

export interface ConventionalCommitResult {
  isValid: boolean
  header: string
  message: string
  gitCommand: string
  shellSyntax: ShellSyntax
  validationHint?: string
}

export interface GitignoreStackTemplate {
  id: string
  name: string
  category: string
  keywords?: string[]
  rules: string[]
}

export interface GitignoreMergeResult {
  mergedContent: string
  addedRulesCount: number
  skippedDuplicatesCount: number
  changed: boolean
}

export type GitignoreWriteResult =
  | { status: 'canceled' }
  | {
      status: 'created' | 'merged' | 'unchanged'
      filePath: string
      addedRulesCount: number
      skippedDuplicatesCount: number
    }
