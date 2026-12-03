import { LocalStorage } from '@ztools/declarative-ui'
import type { SnippetCategory, SnippetItem } from './types.js'
import { getSnippetCategoryLabel } from './macro-engine.js'
import { t } from './i18n.js'

export const SNIPPETS_STORAGE_KEY = 'ztools.snippets.items.v1'

const VALID_CATEGORIES = new Set<SnippetCategory>(['invoice', 'address', 'customer_service', 'code', 'general'])

export type SnippetSortMode = 'frequent' | 'recent'

/** 按使用频次（默认）或最近更新时间排序；同值保持原有相对顺序 */
export function sortSnippets(items: SnippetItem[], mode: SnippetSortMode = 'frequent'): SnippetItem[] {
  return [...items].sort((a, b) => {
    if (mode === 'recent') {
      return (b.updatedAt || 0) - (a.updatedAt || 0)
    }
    const countDiff = (b.useCount || 0) - (a.useCount || 0)
    if (countDiff !== 0) return countDiff
    return 0
  })
}

export function exportSnippetsJson(items: SnippetItem[]): string {
  return JSON.stringify(items, null, 2)
}

export type ImportSnippetsResult =
  | { success: true; importedCount: number; skippedCount: number; result: SnippetItem[] }
  | { success: false; importedCount: number; skippedCount: number; result: SnippetItem[]; error: string }

export function importSnippetsJson(
  jsonStr: string,
  existing: SnippetItem[],
  nowMs = Date.now()
): ImportSnippetsResult {
  try {
    const parsed = JSON.parse(String(jsonStr ?? '')) as unknown
    const rawList = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : null)
    if (!rawList) {
      return { success: false, importedCount: 0, skippedCount: 0, result: existing, error: t('errImportNotArray') }
    }

    const existingIds = new Set(existing.map((item) => item.id))
    const merged = [...existing]
    let importedCount = 0
    let skippedCount = 0

    for (const raw of rawList) {
      if (!raw || typeof raw !== 'object') {
        skippedCount++
        continue
      }
      const record = raw as Record<string, unknown>
      const title = typeof record.title === 'string' ? record.title.trim() : ''
      const content = typeof record.content === 'string' ? record.content : ''
      if (!title || !content.trim()) {
        skippedCount++
        continue
      }
      const rawId = typeof record.id === 'string' ? record.id.trim() : ''
      const id = rawId || `snip-import-${nowMs}-${importedCount + 1}`
      if (existingIds.has(id)) {
        skippedCount++
        continue
      }
      const rawCat = typeof record.category === 'string' ? (record.category as SnippetCategory) : 'general'
      const category: SnippetCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : 'general'
      const keyword = typeof record.keyword === 'string' && record.keyword.trim() ? record.keyword.trim() : undefined
      const useCount = typeof record.useCount === 'number' && Number.isFinite(record.useCount) && record.useCount >= 0
        ? Math.floor(record.useCount)
        : 0
      const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) && record.updatedAt > 0
        ? record.updatedAt
        : nowMs
      const nextItem: SnippetItem = {
        id,
        title,
        category,
        categoryLabel: getSnippetCategoryLabel(category),
        keyword,
        content,
        previewText: content.trim().replace(/\s+/g, ' ').slice(0, 72),
        useCount,
        updatedAt
      }
      merged.push(nextItem)
      existingIds.add(id)
      importedCount++
    }

    return { success: true, importedCount, skippedCount, result: merged }
  } catch {
    return {
      success: false,
      importedCount: 0,
      skippedCount: 0,
      result: existing,
      error: t('errImportJsonParse')
    }
  }
}

export function parseStoredSnippets(raw: unknown): SnippetItem[] {
  if (raw === undefined) return []
  if (typeof raw !== 'string') throw new Error(t('errInvalidStorageFormat'))
  const items = JSON.parse(raw) as SnippetItem[]
  if (!Array.isArray(items) || items.some(item => !item || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' || typeof item.content !== 'string') || new Set(items.map(item => item.id)).size !== items.length) {
    throw new Error(t('errInvalidStorageFormat'))
  }
  return items
}

/** 使用次数变化不算编辑冲突；内容被修改或删除后，旧表单不能覆盖或重建条目。 */
export function assertSnippetUnchanged(items: SnippetItem[], expected: SnippetItem): void {
  const current = items.find(item => item.id === expected.id)
  const fields = ['title', 'content', 'category', 'keyword', 'updatedAt'] as const
  if (!current || fields.some(field => current[field] !== expected[field])) {
    throw new Error(t('errConcurrentModified'))
  }
}

export async function updateSnippets(update: (items: SnippetItem[]) => SnippetItem[]): Promise<SnippetItem[]> {
  if (typeof LocalStorage.updateItem !== 'function') throw new Error(t('errAtomicStorageUnsupported'))
  // SDK 会通过宿主比较并交换，发生并发写入时重新读取；不退回非原子的读后覆盖。
  const stored = await LocalStorage.updateItem(SNIPPETS_STORAGE_KEY, raw => JSON.stringify(update(parseStoredSnippets(raw))))
  return parseStoredSnippets(stored)
}
