import test from 'node:test'
import assert from 'node:assert/strict'
import { createDirectoryScanner } from '../dist/native-ipc.js'

test('完整空目录回执不触发兜底；默认禁止未授权目录回落；显式授权回落的一级读取不能冒充完整树；重扫清除错误', async () => {
  let mode = 'empty'
  let fallbackCalls = 0
  const host = {
    system_search_files: async () => {
      if (mode === 'empty') return { files: [], total_matches: 0 }
      throw new Error('INDEX_UNAVAILABLE')
    },
    filesystem_get_directory_contents: async () => {
      fallbackCalls++
      return { success: true, files: [
        { name: 'nested', isDirectory: true },
        { name: 'readable.txt', size: 20, isDirectory: false }
      ] }
    }
  }
  const scanner = createDirectoryScanner(host)
  assert.equal((await scanner.scan('C:\\fixture')).files.length, 0)
  assert.equal(fallbackCalls, 0)
  assert.equal(scanner.error, undefined)

  // 未显式声明 allowAuthorizedFsFallback 时，dir: 失败严禁自动回落 filesystem_get_directory_contents
  mode = 'partial'
  const deniedFallback = await scanner.scan('C:\\fixture')
  assert.equal(deniedFallback.files.length, 0)
  assert.equal(fallbackCalls, 0)
  assert.match(scanner.error, /INDEX_UNAVAILABLE/)

  // 仅当显式声明 allowAuthorizedFsFallback: true 时回落一级读取，且必须标记 approximate 并保留错误
  const partial = await scanner.scan('C:\\fixture', { allowAuthorizedFsFallback: true })
  assert.equal(fallbackCalls, 1)
  assert.equal(partial.files.length, 2)
  assert.equal(partial.approximate, true)
  assert.match(scanner.error, /INDEX_UNAVAILABLE/)

  mode = 'empty'
  await scanner.scan('C:\\fixture')
  assert.equal(scanner.error, undefined)
})
