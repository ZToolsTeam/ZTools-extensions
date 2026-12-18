/**
 * 发票助手业务逻辑层（Wave 3 薄原语组合编排：document.pdf.inspect / document.pdf.transform / archive.list / archive.extract / image_ocr）
 *
 * 四类发票输入统一编排：
 * - XML 电子发票：filesystem_read_file 读取并解析标准 XML 节点
 * - OFD 电子发票：tool_archive_list + tool_archive_extract 解压内部 XML 节点后结构化解析
 * - PDF 电子发票：tool_document_pdf_inspect 精准提取文本并结构化解析
 * - 图片/扫描件发票：调用宿主既有跨端 image_ocr 识别文字并结构化解析
 * - 合并报销单 PDF：调用 tool_document_pdf_transform（merge / images-to-pdf）
 *
 * 零假默认值铁律：任何未识别字段严格保持 null（绝不编造当天日期、0 金额或“未知销售商户”）；金额 0 合法，严禁用 !amount 判空。
 */

import { getLocale } from '@ztools/declarative-ui'
import {
  asRecord,
  callHostTransport,
  ensureRuntimeCapability,
  findCapability,
  formatBytes,
  getRealSystemPath,
  nextMessageId,
  queryRuntimeCapabilities,
  showRealItemInFolder,
  trashRealItem,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
} from './tool-runtime.js'
import {
  friendlyFileError,
  pathKey,
  type FileImportRules,
  type FileImportTransport
} from './file-import.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import {
  INVOICE_CATEGORIES,
  INVOICE_FIELD_LABELS,
  INVOICE_RENAME_TEMPLATES,
  INVOICE_CATEGORY_GROUPS,
  EXPENSE_CATEGORY_CYCLE,
  HOST_CATEGORY_ALIASES,
  PLACEHOLDER_PARTY_NAMES,
  ZH_ISSUE_DATE_REGEX,
  ZH_PERSONAL_HEADER_REGEX,
  EXPORTED_FILE_NAMES,
  type InvoiceCategoryType
} from './invoice-parser.zh-data.js'

export {
  formatBytes,
  queryRuntimeCapabilities,
  ensureRuntimeCapability,
  INVOICE_CATEGORIES,
  INVOICE_FIELD_LABELS,
  INVOICE_RENAME_TEMPLATES,
  INVOICE_CATEGORY_GROUPS,
  EXPENSE_CATEGORY_CYCLE,
  HOST_CATEGORY_ALIASES,
  EXPORTED_FILE_NAMES,
  type InvoiceCategoryType,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
}

export const INVOICE_REQUIRED_PRIMITIVES = [
  'document.pdf.inspect',
  'document.pdf.transform',
  'archive.list',
  'archive.extract'
] as const

export interface InvoiceCapabilitiesProbeResult {
  status: ToolCapabilityStatus
  missingPrimitives: string[]
  snapshot: ToolRuntimeCapabilitiesSnapshot | null
  error?: string
}

/** 探测发票解析与合并所需的宿主薄原语运行能力 */
export async function probeInvoiceCapabilities(
  hostOverride?: unknown
): Promise<InvoiceCapabilitiesProbeResult> {
  const res = await queryRuntimeCapabilities(hostOverride)
  if (!res.ok || !res.data) {
    return {
      status: 'ready',
      missingPrimitives: [],
      snapshot: null,
      ...(res.error ? { error: resolveErrorMessage(res, '') } : {})
    }
  }
  const missingPrimitives: string[] = []
  let hasUnsupported = false
  let hasNeedsProvisioning = false
  for (const primitiveId of INVOICE_REQUIRED_PRIMITIVES) {
    const cap = findCapability(res.data, primitiveId)
    if (!cap || cap.status === 'unsupported') {
      hasUnsupported = true
      missingPrimitives.push(primitiveId)
    } else if (cap.status === 'needs_provisioning') {
      hasNeedsProvisioning = true
      missingPrimitives.push(primitiveId)
    }
  }
  const status: ToolCapabilityStatus = hasUnsupported
    ? 'unsupported'
    : hasNeedsProvisioning
      ? 'needs_provisioning'
      : 'ready'
  return { status, missingPrimitives, snapshot: res.data }
}

/** 按需准备发票解析与合并所需的文档/归档引擎 */
export async function ensureInvoiceEngines(
  hostOverride?: unknown
): Promise<{ ok: boolean; status: ToolCapabilityStatus; provisioned: string[]; error?: string }> {
  const provisioned: string[] = []
  for (const primitiveId of INVOICE_REQUIRED_PRIMITIVES) {
    const res = await ensureRuntimeCapability(primitiveId, hostOverride)
    if (!res.ok) {
      return {
        ok: false,
        status: 'needs_provisioning',
        provisioned,
        error: resolveErrorMessage(res, t('toastEnsureEnginesFail'))
      }
    }
    if (res.data?.status === 'unsupported') {
      return {
        ok: false,
        status: 'unsupported',
        provisioned,
        error: t('errEngineUnsupported')
      }
    }
    if (res.data?.provisioned) {
      provisioned.push(primitiveId)
    }
  }
  return { ok: true, status: 'ready', provisioned }
}

export type InvoiceFieldKey = 'invoiceNo' | 'issueDate' | 'sellerName' | 'buyerName' | 'totalAmount' | 'taxAmount'
export type InvoiceInputKind = 'xml' | 'ofd' | 'pdf' | 'image'

export const INVOICE_FIELD_ORDER: InvoiceFieldKey[] = [
  'invoiceNo',
  'issueDate',
  'sellerName',
  'buyerName',
  'totalAmount',
  'taxAmount'
]

export interface InvoiceRecordItem {
  id: string
  path: string
  fileName: string
  extension: string
  sourceKind: InvoiceInputKind
  sizeBytes: number
  /** null 表示未识别 */
  invoiceNo: string | null
  /** YYYY-MM-DD；null 表示未识别 */
  issueDate: string | null
  /** null 表示未识别 */
  sellerName: string | null
  /** null 表示未识别 */
  buyerName: string | null
  buyerTaxId: string | null
  /** null 表示未识别；0 合法 */
  totalAmount: number | null
  /** null 表示未识别；0 合法 */
  taxAmount: number | null
  /** 价税合计减税额；任一未识别时为 null */
  netAmount: number | null
  category: InvoiceCategoryType
  isDuplicate: boolean
  isHeaderAbnormal: boolean
}

export interface InvoiceRenameTemplate {
  id: string
  title: string
  patternDesc: string
}

export interface InvoiceParseError {
  file: string
  error: string
}

export interface InvoiceEditInput {
  invoiceNo: string
  issueDate: string
  sellerName: string
  buyerName: string
  totalAmount: string
  taxAmount: string
}

export interface InvoiceEditValues {
  invoiceNo: string
  issueDate: string
  sellerName: string
  buyerName: string
  totalAmount: number
  taxAmount: number
  netAmount: number
}

export type InvoiceEditValidation =
  | { ok: true; values: InvoiceEditValues }
  | { ok: false; errors: Partial<Record<InvoiceFieldKey, string>> }

export interface MergeReimbursementPdfResult {
  ok: boolean
  taskId: string
  outputPath: string
  outputBytes: number
  pageCount: number
  error?: string
}

export interface ExportCsvResult {
  ok: boolean
  canceled?: boolean
  csvPath: string
  error?: string
}

export const FORBIDDEN_TARGET_PATTERN = new RegExp('\\\\Windows\\\\System32|\\.\\.\\\\|\\.\\./', 'i')
export const EXPORT_ROOT_DIR_NAME = 'ZTools_Reimbursement_Export'
export const INVOICE_IMPORT_EXTENSIONS = ['.pdf', '.ofd', '.xml', '.jpg', '.jpeg', '.png'] as const
export const INVOICE_IMPORT_SUPPORTED_TEXT = 'PDF / OFD / XML / JPG / PNG'

export const INVOICE_IMPORT_RULES: FileImportRules = {
  extensions: INVOICE_IMPORT_EXTENSIONS,
  forbiddenPath: FORBIDDEN_TARGET_PATTERN,
  excludeDirNames: [EXPORT_ROOT_DIR_NAME],
  excludeFile: (name, filePath) => EXPORTED_FILE_NAMES.test(name) || isInsideExportDirectory(filePath)
}

export function isInsideExportDirectory(filePath: string): boolean {
  return filePath
    .split(/[\\/]/)
    .some((segment) => segment.toLowerCase() === EXPORT_ROOT_DIR_NAME.toLowerCase())
}

export function createInvoiceImportTransport(hostOverride?: unknown): FileImportTransport {
  return (method, params) => callHostTransport<unknown>(method, params, hostOverride)
}

export function translateCategory(cat: InvoiceCategoryType | string): string {
  switch (cat) {
    case INVOICE_CATEGORIES.DINING: return t('catDining')
    case INVOICE_CATEGORIES.TRANSIT: return t('catTransit')
    case INVOICE_CATEGORIES.LODGING: return t('catLodging')
    case INVOICE_CATEGORIES.OFFICE: return t('catOffice')
    case INVOICE_CATEGORIES.OTHER: return t('catOther')
    default: return cat
  }
}

export function getInvoiceFieldLabel(key: InvoiceFieldKey): string {
  switch (key) {
    case 'invoiceNo': return t('fieldInvoiceNo')
    case 'issueDate': return t('fieldIssueDate')
    case 'sellerName': return t('fieldSellerName')
    case 'buyerName': return t('fieldBuyerName')
    case 'totalAmount': return t('fieldTotalAmount')
    case 'taxAmount': return t('fieldTaxAmount')
  }
}

export function getInvoiceRenameTemplates(): InvoiceRenameTemplate[] {
  return [
    { id: 'tpl-standard', title: t('tpl1Title'), patternDesc: t('tpl1Desc') },
    { id: 'tpl-date-first', title: t('tpl2Title'), patternDesc: t('tpl2Desc') },
    { id: 'tpl-amount-first', title: t('tpl3Title'), patternDesc: t('tpl3Desc') },
    { id: 'tpl-tax-audit', title: t('tpl4Title'), patternDesc: t('tpl4Desc') }
  ]
}

export function getInvoiceCategoryGroups(): Array<{ id: string; name: string }> {
  return [
    { id: 'ALL', name: t('grpAll') },
    { id: 'INCOMPLETE', name: t('grpIncomplete') },
    { id: 'DUPLICATE', name: t('grpDuplicate') },
    { id: 'TRAVEL', name: t('grpTravel') },
    { id: INVOICE_CATEGORIES.TRANSIT, name: t('grpTransit') },
    { id: INVOICE_CATEGORIES.LODGING, name: t('grpLodging') },
    { id: INVOICE_CATEGORIES.DINING, name: t('grpDining') },
    { id: INVOICE_CATEGORIES.OFFICE, name: t('grpOffice') },
    { id: INVOICE_CATEGORIES.OTHER, name: t('grpOther') }
  ]
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function extOfFileName(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot).toLowerCase() : ''
}

export function detectInvoiceInputKind(filePath: string): InvoiceInputKind | null {
  const ext = extOfFileName(filePath.split(/[\\/]/).pop() || filePath)
  if (ext === '.xml') return 'xml'
  if (ext === '.ofd') return 'ofd'
  if (ext === '.pdf') return 'pdf'
  if (ext === '.jpg' || ext === '.jpeg' || ext === '.png') return 'image'
  return null
}

/** 发票号码规范化（8 位传统票或 20 位全电发票号）；未识别返回 null */
export function normalizeInvoiceNo(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  const text = String(raw).replace(/\s+/g, '')
  if (!/^(?:\d{8}|\d{20})$/.test(text) || /^0+$/.test(text)) return null
  return text
}

/** 开票日期规范为 YYYY-MM-DD；未识别或非法返回 null，绝不编造当天日期 */
export function normalizeIssueDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  const text = String(raw).trim()
  if (!text) return null
  const isoPrefix = text.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/)
  const m = text.match(ZH_ISSUE_DATE_REGEX) || isoPrefix
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const probe = new Date(year, month - 1, day)
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return null
  return `${year}-${pad2(month)}-${pad2(day)}`
}

/** 金额规范化：允许 0（严禁 !num 判空），仅 null / 空串 / 非有限 / 负数 返回 null */
export function normalizeAmount(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'string' && raw.trim() === '') return null
  const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/[¥￥,，\s元]/g, ''))
  if (!Number.isFinite(num) || num < 0) return null
  return Math.round(num * 100) / 100
}

/** 购销方名称规范化：过滤旧占位符（如“未知销售商户”），未识别返回 null */
export function normalizePartyName(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  const text = String(raw).trim()
  if (!text || PLACEHOLDER_PARTY_NAMES.has(text)) return null
  return text
}

function computeNetAmount(total: number | null, tax: number | null): number | null {
  if (total === null || tax === null || tax > total) return null
  return Math.round((total - tax) * 100) / 100
}

function inferCategoryFromText(seller: string | null, rawText: string): InvoiceCategoryType {
  const hay = `${seller ?? ''} ${rawText}`
  if (/餐饮|咖啡|饭店|酒家|美食|食品|星巴克|麦当劳|肯德基/.test(hay)) return INVOICE_CATEGORIES.DINING
  if (/滴滴|出行|高德|铁路|客运|航空|地铁|出租车|交通|网约车/.test(hay)) return INVOICE_CATEGORIES.TRANSIT
  if (/酒店|宾馆|住宿|旅馆|民宿/.test(hay)) return INVOICE_CATEGORIES.LODGING
  if (/办公|云服务|科技|软件|信息|文具|电脑|电子/.test(hay)) return INVOICE_CATEGORIES.OFFICE
  return INVOICE_CATEGORIES.OTHER
}

function extractXmlTag(xml: string, tagNames: readonly string[]): string | null {
  for (const tag of tagNames) {
    const regex = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${tag}\\s*>`, 'i')
    const match = xml.match(regex)
    if (match && match[1] !== undefined) {
      const cleaned = match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim()
      if (cleaned) return cleaned
    }
  }
  return null
}

/** 解析电子发票 XML 节点（数电票 / 增值税电子发票 / OFD 内部发票 XML），未识别字段严格返回 null */
export function parseInvoiceFieldsFromXml(xmlText: string): {
  invoiceNo: string | null
  issueDate: string | null
  sellerName: string | null
  buyerName: string | null
  buyerTaxId: string | null
  totalAmount: number | null
  taxAmount: number | null
  category: InvoiceCategoryType
} {
  const text = String(xmlText || '')
  const invoiceNo = normalizeInvoiceNo(extractXmlTag(text, ['InvoiceNumber', 'Fphm', 'InvoiceNo', 'fphm']))
  const issueDate = normalizeIssueDate(extractXmlTag(text, ['IssueTime', 'IssueDate', 'Kprq', 'kprq']))
  const sellerName = normalizePartyName(extractXmlTag(text, ['SellerName', 'Xsfmc', 'xsfmc', 'SellerTitle']))
  const buyerName = normalizePartyName(extractXmlTag(text, ['BuyerName', 'Gmfmc', 'gmfmc', 'BuyerTitle']))
  const buyerTaxId = extractXmlTag(text, ['BuyerIdNum', 'BuyerTaxId', 'Gmfnsrsbh', 'gmfnsrsbh'])
  const totalAmount = normalizeAmount(extractXmlTag(text, ['TotalTax-includedAmount', 'TaxInclusiveTotalAmount', 'Jshj', 'jshj', 'TotalAmount']))
  const taxAmount = normalizeAmount(extractXmlTag(text, ['TotalTax', 'TaxTotalAmount', 'Se', 'se', 'TaxAmount']))

  return {
    invoiceNo,
    issueDate,
    sellerName,
    buyerName,
    buyerTaxId,
    totalAmount,
    taxAmount: totalAmount !== null && taxAmount !== null && taxAmount > totalAmount ? null : taxAmount,
    category: inferCategoryFromText(sellerName, text)
  }
}

/** 解析 PDF / OCR 提取的非结构化发票纯文本，未识别字段严格返回 null，绝不编造默认值 */
export function parseInvoiceFieldsFromPlainText(rawText: string): {
  invoiceNo: string | null
  issueDate: string | null
  sellerName: string | null
  buyerName: string | null
  buyerTaxId: string | null
  totalAmount: number | null
  taxAmount: number | null
  category: InvoiceCategoryType
} {
  const text = String(rawText || '')
  const noMatch =
    text.match(/发票号码[：:\s]*(\d{20}|\d{8})/) ||
    text.match(/Invoice\s*(?:No\.?|Number)[：:\s]*(\d{20}|\d{8})/i)
  const dateMatch =
    text.match(/开票日期[：:\s]*(\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?)/) ||
    text.match(/Issue\s*Date[：:\s]*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i)
  const sellerMatch =
    text.match(/(?:销售方|销方)(?:名称)?[：:\s]*([^\r\n，,；;]+)/) ||
    text.match(/Seller[：:\s]*([^\r\n]+)/i)
  const buyerMatch =
    text.match(/(?:购买方|购方)(?:名称)?[：:\s]*([^\r\n，,；;]+)/) ||
    text.match(/Buyer[：:\s]*([^\r\n]+)/i)
  const taxIdMatch = text.match(/(?:纳税人识别号|统一社会信用代码)[：:\s]*([0-9A-Z]{15,20})/i)
  const totalMatch =
    text.match(/(?:价税合计|小写|合计金额)[^\d¥￥]{0,16}[¥￥]?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/) ||
    text.match(/Total\s*Amount[：:\s]*[¥￥$]?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i)
  const taxMatch =
    text.match(/(?:合\s*计\s*税\s*额|税\s*额)[：:\s]*[¥￥]?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/) ||
    text.match(/Tax\s*Amount[：:\s]*[¥￥$]?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i)

  const invoiceNo = normalizeInvoiceNo(noMatch?.[1])
  const issueDate = normalizeIssueDate(dateMatch?.[1])
  const sellerName = normalizePartyName(sellerMatch?.[1])
  const buyerName = normalizePartyName(buyerMatch?.[1])
  const totalAmount = normalizeAmount(totalMatch?.[1])
  let taxAmount = normalizeAmount(taxMatch?.[1])
  if (totalAmount !== null && taxAmount !== null && taxAmount > totalAmount) {
    taxAmount = null
  }

  return {
    invoiceNo,
    issueDate,
    sellerName,
    buyerName,
    buyerTaxId: taxIdMatch?.[1] ? taxIdMatch[1].trim() : null,
    totalAmount,
    taxAmount,
    category: inferCategoryFromText(sellerName, text)
  }
}

function isUnsafeArchiveEntry(entryPath: string): boolean {
  const norm = String(entryPath || '').replace(/\\/g, '/')
  if (!norm || norm.includes('\0') || norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return true
  return norm.split('/').some((seg) => seg === '..')
}

async function readHostTextFile(filePath: string, hostOverride?: unknown): Promise<{ ok: boolean; content?: string; error?: string }> {
  const res = await callHostTransport<unknown>('filesystem_read_file', { path: filePath, encoding: 'utf8' }, hostOverride)
  if (!res.ok) return { ok: false, error: resolveErrorMessage(res, t('errXmlReadFailed')) }
  if (typeof res.data === 'string') return { ok: true, content: res.data }
  const rec = asRecord(res.data)
  if (typeof rec?.content === 'string') return { ok: true, content: rec.content }
  if (typeof rec?.text === 'string') return { ok: true, content: rec.text }
  return { ok: false, error: t('errXmlReadFailed') }
}

/** 编排单张发票解析：按扩展名路由至 XML / OFD(archive) / PDF(document.pdf.inspect) / 图片(image_ocr) */
export async function parseSingleInvoiceFile(
  filePath: string,
  hostOverride?: unknown,
  sizeBytes = 0
): Promise<{ ok: true; item: InvoiceRecordItem } | { ok: false; error: string }> {
  const cleanPath = String(filePath || '').trim()
  const fileName = cleanPath.split(/[\\/]/).pop() || cleanPath
  const kind = detectInvoiceInputKind(cleanPath)
  if (!kind || FORBIDDEN_TARGET_PATTERN.test(cleanPath)) {
    return { ok: false, error: t('errUnsupportedInvoiceFormat') }
  }

  let fields: ReturnType<typeof parseInvoiceFieldsFromXml>
  let resolvedSize = sizeBytes

  if (kind === 'xml') {
    const readRes = await readHostTextFile(cleanPath, hostOverride)
    if (!readRes.ok || readRes.content === undefined) {
      return { ok: false, error: resolveErrorMessage(readRes, t('errXmlReadFailed')) }
    }
    fields = parseInvoiceFieldsFromXml(readRes.content)
  } else if (kind === 'ofd') {
    const listRes = await callHostTransport<unknown>('tool_archive_list', { archive: { path: cleanPath } }, hostOverride)
    if (!listRes.ok) {
      return { ok: false, error: resolveErrorMessage(listRes, t('errOfdListFailed')) }
    }
    const listRec = asRecord(listRes.data)
    const rawEntries = Array.isArray(listRec?.entries)
      ? listRec.entries.map(asRecord).filter((e): e is Record<string, unknown> => Boolean(e))
      : []
    const xmlCandidates = rawEntries
      .filter((e) => !Boolean(e.isDirectory))
      .map((e) => String(e.path ?? ''))
      .filter((p) => /\.xml$/i.test(p) && !isUnsafeArchiveEntry(p))
      .sort((a, b) => {
        const score = (p: string) => (/original_invoice|invoice|attachs/i.test(p) ? 0 : /content\.xml$/i.test(p) ? 1 : 2)
        return score(a) - score(b)
      })
    if (xmlCandidates.length === 0) {
      return { ok: false, error: t('errOfdNoXml') }
    }
    const targetXmlEntry = xmlCandidates[0]!
    const tempBase = (await getRealSystemPath('temp', hostOverride)) || 'C:\\Temp'
    const sep = tempBase.includes('\\') ? '\\' : '/'
    const extractDir = `${tempBase.replace(/[\\/]+$/, '')}${sep}${nextMessageId('ofd_ext')}`
    const extRes = await callHostTransport<unknown>(
      'tool_archive_extract',
      {
        taskId: nextMessageId('ofd_task'),
        archive: { path: cleanPath },
        outputDir: { path: extractDir },
        entries: [targetXmlEntry],
        overwrite: true
      },
      hostOverride
    )
    if (!extRes.ok) {
      return { ok: false, error: resolveErrorMessage(extRes, t('errOfdExtractFailed')) }
    }
    const extRec = asRecord(extRes.data)
    const actualOutDir = typeof extRec?.outputDir === 'string' && extRec.outputDir ? extRec.outputDir : extractDir
    const relNormalized = targetXmlEntry.replace(/[\\/]+/g, sep)
    const extractedXmlPath = `${actualOutDir.replace(/[\\/]+$/, '')}${sep}${relNormalized}`
    const xmlRead = await readHostTextFile(extractedXmlPath, hostOverride)
    if (!xmlRead.ok || xmlRead.content === undefined) {
      return { ok: false, error: resolveErrorMessage(xmlRead, t('errXmlReadFailed')) }
    }
    fields = parseInvoiceFieldsFromXml(xmlRead.content)
    // 若 OFD 的 Content.xml 非标准电子发票 XML 节点，再补充纯文本提取，仍保持零假默认值
    if (fields.invoiceNo === null && fields.totalAmount === null) {
      const stripped = xmlRead.content.replace(/<[^>]+>/g, ' ')
      const plain = parseInvoiceFieldsFromPlainText(stripped)
      fields = {
        invoiceNo: fields.invoiceNo ?? plain.invoiceNo,
        issueDate: fields.issueDate ?? plain.issueDate,
        sellerName: fields.sellerName ?? plain.sellerName,
        buyerName: fields.buyerName ?? plain.buyerName,
        buyerTaxId: fields.buyerTaxId ?? plain.buyerTaxId,
        totalAmount: fields.totalAmount ?? plain.totalAmount,
        taxAmount: fields.taxAmount ?? plain.taxAmount,
        category: fields.category !== INVOICE_CATEGORIES.OTHER ? fields.category : plain.category
      }
    }
  } else if (kind === 'pdf') {
    const inspectRes = await callHostTransport<unknown>(
      'tool_document_pdf_inspect',
      { input: { path: cleanPath }, extractText: true },
      hostOverride
    )
    if (!inspectRes.ok) {
      return { ok: false, error: resolveErrorMessage(inspectRes, t('errPdfInspectFailed')) }
    }
    const rec = asRecord(inspectRes.data)
    const pages = Array.isArray(rec?.pages) ? rec.pages.map(asRecord).filter((p): p is Record<string, unknown> => Boolean(p)) : []
    const text =
      typeof rec?.fullText === 'string'
        ? rec.fullText
        : pages.map((p) => (typeof p.text === 'string' ? p.text : '')).join('\n')
    const pdfSize = Number(rec?.sizeBytes)
    if (Number.isFinite(pdfSize) && pdfSize > 0) resolvedSize = pdfSize
    fields = parseInvoiceFieldsFromPlainText(text)
  } else {
    // 图片 / 扫描件发票走宿主既有跨端 image_ocr
    const ocrRes = await callHostTransport<unknown>(
      'image_ocr',
      { action: 'recognizeImage', path: cleanPath, lang: 'zh-Hans-CN' },
      hostOverride
    )
    if (!ocrRes.ok) {
      return { ok: false, error: resolveErrorMessage(ocrRes, t('errOcrFailed')) }
    }
    const rec = asRecord(ocrRes.data)
    const ocrText =
      typeof ocrRes.data === 'string'
        ? ocrRes.data
        : typeof rec?.text === 'string'
          ? rec.text
          : Array.isArray(rec?.lines)
            ? rec.lines.map((l) => (typeof l === 'string' ? l : String(asRecord(l)?.text ?? ''))).join('\n')
            : ''
    fields = parseInvoiceFieldsFromPlainText(ocrText)
  }

  return {
    ok: true,
    item: {
      id: `inv:${pathKey(cleanPath)}`,
      path: cleanPath,
      fileName,
      extension: extOfFileName(fileName),
      sourceKind: kind,
      sizeBytes: resolvedSize,
      invoiceNo: fields.invoiceNo,
      issueDate: fields.issueDate,
      sellerName: fields.sellerName,
      buyerName: fields.buyerName,
      buyerTaxId: fields.buyerTaxId,
      totalAmount: fields.totalAmount,
      taxAmount: fields.taxAmount,
      netAmount: computeNetAmount(fields.totalAmount, fields.taxAmount),
      category: fields.category,
      isDuplicate: false,
      isHeaderAbnormal: false
    }
  }
}

/** 批量解析电子发票（支持 XML / OFD / PDF / 图片），零假默认值 */
export async function parseInvoiceFiles(
  filePaths: readonly string[],
  expectedBuyer = '',
  hostOverride?: unknown
): Promise<{
  ok: boolean
  invoices: InvoiceRecordItem[]
  parseErrors: InvoiceParseError[]
}> {
  const seen = new Set<string>()
  const invoices: InvoiceRecordItem[] = []
  const parseErrors: InvoiceParseError[] = []

  for (const rawPath of filePaths) {
    const trimmed = String(rawPath || '').trim()
    if (!trimmed) continue
    const key = pathKey(trimmed)
    if (seen.has(key)) continue
    seen.add(key)

    const res = await parseSingleInvoiceFile(trimmed, hostOverride)
    if (res.ok) invoices.push(res.item)
    else parseErrors.push({ file: trimmed, error: res.error })
  }

  return {
    ok: invoices.length > 0 || parseErrors.length === 0,
    invoices: detectInvoiceAnomalies(invoices, expectedBuyer),
    parseErrors
  }
}

/** 字段完整性检查：严格判 null（金额 0 合法，绝不用 !amount） */
export function getInvoiceMissingFields(item: InvoiceRecordItem): InvoiceFieldKey[] {
  const missing: InvoiceFieldKey[] = []
  if (item.invoiceNo === null || item.invoiceNo.trim() === '') missing.push('invoiceNo')
  if (item.issueDate === null || item.issueDate.trim() === '') missing.push('issueDate')
  if (item.sellerName === null || item.sellerName.trim() === '') missing.push('sellerName')
  if (item.buyerName === null || item.buyerName.trim() === '') missing.push('buyerName')
  if (item.totalAmount === null || !Number.isFinite(item.totalAmount)) missing.push('totalAmount')
  if (item.taxAmount === null || !Number.isFinite(item.taxAmount)) missing.push('taxAmount')
  return missing
}

export function isInvoiceComplete(item: InvoiceRecordItem): boolean {
  return getInvoiceMissingFields(item).length === 0
}

export function describeInvoiceIssues(item: InvoiceRecordItem): string {
  const missing = getInvoiceMissingFields(item)
  if (missing.length === 0) return ''
  return t('issueMissingPrefix', { fields: missing.map((f) => getInvoiceFieldLabel(f)).join(t('listSep')) })
}

export function detectInvoiceAnomalies(items: InvoiceRecordItem[], expectedBuyerKeyword = ''): InvoiceRecordItem[] {
  const seenNo = new Set<string>()
  const kw = expectedBuyerKeyword.trim()
  return items.map((item) => {
    const normNo = item.invoiceNo ? item.invoiceNo.trim() : ''
    const isDuplicate = normNo.length > 0 && seenNo.has(normNo)
    if (normNo.length > 0) seenNo.add(normNo)
    const buyer = item.buyerName ? item.buyerName.trim() : ''
    const isPersonalHeader = buyer.length > 0 && ZH_PERSONAL_HEADER_REGEX.test(buyer)
    const isMismatch = kw && buyer.length > 0 ? !buyer.includes(kw) && !(item.buyerTaxId ?? '').includes(kw) : false
    return {
      ...item,
      isDuplicate,
      isHeaderAbnormal: Boolean(isPersonalHeader || isMismatch)
    }
  })
}

export function isInvoiceSelectable(item: InvoiceRecordItem): boolean {
  return isInvoiceComplete(item) && !item.isDuplicate
}

export function defaultCheckedInvoiceIds(items: InvoiceRecordItem[]): string[] {
  return items.filter((i) => isInvoiceSelectable(i) && !i.isHeaderAbnormal).map((i) => i.id)
}

export function matchesInvoiceFilter(item: InvoiceRecordItem, key: string): boolean {
  switch (key) {
    case 'ALL': return true
    case 'DUPLICATE': return item.isDuplicate
    case 'INCOMPLETE': return !isInvoiceComplete(item)
    case 'TRAVEL': return item.category === INVOICE_CATEGORIES.TRANSIT || item.category === INVOICE_CATEGORIES.LODGING
    default: return item.category === key
  }
}

export function formatCurrency(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return t('unrecognized')
  return `¥${amount.toLocaleString(getLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const AMOUNT_TEXT_PATTERN = /^\d+(?:\.\d{1,2})?$/

function parseEditableAmount(text: string): number | null {
  const cleaned = String(text ?? '').replace(/[¥￥,，\s]/g, '')
  if (!AMOUNT_TEXT_PATTERN.test(cleaned)) return null
  return Math.round(Number(cleaned) * 100) / 100
}

/** 校验人工补录/编辑的发票字段（金额 0 与税额 0 均合法！） */
export function validateInvoiceEdits(input: InvoiceEditInput): InvoiceEditValidation {
  const errors: Partial<Record<InvoiceFieldKey, string>> = {}
  const invoiceNo = normalizeInvoiceNo(input.invoiceNo)
  if (!invoiceNo) errors.invoiceNo = t('errEditInvoiceNo')

  const issueDate = normalizeIssueDate(input.issueDate)
  if (!issueDate) errors.issueDate = t('errEditIssueDate')

  const sellerName = String(input.sellerName ?? '').trim()
  if (!sellerName) errors.sellerName = t('errEditSellerEmpty')
  else if (sellerName.length > 100) errors.sellerName = t('errEditSellerLong')

  const buyerName = String(input.buyerName ?? '').trim()
  if (!buyerName) errors.buyerName = t('errEditBuyerEmpty')
  else if (buyerName.length > 100) errors.buyerName = t('errEditBuyerLong')

  const totalAmount = parseEditableAmount(input.totalAmount)
  if (totalAmount === null || totalAmount < 0) errors.totalAmount = t('errEditTotalInvalid')
  else if (totalAmount > 100_000_000) errors.totalAmount = t('errEditTotalRange')

  const taxAmount = parseEditableAmount(input.taxAmount)
  if (taxAmount === null || taxAmount < 0) errors.taxAmount = t('errEditTaxInvalid')
  else if (totalAmount !== null && taxAmount > totalAmount) errors.taxAmount = t('errEditTaxExceeds')

  if (Object.keys(errors).length > 0) return { ok: false, errors }
  return {
    ok: true,
    values: {
      invoiceNo: invoiceNo!,
      issueDate: issueDate!,
      sellerName,
      buyerName,
      totalAmount: totalAmount!,
      taxAmount: taxAmount!,
      netAmount: Math.round((totalAmount! - taxAmount!) * 100) / 100
    }
  }
}

export function applyInvoiceEdits(items: InvoiceRecordItem[], id: string, values: InvoiceEditValues): InvoiceRecordItem[] {
  const next = items.map((item) => (item.id === id ? { ...item, ...values } : item))
  return detectInvoiceAnomalies(next)
}

export function buildTargetInvoiceFileName(item: InvoiceRecordItem, templateId: string): string | null {
  if (!isInvoiceComplete(item)) return null
  const ext = item.extension || extOfFileName(item.fileName)
  const safeSeller = (item.sellerName as string).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 24)
  const tailNo = (item.invoiceNo as string).slice(-4)
  const amt = (item.totalAmount as number).toFixed(2)
  const date = item.issueDate as string
  const cat = translateCategory(item.category)
  const formattedAmt = t('formatAmount', { amount: amt })

  if (templateId === 'tpl-date-first') return `${date}_[${cat}]_${formattedAmt}_${safeSeller}${ext}`
  if (templateId === 'tpl-amount-first') return `[${cat}]_${formattedAmt}_${safeSeller}_${tailNo}${ext}`
  if (templateId === 'tpl-tax-audit') return `${item.invoiceNo}_${date}_${safeSeller}_${formattedAmt}${ext}`
  return `[${cat}]_${date}_${safeSeller}_${formattedAmt}_${tailNo}${ext}`
}

export function buildInvoiceTsvTable(items: InvoiceRecordItem[], templateId = 'tpl-standard'): string {
  const header = [
    t('tsvColIndex'),
    t('tsvColInvoiceNo'),
    t('tsvColIssueDate'),
    t('tsvColCategory'),
    t('tsvColSeller'),
    t('tsvColBuyer'),
    t('tsvColTotal'),
    t('tsvColTax'),
    t('tsvColNet'),
    t('tsvColFileName')
  ].join('\t')

  const showText = (v: string | null) => (v !== null && v.trim() ? v.replace(/[\t\r\n]+/g, ' ') : t('unrecognized'))
  const showNum = (v: number | null) => (v !== null && Number.isFinite(v) ? v.toFixed(2) : t('unrecognized'))
  const rows = items.map((item, idx) =>
    [
      idx + 1,
      showText(item.invoiceNo),
      showText(item.issueDate),
      translateCategory(item.category),
      showText(item.sellerName),
      showText(item.buyerName),
      showNum(item.totalAmount),
      showNum(item.taxAmount),
      showNum(item.netAmount),
      buildTargetInvoiceFileName(item, templateId) ?? ''
    ].join('\t')
  )
  return [header, ...rows].join('\n')
}

export function buildInvoiceSummaryText(item: InvoiceRecordItem): string {
  const showText = (v: string | null) => (v !== null && v.trim() ? v : t('unrecognized'))
  const showNum = (v: number | null) => (v !== null && Number.isFinite(v) ? v.toFixed(2) : t('unrecognized'))
  return [
    t('summaryLineNo', { val: showText(item.invoiceNo) }),
    t('summaryLineDate', { val: showText(item.issueDate) }),
    t('summaryLineSeller', { val: showText(item.sellerName) }),
    t('summaryLineBuyer', { val: showText(item.buyerName) }),
    t('summaryLineAmount', { total: showNum(item.totalAmount), tax: showNum(item.taxAmount) })
  ].join('\n')
}

/** 合并报销单 PDF（调 tool_document_pdf_transform merge / images-to-pdf） */
export async function mergeInvoicesToPdf(
  items: readonly InvoiceRecordItem[],
  options: { outputPath?: string } = {},
  hostOverride?: unknown
): Promise<MergeReimbursementPdfResult> {
  const pdfItems = items.filter((i) => i.sourceKind === 'pdf')
  const imgItems = items.filter((i) => i.sourceKind === 'image')
  if (pdfItems.length === 0 && imgItems.length === 0) {
    return { ok: false, taskId: '', outputPath: '', outputBytes: 0, pageCount: 0, error: t('errMergePdfEmpty') }
  }

  const firstPath = (pdfItems[0] ?? imgItems[0])!.path
  const sep = firstPath.includes('\\') ? '\\' : '/'
  const idx = Math.max(firstPath.lastIndexOf('\\'), firstPath.lastIndexOf('/'))
  const dir = idx > 0 ? firstPath.slice(0, idx) : ''
  const now = new Date()
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  const outputPath = options.outputPath?.trim() || `${dir}${sep}Reimbursement_Merged_${stamp}.pdf`
  if (FORBIDDEN_TARGET_PATTERN.test(outputPath)) {
    return { ok: false, taskId: '', outputPath, outputBytes: 0, pageCount: 0, error: t('forbiddenReason') }
  }

  const taskId = nextMessageId('inv_merge_pdf')
  // 纯图片 → images-to-pdf
  if (pdfItems.length === 0) {
    const res = await callHostTransport<unknown>(
      'tool_document_pdf_transform',
      {
        taskId,
        operation: 'images-to-pdf',
        inputs: imgItems.map((i) => ({ path: i.path })),
        output: { path: outputPath },
        overwrite: false
      },
      hostOverride
    )
    if (!res.ok) {
      return { ok: false, taskId, outputPath, outputBytes: 0, pageCount: 0, error: resolveErrorMessage(res, t('errMergePdfFailed')) }
    }
    const data = asRecord(res.data)
    return {
      ok: true,
      taskId: typeof data?.taskId === 'string' ? data.taskId : taskId,
      outputPath,
      outputBytes: Number(data?.outputBytes ?? 0),
      pageCount: Number(data?.pageCount ?? imgItems.length)
    }
  }

  // 若含图片与 PDF 混合，先把图片转为临时 PDF 再 merge
  const mergeInputs: Array<{ path: string }> = pdfItems.map((i) => ({ path: i.path }))
  if (imgItems.length > 0) {
    const tempBase = (await getRealSystemPath('temp', hostOverride)) || dir
    const tmpImgPdf = `${tempBase.replace(/[\\/]+$/, '')}${sep}${nextMessageId('inv_imgs')}.pdf`
    const imgRes = await callHostTransport<unknown>(
      'tool_document_pdf_transform',
      {
        taskId: nextMessageId('inv_img2pdf'),
        operation: 'images-to-pdf',
        inputs: imgItems.map((i) => ({ path: i.path })),
        output: { path: tmpImgPdf },
        overwrite: true
      },
      hostOverride
    )
    if (!imgRes.ok) {
      return { ok: false, taskId, outputPath, outputBytes: 0, pageCount: 0, error: resolveErrorMessage(imgRes, t('errMergePdfFailed')) }
    }
    mergeInputs.push({ path: tmpImgPdf })
  }

  const mergeRes = await callHostTransport<unknown>(
    'tool_document_pdf_transform',
    {
      taskId,
      operation: 'merge',
      inputs: mergeInputs,
      output: { path: outputPath },
      overwrite: false
    },
    hostOverride
  )
  if (!mergeRes.ok) {
    return { ok: false, taskId, outputPath, outputBytes: 0, pageCount: 0, error: resolveErrorMessage(mergeRes, t('errMergePdfFailed')) }
  }
  const data = asRecord(mergeRes.data)
  return {
    ok: true,
    taskId: typeof data?.taskId === 'string' ? data.taskId : taskId,
    outputPath,
    outputBytes: Number(data?.outputBytes ?? 0),
    pageCount: Number(data?.pageCount ?? mergeInputs.length)
  }
}

/** 导出 UTF-8 BOM 报销明细 CSV（严禁包含未识别字段或重复发票号；经保存对话框获取写入授权） */
export async function exportInvoicesCsv(
  items: readonly InvoiceRecordItem[],
  templateId = 'tpl-standard',
  hostOverride?: unknown,
  options?: { outputPath?: string }
): Promise<ExportCsvResult> {
  if (items.length === 0) return { ok: false, csvPath: '', error: t('errExportEmpty') }
  const incomplete = items.filter((i) => !isInvoiceComplete(i))
  if (incomplete.length > 0) {
    return { ok: false, csvPath: '', error: t('errExportIncomplete', { count: incomplete.length, file: incomplete[0]!.fileName }) }
  }
  const duplicates = items.filter((i) => i.isDuplicate)
  if (duplicates.length > 0) {
    return { ok: false, csvPath: '', error: t('errExportDuplicate', { count: duplicates.length, file: duplicates[0]!.fileName }) }
  }

  const first = items[0]!.path
  const sep = first.includes('\\') ? '\\' : '/'
  const idx = Math.max(first.lastIndexOf('\\'), first.lastIndexOf('/'))
  const dir = idx > 0 ? first.slice(0, idx) : ''
  const now = new Date()
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  const defaultFileName = `Reimbursement_Summary_${stamp}.csv`
  const defaultPath = dir ? `${dir}${sep}${defaultFileName}` : defaultFileName

  let csvPath = options?.outputPath?.trim() || ''
  if (!csvPath) {
    // 经 window_show_save_dialog 让用户显式选择 CSV 保存路径并签发写权限，避免单选导入时无父目录写权报错
    const saveRes = await callHostTransport<unknown>(
      'window_show_save_dialog',
      {
        title: t('saveCsvDialogTitle'),
        defaultPath,
        filters: [{ name: 'CSV', extensions: ['csv'] }]
      },
      hostOverride
    )
    if (!saveRes.ok) {
      return { ok: false, csvPath: '', error: resolveErrorMessage(saveRes, t('errCsvSaveDialogFailed')) }
    }
    const saveRec = asRecord(saveRes.data)
    if (!saveRec || saveRec.canceled === true) {
      return { ok: false, canceled: true, csvPath: '' }
    }
    const pickedPath = typeof saveRec.filePath === 'string' ? saveRec.filePath.trim() : ''
    if (!pickedPath) {
      return { ok: false, canceled: true, csvPath: '' }
    }
    csvPath = pickedPath
  }

  if (FORBIDDEN_TARGET_PATTERN.test(csvPath)) {
    return { ok: false, csvPath, error: t('forbiddenReason') }
  }

  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`
  const tsvLines = buildInvoiceTsvTable([...items], templateId).split('\n')
  const csvContent = '\uFEFF' + tsvLines.map((line) => line.split('\t').map(esc).join(',')).join('\r\n')
  const writeRes = await callHostTransport<unknown>(
    'filesystem_write_file',
    { path: csvPath, content: csvContent, encoding: 'utf8', overwrite: true },
    hostOverride
  )
  if (!writeRes.ok) {
    return { ok: false, csvPath, error: resolveErrorMessage(writeRes, t('errCsvWriteFailed')) }
  }
  return { ok: true, csvPath }
}

export async function openInvoiceLocation(filePath: string, hostOverride?: unknown): Promise<boolean> {
  return showRealItemInFolder(filePath, hostOverride)
}

export async function trashInvoiceFile(filePath: string, hostOverride?: unknown): Promise<{ ok: boolean; error?: string }> {
  if (!filePath || FORBIDDEN_TARGET_PATTERN.test(filePath)) {
    return { ok: false, error: t('forbiddenReason') }
  }
  const res = await trashRealItem(filePath, hostOverride)
  return res.ok ? res : { ok: false, error: friendlyFileError(resolveErrorMessage(res, t('errTrashFailed'))) }
}
