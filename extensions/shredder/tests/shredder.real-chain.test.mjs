// shredder 真实宿主链路（Real Host Chain）端到端测试
// 零假宿主 Mock：100% 走真实 FileSystemService.#grants + 真实 BuiltinPluginHostService(ShredderPlugin) + 真实磁盘覆写销毁
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRealHost, mount, REAL_HOST_SKIP_REASON, tick } from '../../shared/real-host-harness.mjs'
import { setRuntimeLocale } from '@ztools/declarative-ui'

setRuntimeLocale('zh-CN')
const { default: ShredderCommand } = await import('../dist/index.js')

async function waitUntil(pred, timeoutMs = 6000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (pred()) return true
    await new Promise((r) => setTimeout(r, 40))
  }
  return false
}

test('真实链路 JTBD-1: 单栏全宽队列无空左栏 -> 选入真实非空与 0 字节文件 -> 确认并补父目录写授权 -> 真实物理覆写销毁', { skip: REAL_HOST_SKIP_REASON }, async () => {
  const realHost = createRealHost({ pluginId: 'shredder' })
  try {
    const secretFile = realHost.writeTempFile('private/secret.txt', 'sensitive-credential-data-12345')
    const emptyLock = realHost.writeTempFile('private/empty.lock', '')

    const view = await mount(ShredderCommand, realHost)
    await tick(10)

    // 1. 验证重构为单栏全宽队列（无 subList、无 32% 左栏空占位）
    assert.equal(view.tree().props.subList, undefined, 'shredder 应使用极简单栏布局一，不切分无意义的左栏来源筛选')
    assert.ok(view.emptyView(), '空态应使用 List.EmptyView 给出明确引导')

    // 2. 通过顶栏「选择文件」（仅只读授权）导入普通文件 + 0 字节文件
    const pickFilesBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'pick-files')
    assert.ok(pickFilesBtn)
    realHost.queueOpenDialog([secretFile, emptyLock])
    pickFilesBtn.onAction()

    const imported = await waitUntil(() => view.items().length === 2)
    assert.equal(imported, true, `应成功导入普通文件与 0 字节文件，实际: ${view.items().length}`)

    // 勾选 2 个文件后顶栏依然保留「选择文件夹」
    assert.equal(view.tree().props.filterBar.actions.some((a) => a.id === 'pick-folder'), true, '勾选后顶栏仍应保留选择文件夹入口')

    // 校验行尾主动作始终为「勾选 / 取消勾选」闭环：点击勾选后原地变为「取消勾选」，再次点击可取消勾选
    const row0Initial = view.items()[0]
    assert.equal(view.actions(row0Initial)[0].props.title, '勾选', '未勾选时行尾主动作应为「勾选」')
    await view.run(row0Initial, '勾选')
    await tick(5)
    assert.equal(view.items()[0].props.checked, true, '点击「勾选」后第 1 行应为已勾选')
    assert.equal(view.actions(view.items()[0])[0].props.title, '取消勾选', '已勾选后行尾主动作必须变为「取消勾选」')
    assert.equal(view.actions(view.items()[1])[0].props.title, '勾选', '有其他行已勾选时，未勾选行行尾仍应保持「勾选」')
    await view.run(view.items()[0], '取消勾选')
    await tick(5)
    assert.equal(view.items()[0].props.checked, false, '点击「取消勾选」后第 1 行应恢复未勾选')
    assert.equal(view.actions(view.items()[0])[0].props.title, '勾选', '取消勾选后行尾主动作应恢复为「勾选」')

    // 勾选全部 2 个文件并触发粉碎：强确认 + 自动按父目录补写授权 -> 真实物理覆写并从磁盘消失
    for (const row of view.items()) {
      row.props.onCheckChange(true)
    }
    await tick(5)
    realHost.setConfirm(true)
    realHost.queueSelectFolderDialog(path.dirname(secretFile))
    const firstRow = view.items()[0]
    assert.equal(view.actions(firstRow)[0].props.title, '取消勾选', '全选后行尾主动作仍应为「取消勾选」而非危险粉碎按钮')
    const shredMenuAction = view.actions(firstRow).find((a) => a.props.title.includes('粉碎已勾选文件'))
    assert.ok(shredMenuAction, '勾选后动作面板中仍应提供「粉碎已勾选文件」入口')
    await view.run(firstRow, shredMenuAction.props.title)

    const shredded = await waitUntil(() => !fs.existsSync(secretFile) && !fs.existsSync(emptyLock))
    assert.equal(shredded, true, `两个真实文件应已被彻底物理销毁，toasts=${JSON.stringify(realHost.toasts)}`)
    assert.equal(realHost.lastToast()?.style, 'SUCCESS')

    view.unmount()
  } finally {
    await realHost.dispose()
  }
})
