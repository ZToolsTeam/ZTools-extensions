import type {
  CommitTypeItem,
  ConventionalCommitOptions,
  ConventionalCommitResult,
  GitEmergencyItem,
  GitignoreMergeResult,
  GitignoreStackTemplate,
  ShellSyntax
} from './types.js'
import { GIT_HELPER_MESSAGES, t } from './i18n.js'

type GitHelperKey = keyof (typeof GIT_HELPER_MESSAGES)['zh-CN']

interface EmergencyStepSpec {
  titleKey: GitHelperKey
  cmd?: string
  powershellCmd?: string
  cmdKey?: GitHelperKey
  explainKey: GitHelperKey
}

interface EmergencySpec {
  id: string
  category: GitEmergencyItem['category']
  titleKey: GitHelperKey
  categoryKey: GitHelperKey
  tagsKey: GitHelperKey
  pinyinKeywords: readonly string[]
  safetyKind: 'safe' | 'caution' | 'danger'
  safetyKey: 'safetySafe' | 'safetyCaution' | 'safetyDanger'
  diffKey: 'diffBeginner' | 'diffMedium' | 'diffExpert'
  primaryCommand: string
  powershellPrimaryCommand?: string
  steps: readonly EmergencyStepSpec[]
  principleKey: GitHelperKey
  dangerWarningKey?: GitHelperKey
  minGitVersion?: string
}

interface CommitTypeSpec {
  type: string
  meaningKey: GitHelperKey
  descKey: GitHelperKey
  exampleKeys: readonly GitHelperKey[]
}

interface GitignoreSpec {
  id: string
  name?: string
  nameKey?: GitHelperKey
  catKey: GitHelperKey
  keywords?: readonly string[]
  rules: readonly string[]
}

/**
 * 自动检测当前宿主平台对应的默认终端语法：
 * Windows -> PowerShell；macOS / Linux -> POSIX (Bash / zsh)
 */
export function detectDefaultShellSyntax(): ShellSyntax {
  const nav = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator
  const platformText = `${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`.trim()
  if (platformText) {
    if (/Mac|Linux|X11|Unix/i.test(platformText) && !/Win/i.test(platformText)) {
      return 'posix'
    }
    if (/Win/i.test(platformText)) {
      return 'powershell'
    }
  }
  const proc = (globalThis as { process?: { platform?: string } }).process
  if (proc?.platform === 'win32') return 'powershell'
  return 'posix'
}

export function getShellDisplayName(shellSyntax: ShellSyntax): string {
  return shellSyntax === 'powershell' ? t('shellNamePowerShell') : t('shellNamePosix')
}

const EMERGENCY_SPECS: readonly EmergencySpec[] = [
  {
    id: 'undo-last-commit-keep-changes',
    category: 'commit',
    titleKey: 'emUndoTitle',
    categoryKey: 'emUndoCat',
    tagsKey: 'emUndoTags',
    pinyinKeywords: ['chexiao', 'chexiaotijiao', 'huitui', 'huigun'],
    safetyKind: 'caution',
    safetyKey: 'safetyCaution',
    diffKey: 'diffBeginner',
    primaryCommand: 'git branch backup/before-undo && git reset --soft HEAD~1',
    powershellPrimaryCommand: 'git branch backup/before-undo; if ($?) { git reset --soft HEAD~1 }',
    steps: [
      {
        titleKey: 'emUndoStep1Title',
        cmd: 'git branch backup/before-undo && git reset --soft HEAD~1',
        powershellCmd: 'git branch backup/before-undo; if ($?) { git reset --soft HEAD~1 }',
        explainKey: 'emUndoStep1Explain'
      },
      {
        titleKey: 'emUndoStep2Title',
        cmd: 'git reset --mixed HEAD',
        explainKey: 'emUndoStep2Explain'
      }
    ],
    principleKey: 'emUndoPrinciple',
    dangerWarningKey: 'emUndoWarning',
    minGitVersion: 'Git 2.0+'
  },
  {
    id: 'amend-missing-file-or-message',
    category: 'commit',
    titleKey: 'emAmendTitle',
    categoryKey: 'emAmendCat',
    tagsKey: 'emAmendTags',
    pinyinKeywords: ['loutiwangjian', 'xiugaibeizhu', 'amend', 'zhuijia'],
    safetyKind: 'caution',
    safetyKey: 'safetyCaution',
    diffKey: 'diffBeginner',
    primaryCommand: 'git status --short',
    steps: [
      {
        titleKey: 'emAmendStep1Title',
        cmdKey: 'emAmendStep1Cmd',
        explainKey: 'emAmendStep1Explain'
      },
      {
        titleKey: 'emAmendStep2Title',
        cmd: 'git branch backup/before-amend && git commit --amend --no-edit',
        powershellCmd: 'git branch backup/before-amend; if ($?) { git commit --amend --no-edit }',
        explainKey: 'emAmendStep2Explain'
      }
    ],
    principleKey: 'emAmendPrinciple',
    dangerWarningKey: 'emAmendWarning'
  },
  {
    id: 'recover-deleted-branch-or-hard-reset',
    category: 'reset',
    titleKey: 'emRecoverTitle',
    categoryKey: 'emRecoverCat',
    tagsKey: 'emRecoverTags',
    pinyinKeywords: ['huifufenzhi', 'wushanfenzhi', 'zhaohuidaima', 'reflog'],
    safetyKind: 'safe',
    safetyKey: 'safetySafe',
    diffKey: 'diffMedium',
    primaryCommand: 'git reflog',
    steps: [
      {
        titleKey: 'emRecoverStep1Title',
        cmd: 'git reflog -n 20',
        explainKey: 'emRecoverStep1Explain'
      },
      {
        titleKey: 'emRecoverStep2Title',
        cmdKey: 'emRecoverStep2Cmd',
        explainKey: 'emRecoverStep2Explain'
      }
    ],
    principleKey: 'emRecoverPrinciple'
  },
  {
    id: 'committed-to-wrong-branch',
    category: 'branch',
    titleKey: 'emWrongBranchTitle',
    categoryKey: 'emWrongBranchCat',
    tagsKey: 'emWrongBranchTags',
    pinyinKeywords: ['tijiaocuofenzhi', 'fenzhicuowu', 'nuoyitijiao'],
    safetyKind: 'caution',
    safetyKey: 'safetyCaution',
    diffKey: 'diffMedium',
    primaryCommand: 'git switch -c feat/new-work',
    steps: [
      {
        titleKey: 'emWrongBranchStep1Title',
        cmd: 'git switch -c feat/new-work',
        explainKey: 'emWrongBranchStep1Explain'
      },
      {
        titleKey: 'emWrongBranchStep2Title',
        cmd: 'git log --oneline --decorate --all -n 10',
        explainKey: 'emWrongBranchStep2Explain'
      }
    ],
    principleKey: 'emWrongBranchPrinciple',
    dangerWarningKey: 'emWrongBranchWarning',
    minGitVersion: 'Git 2.23+'
  },
  {
    id: 'undo-messy-git-pull-merge',
    category: 'merge',
    titleKey: 'emPullAbortTitle',
    categoryKey: 'emPullAbortCat',
    tagsKey: 'emPullAbortTags',
    pinyinKeywords: ['chexiaopull', 'fangqihebing', 'chongtu'],
    safetyKind: 'caution',
    safetyKey: 'safetyCaution',
    diffKey: 'diffBeginner',
    primaryCommand: 'git status',
    steps: [
      {
        titleKey: 'emPullAbortStep1Title',
        cmd: 'git merge --abort',
        explainKey: 'emPullAbortStep1Explain'
      },
      {
        titleKey: 'emPullAbortStep2Title',
        cmd: 'git show --stat ORIG_HEAD',
        explainKey: 'emPullAbortStep2Explain'
      }
    ],
    principleKey: 'emPullAbortPrinciple'
  },
  {
    id: 'revert-pushed-public-commit',
    category: 'commit',
    titleKey: 'emRevertTitle',
    categoryKey: 'emRevertCat',
    tagsKey: 'emRevertTags',
    pinyinKeywords: ['yuanchenghuigun', 'xianshanghuigun', 'revert'],
    safetyKind: 'caution',
    safetyKey: 'safetyCaution',
    diffKey: 'diffBeginner',
    primaryCommand: 'git show --stat HEAD',
    steps: [
      {
        titleKey: 'emRevertStep1Title',
        cmd: 'git revert HEAD --no-edit',
        explainKey: 'emRevertStep1Explain'
      },
      {
        titleKey: 'emRevertStep2Title',
        cmd: 'git status -sb',
        explainKey: 'emRevertStep2Explain'
      }
    ],
    principleKey: 'emRevertPrinciple'
  },
  {
    id: 'recover-dropped-stash',
    category: 'stash',
    titleKey: 'emStashRecoverTitle',
    categoryKey: 'emStashRecoverCat',
    tagsKey: 'emStashRecoverTags',
    pinyinKeywords: ['stash', 'wushanstash', 'zhaohuistash', 'fsck'],
    safetyKind: 'safe',
    safetyKey: 'safetySafe',
    diffKey: 'diffMedium',
    primaryCommand: "git fsck --no-reflog | awk '/dangling commit/ {print $3}'",
    powershellPrimaryCommand: "git fsck --no-reflog | Select-String 'dangling commit' | ForEach-Object { ($_ -split '\\s+')[2] }",
    steps: [
      {
        titleKey: 'emStashRecoverStep1Title',
        cmd: "git fsck --no-reflog | awk '/dangling commit/ {print $3}'",
        powershellCmd: "git fsck --no-reflog | Select-String 'dangling commit' | ForEach-Object { ($_ -split '\\s+')[2] }",
        explainKey: 'emStashRecoverStep1Explain'
      },
      {
        titleKey: 'emStashRecoverStep2Title',
        cmdKey: 'emStashRecoverStep2Cmd',
        explainKey: 'emStashRecoverStep2Explain'
      }
    ],
    principleKey: 'emStashRecoverPrinciple'
  },
  {
    id: 'rescue-detached-head',
    category: 'branch',
    titleKey: 'emDetachedHeadTitle',
    categoryKey: 'emDetachedHeadCat',
    tagsKey: 'emDetachedHeadTags',
    pinyinKeywords: ['detached', 'youli', 'youlitouzhizhen', 'jiuhuifenzhi'],
    safetyKind: 'safe',
    safetyKey: 'safetySafe',
    diffKey: 'diffBeginner',
    primaryCommand: 'git switch -c rescue/detached-work',
    steps: [
      {
        titleKey: 'emDetachedHeadStep1Title',
        cmd: 'git switch -c rescue/detached-work',
        explainKey: 'emDetachedHeadStep1Explain'
      },
      {
        titleKey: 'emDetachedHeadStep2Title',
        cmdKey: 'emDetachedHeadStep2Cmd',
        explainKey: 'emDetachedHeadStep2Explain'
      }
    ],
    principleKey: 'emDetachedHeadPrinciple',
    minGitVersion: 'Git 2.23+'
  },
  {
    id: 'clean-untracked-files',
    category: 'reset',
    titleKey: 'emCleanUntrackedTitle',
    categoryKey: 'emCleanUntrackedCat',
    tagsKey: 'emCleanUntrackedTags',
    pinyinKeywords: ['clean', 'qingli', 'weigenzong', 'shanchulinshi'],
    safetyKind: 'danger',
    safetyKey: 'safetyDanger',
    diffKey: 'diffMedium',
    primaryCommand: 'git clean -nd',
    steps: [
      {
        titleKey: 'emCleanUntrackedStep1Title',
        cmd: 'git clean -nd',
        explainKey: 'emCleanUntrackedStep1Explain'
      },
      {
        titleKey: 'emCleanUntrackedStep2Title',
        cmd: 'git clean -fd',
        explainKey: 'emCleanUntrackedStep2Explain'
      }
    ],
    principleKey: 'emCleanUntrackedPrinciple',
    dangerWarningKey: 'emCleanUntrackedWarning'
  },
  {
    id: 'edit-last-commit-message',
    category: 'commit',
    titleKey: 'emEditMsgTitle',
    categoryKey: 'emEditMsgCat',
    tagsKey: 'emEditMsgTags',
    pinyinKeywords: ['xiugaicommit', 'gaibeizhu', 'amend', 'chongmingming'],
    safetyKind: 'caution',
    safetyKey: 'safetyCaution',
    diffKey: 'diffBeginner',
    primaryCommand: 'git status --short',
    steps: [
      {
        titleKey: 'emEditMsgStep1Title',
        cmd: 'git status --short',
        explainKey: 'emEditMsgStep1Explain'
      },
      {
        titleKey: 'emEditMsgStep2Title',
        cmdKey: 'emEditMsgStep2Cmd',
        explainKey: 'emEditMsgStep2Explain'
      }
    ],
    principleKey: 'emEditMsgPrinciple',
    dangerWarningKey: 'emAmendWarning'
  },
  {
    id: 'abort-or-continue-rebase',
    category: 'merge',
    titleKey: 'emRebaseAbortTitle',
    categoryKey: 'emRebaseAbortCat',
    tagsKey: 'emRebaseAbortTags',
    pinyinKeywords: ['rebase', 'bianji', 'zhongzhibianji', 'chongtu'],
    safetyKind: 'caution',
    safetyKey: 'safetyCaution',
    diffKey: 'diffMedium',
    primaryCommand: 'git rebase --abort',
    steps: [
      {
        titleKey: 'emRebaseAbortStep1Title',
        cmd: 'git rebase --abort',
        explainKey: 'emRebaseAbortStep1Explain'
      },
      {
        titleKey: 'emRebaseAbortStep2Title',
        cmd: 'git rebase --continue',
        explainKey: 'emRebaseAbortStep2Explain'
      }
    ],
    principleKey: 'emRebaseAbortPrinciple'
  },
  {
    id: 'discard-single-file',
    category: 'reset',
    titleKey: 'emDiscardFileTitle',
    categoryKey: 'emDiscardFileCat',
    tagsKey: 'emDiscardFileTags',
    pinyinKeywords: ['chexiaodanwenjian', 'huanyuanwenjian', 'restore', 'fangqixiugai'],
    safetyKind: 'danger',
    safetyKey: 'safetyDanger',
    diffKey: 'diffBeginner',
    primaryCommand: 'git status --short',
    steps: [
      {
        titleKey: 'emDiscardFileStep1Title',
        cmdKey: 'emDiscardFileStep1Cmd',
        explainKey: 'emDiscardFileStep1Explain'
      },
      {
        titleKey: 'emDiscardFileStep2Title',
        cmdKey: 'emDiscardFileStep2Cmd',
        explainKey: 'emDiscardFileStep2Explain'
      }
    ],
    principleKey: 'emDiscardFilePrinciple',
    dangerWarningKey: 'emDiscardFileWarning',
    minGitVersion: 'Git 2.23+'
  },
  {
    id: 'cleanup-merged-branches',
    category: 'branch',
    titleKey: 'emCleanBranchesTitle',
    categoryKey: 'emCleanBranchesCat',
    tagsKey: 'emCleanBranchesTags',
    pinyinKeywords: ['qinglifenzhi', 'yihebingfenzhi', 'shanchufenzhi'],
    safetyKind: 'safe',
    safetyKey: 'safetySafe',
    diffKey: 'diffBeginner',
    primaryCommand: 'git branch --merged',
    steps: [
      {
        titleKey: 'emCleanBranchesStep1Title',
        cmd: 'git branch --merged',
        explainKey: 'emCleanBranchesStep1Explain'
      },
      {
        titleKey: 'emCleanBranchesStep2Title',
        cmdKey: 'emCleanBranchesStep2Cmd',
        explainKey: 'emCleanBranchesStep2Explain'
      }
    ],
    principleKey: 'emCleanBranchesPrinciple'
  },
  {
    id: 'unstage-git-add',
    category: 'commit',
    titleKey: 'emUnstageAddTitle',
    categoryKey: 'emUnstageAddCat',
    tagsKey: 'emUnstageAddTags',
    pinyinKeywords: ['quxiaozancun', 'quxiaoadd', 'unstage', 'restore'],
    safetyKind: 'safe',
    safetyKey: 'safetySafe',
    diffKey: 'diffBeginner',
    primaryCommand: 'git restore --staged .',
    steps: [
      {
        titleKey: 'emUnstageAddStep1Title',
        cmdKey: 'emUnstageAddStep1Cmd',
        explainKey: 'emUnstageAddStep1Explain'
      },
      {
        titleKey: 'emUnstageAddStep2Title',
        cmd: 'git restore --staged .',
        explainKey: 'emUnstageAddStep2Explain'
      }
    ],
    principleKey: 'emUnstageAddPrinciple',
    minGitVersion: 'Git 2.23+'
  },
  {
    id: 'cherry-pick-single-commit',
    category: 'branch',
    titleKey: 'emCherryPickTitle',
    categoryKey: 'emCherryPickCat',
    tagsKey: 'emCherryPickTags',
    pinyinKeywords: ['cherrypick', 'zhaiqutijiao', 'rexiufu'],
    safetyKind: 'caution',
    safetyKey: 'safetyCaution',
    diffKey: 'diffMedium',
    primaryCommand: 'git log --oneline -n 15',
    steps: [
      {
        titleKey: 'emCherryPickStep1Title',
        cmd: 'git log --oneline -n 15',
        explainKey: 'emCherryPickStep1Explain'
      },
      {
        titleKey: 'emCherryPickStep2Title',
        cmdKey: 'emCherryPickStep2Cmd',
        explainKey: 'emCherryPickStep2Explain'
      }
    ],
    principleKey: 'emCherryPickPrinciple'
  }
]

const COMMIT_TYPE_SPECS: readonly CommitTypeSpec[] = [
  { type: 'feat', meaningKey: 'ctFeatMeaning', descKey: 'ctFeatDesc', exampleKeys: ['ctFeatEx1', 'ctFeatEx2'] },
  { type: 'fix', meaningKey: 'ctFixMeaning', descKey: 'ctFixDesc', exampleKeys: ['ctFixEx1', 'ctFixEx2'] },
  { type: 'refactor', meaningKey: 'ctRefactorMeaning', descKey: 'ctRefactorDesc', exampleKeys: ['ctRefactorEx1'] },
  { type: 'perf', meaningKey: 'ctPerfMeaning', descKey: 'ctPerfDesc', exampleKeys: ['ctPerfEx1'] },
  { type: 'test', meaningKey: 'ctTestMeaning', descKey: 'ctTestDesc', exampleKeys: ['ctTestEx1'] },
  { type: 'docs', meaningKey: 'ctDocsMeaning', descKey: 'ctDocsDesc', exampleKeys: ['ctDocsEx1'] },
  { type: 'chore', meaningKey: 'ctChoreMeaning', descKey: 'ctChoreDesc', exampleKeys: ['ctChoreEx1'] },
  { type: 'build', meaningKey: 'ctBuildMeaning', descKey: 'ctBuildDesc', exampleKeys: ['ctBuildEx1'] },
  { type: 'ci', meaningKey: 'ctCiMeaning', descKey: 'ctCiDesc', exampleKeys: ['ctCiEx1'] },
  { type: 'style', meaningKey: 'ctStyleMeaning', descKey: 'ctStyleDesc', exampleKeys: ['ctStyleEx1'] },
  { type: 'revert', meaningKey: 'ctRevertMeaning', descKey: 'ctRevertDesc', exampleKeys: ['ctRevertEx1'] }
]

/**
 * 33 个主流离线 .gitignore 模板（覆盖语言、前后端/移动端/游戏引擎、云原生运维、数据科学、OS 与 IDE）
 */
const GITIGNORE_SPECS: readonly GitignoreSpec[] = [
  // 语言与运行时
  {
    id: 'Node',
    name: 'Node.js / TypeScript',
    catKey: 'giCatLang',
    keywords: ['javascript', 'js', 'ts', 'npm', 'pnpm', 'yarn', 'bun'],
    rules: [
      'node_modules/',
      'dist/',
      'out/',
      'build/',
      '*.tsbuildinfo',
      'npm-debug.log*',
      'yarn-debug.log*',
      'pnpm-debug.log*',
      '.pnpm-store/',
      '.env',
      '.env.local',
      '.env.*.local',
      'coverage/'
    ]
  },
  {
    id: 'Python',
    name: 'Python / PyTorch / Poetry',
    catKey: 'giCatLang',
    keywords: ['py', 'pip', 'uv', 'django', 'flask', 'fastapi'],
    rules: [
      '__pycache__/',
      '*.py[cod]',
      '*$py.class',
      '.venv/',
      'venv/',
      'ENV/',
      '.pytest_cache/',
      '.mypy_cache/',
      '.ruff_cache/',
      '*.egg-info/',
      'dist/',
      '.env'
    ]
  },
  {
    id: 'Java',
    name: 'Java / Maven / Gradle / Spring',
    catKey: 'giCatLang',
    keywords: ['jvm', 'spring', 'boot', 'maven', 'gradle'],
    rules: [
      'target/',
      'build/',
      '.gradle/',
      '*.class',
      '*.jar',
      '*.war',
      '*.ear',
      // 构建脚本包装器的 jar 必须提交，否则克隆后 ./gradlew、./mvnw 无法运行
      '!gradle/wrapper/gradle-wrapper.jar',
      '!.mvn/wrapper/maven-wrapper.jar',
      'hs_err_pid*',
      'replay_pid*'
    ]
  },
  {
    id: 'Go',
    name: 'Go (Golang)',
    catKey: 'giCatLang',
    keywords: ['golang', 'gomod'],
    // vendor/ 是否提交由项目决定（go mod vendor），默认不忽略
    rules: ['bin/', '*.exe', '*.exe~', '*.dll', '*.so', '*.dylib', '*.test', '*.out', 'go.work']
  },
  {
    id: 'Rust',
    name: 'Rust / Cargo',
    catKey: 'giCatLang',
    keywords: ['cargo', 'crates'],
    // Cargo 官方建议提交 Cargo.lock（应用与库都适用），这里不忽略它
    rules: ['target/', '**/*.rs.bk', '*.pdb']
  },
  {
    id: 'Cpp',
    name: 'C / C++ / CMake',
    catKey: 'giCatLang',
    keywords: ['c++', 'clang', 'gcc', 'msvc', 'cmake', 'ninja'],
    rules: [
      'build/',
      'cmake-build-*/',
      'CMakeFiles/',
      'CMakeCache.txt',
      'compile_commands.json',
      '*.o',
      '*.obj',
      '*.a',
      '*.lib',
      '*.so',
      '*.dylib',
      '*.dll',
      '*.exe',
      '*.out',
      '*.pdb',
      '*.ilk'
    ]
  },
  {
    id: 'CSharp',
    name: 'C# / .NET / Visual Studio',
    catKey: 'giCatLang',
    keywords: ['dotnet', 'aspnet', 'vs', 'nuget', 'csproj'],
    rules: [
      'bin/',
      'obj/',
      '.vs/',
      '*.user',
      '*.suo',
      '*.userosscache',
      '*.sln.docstates',
      'TestResults/',
      'BenchmarkDotNet.Artifacts/',
      '*.nupkg',
      '*.snupkg'
    ]
  },
  {
    id: 'Swift',
    name: 'Swift / Xcode / SPM',
    catKey: 'giCatLang',
    keywords: ['ios', 'macos', 'xcode', 'cocoapods', 'carthage'],
    rules: [
      '.build/',
      '.swiftpm/',
      'DerivedData/',
      '*.xcodeproj/xcuserdata/',
      '*.xcworkspace/xcuserdata/',
      '*.xcuserstate',
      '*.moved-aside',
      '*.hmap',
      '*.ipa',
      '*.dSYM.zip',
      '*.dSYM',
      'Pods/'
    ]
  },
  {
    id: 'Kotlin',
    name: 'Kotlin / KMP / Gradle',
    catKey: 'giCatLang',
    keywords: ['kt', 'kmp', 'gradle'],
    rules: [
      'build/',
      '.gradle/',
      '.kotlin/',
      '*.class',
      '*.jar',
      '!gradle/wrapper/gradle-wrapper.jar',
      'local.properties'
    ]
  },
  {
    id: 'PHP',
    name: 'PHP / Composer / Laravel',
    catKey: 'giCatLang',
    keywords: ['composer', 'laravel', 'symfony'],
    rules: [
      'vendor/',
      '.phpunit.result.cache',
      '.env',
      '.env.backup',
      'storage/*.key',
      'public/hot',
      'public/storage',
      'bootstrap/cache/*'
    ]
  },
  {
    id: 'Ruby',
    name: 'Ruby / Rails / Bundler',
    catKey: 'giCatLang',
    keywords: ['rails', 'gem', 'bundler'],
    rules: [
      '*.gem',
      '*.rbc',
      '/.bundle/',
      '/vendor/bundle',
      '/log/*',
      '/tmp/*',
      '!/log/.keep',
      '!/tmp/.keep',
      '/storage/*',
      'config/master.key',
      '.byebug_history'
    ]
  },
  {
    id: 'Dart',
    name: 'Dart / Pub',
    catKey: 'giCatLang',
    keywords: ['pub', 'dartlang'],
    rules: ['.dart_tool/', '.packages', 'build/', 'pubspec.lock']
  },
  {
    id: 'Elixir',
    name: 'Elixir / Phoenix / Mix',
    catKey: 'giCatLang',
    keywords: ['phoenix', 'erlang', 'mix'],
    rules: ['/_build/', '/cover/', '/deps/', '/doc/', '.fetch', 'erl_crash.dump', '*.ez', '*.beam']
  },
  {
    id: 'Zig',
    name: 'Zig',
    catKey: 'giCatLang',
    keywords: ['ziglang'],
    rules: ['zig-cache/', '.zig-cache/', 'zig-out/']
  },
  // 前端与跨端框架
  {
    id: 'ReactVue',
    name: 'React / Vue / Next / Nuxt / Vite',
    catKey: 'giCatFrontend',
    keywords: ['frontend', 'vite', 'next', 'nuxt', 'webpack'],
    rules: [
      '.next/',
      '.nuxt/',
      '.output/',
      '.vite/',
      '.cache/',
      'dist/',
      'dist-ssr/',
      '*.local'
    ]
  },
  {
    id: 'Angular',
    name: 'Angular',
    catKey: 'giCatFrontend',
    keywords: ['ng', 'angular'],
    rules: ['.angular/cache/', 'dist/', 'tmp/', 'out-tsc/', 'bazel-out/']
  },
  {
    id: 'Svelte',
    name: 'Svelte / SvelteKit',
    catKey: 'giCatFrontend',
    keywords: ['sveltekit'],
    rules: ['.svelte-kit/', 'build/', '.vercel/', '.netlify/', '.env', '.env.*']
  },
  {
    id: 'Electron',
    name: 'Electron / Tauri',
    catKey: 'giCatFrontend',
    keywords: ['desktop', 'tauri', 'electron-builder'],
    rules: ['out/', 'release/', 'dist-electron/', 'src-tauri/target/', '*.dmg', '*.AppImage', '*.nsis']
  },
  {
    id: 'Android',
    name: 'Android / Gradle / NDK',
    catKey: 'giCatFrontend',
    keywords: ['apk', 'aab', 'android-studio', 'ndk'],
    rules: [
      '*.iml',
      '.gradle/',
      'local.properties',
      '.cxx/',
      'captures/',
      '.externalNativeBuild/',
      'build/',
      'app/build/',
      '*.apk',
      '*.aab',
      '*.ap_',
      '*.dex',
      '!gradle/wrapper/gradle-wrapper.jar'
    ]
  },
  {
    id: 'Flutter',
    name: 'Flutter',
    catKey: 'giCatFrontend',
    keywords: ['mobile', 'ios', 'android', 'dart'],
    rules: [
      '.dart_tool/',
      '.flutter-plugins',
      '.flutter-plugins-dependencies',
      '.pub-cache/',
      '.pub/',
      'build/',
      'ios/Pods/',
      'ios/.symlinks/',
      'android/.gradle/',
      'android/local.properties'
    ]
  },
  {
    id: 'Unity',
    name: 'Unity',
    catKey: 'giCatFrontend',
    keywords: ['game', 'unity3d'],
    rules: [
      '[Ll]ibrary/',
      '[Tt]emp/',
      '[Oo]bj/',
      '[Bb]uild/',
      '[Bb]uilds/',
      '[Ll]ogs/',
      '[Uu]ser[Ss]ettings/',
      '*.csproj',
      '*.unityproj',
      '*.sln',
      '*.pidb',
      '*.booproj'
    ]
  },
  {
    id: 'UnrealEngine',
    name: 'Unreal Engine',
    catKey: 'giCatFrontend',
    keywords: ['ue5', 'ue4', 'game'],
    rules: [
      'Binaries/',
      'DerivedDataCache/',
      'Intermediate/',
      'Saved/',
      'Build/',
      '*.VC.db',
      '*.opensdf',
      '*.opendb',
      '*.sdf',
      '*.sln'
    ]
  },
  // 云原生与运维
  {
    id: 'Docker',
    name: 'Docker / Docker Compose',
    catKey: 'giCatDevOps',
    keywords: ['container', 'compose', 'oci'],
    rules: [
      '.docker/',
      'docker-compose.override.yml',
      'docker-compose.local.yml',
      '*.pid',
      '*.log',
      '.env',
      '.env.local'
    ]
  },
  {
    id: 'Terraform',
    name: 'Terraform / OpenTofu',
    catKey: 'giCatDevOps',
    keywords: ['iac', 'hcl', 'opentofu', 'tf'],
    rules: [
      '.terraform/',
      '*.tfstate',
      '*.tfstate.*',
      'crash.log',
      'crash.*.log',
      '*.tfvars',
      '*.tfvars.json',
      'override.tf',
      'override.tf.json',
      '*_override.tf',
      '*_override.tf.json',
      '.terraformrc',
      'terraform.rc'
    ]
  },
  {
    id: 'Kubernetes',
    name: 'Kubernetes / Helm',
    catKey: 'giCatDevOps',
    keywords: ['k8s', 'helm', 'kubeconfig'],
    rules: ['kubeconfig', '*.kubeconfig', 'charts/*.tgz', 'values.local.yaml', 'values.secret.yaml']
  },
  {
    id: 'Ansible',
    name: 'Ansible',
    catKey: 'giCatDevOps',
    keywords: ['playbook', 'ops'],
    rules: ['*.retry', '.vault_pass', 'vault_pass.txt', '.ansible/']
  },
  // 数据科学与文档
  {
    id: 'Jupyter',
    name: 'Jupyter Notebook / Conda',
    catKey: 'giCatDataDocs',
    keywords: ['ipynb', 'anaconda', 'ml', 'ai', 'data'],
    rules: ['.ipynb_checkpoints/', '*/.ipynb_checkpoints/*', '.conda/', 'wandb/', 'mlruns/', '*.h5', '*.ckpt']
  },
  {
    id: 'LaTeX',
    name: 'LaTeX / TeX',
    catKey: 'giCatDataDocs',
    keywords: ['tex', 'bibtex', 'paper'],
    rules: [
      '*.aux',
      '*.bbl',
      '*.blg',
      '*.fdb_latexmk',
      '*.fls',
      '*.log',
      '*.out',
      '*.synctex.gz',
      '*.toc',
      '*.lof',
      '*.lot'
    ]
  },
  // 操作系统
  {
    id: 'macOS',
    nameKey: 'giNameMacOS',
    catKey: 'giCatOS',
    keywords: ['apple', 'osx', 'ds_store', 'finder'],
    rules: [
      '.DS_Store',
      '.AppleDouble',
      '.LSOverride',
      '._*',
      '.DocumentRevisions-V100',
      '.fseventsd',
      '.Spotlight-V100',
      '.TemporaryItems',
      '.Trashes',
      '.VolumeIcon.icns',
      '.com.apple.timemachine.donotpresent',
      '.apdisk'
    ]
  },
  {
    id: 'Windows',
    nameKey: 'giNameWindows',
    catKey: 'giCatOS',
    keywords: ['win', 'thumbs', 'desktop.ini'],
    rules: ['Thumbs.db', 'Thumbs.db:encryptable', 'ehthumbs.db', '[Dd]esktop.ini', '$RECYCLE.BIN/', '*.lnk']
  },
  {
    id: 'Linux',
    nameKey: 'giNameLinux',
    catKey: 'giCatOS',
    keywords: ['ubuntu', 'debian', 'arch', 'freedesktop'],
    rules: ['*~', '.fuse_hidden*', '.directory', '.Trash-*', '.nfs*']
  },
  // 编辑器与 IDE
  {
    id: 'IDEs',
    name: 'VS Code / Cursor / JetBrains IDE',
    catKey: 'giCatIDE',
    keywords: ['vscode', 'cursor', 'idea', 'webstorm', 'pycharm', 'goland'],
    rules: ['.vscode/*', '!.vscode/extensions.json', '!.vscode/settings.json', '.idea/', '*.iml', '*.iws', '.history/']
  },
  {
    id: 'VimEmacs',
    name: 'Vim / Neovim / Emacs',
    catKey: 'giCatIDE',
    keywords: ['nvim', 'vi', 'emacs', 'swap'],
    rules: ['[._]*.s[a-v][a-z]', '!*.svg', '[._]*.sw[a-p]', '[._]s[a-rt-v][a-z]', '[._]ss[a-gi-z]', 'Session.vim', '.netrwhist', '*~', '\\#*\\#', '.\\#*']
  }
]

function tr(key: GitHelperKey, locale?: 'zh-CN' | 'en-US'): string {
  if (locale) return GIT_HELPER_MESSAGES[locale][key]
  return t(key)
}

function splitTags(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

function resolveStepCmd(step: EmergencyStepSpec, shellSyntax: ShellSyntax, locale?: 'zh-CN' | 'en-US'): string {
  if (shellSyntax === 'powershell' && step.powershellCmd) {
    return step.powershellCmd
  }
  return step.cmdKey ? tr(step.cmdKey, locale) : (step.cmd ?? '')
}

function resolvePrimaryCmd(spec: EmergencySpec, shellSyntax: ShellSyntax): string {
  if (shellSyntax === 'powershell' && spec.powershellPrimaryCommand) {
    return spec.powershellPrimaryCommand
  }
  return spec.primaryCommand
}

function buildEmergencyItem(
  spec: EmergencySpec,
  shellSyntax: ShellSyntax = 'posix',
  locale?: 'zh-CN' | 'en-US'
): GitEmergencyItem {
  return {
    id: spec.id,
    title: tr(spec.titleKey, locale),
    category: spec.category,
    categoryLabel: tr(spec.categoryKey, locale),
    tags: splitTags(tr(spec.tagsKey, locale)),
    pinyinKeywords: [...spec.pinyinKeywords],
    safetyKind: spec.safetyKind,
    safetyLevel: tr(spec.safetyKey, locale),
    difficulty: tr(spec.diffKey, locale),
    primaryCommand: resolvePrimaryCmd(spec, shellSyntax),
    steps: spec.steps.map((s) => ({
      title: tr(s.titleKey, locale),
      cmd: resolveStepCmd(s, shellSyntax, locale),
      explain: tr(s.explainKey, locale)
    })),
    principle: tr(spec.principleKey, locale),
    ...(spec.dangerWarningKey ? { dangerWarning: tr(spec.dangerWarningKey, locale) } : {}),
    ...(spec.minGitVersion ? { minGitVersion: spec.minGitVersion } : {})
  }
}

/** 动态视图数组：所有展示文本通过 getter 实时按当前 locale 读取（默认 POSIX 语法以保持向后兼容） */
export const GIT_EMERGENCY_DATABASE: GitEmergencyItem[] = EMERGENCY_SPECS.map((spec) => ({
  id: spec.id,
  category: spec.category,
  pinyinKeywords: [...spec.pinyinKeywords],
  safetyKind: spec.safetyKind,
  primaryCommand: spec.primaryCommand,
  ...(spec.minGitVersion ? { minGitVersion: spec.minGitVersion } : {}),
  get title() {
    return tr(spec.titleKey)
  },
  get categoryLabel() {
    return tr(spec.categoryKey)
  },
  get tags() {
    return splitTags(tr(spec.tagsKey))
  },
  get safetyLevel() {
    return tr(spec.safetyKey)
  },
  get difficulty() {
    return tr(spec.diffKey)
  },
  get steps() {
    return spec.steps.map((s) => ({
      title: tr(s.titleKey),
      cmd: resolveStepCmd(s, 'posix'),
      explain: tr(s.explainKey)
    }))
  },
  get principle() {
    return tr(spec.principleKey)
  },
  ...(spec.dangerWarningKey
    ? {
        get dangerWarning() {
          return spec.dangerWarningKey ? tr(spec.dangerWarningKey) : undefined
        }
      }
    : {})
}))

export const COMMIT_TYPES: CommitTypeItem[] = COMMIT_TYPE_SPECS.map((spec) => ({
  type: spec.type,
  get chineseMeaning() {
    return tr(spec.meaningKey)
  },
  get description() {
    return tr(spec.descKey)
  },
  get examples() {
    return spec.exampleKeys.map((k) => tr(k))
  }
}))

export const GITIGNORE_STACK_TEMPLATES: GitignoreStackTemplate[] = GITIGNORE_SPECS.map((spec) => ({
  id: spec.id,
  rules: [...spec.rules],
  ...(spec.keywords ? { keywords: [...spec.keywords] } : {}),
  get name() {
    return spec.nameKey ? tr(spec.nameKey) : (spec.name ?? spec.id)
  },
  get category() {
    return tr(spec.catKey)
  }
}))

/** 整份指南仅供阅读；每行都是 shell 注释（#），避免把可选方案串成连续命令。 */
export function buildEmergencyGuide(item: GitEmergencyItem, shellSyntax?: ShellSyntax): string {
  const headerLines = [
    t('guideScenarioPrefix', { title: item.title }),
    ...(shellSyntax ? [t('guideShellPrefix', { shell: getShellDisplayName(shellSyntax) })] : []),
    t('guideIntro')
  ]
  const bodyLines = item.steps.flatMap((step, index) => [
    `${index + 1}. ${step.title}`,
    step.cmd,
    step.explain
  ])
  const footerLines = [
    ...(item.dangerWarning ? [item.dangerWarning] : []),
    item.principle
  ]
  return [...headerLines, ...bodyLines, ...footerLines]
    .flatMap((line) => line.split(/\r?\n/))
    .map((line) => `# ${line}`)
    .join('\n')
}

export function getEmergencyDatabase(shellSyntax: ShellSyntax = 'posix'): GitEmergencyItem[] {
  return EMERGENCY_SPECS.map((spec) => buildEmergencyItem(spec, shellSyntax))
}

export function getCommitTypes(): CommitTypeItem[] {
  return COMMIT_TYPE_SPECS.map((spec) => ({
    type: spec.type,
    chineseMeaning: tr(spec.meaningKey),
    description: tr(spec.descKey),
    examples: spec.exampleKeys.map((k) => tr(k))
  }))
}

export function getGitignoreStackTemplates(): GitignoreStackTemplate[] {
  return GITIGNORE_SPECS.map((spec) => ({
    id: spec.id,
    name: spec.nameKey ? tr(spec.nameKey) : (spec.name ?? spec.id),
    category: tr(spec.catKey),
    ...(spec.keywords ? { keywords: [...spec.keywords] } : {}),
    rules: [...spec.rules]
  }))
}

/**
 * 口语同义词组（保持精简）：查询里命中组内任一词，即可用组内任一词去匹配场景文本。
 */
const QUERY_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['撤销', '撤回', '撤消', '回退', '回滚', '取消', 'undo', 'reset', 'revert', 'rollback'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['误', '错', '错误', '不小心', '手滑', 'wrong', 'mistake'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['提交', 'commit'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['删除', '删', '误删', '删掉', 'drop', 'delete', 'remove'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['找回', '恢复', '救回', '还原', 'recover', 'restore'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['分支', 'branch'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['main', 'master', '主分支'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['推送', 'push'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['拉取', 'pull'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['合并', 'merge'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['冲突', 'conflict'],
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  ['备注', '提交信息', 'message']
]

/** 口语里不承载检索意义的虚词（只在拆分中文片段时丢弃） */
const QUERY_STOPWORDS: ReadonlySet<string> = new Set([
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  '了', '的', '地', '得', '到', '把', '我', '想', '要', '怎么', '怎样', '如何', '办', '吗', '呢', '啊', '吧',
  // i18n-allow: 中文口语检索词库（匹配数据，不是界面文案）
  '一下', '给', '在', '被', '又', '去', '还', '刚', '刚刚', '个', '一个', '就', '也', '和', '与',
  'i', 'a', 'an', 'the', 'to', 'my', 'on', 'of', 'in', 'how', 'what'
])

const SYNONYM_INDEX: ReadonlyMap<string, readonly string[]> = new Map(
  QUERY_SYNONYM_GROUPS.flatMap((group) => group.map((term) => [term, group] as const))
)
const CJK_LEXICON_MAX = 4
const CJK_RUN = /[\u3400-\u9fff]+|[^\u3400-\u9fff]+/g

/** 常用全拼音节表：用于把 pinyinKeywords 切成音节，派生首字母缩写（如 chexiaotijiao → cxtj） */
const PINYIN_SYLLABLES: ReadonlySet<string> = new Set(
  ('a ai an ang ao ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo bu ca cai can cang cao ce cen ceng ' +
    'cha chai chan chang chao che chen cheng chi chong chou chu chua chuai chuan chuang chui chun chuo ci cong cou cu ' +
    'cuan cui cun cuo da dai dan dang dao de dei den deng di dia dian diao die ding diu dong dou du duan dui dun duo e ' +
    'ei en eng er fa fan fang fei fen feng fo fou fu ga gai gan gang gao ge gei gen geng gong gou gu gua guai guan ' +
    'guang gui gun guo ha hai han hang hao he hei hen heng hong hou hu hua huai huan huang hui hun huo ji jia jian ' +
    'jiang jiao jie jin jing jiong jiu ju juan jue jun ka kai kan kang kao ke kei ken keng kong kou ku kua kuai kuan ' +
    'kuang kui kun kuo la lai lan lang lao le lei leng li lia lian liang liao lie lin ling liu lo long lou lu luan lun ' +
    'luo lv lve ma mai man mang mao me mei men meng mi mian miao mie min ming miu mo mou mu na nai nan nang nao ne nei ' +
    'nen neng ni nian niang niao nie nin ning niu nong nou nu nuan nuo nv nve o ou pa pai pan pang pao pei pen peng pi ' +
    'pian piao pie pin ping po pou pu qi qia qian qiang qiao qie qin qing qiong qiu qu quan que qun ran rang rao re ren ' +
    'reng ri rong rou ru rua ruan rui run ruo sa sai san sang sao se sen seng sha shai shan shang shao she shei shen ' +
    'sheng shi shou shu shua shuai shuan shuang shui shun shuo si song sou su suan sui sun suo ta tai tan tang tao te ' +
    'teng ti tian tiao tie ting tong tou tu tuan tui tun tuo wa wai wan wang wei wen weng wo wu xi xia xian xiang xiao ' +
    'xie xin xing xiong xiu xu xuan xue xun ya yan yang yao ye yi yin ying yo yong you yu yuan yue yun za zai zan zang ' +
    'zao ze zei zen zeng zha zhai zhan zhang zhao zhe zhei zhen zheng zhi zhong zhou zhu zhua zhuai zhuan zhuang zhui ' +
    'zhun zhuo zi zong zou zu zuan zui zun zuo').split(' ')
)

/** 把全拼切成音节并取首字母；含非拼音片段（如 amend、reflog）时返回空串 */
export function pinyinInitials(pinyin: string): string {
  const text = pinyin.toLowerCase()
  const memo = new Map<number, string | null>()
  const walk = (start: number): string | null => {
    if (start === text.length) return ''
    const cached = memo.get(start)
    if (cached !== undefined) return cached
    let result: string | null = null
    // 先试长音节（xian 优先于 xi + an），失败再回溯
    for (let len = Math.min(6, text.length - start); len >= 1 && result === null; len--) {
      const syllable = text.slice(start, start + len)
      if (!PINYIN_SYLLABLES.has(syllable)) continue
      const rest = walk(start + len)
      if (rest !== null) result = syllable[0] + rest
    }
    memo.set(start, result)
    return result
  }
  return walk(0) ?? ''
}

/**
 * 一个检索词：场景文本整段包含 literal 即命中；否则需对 parts 的每一组至少命中一个同义词。
 */
export interface EmergencyQueryToken {
  literal: string
  parts: string[][]
}

/**
 * 把查询切成检索词：按空白与标点切分，再按中英文边界切开；
 * 中文片段按同义词词库最长匹配拆词并丢弃虚词。所有检索词之间为 AND。
 */
export function tokenizeEmergencyQuery(query: string): EmergencyQueryToken[] {
  const tokens: EmergencyQueryToken[] = []
  const pieces = String(query ?? '')
    .toLowerCase()
    .split(/[\s,，。、；;：:？?！!（）()【】[\]"'“”‘’/\\]+/)
    .filter(Boolean)
  for (const piece of pieces) {
    for (const run of piece.match(CJK_RUN) ?? []) {
      if (/^[\u3400-\u9fff]/.test(run)) {
        tokens.push({ literal: run, parts: splitCjkRun(run) })
        continue
      }
      const word = run.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
      if (!word || QUERY_STOPWORDS.has(word)) continue
      tokens.push({ literal: word, parts: [[...(SYNONYM_INDEX.get(word) ?? [word])]] })
    }
  }
  return tokens
}

function splitCjkRun(run: string): string[][] {
  const direct = SYNONYM_INDEX.get(run)
  if (direct) return [[...direct]]
  const groups: string[][] = []
  let leftover = ''
  const flushLeftover = () => {
    // 词库外的单个字多为口语成分，忽略；两个字以上按原文要求命中
    if (leftover.length >= 2) groups.push([leftover])
    leftover = ''
  }
  let i = 0
  while (i < run.length) {
    let matched = ''
    for (let len = Math.min(CJK_LEXICON_MAX, run.length - i); len >= 1; len--) {
      const candidate = run.slice(i, i + len)
      if (SYNONYM_INDEX.has(candidate) || QUERY_STOPWORDS.has(candidate)) {
        matched = candidate
        break
      }
    }
    if (!matched) {
      leftover += run[i]
      i += 1
      continue
    }
    flushLeftover()
    const group = SYNONYM_INDEX.get(matched)
    if (group) groups.push([...group])
    i += matched.length
  }
  flushLeftover()
  // 整段都是虚词或零散单字：仍按原文要求命中，避免一个字的查询匹配全部场景
  return groups.length > 0 ? groups : [[run]]
}

/**
 * 大白话 + 拼音 / 拼音首字母容错检索 Git 救命锦囊（同时兼容中英文关键词与指定终端语法）：
 * 整串命中直接返回；否则分词后多词 AND，每个词可用口语同义词互换。原文命中越多的场景越靠前。
 */
export function searchGitEmergencies(
  query: string,
  shellSyntax: ShellSyntax = 'posix'
): GitEmergencyItem[] {
  const db = getEmergencyDatabase(shellSyntax)
  const q = String(query ?? '')
    .trim()
    .toLowerCase()
  if (!q) return db

  const indexed = db.map((item, idx) => {
    const zh = buildEmergencyItem(EMERGENCY_SPECS[idx], shellSyntax, 'zh-CN')
    const en = buildEmergencyItem(EMERGENCY_SPECS[idx], shellSyntax, 'en-US')
    const haystack = [
      item.title,
      item.categoryLabel,
      item.primaryCommand,
      ...item.tags,
      ...item.steps.flatMap((s) => [s.title, s.cmd]),
      zh.title,
      zh.categoryLabel,
      ...zh.tags,
      en.title,
      en.categoryLabel,
      ...en.tags
    ].map((text) => text.toLowerCase())
    const initials = item.pinyinKeywords.map(pinyinInitials).filter((v) => v.length >= 2)
    return { item, haystack, initials }
  })

  type Indexed = (typeof indexed)[number]
  const matchesTerm = (entry: Indexed, term: string): boolean => {
    if (entry.haystack.some((text) => text.includes(term))) return true
    if (!/^[a-z0-9-]+$/.test(term)) return false
    const compact = term.replace(/-/g, '')
    if (entry.item.pinyinKeywords.some((p) => p.includes(compact) || (compact.length >= 4 && compact.includes(p)))) return true
    return compact.length >= 2 && entry.initials.some((initial) => initial.startsWith(compact))
  }

  const tokens = tokenizeEmergencyQuery(q)
  const scored: Array<{ item: GitEmergencyItem; score: number; order: number }> = []
  indexed.forEach((entry, order) => {
    const wholeHit = matchesTerm(entry, q) || entry.item.pinyinKeywords.some((p) => q.includes(p))
    const tokensHit =
      tokens.length > 0 &&
      tokens.every((tk) => matchesTerm(entry, tk.literal) || tk.parts.every((group) => group.some((term) => matchesTerm(entry, term))))
    if (!wholeHit && !tokensHit) return
    const literalHits = tokens.filter((tk) => matchesTerm(entry, tk.literal)).length
    scored.push({ item: entry.item, score: (wholeHit ? 100 : 0) + literalHits, order })
  })
  return scored.sort((a, b) => b.score - a.score || a.order - b.order).map((s) => s.item)
}

/**
 * 用 POSIX 单引号保留 Bash/zsh 参数的字面值，包括交互终端的感叹号。
 */
export function quotePosixShellArg(raw: string): string {
  return "'" + raw.replace(/'/g, "'\"'\"'") + "'"
}

/**
 * 用 PowerShell 单引号保留字面值（$HOME、$(...)、反引号、双引号均不展开，单引号双写为 ''）。
 */
export function quotePowerShellArg(raw: string): string {
  return "'" + raw.replace(/'/g, "''") + "'"
}

export function quoteShellArg(raw: string, shellSyntax: ShellSyntax): string {
  return shellSyntax === 'powershell' ? quotePowerShellArg(raw) : quotePosixShellArg(raw)
}

export const SCOPE_PATTERN = /^[A-Za-z0-9_\-./\u4e00-\u9fff]{1,23}$/

/**
 * 解析搜索框里的 `scope:说明`（英文冒号）。冒号前不是合法 scope（含空格、是网址协议等）时整段都当作说明；
 * 冒号前恰好是提交类型（如 `fix: 修复…`）时视为用户顺手写了类型，去掉它，不当作 scope。
 */
export function parseCommitInput(raw: string): { scope: string; subject: string } {
  const text = String(raw ?? '').trim()
  if (!text) return { scope: '', subject: '' }
  const colonIdx = text.indexOf(':')
  if (colonIdx <= 0) return { scope: '', subject: text }
  const head = text.slice(0, colonIdx).trim()
  const rest = text.slice(colonIdx + 1)
  if (!SCOPE_PATTERN.test(head) || rest.startsWith('//')) return { scope: '', subject: text }
  if (COMMIT_TYPE_SPECS.some((spec) => spec.type === head.toLowerCase())) {
    return { scope: '', subject: rest.trim() }
  }
  return { scope: head, subject: rest.trim() }
}

/**
 * 构建符合 Conventional Commits 规范的提交文本与可执行 git commit 命令（支持 Body、Footer、Breaking Change 与双平台 Shell 语法）
 */
export function buildConventionalCommit(
  options: ConventionalCommitOptions
): ConventionalCommitResult {
  const shellSyntax: ShellSyntax = options.shellSyntax ?? 'posix'
  const cleanType = String(options.type || 'feat').trim()
  const cleanScope = String(options.scope || '')
    .trim()
    .replace(/[()\r\n]/g, '')
  // 换行与制表符按空格处理（粘贴多行说明时常见），其余控制字符拒绝
  const rawSubject = String(options.subject || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
  const rawBody = String(options.body || '')
    .replace(/\r\n/g, '\n')
    .trim()
  const rawFooter = String(options.footer || '')
    .replace(/\r\n/g, '\n')
    .trim()
  const rawBreakingDesc = String(options.breakingDescription || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()

  const bang = options.breaking ? '!' : ''
  const scopePart = cleanScope ? `(${cleanScope})` : ''

  // 检查控制字符（允许 body / footer 中的换行 \n）
  const hasHeaderControl = /[\u0000-\u001f\u007f]/.test(cleanType + cleanScope + rawSubject + rawBreakingDesc)
  const hasBodyControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(rawBody + rawFooter)

  if (cleanScope && !SCOPE_PATTERN.test(cleanScope)) {
    const placeholder = rawSubject || t('commitPlaceholder')
    const header = `${cleanType}${scopePart}${bang}: ${placeholder}`
    return {
      isValid: false,
      header,
      message: header,
      gitCommand: '',
      shellSyntax,
      validationHint: t('commitErrScopeInvalid')
    }
  }

  if (!rawSubject || hasHeaderControl || hasBodyControl) {
    const placeholder = t('commitPlaceholder')
    const header = `${cleanType}${scopePart}${bang}: ${placeholder}`
    return {
      isValid: false,
      header,
      message: header,
      gitCommand: '',
      shellSyntax,
      validationHint:
        hasHeaderControl || hasBodyControl ? t('commitErrControlChars') : t('commitErrEmpty')
    }
  }

  const header = `${cleanType}${scopePart}${bang}: ${rawSubject}`
  const footerBlocks: string[] = []
  if (options.breaking && rawBreakingDesc) {
    footerBlocks.push(`BREAKING CHANGE: ${rawBreakingDesc}`)
  }
  if (rawFooter) {
    footerBlocks.push(rawFooter)
  }

  const paragraphs = [header]
  if (rawBody) paragraphs.push(rawBody)
  if (footerBlocks.length > 0) paragraphs.push(footerBlocks.join('\n'))

  const message = paragraphs.join('\n\n')
  const mArgs = paragraphs.map((p) => `-m ${quoteShellArg(p, shellSyntax)}`).join(' ')

  return {
    isValid: true,
    header,
    message,
    gitCommand: `git commit ${mArgs}`,
    shellSyntax
  }
}

/**
 * 组合多个技术栈生成去重后的标准 `.gitignore` 文件内容
 */
export function generateGitignoreContent(
  selectedStackIds: string[],
  customRules: string[] = []
): {
  content: string
  totalUniqueRules: number
  selectedStacks: string[]
} {
  const effectiveIds = [...new Set(selectedStackIds)]

  const seenRules = new Set<string>()
  const sections: string[] = [t('gitignoreGeneratedHeader')]
  const localizedTemplates = getGitignoreStackTemplates()

  for (const stackId of effectiveIds) {
    const tpl = localizedTemplates.find(
      (tplItem) =>
        tplItem.id.toLowerCase() === stackId.toLowerCase() ||
        tplItem.name.toLowerCase().includes(stackId.toLowerCase())
    )
    if (!tpl) continue

    const uniqueForStack: string[] = []
    for (const rule of tpl.rules) {
      const trimmed = rule.trim()
      if (!trimmed || seenRules.has(trimmed)) continue
      seenRules.add(trimmed)
      uniqueForStack.push(trimmed)
    }

    if (uniqueForStack.length > 0) {
      sections.push(`\n### ${tpl.name} ###`)
      sections.push(...uniqueForStack)
    }
  }

  const cleanCustom = [...new Set(customRules.map((r) => r.trim()))].filter(
    (r) => r && !seenRules.has(r)
  )
  if (cleanCustom.length > 0) {
    sections.push(`\n${t('gitignoreCustomRulesHeader')}`)
    for (const r of cleanCustom) {
      seenRules.add(r)
      sections.push(r)
    }
  }

  return {
    content: sections.join('\n') + '\n',
    totalUniqueRules: seenRules.size,
    selectedStacks: effectiveIds
  }
}

/**
 * 安全合并已有 `.gitignore` 与新生成的规则：
 * - 100% 保留用户原有注释、空行、顺序和自定义规则，绝不覆盖；
 * - 按规则行精确去重，仅追加目标文件中尚未存在的规则与对应分段标题。
 */
export function mergeGitignoreContent(
  existingContent: string,
  generatedContent: string
): GitignoreMergeResult {
  const normalizedExisting = String(existingContent ?? '')
  const existingLines = normalizedExisting.split(/\r?\n/)
  const existingRules = new Set<string>()

  for (const line of existingLines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    existingRules.add(trimmed)
  }

  const generatedLines = String(generatedContent ?? '').split(/\r?\n/)
  const appendedLines: string[] = []
  let pendingHeading: string | null = null
  let addedRulesCount = 0
  let skippedDuplicatesCount = 0

  for (const rawLine of generatedLines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('###')) {
      pendingHeading = trimmed
      continue
    }
    if (trimmed.startsWith('#')) {
      continue
    }
    if (existingRules.has(trimmed)) {
      skippedDuplicatesCount += 1
      continue
    }
    existingRules.add(trimmed)
    if (pendingHeading) {
      if (appendedLines.length > 0) appendedLines.push('')
      appendedLines.push(pendingHeading)
      pendingHeading = null
    }
    appendedLines.push(trimmed)
    addedRulesCount += 1
  }

  if (addedRulesCount === 0) {
    return {
      mergedContent: normalizedExisting,
      addedRulesCount: 0,
      skippedDuplicatesCount,
      changed: false
    }
  }

  const eol = normalizedExisting.includes('\r\n') ? '\r\n' : '\n'
  if (!normalizedExisting.trim()) {
    return {
      mergedContent: generatedContent,
      addedRulesCount,
      skippedDuplicatesCount,
      changed: true
    }
  }

  const base = normalizedExisting.replace(/(?:\r?\n)+$/, '')
  const block = [t('gitignoreGeneratedHeader'), ...appendedLines].join(eol)
  const mergedContent = `${base}${eol}${eol}${block}${eol}`

  return {
    mergedContent,
    addedRulesCount,
    skippedDuplicatesCount,
    changed: true
  }
}
