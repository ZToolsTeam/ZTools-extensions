import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost } from '../../shared/test-harness.mjs'
import * as mod from '../dist/index.js'

const host = createHost()

test.beforeEach(() => host.reset())

test('searchLocalFilesDetailed 透传引擎级筛选/排序/分页/目录参数并回传元数据', async () => {
  const received = []
  host.ipc.filesearch_query = async (params) => {
    received.push(params)
    return {
      files: [
        { name: 'file-search-service.ts', path: 'E:\\work\\src\\file-search-service.ts', is_dir: false, size: 4200, mtime: 1700000000000 },
        { name: 'query-engine.ts', path: 'E:\\work\\src\\query-engine.ts', is_dir: false, size: 1200, mtime: 1700000005000 }
      ],
      total_matches: 180,
      offset: 100,
      has_more: true,
      elapsed_ms: 4.25
    }
  }

  const outcome = await mod.searchLocalFilesDetailed('fsearch !test', 100, undefined, {
    offset: 100,
    typeFilter: 'code',
    sortBy: 'relevance',
    pathPrefix: 'E:\\work\\src'
  })

  assert.equal(received.length, 1)
  assert.deepEqual(received[0], {
    query: 'fsearch !test',
    limit: 100,
    offset: 100,
    typeFilter: 'code',
    sortBy: 'relevance',
    pathPrefix: 'E:\\work\\src'
  })
  assert.equal(outcome.files.length, 2)
  assert.equal(outcome.totalMatches, 180)
  assert.equal(outcome.offset, 100)
  assert.equal(outcome.hasMore, true)
  assert.equal(outcome.elapsedMs, 4.25)
})

test('sortAndFilterFiles 在 relevance 排序下完整保留底层引擎相关性顺序', () => {
  const engineOrdered = [
    { name: 'z_exact.ts', path: 'C:\\z_exact.ts', isDir: false, size: 100, mtime: 1, category: 'code' },
    { name: 'a_fuzzy.ts', path: 'C:\\a_fuzzy.ts', isDir: false, size: 9000, mtime: 9, category: 'code' }
  ]
  const kept = mod.sortAndFilterFiles(engineOrdered, 'relevance', 'all')
  assert.deepEqual(kept.map((f) => f.name), ['z_exact.ts', 'a_fuzzy.ts'])
})

test('searchLocalFilesDetailed 边界：offset 为 0 不传多余字段，typeFilter 为 all 不下发多余筛选', async () => {
  const received = []
  host.ipc.filesearch_query = async (params) => {
    received.push(params)
    return { files: [], total_matches: 0, offset: 0, has_more: false, elapsed_ms: 0 }
  }
  const outcome = await mod.searchLocalFilesDetailed('*.pdf', 100, undefined, {
    offset: 0,
    typeFilter: 'all',
    sortBy: 'mtime-desc'
  })
  assert.deepEqual(received[0], { query: '*.pdf', limit: 100, sortBy: 'mtime-desc' })
  assert.equal(outcome.totalMatches, 0)
  assert.equal(outcome.offset, 0)
  assert.equal(outcome.hasMore, false)
  assert.equal(outcome.elapsedMs, 0)
})

test('filesearch_query 失败回退 system_search_files 时钳制 limit <= 200，携带 pathPrefix 时不静默退化全盘搜索', async () => {
  const fallbackCalls = []
  host.ipc.filesearch_query = async () => {
    throw new Error('INDEXER_BUSY')
  }
  host.ipc.system_search_files = async (params) => {
    fallbackCalls.push(params)
    return { files: [{ name: 'a.txt', path: 'C:\\a.txt', is_dir: false, size: 10, mtime: 1700000000000 }], total_matches: 1 }
  }

  const res = await mod.searchLocalFilesDetailed('report', 500)
  assert.equal(fallbackCalls.length, 1)
  assert.equal(fallbackCalls[0].limit, 200)
  assert.equal(res.files.length, 1)

  fallbackCalls.length = 0
  await assert.rejects(
    () => mod.searchLocalFilesDetailed('report', 500, undefined, { pathPrefix: 'E:\\work\\src' }),
    /文件搜索不可用|filesearch_query/
  )
  assert.equal(fallbackCalls.length, 0, '携带 pathPrefix 时不得静默回退到无前缀的 system_search_files')
})
