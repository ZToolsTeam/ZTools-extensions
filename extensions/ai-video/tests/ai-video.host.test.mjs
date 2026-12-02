import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getLocale, setRuntimeLocale } from '@ztools/declarative-ui'
import * as aiVideo from '../dist/index.js'

async function withRealElectronWindow(handlers, fn) {
  const prevWindow = globalThis.window
  const calls = []
  const transportMethods = {}

  for (const [channel, impl] of Object.entries(handlers)) {
    transportMethods[channel] = async envelope => {
      const actualParams =
        envelope && typeof envelope === 'object' && 'params' in envelope && 'messageId' in envelope
          ? envelope.params
          : envelope
      calls.push({ channel, payload: actualParams })
      return impl(actualParams)
    }
  }

  globalThis.window = {
    __ztoolsElectron: {
      transport: {
        methods: transportMethods
      }
    }
  }

  try {
    return await fn(calls)
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = prevWindow
    }
  }
}

const VALID_CONFIG = {
  modelId: 'rife-v4-6',
  targetFps: '60fps',
  targetResolution: '4k_2160p',
  videoEncoder: 'hevc_nvenc',
  sceneChangeProtection: true
}

test('ai-video: 已删除 INITIAL_AI_VIDEO_FILES 与挂载扫描函数，selectAiVideoFiles 对齐全部支持格式并过滤不支持文件', async () => {
  assert.equal(aiVideo.INITIAL_AI_VIDEO_FILES, undefined)
  assert.equal(aiVideo.fetchAiVideoQueue, undefined)
  assert.equal(aiVideo.fetchAiVideoWorkspace, undefined)

  await withRealElectronWindow(
    {
      window_show_open_dialog: params => {
        assert.equal(
          params.filters,
          '视频与参考图|png;jpg;jpeg;webp;mp4;mov;mkv;avi;flv;webm;wmv;ts;m4v'
        )
        return {
          success: true,
          data: {
            canceled: false,
            filePaths: [
              'D:\\RealClips\\nested\\clip.mkv',
              'D:\\RealClips\\first_frame.webp',
              'D:\\RealClips\\notes.txt'
            ]
          }
        }
      },
      filesystem_get_file_size: ({ path: filePath }) => ({
        success: true,
        data: { success: true, size: filePath.endsWith('.mkv') ? 8000000 : 256000 }
      }),
      dllplugin_call: ({ plugin, func }) => {
        assert.equal(plugin, 'AiVideoPlugin')
        assert.equal(func, 'enhanceVideo')
        return {
          ok: true,
          outputPath: 'D:\\RealClips\\nested\\clip_60fps_4k_2160p.mp4',
          sizeBytes: 19500000
        }
      }
    },
    async () => {
      const imported = await aiVideo.selectAiVideoFiles()
      assert.equal(imported.error, undefined)
      assert.equal(imported.ignored, 1, 'notes.txt 应被统一过滤')
      assert.deepEqual(
        imported.files.map(f => f.name),
        ['clip.mkv', 'first_frame.webp']
      )

      const item = aiVideo.importedFileToAiVideoItem(imported.files[0])
      assert.equal(item.sourceFps, null)
      assert.equal(item.sourceResolution, '分辨率未读取')
      assert.equal(item.parentDir, 'D:\\RealClips\\nested')

      const res = await aiVideo.executeAiVideoBatch([item], VALID_CONFIG)
      assert.equal(res.ok, true)
      assert.equal(res.processedCount, 1)
      assert.equal(res.totalOutputBytes, 19500000)
      assert.equal(res.fromFallback, false)
    }
  )
})

test('ai-video: 无产出文件或无客户端时严禁假报成功', async () => {
  // 1. 无真实客户端时拒绝执行
  assert.equal(globalThis.window, undefined)
  const noHostPick = await aiVideo.selectAiVideoFiles()
  assert.deepEqual(noHostPick.files, [])
  assert.match(noHostPick.error, /需要在 ZTools 客户端中使用/)

  const sampleItem = {
    id: 'v1',
    name: 'clip.mp4',
    path: 'D:\\RealClips\\clip.mp4',
    parentDir: 'D:\\RealClips',
    extension: '.mp4',
    sizeBytes: 8000000,
    sourceFps: 30,
    sourceResolution: '1920×1080'
  }
  const noHostExec = await aiVideo.executeAiVideoBatch([sampleItem], VALID_CONFIG)
  assert.equal(noHostExec.ok, false)
  assert.equal(noHostExec.fromFallback, false)
  assert.match(noHostExec.error, /HOST_UNAVAILABLE/)

  // 2. 真实宿主下产出文件大小为 0 时严禁假报成功
  await withRealElectronWindow(
    {
      dllplugin_call: () => ({ ok: true, outputPath: 'D:\\RealClips\\non_existent.mp4', sizeBytes: 0 }),
      filesystem_get_file_size: () => 0,
      filesystem_stat: () => ({ size: 0 })
    },
    async () => {
      const failRes = await aiVideo.executeAiVideoBatch([sampleItem], VALID_CONFIG)
      assert.equal(failRes.ok, false, '无有效产出文件时严禁假报成功')
      assert.equal(failRes.fromFallback, false)
    }
  )
})

test('ai-video: 文件夹收集、输出文件排除与路径分隔符保留', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-ai-video-host-'))
  try {
    const dotted = path.join(tmpRoot, 'v1.5_素材')
    fs.mkdirSync(dotted, { recursive: true })
    fs.writeFileSync(path.join(dotted, 'raw.m4v'), 'video')
    fs.writeFileSync(path.join(dotted, 'frame.png'), 'img')
    fs.writeFileSync(path.join(dotted, 'raw_60fps_4k_2160p.mp4'), 'output')
    fs.writeFileSync(path.join(dotted, 'readme.txt'), 'skip')

    await withRealElectronWindow(
      {
        filesystem_get_directory_contents: ({ path: dir }) => {
          const files = fs.readdirSync(dir, { withFileTypes: true }).map(ent => {
            const st = fs.statSync(path.join(dir, ent.name))
            return { name: ent.name, size: ent.isDirectory() ? 0 : st.size, isDirectory: ent.isDirectory(), lastModified: st.mtime.toISOString() }
          })
          return { success: true, data: { success: true, files } }
        },
        filesystem_directory_exists: ({ path: target }) => ({
          success: true,
          data: { success: true, exists: fs.existsSync(target) && fs.statSync(target).isDirectory() }
        })
      },
      async () => {
        const collected = await aiVideo.collectAiVideoFolderFiles(tmpRoot)
        assert.equal(collected.error, undefined)
        assert.deepEqual(
          collected.files.map(f => f.name),
          ['frame.png', 'raw.m4v']
        )
        assert.equal(collected.ignored, 2)

        const expanded = await aiVideo.expandAiVideoInputPaths([dotted])
        assert.deepEqual(
          expanded.files.map(f => f.name),
          ['frame.png', 'raw.m4v']
        )
      }
    )

    // Windows / POSIX 根目录父路径保留分隔符
    const winRootItem = aiVideo.importedFileToAiVideoItem({
      path: 'D:\\clip.avi',
      name: 'clip.avi',
      parentDir: 'D:\\',
      extension: '.avi',
      sizeBytes: 100,
      lastModifiedMs: null
    })
    const posixRootItem = aiVideo.importedFileToAiVideoItem({
      path: '/clip.avi',
      name: 'clip.avi',
      parentDir: '/',
      extension: '.avi',
      sizeBytes: 100,
      lastModifiedMs: null
    })
    assert.equal(winRootItem.parentDir, 'D:\\')
    assert.equal(posixRootItem.parentDir, '/')
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('ai-video: 受保护路径拦截、格式拒绝、错误翻译与 shouldProcess 跳过已移除条目', async t => {
  const prevLocale = getLocale()
  setRuntimeLocale('zh-CN')
  t.after(() => setRuntimeLocale(prevLocale))

  await withRealElectronWindow(
    {
      dllplugin_call: ({ params }) => {
        if (params.inputPath.endsWith('expired.mp4')) {
          throw new Error('路径未由当前窗口授权')
        }
        return { ok: true, outputPath: 'D:\\Out\\ok.mp4', sizeBytes: 12345 }
      }
    },
    async calls => {
      const secRes = await aiVideo.executeAiVideoBatch(
        [
          {
            id: 's1',
            name: 'sys.mp4',
            path: 'C:\\Windows\\System32\\sys.mp4',
            parentDir: 'C:\\Windows\\System32',
            extension: '.mp4',
            sizeBytes: 100,
            sourceFps: null,
            sourceResolution: '分辨率未读取'
          }
        ],
        VALID_CONFIG
      )
      assert.equal(secRes.ok, false)
      assert.match(secRes.error, /SECURITY_INTERCEPTED/)

      const badExt = await aiVideo.executeAiVideoBatch(
        [
          {
            id: 'b1',
            name: 'doc.txt',
            path: 'D:\\doc.txt',
            parentDir: 'D:\\',
            extension: '.txt',
            sizeBytes: 100,
            sourceFps: null,
            sourceResolution: '分辨率未读取'
          }
        ],
        VALID_CONFIG
      )
      assert.equal(badExt.ok, false)
      assert.match(badExt.error, /UNSUPPORTED_INPUT/)

      const authRes = await aiVideo.executeAiVideoBatch(
        [
          {
            id: 'e1',
            name: 'expired.mp4',
            path: 'D:\\expired.mp4',
            parentDir: 'D:\\',
            extension: '.mp4',
            sizeBytes: 100,
            sourceFps: null,
            sourceResolution: '分辨率未读取'
          }
        ],
        VALID_CONFIG
      )
      assert.equal(authRes.ok, false)
      assert.match(authRes.error, /文件授权已过期或未授权/)
      assert.equal(calls.some(c => c.channel === 'ai_video_enhance_batch'), false)

      const skipRes = await aiVideo.executeAiVideoBatch(
        [
          {
            id: 'k1',
            name: 'keep.mp4',
            path: 'D:\\keep.mp4',
            parentDir: 'D:\\',
            extension: '.mp4',
            sizeBytes: 100,
            sourceFps: null,
            sourceResolution: '分辨率未读取'
          },
          {
            id: 'r1',
            name: 'removed.mp4',
            path: 'D:\\removed.mp4',
            parentDir: 'D:\\',
            extension: '.mp4',
            sizeBytes: 100,
            sourceFps: null,
            sourceResolution: '分辨率未读取'
          }
        ],
        VALID_CONFIG,
        undefined,
        { shouldProcess: item => item.name !== 'removed.mp4' }
      )
      assert.equal(skipRes.ok, true)
      assert.equal(skipRes.processedCount, 1)
      assert.equal(skipRes.outputs[0].inputPath, 'D:\\keep.mp4')
    }
  )
})
