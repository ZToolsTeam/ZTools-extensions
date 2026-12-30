import test from 'node:test'
import { gitTestTool } from '../../shared/test-tools.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import { createRealHost, REAL_HOST_SKIP_REASON } from '../../shared/real-host-harness.mjs'
import {
  COMMIT_TYPES,
  CommitBuilderForm,
  GIT_EMERGENCY_DATABASE,
  GITIGNORE_STACK_TEMPLATES,
  buildConventionalCommit,
  buildEmergencyGuide,
  commands,
  detectDefaultShellSyntax,
  generateGitignoreContent,
  getEmergencyDatabase,
  mergeGitignoreContent,
  parseCommitInput,
  quotePosixShellArg,
  quotePowerShellArg,
  searchGitEmergencies
} from '../dist/index.js'
import { GIT_HELPER_MESSAGES } from '../dist/i18n.js'

let host = createHost()
const views = []
const undoPosix = getEmergencyDatabase('posix').find((item) => item.id === 'undo-last-commit-keep-changes')
const undoPs = getEmergencyDatabase('powershell').find((item) => item.id === 'undo-last-commit-keep-changes')

const shellFile = process.platform === 'darwin' ? '/bin/zsh' : gitTestTool('bash')
const shellArgs = process.platform === 'darwin' ? ['-f', '-c'] : ['--noprofile', '--norc', '-c']
const gitBinDirs =
  process.platform === 'win32'
    ? [
        path.resolve(path.dirname(shellFile), '..', '..', 'cmd'),
        path.resolve(path.dirname(shellFile), '..', '..', 'mingw64', 'bin'),
        path.dirname(shellFile)
      ].filter((d) => fs.existsSync(d))
    : []

const roots = []
const basePath = process.env.PATH || process.env.Path || ''
const env = {
  ...process.env,
  PATH: [...gitBinDirs, basePath].filter(Boolean).join(path.delimiter),
  GIT_AUTHOR_NAME: '插件隔离测试',
  GIT_AUTHOR_EMAIL: 'audit@example.invalid',
  GIT_COMMITTER_NAME: '插件隔离测试',
  GIT_COMMITTER_EMAIL: 'audit@example.invalid'
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-git-helper-'))
  roots.push(root)
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  const shell = (command) =>
    execFileSync(shellFile, [...shellArgs, command], {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  const powershell = (command) =>
    execFileSync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
      {
        cwd: root,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
  git('init', '--initial-branch=main')
  const commits = []
  for (const n of [1, 2, 3]) {
    fs.writeFileSync(path.join(root, 'sample.txt'), `测试版本 ${n}`)
    git('add', 'sample.txt')
    git('-c', 'commit.gpgsign=false', 'commit', '-m', `test: 创建隔离样本 ${n}`)
    commits.push(git('rev-parse', 'HEAD'))
  }
  return { root, git, shell, powershell, commits }
}

function clearReadOnlyTree(targetPath) {
  const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false })
  if (!stat || stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    try {
      fs.chmodSync(targetPath, 0o700)
    } catch {
      /* 忽略单目录权限异常 */
    }
    for (const name of fs.readdirSync(targetPath)) clearReadOnlyTree(path.join(targetPath, name))
    return
  }
  try {
    fs.chmodSync(targetPath, 0o666)
  } catch {
    /* 忽略单文件权限异常 */
  }
}

function cleanupRoots() {
  for (const root of roots.splice(0)) {
    try {
      if (process.platform === 'win32') clearReadOnlyTree(root)
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    } catch {
      // 独立隔离每个临时仓库删除，避免单个句柄暂占中断其余清理
    }
  }
}
process.once('exit', cleanupRoots)

async function open(component) {
  const view = await mount(component)
  views.push(view)
  await tick()
  return view
}

const withPlatform = async (platform, fn) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    value: { platform, userAgent: '' },
    configurable: true
  })
  try {
    return await fn()
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original)
    else delete globalThis.navigator
  }
}

function findNode(tree, predicate) {
  if (!tree || typeof tree !== 'object') return null
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const found = findNode(item, predicate)
      if (found) return found
    }
    return null
  }
  if (predicate(tree)) return tree
  const fromChildren = findNode(tree.children, predicate)
  if (fromChildren) return fromChildren
  for (const v of Object.values(tree.props || {})) {
    if (v && typeof v === 'object' && (v.type || Array.isArray(v))) {
      const found = findNode(v, predicate)
      if (found) return found
    }
  }
  return null
}

test.beforeEach(() => host.reset())
test.afterEach(() => {
  views.splice(0).forEach((view) => view.unmount())
  cleanupRoots()
})

test('真实 Git (POSIX)：撤销只回退一次并保留恢复分支、暂存与未暂存内容', () => {
  const { root, git, shell, commits } = fixture()
  fs.writeFileSync(path.join(root, 'staged.txt'), '已暂存内容')
  git('add', 'staged.txt')
  fs.writeFileSync(path.join(root, 'sample.txt'), '尚未暂存的修改')
  fs.writeFileSync(path.join(root, 'untracked.txt'), '尚未跟踪的文件')
  const beforeIndex = git('write-tree')
  shell(undoPosix.primaryCommand)
  assert.equal(git('rev-parse', 'HEAD'), commits[1])
  assert.equal(git('rev-parse', 'backup/before-undo'), commits[2])
  assert.equal(git('write-tree'), beforeIndex)
  shell(undoPosix.steps[1].cmd)
  assert.equal(git('rev-parse', 'HEAD'), commits[1])
  assert.equal(git('diff', '--cached'), '')
  assert.equal(fs.readFileSync(path.join(root, 'sample.txt'), 'utf8'), '尚未暂存的修改')
  assert.equal(fs.readFileSync(path.join(root, 'staged.txt'), 'utf8'), '已暂存内容')
  assert.equal(fs.readFileSync(path.join(root, 'untracked.txt'), 'utf8'), '尚未跟踪的文件')
  assert.throws(() => shell(undoPosix.primaryCommand))
  assert.equal(git('rev-parse', 'HEAD'), commits[1], '备份重名后不得继续重置')
})

test('整份操作指南粘进 shell 也不会依次执行互斥操作', () => {
  const { git, shell, commits } = fixture()
  for (const item of GIT_EMERGENCY_DATABASE) {
    const guide = buildEmergencyGuide(item, 'posix')
    assert.ok(guide.split('\n').every((line) => line.startsWith('# ')))
    shell(guide)
    assert.equal(git('rev-parse', 'HEAD'), commits[2])
    assert.equal(git('status', '--short'), '')
  }
})

test('真实 Git：创建工作分支保留未提交内容及原分支', () => {
  const { root, git, shell, commits } = fixture()
  fs.writeFileSync(path.join(root, 'sample.txt'), '继续开发内容')
  shell(GIT_EMERGENCY_DATABASE.find((item) => item.id === 'committed-to-wrong-branch').primaryCommand)
  assert.equal(git('branch', '--show-current'), 'feat/new-work')
  assert.equal(git('rev-parse', 'main'), commits[2])
  assert.equal(fs.readFileSync(path.join(root, 'sample.txt'), 'utf8'), '继续开发内容')
})

test('真实 POSIX shell：提交说明中的命令替换、引号、感叹号与多段落均为字面内容', () => {
  const { root, git, shell } = fixture()
  fs.writeFileSync(path.join(root, 'sample.txt'), '新的变更')
  git('add', 'sample.txt')
  const built = buildConventionalCommit({
    type: 'fix',
    scope: '测试',
    subject: "保留 '单引号'、\"双引号\"、$HOME、$(touch injected)、`touch injected2`、! 与反斜杠\\",
    body: '第一行详细说明\n第二行详细说明',
    footer: 'Closes #42',
    breaking: true,
    breakingDescription: '移除旧版接口',
    shellSyntax: 'posix'
  })
  assert.equal(built.isValid, true)
  shell(built.gitCommand.replace('git commit', 'git -c commit.gpgsign=false commit'))
  assert.equal(git('log', '-1', '--format=%B'), built.message)
  assert.equal(fs.existsSync(path.join(root, 'injected')), false)
  assert.equal(fs.existsSync(path.join(root, 'injected2')), false)
})

test('真实 Windows PowerShell：急救命令原生可执行且无 awk，撤销重名阻断且提交命令防注入', { skip: process.platform !== 'win32' }, () => {
  const { root, git, powershell, commits } = fixture()

  // 1. PowerShell 撤销命令真实执行 + 重名备份分支不继续 reset
  powershell(undoPs.primaryCommand)
  assert.equal(git('rev-parse', 'HEAD'), commits[1])
  assert.equal(git('rev-parse', 'backup/before-undo'), commits[2])
  assert.throws(() => powershell(undoPs.primaryCommand))
  assert.equal(git('rev-parse', 'HEAD'), commits[1], 'PowerShell 下备份分支重名后不得继续 reset')

  // 2. PowerShell 找回被 drop 的 stash 命令真实执行（不依赖 awk）
  const stashItem = getEmergencyDatabase('powershell').find((i) => i.id === 'recover-dropped-stash')
  assert.doesNotMatch(stashItem.primaryCommand, /\bawk\b/)
  fs.writeFileSync(path.join(root, 'sample.txt'), '待暂存改动')
  git('stash', 'push', '-m', 'temp-work')
  const stashHash = git('rev-parse', 'stash@{0}')
  git('stash', 'drop', 'stash@{0}')
  const foundHashes = powershell(stashItem.primaryCommand).trim().split(/\r?\n/).map((s) => s.trim())
  assert.ok(foundHashes.includes(stashHash), `PowerShell 应找到悬空 stash 哈希 ${stashHash}，实际: ${foundHashes}`)

  // 3. PowerShell 规范提交多段落防注入
  fs.writeFileSync(path.join(root, 'sample.txt'), 'PowerShell 提交测试')
  git('add', 'sample.txt')
  const built = buildConventionalCommit({
    type: 'feat',
    scope: 'ps',
    subject: "保留 '单引号'、$env:USER、$(New-Item injected_ps)、! 字符",
    body: '正文说明',
    footer: 'Closes #99',
    shellSyntax: 'powershell'
  })
  assert.equal(built.isValid, true)
  powershell(built.gitCommand.replace('git commit', 'git -c commit.gpgsign=false commit'))
  assert.equal(git('log', '-1', '--format=%B'), built.message)
  assert.equal(fs.existsSync(path.join(root, 'injected_ps')), false)
})

test('终端语法按宿主平台自动适配，并支持一键切换与分步独立复制', async () => {
  await withPlatform('Win32', async () => {
    assert.equal(detectDefaultShellSyntax(), 'powershell')
    const view = await open(commands['git-emergency'])
    assert.match(view.text(), /Windows PowerShell（自动适配）/)

    const stashItem = view.item('recover-dropped-stash')
    assert.doesNotMatch(stashItem.props.subtitle, /\bawk\b/)
    assert.match(stashItem.props.detail.props.markdown, /```powershell\n/)

    // 分步独立复制：步骤 1 与步骤 2 均独立可执行
    const stashActions = view.actions(stashItem)
    assert.ok(stashActions.some((a) => a.props.title === '复制步骤 1'))
    assert.ok(stashActions.some((a) => a.props.title === '复制步骤 2'))
    await view.run(stashItem, '复制步骤 2')
    assert.equal(host.clipboard.text, 'git stash apply "确认后的悬空提交哈希"')

    // 危险操作警示在 Detail 中显式呈现
    const cleanItem = view.item('clean-untracked-files')
    assert.match(cleanItem.props.detail.props.markdown, /危险操作警示/)

    // 通过 filterBar 一键切换到 POSIX 语法
    const toggleAction = view.tree().props.filterBar.actions.find((a) => a.id === 'toggle-shell-syntax')
    toggleAction.onAction()
    await tick()
    assert.match(view.text(), /POSIX \(Bash \/ zsh\)（手动切换）/)
    assert.match(view.item('recover-dropped-stash').props.subtitle, /\bawk\b/)
  })

  await withPlatform('MacIntel', async () => {
    assert.equal(detectDefaultShellSyntax(), 'posix')
    const view = await open(commands['git-emergency'])
    assert.match(view.text(), /POSIX \(Bash \/ zsh\)（自动适配）/)
    assert.match(view.item('undo-last-commit-keep-changes').props.subtitle, /&&/)
  })
})

test('三个显式入口选择对应模式；空提交说明不生成可复制命令', async () => {
  await withPlatform('MacIntel', async () => {
    const emergency = await open(commands['git-emergency'])
    assert.match(emergency.text(), /git reset --mixed HEAD/)
    assert.match(emergency.text(), /复制带说明的操作指南/)
    await emergency.run(emergency.item(undoPosix.id), '复制首选救命命令')
    assert.equal(host.clipboard.text, undoPosix.primaryCommand)
    await emergency.run(emergency.item(undoPosix.id), '复制带说明的操作指南')
    assert.ok(host.clipboard.text.split('\n').every((line) => line.startsWith('# ')))

    const commit = await open(commands['git-commit-builder'])
    assert.equal(commit.tree().props.searchBarAccessory.props.value, 'commit')
    assert.doesNotMatch(commit.text(), /复制完整 git commit 命令/)
    commit.tree().props.onSearchTextChange('auth:修复登录失败')
    await tick()
    assert.match(commit.text(), /fix\(auth\): 修复登录失败/)
    assert.match(commit.text(), /复制完整 git commit 命令/)
    await commit.run(commit.item('fix'), '复制完整 git commit 命令')
    assert.equal(host.clipboard.text, "git commit -m 'fix(auth): 修复登录失败'")

    const ignore = await open(commands['gitignore-generator'])
    assert.equal(ignore.tree().props.searchBarAccessory.props.value, 'gitignore')
    await ignore.search('Python')
    assert.ok(ignore.items().some((i) => i.props.id === 'Python'))
    await ignore.run(ignore.item('Python'), '勾选')
    assert.match(ignore.text(), /已选 3 个栈/)
    assert.match(ignore.text(), /__pycache__/)
    assert.match(ignore.text(), /\.idea/, '筛选不清除原有勾选')
    await ignore.search('')
    const clearAction = ignore.tree().props.filterBar.actions.find((a) => a.id === 'clear-gitignore-stacks')
    clearAction.onAction()
    await tick()
    assert.match(ignore.text(), /已选 0 个栈，去重后 0 条规则/)
  })
})

test('规范提交生成器 Form：支持类型/作用域/中英文摘要/正文/Footer/破坏性变更与实时预览复制', async () => {
  const commitList = await open(commands['git-commit-builder'])
  const formBtn = commitList.tree().props.filterBar.actions.find((a) => a.id === 'open-commit-form')
  assert.ok(formBtn)
  formBtn.onAction()
  await tick()
  assert.equal(host.pushed.length, 1, '点击规范提交表单应 push 表单页面')

  const formView = await open(() => CommitBuilderForm({ initialType: 'feat', initialShellSyntax: 'powershell' }))
  const tree = formView.tree()
  assert.equal(tree.type, 'Form')

  // 未填摘要时直接提交：应提示失败且不写入剪贴板
  const submitAction = formView.actions(null).find((a) => a.props.title === '复制完整 git commit 命令')
  await submitAction.props.onSubmit()
  await tick()
  assert.equal(host.clipboard.text, '')
  assert.equal(String(host.lastToast().style).toLowerCase(), 'failure')

  // 填写完整字段
  findNode(formView.tree(), (n) => n.props?.id === 'scope').props.onChange('auth')
  findNode(formView.tree(), (n) => n.props?.id === 'subject').props.onChange('支持 OAuth2 登录')
  findNode(formView.tree(), (n) => n.props?.id === 'body').props.onChange('补充令牌刷新与失效重试')
  findNode(formView.tree(), (n) => n.props?.id === 'footer').props.onChange('Closes #128')
  findNode(formView.tree(), (n) => n.props?.id === 'breaking').props.onChange(true)
  await tick()
  findNode(formView.tree(), (n) => n.props?.id === 'breakingDescription').props.onChange('移除旧版 cookie 登录')
  await tick()

  // 实时预览应包含完整命令与正文
  const previewNode = findNode(formView.tree(), (n) => n.type === 'Form.Description')
  assert.match(previewNode.props.markdown, /feat\(auth\)!: 支持 OAuth2 登录/)
  assert.match(previewNode.props.markdown, /BREAKING CHANGE: 移除旧版 cookie 登录/)
  assert.match(previewNode.props.markdown, /Closes #128/)

  // 提交复制完整命令
  await formView.actions(null).find((a) => a.props.title === '复制完整 git commit 命令').props.onSubmit()
  await tick()
  assert.equal(
    host.clipboard.text,
    "git commit -m 'feat(auth)!: 支持 OAuth2 登录' -m '补充令牌刷新与失效重试' -m 'BREAKING CHANGE: 移除旧版 cookie 登录\nCloses #128'"
  )
  assert.equal(String(host.lastToast().style).toLowerCase(), 'success')

  // 仅复制提交说明
  await formView.actions(null).find((a) => a.props.title === '仅复制提交说明').props.onAction()
  await tick()
  assert.equal(
    host.clipboard.text,
    'feat(auth)!: 支持 OAuth2 登录\n\n补充令牌刷新与失效重试\n\nBREAKING CHANGE: 移除旧版 cookie 登录\nCloses #128'
  )

  // 重置表单
  formView.actions(null).find((a) => a.props.title === '重置表单').props.onAction()
  await tick()
  assert.equal(findNode(formView.tree(), (n) => n.props?.id === 'subject').props.value, '')
})

test('空说明、非法 scope 或控制字符拒绝；忽略规则合并去重且保留自定义规则', () => {
  assert.equal(buildConventionalCommit({ type: 'fix', subject: '' }).gitCommand, '')
  assert.equal(buildConventionalCommit({ type: 'fix', subject: '坏\0内容' }).isValid, false)
  assert.equal(buildConventionalCommit({ type: 'fix', scope: 'bad scope', subject: '有效说明' }).isValid, false)
  assert.equal(quotePosixShellArg("a'b"), "'a'\"'\"'b'")
  assert.equal(quotePowerShellArg("a'b$x"), "'a''b$x'")

  const result = generateGitignoreContent(['Node', 'Node'], ['custom-file', 'custom-file'])
  assert.equal(result.content.split('\n').filter((line) => line === 'custom-file').length, 1)
  assert.match(result.content, /node_modules/)

  const empty = generateGitignoreContent([])
  assert.equal(empty.totalUniqueRules, 0)
  assert.deepEqual(empty.selectedStacks, [])
  assert.doesNotMatch(empty.content, /DS_Store|Thumbs/)
})

test('scope 解析：网址、含空格的前缀、类型前缀不会被误当作 scope', () => {
  assert.deepEqual(parseCommitInput('auth:修复登录失败'), { scope: 'auth', subject: '修复登录失败' })
  assert.deepEqual(parseCommitInput('fix: 修复登录失败'), { scope: '', subject: '修复登录失败' })
  assert.deepEqual(parseCommitInput('see https://example.com'), { scope: '', subject: 'see https://example.com' })
  assert.deepEqual(parseCommitInput('https://example.com 文档'), { scope: '', subject: 'https://example.com 文档' })
  assert.deepEqual(parseCommitInput('修复 登录:失败'), { scope: '', subject: '修复 登录:失败' })
  assert.deepEqual(parseCommitInput(':只有冒号'), { scope: '', subject: ':只有冒号' })
  assert.deepEqual(parseCommitInput('   '), { scope: '', subject: '' })
  assert.deepEqual(parseCommitInput('fix:'), { scope: '', subject: '' })
})

test('换行与制表符按空格处理；其它控制字符给出对应提示且界面如实显示', async () => {
  const tab = buildConventionalCommit({ type: 'fix', subject: '修复\t登录\r\n失败' })
  assert.equal(tab.isValid, true)
  assert.equal(tab.message, 'fix: 修复 登录 失败')
  const bad = buildConventionalCommit({ type: 'fix', subject: '坏\u0007内容' })
  assert.equal(bad.isValid, false)
  assert.match(bad.validationHint, /控制字符/)
  assert.match(buildConventionalCommit({ type: 'fix', subject: '' }).validationHint, /不能为空/)
  const commit = await open(commands['git-commit-builder'])
  commit.tree().props.onSearchTextChange('坏\u0007内容')
  await tick()
  assert.match(commit.text(), /控制字符/)
  assert.doesNotMatch(commit.text(), /复制完整 git commit 命令/)
})

test('gitignore 模板库扩充至 30+ 主流栈，保留 Cargo.lock/包装器 jar/vendor/ 且安全合并去重不覆盖已有规则', () => {
  assert.ok(
    GITIGNORE_STACK_TEMPLATES.length >= 30,
    `模板库应 >= 30 个，实际 ${GITIGNORE_STACK_TEMPLATES.length}`
  )
  const ids = GITIGNORE_STACK_TEMPLATES.map((tpl) => tpl.id)
  for (const required of ['Cpp', 'CSharp', 'Swift', 'Android', 'Flutter', 'Docker', 'Terraform', 'Kubernetes', 'Unity', 'Linux']) {
    assert.ok(ids.includes(required), `缺少主流模板: ${required}`)
  }

  const rust = generateGitignoreContent(['Rust']).content.split('\n')
  assert.ok(!rust.includes('Cargo.lock'))
  const go = generateGitignoreContent(['Go']).content.split('\n')
  assert.ok(!go.includes('vendor/'))
  const java = generateGitignoreContent(['Java']).content.split('\n')
  const jar = java.indexOf('*.jar')
  assert.ok(
    jar >= 0 &&
      java.indexOf('!gradle/wrapper/gradle-wrapper.jar') > jar &&
      java.indexOf('!.mvn/wrapper/maven-wrapper.jar') > jar
  )

  // 安全合并去重：保留用户原注释与自定义规则
  const existing = '# 我的自定义规则\nmy-secret.key\nnode_modules/\n'
  const generated = generateGitignoreContent(['Node']).content
  const merged = mergeGitignoreContent(existing, generated)
  assert.equal(merged.changed, true)
  assert.equal(merged.skippedDuplicatesCount, 1, 'node_modules/ 应被识别为重复跳过')
  assert.ok(merged.mergedContent.startsWith('# 我的自定义规则\nmy-secret.key\nnode_modules/\n'))
  assert.equal(
    merged.mergedContent.split('\n').filter((l) => l.trim() === 'node_modules/').length,
    1,
    '合并后 node_modules/ 只能出现一次'
  )
  assert.match(merged.mergedContent, /dist\//)

  // 再次合并同样内容：无新增规则，changed === false
  const second = mergeGitignoreContent(merged.mergedContent, generated)
  assert.equal(second.changed, false)
  assert.equal(second.addedRulesCount, 0)
  assert.equal(second.mergedContent, merged.mergedContent)
})

test('真实宿主链路：显式选择项目目录创建与安全合并写入 .gitignore（含取消、二次去重与未勾选拦截）', { skip: REAL_HOST_SKIP_REASON }, async () => {
  const realHost = createRealHost({ pluginId: 'git-helper' })
  try {
    const projectDir = path.join(realHost.tempRoot, 'demo-repo')
    fs.mkdirSync(projectDir, { recursive: true })
    const targetFile = path.join(projectDir, '.gitignore')

    const ignore = await mount(commands['gitignore-generator'], realHost)
    views.push(ignore)
    await tick()

    // 勾选 Node 与 Docker
    await ignore.run(ignore.item('Node'), '勾选')
    await ignore.run(ignore.item('Docker'), '勾选')

    // 1. 用户取消目录选择：不创建文件
    realHost.queueCancelFolderDialog()
    await ignore.run(ignore.item('Node'), '选择项目目录并安全合并写入 .gitignore')
    await tick()
    assert.equal(fs.existsSync(targetFile), false)

    // 2. 首次选择空项目目录：创建 .gitignore
    realHost.queueSelectFolderDialog(projectDir)
    await ignore.run(ignore.item('Node'), '选择项目目录并安全合并写入 .gitignore')
    await tick()
    assert.equal(fs.existsSync(targetFile), true)
    const createdText = fs.readFileSync(targetFile, 'utf8')
    assert.match(createdText, /node_modules\//)
    assert.match(createdText, /\.docker\//)
    assert.equal(realHost.lastToast().title, '已创建 .gitignore')

    // 3. 用户手动在 .gitignore 中加入自定义规则后，再合并新模板 Python：保留用户规则且不重复已有规则
    fs.writeFileSync(targetFile, `# 团队保留规则\ncustom-local.db\n${createdText}`, 'utf8')
    await ignore.run(ignore.item('Python'), '勾选')
    realHost.queueSelectFolderDialog(projectDir)
    await ignore.run(ignore.item('Python'), '选择项目目录并安全合并写入 .gitignore')
    await tick()
    const mergedText = fs.readFileSync(targetFile, 'utf8')
    assert.ok(mergedText.startsWith('# 团队保留规则\ncustom-local.db\n'))
    assert.match(mergedText, /__pycache__\//)
    assert.equal(mergedText.split(/\r?\n/).filter((l) => l.trim() === 'dist/').length, 1)
    assert.equal(realHost.lastToast().title, '已安全合并写入 .gitignore')

    // 4. 再次写入同样已选模板：应提示无需更新，文件内容原样不变
    realHost.queueSelectFolderDialog(projectDir)
    await ignore.run(ignore.item('Python'), '选择项目目录并安全合并写入 .gitignore')
    await tick()
    assert.equal(fs.readFileSync(targetFile, 'utf8'), mergedText)
    assert.equal(realHost.lastToast().title, '无需更新 .gitignore')

    // 5. 清空已选后尝试写入：应提示失败且不调用对话框
    const clearAction = ignore.tree().props.filterBar.actions.find((a) => a.id === 'clear-gitignore-stacks')
    clearAction.onAction()
    await tick()
    const callsBefore = realHost.ipcCalls.length
    await ignore.run(ignore.item('Node'), '选择项目目录并安全合并写入 .gitignore')
    await tick()
    assert.equal(realHost.ipcCalls.length, callsBefore)
    assert.equal(String(realHost.lastToast().style).toLowerCase(), 'failure')
  } finally {
    await realHost.dispose()
    host = createHost()
  }
})

test('真实 Git：Java 模板不会忽略 Gradle 包装器 jar，Rust 模板不会忽略 Cargo.lock', () => {
  const { root, git } = fixture()
  fs.writeFileSync(path.join(root, '.gitignore'), generateGitignoreContent(['Java', 'Rust', 'macOS']).content)
  fs.mkdirSync(path.join(root, 'gradle/wrapper'), { recursive: true })
  for (const file of ['gradle/wrapper/gradle-wrapper.jar', 'lib.jar', 'Cargo.lock', '.DS_Store']) {
    fs.writeFileSync(path.join(root, file), 'x')
  }
  const ignored = (file) => {
    try {
      git('check-ignore', '-q', file)
      return true
    } catch {
      return false
    }
  }
  assert.equal(ignored('gradle/wrapper/gradle-wrapper.jar'), false)
  assert.equal(ignored('Cargo.lock'), false)
  assert.equal(ignored('lib.jar'), true)
  assert.equal(ignored('.DS_Store'), true)
})

test('gitignore 默认只勾当前系统与常用 IDE，详情显示模板中文名，首行注释简短，勾选动作标题不截断', async () => {
  for (const [platform, system, other] of [
    ['MacIntel', 'macOS', 'Windows'],
    ['Win32', 'Windows', 'macOS']
  ]) {
    await withPlatform(platform, async () => {
      const ignore = await open(commands['gitignore-generator'])
      const checked = ignore
        .items()
        .filter((i) => i.props.accessories[0].tag === '已勾选合并')
        .map((i) => i.props.id)
      assert.deepEqual(checked.sort(), [system, 'IDEs'].sort(), platform)
      assert.ok(ignore.items().find((i) => i.props.id === other).props.accessories[0].tag === '未选')
      const merged = ignore
        .item('IDEs')
        .props.detail.props.metadata.children.find((c) => c.props.title === '已合并技术栈').props.text
      assert.match(merged, /VS Code \/ Cursor \/ JetBrains IDE/)
      assert.doesNotMatch(merged, /^(macOS|Windows|IDEs)(、|$)|IDEs/)
      const titles = ignore.actions(ignore.item('IDEs')).map((a) => a.props.title)
      assert.ok(titles.includes('取消勾选'))
      assert.ok(ignore.actions(ignore.item('Node')).some((a) => a.props.title === '勾选'))
    })
  }
  const content = generateGitignoreContent(['Node', 'ReactVue', 'macOS']).content
  const first = content.split('\n')[0]
  assert.equal(first, '# 由 ZTools Git 助手生成')
  assert.ok(first.length < 40)
  assert.match(content, /### Node\.js \/ TypeScript ###/)
})

test('翻车详情不重复首选命令；提交类型副标题各不相同、无前缀标签，未写说明时也有主动作', async () => {
  await withPlatform('MacIntel', async () => {
    const emergency = await open(commands['git-emergency'])
    for (const entry of getEmergencyDatabase('posix')) {
      const md = emergency.item(entry.id).props.detail.props.markdown
      const occurrences = md.split('```bash\n' + entry.primaryCommand + '\n```').length - 1
      assert.equal(occurrences, 1, entry.id)
      assert.equal(emergency.actions(emergency.item(entry.id))[0].props.title, '复制首选救命命令')
    }
    const commit = await open(commands['git-commit-builder'])
    const items = commit.items()
    assert.equal(new Set(items.map((i) => i.props.subtitle)).size, items.length)
    assert.ok(items.every((i) => !(i.props.accessories || []).some((a) => String(a.tag || '').startsWith('前缀'))))
    await commit.run(commit.item('feat'), '复制类型前缀 feat:')
    assert.equal(host.clipboard.text, 'feat: ')
    commit.tree().props.onSearchTextChange('坏\u0000内容')
    await tick()
    assert.doesNotMatch(commit.text(), /复制完整 git commit 命令/)
    assert.equal(commit.actions(commit.item('fix'))[0].props.title, '复制类型前缀 fix:')
  })
})

test('提交生成器用中性文案，扩充紧急自救指南至 15+ 条，Conventional Commits 含完整 11 种类型', async () => {
  await withPlatform('MacIntel', async () => {
    const commit = await open(commands['git-commit-builder'])
    const text = commit.text()
    assert.doesNotMatch(text, /强制中文|团队标准|企业微信|扫码登录|41 款|咽喉|门禁|MFT|标杆插件/)
    assert.match(text, /选择 Conventional Commits 提交类型/)
    for (const ct of COMMIT_TYPES) {
      assert.ok(ct.examples.length > 0, ct.type)
      for (const ex of ct.examples) assert.match(ex, new RegExp(`^${ct.type}\\([a-z]+\\): \\S`), ex)
    }
    const types = COMMIT_TYPES.map((ct) => ct.type)
    for (const required of ['build', 'ci', 'style', 'revert']) {
      assert.ok(types.includes(required), `缺少提交类型: ${required}`)
    }
    assert.ok(GIT_EMERGENCY_DATABASE.length >= 15)
    for (const q of ['stash', 'detached', 'rebase', 'clean', 'unstage', 'cherry-pick']) {
      assert.ok(searchGitEmergencies(q).length >= 1, `未检索到场景: ${q}`)
    }

    commit.tree().props.onSearchTextChange('api:移除旧版 v1 接口')
    await tick()
    await commit.run(commit.item('feat'), '开启破坏性变更标记 (!)')
    await tick()
    await commit.run(commit.item('feat'), '复制完整 git commit 命令')
    assert.equal(host.clipboard.text, "git commit -m 'feat(api)!: 移除旧版 v1 接口'")
    await commit.run(commit.item('feat'), '关闭破坏性变更标记 (!)')
    await tick()
    await commit.run(commit.item('feat'), '仅复制提交说明')
    assert.equal(host.clipboard.text, 'feat(api): 移除旧版 v1 接口')
  })
})

test('中英文 i18n 词典键集合与占位符 100% 一致，无空字符串与彩色 Emoji', () => {
  const zh = GIT_HELPER_MESSAGES['zh-CN']
  const en = GIT_HELPER_MESSAGES['en-US']
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(zhKeys, enKeys, 'zh-CN 与 en-US 键集合必须完全一致')

  const extractPlaceholders = (str) =>
    [...new Set((str.match(/\{[A-Za-z0-9_]+\}/g) || []))].sort()

  const emojiRe = /\p{Extended_Pictographic}/u

  for (const key of zhKeys) {
    assert.ok(zh[key].trim().length > 0, `zh-CN.${key} 不能为空`)
    assert.ok(en[key].trim().length > 0, `en-US.${key} 不能为空`)
    assert.deepEqual(
      extractPlaceholders(zh[key]),
      extractPlaceholders(en[key]),
      `占位符不一致: ${key}`
    )
    assert.equal(emojiRe.test(zh[key]), false, `zh-CN.${key} 不得包含彩色 Emoji`)
    assert.equal(emojiRe.test(en[key]), false, `en-US.${key} 不得包含彩色 Emoji`)
  }
})

test('大白话检索：带空格、中英混输与口语同义词按分词 AND 命中，拼音与首字母保持可用', async () => {
  const { tokenizeEmergencyQuery, pinyinInitials } = await import('../dist/git-helper-service.js')
  const firstId = (q) => searchGitEmergencies(q)[0]?.id
  const ids = (q) => searchGitEmergencies(q).map((item) => item.id)
  // 报告中的口语查询全部能命中最相关的场景，并排在第一位
  assert.equal(firstId('撤销 commit'), 'undo-last-commit-keep-changes')
  assert.equal(firstId('撤销commit'), 'undo-last-commit-keep-changes')
  assert.equal(firstId('撤回提交'), 'undo-last-commit-keep-changes')
  assert.equal(firstId('reset --hard 找回'), 'recover-deleted-branch-or-hard-reset')
  assert.equal(firstId('误提交到 main'), 'committed-to-wrong-branch')
  assert.equal(firstId('push 错了'), 'revert-pushed-public-commit')
  assert.ok(ids('删除了分支').includes('recover-deleted-branch-or-hard-reset'))
  assert.equal(firstId('wrong branch'), 'committed-to-wrong-branch')
  // 多词 AND：任一词无法命中则无结果，不退化成 OR
  assert.deepEqual(ids('提交 不存在的词汇'), [])
  assert.deepEqual(ids('xyzabc'), [])
  // 空白查询返回全部
  assert.equal(searchGitEmergencies('   ').length, GIT_EMERGENCY_DATABASE.length)
  // 全拼与首字母
  assert.ok(ids('chexiao').includes('undo-last-commit-keep-changes'))
  assert.equal(firstId('cxtj'), 'undo-last-commit-keep-changes')
  assert.equal(pinyinInitials('chexiaotijiao'), 'cxtj')
  assert.equal(pinyinInitials('amend'), '')
  // 分词：中英边界、标点、虚词
  assert.deepEqual(tokenizeEmergencyQuery('撤销commit，了').map((tk) => tk.literal), ['撤销', 'commit', '了'])
  assert.deepEqual(tokenizeEmergencyQuery('误提交到').map((tk) => tk.parts.map((g) => g[0])), [['误', '提交']])
  assert.deepEqual(tokenizeEmergencyQuery('reset --hard').map((tk) => tk.literal), ['reset', 'hard'])
  assert.deepEqual(tokenizeEmergencyQuery(''), [])
})
