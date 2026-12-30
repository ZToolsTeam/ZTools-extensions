/**
 * 发票助手（布局三：左侧筛选/汇总工作台 + 右侧电子发票队列，含人工补录表单）
 *
 * - 编排四类电子发票输入：XML / OFD(archive) / PDF(document.pdf.inspect) / 图片扫描件(image_ocr)
 * - 未识别字段严格保持 null 并在界面显式标示「未识别」，支持人工编辑补录；金额 0 合法
 * - 支持合并报销单 PDF（document.pdf.transform）、导出 UTF-8 BOM CSV 与复制 TSV
 */
import {
  List,
  Form,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  useState,
  useEffect,
  useLocale,
  useRef,
  useNavigation,
  showToast,
  Toast,
  confirmAlert,
  FilterBar
} from '@ztools/declarative-ui'
import {
  INVOICE_IMPORT_RULES,
  INVOICE_RENAME_TEMPLATES,
  applyInvoiceEdits,
  buildInvoiceSummaryText,
  buildInvoiceTsvTable,
  createInvoiceImportTransport,
  defaultCheckedInvoiceIds,
  describeInvoiceIssues,
  detectInvoiceAnomalies,
  ensureInvoiceEngines,
  exportInvoicesCsv,
  formatCurrency,
  getInvoiceCategoryGroups,
  getInvoiceFieldLabel,
  getInvoiceRenameTemplates,
  isInvoiceComplete,
  isInvoiceSelectable,
  matchesInvoiceFilter,
  mergeInvoicesToPdf,
  openInvoiceLocation,
  parseInvoiceFiles,
  probeInvoiceCapabilities,
  translateCategory,
  trashInvoiceFile,
  validateInvoiceEdits,
  type InvoiceEditValues,
  type InvoiceFieldKey,
  type InvoiceRecordItem,
  type ToolCapabilityStatus
} from './logic.js'
import { t } from './i18n.js'
import {
  FileImportResult,
  NormalizedFileInput,
  collectFolderFiles,
  createImportInputProps,
  expandInputPaths,
  friendlyFileError,
  isVolumeRoot,
  mergeByPath,
  pickFiles,
  pickFolder
} from './file-import.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './logic.js'

function amountInputText(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '' : value.toFixed(2)
}

export function InvoiceEditForm(props: {
  invoice: InvoiceRecordItem
  onSave: (values: InvoiceEditValues) => boolean
}) {
  useLocale()
  const inv = props.invoice
  const { pop } = useNavigation()
  const [invoiceNo, setInvoiceNo] = useState(inv.invoiceNo ?? '')
  const [issueDate, setIssueDate] = useState(inv.issueDate ?? '')
  const [sellerName, setSellerName] = useState(inv.sellerName ?? '')
  const [buyerName, setBuyerName] = useState(inv.buyerName ?? '')
  const [totalAmount, setTotalAmount] = useState(amountInputText(inv.totalAmount))
  const [taxAmount, setTaxAmount] = useState(amountInputText(inv.taxAmount))
  const [errors, setErrors] = useState<Partial<Record<InvoiceFieldKey, string>>>({})

  async function handleSave() {
    const result = validateInvoiceEdits({ invoiceNo, issueDate, sellerName, buyerName, totalAmount, taxAmount })
    if (!result.ok) {
      setErrors(result.errors)
      await showToast({ style: Toast.Style.Failure, title: t('toastFixRedFields'), message: Object.values(result.errors)[0] })
      return
    }
    if (!props.onSave(result.values)) {
      await showToast({ style: Toast.Style.Failure, title: t('toastSaveNotInList'), message: inv.fileName })
      return
    }
    await showToast({ style: Toast.Style.Success, title: t('toastSavedInvoice'), message: inv.fileName })
    pop()
  }

  const issueText = describeInvoiceIssues(inv)
  return Form({
    navigationTitle: t('formNavTitle', { file: inv.fileName }),
    actions: ActionPanel({
      children: [Action({ title: t('formSaveAction'), icon: Icon.Check, onAction: handleSave })]
    }),
    children: [
      Form.Description({
        title: t('formOriginalFile'),
        text: issueText ? t('formOriginalFileDesc', { file: inv.fileName, issues: issueText }) : inv.fileName
      }),
      Form.TextField({ id: 'invoiceNo', title: getInvoiceFieldLabel('invoiceNo'), placeholder: t('phInvoiceNo'), value: invoiceNo, error: errors.invoiceNo, onChange: setInvoiceNo }),
      Form.TextField({ id: 'issueDate', title: getInvoiceFieldLabel('issueDate'), placeholder: 'YYYY-MM-DD', value: issueDate, error: errors.issueDate, onChange: setIssueDate }),
      Form.TextField({ id: 'sellerName', title: getInvoiceFieldLabel('sellerName'), placeholder: t('phSellerName'), value: sellerName, error: errors.sellerName, onChange: setSellerName }),
      Form.TextField({ id: 'buyerName', title: getInvoiceFieldLabel('buyerName'), placeholder: t('phBuyerName'), value: buyerName, error: errors.buyerName, onChange: setBuyerName }),
      Form.TextField({ id: 'totalAmount', title: getInvoiceFieldLabel('totalAmount'), placeholder: t('phTotalAmount'), value: totalAmount, error: errors.totalAmount, onChange: setTotalAmount }),
      Form.TextField({ id: 'taxAmount', title: getInvoiceFieldLabel('taxAmount'), placeholder: t('phTaxAmount'), value: taxAmount, error: errors.taxAmount, onChange: setTaxAmount })
    ]
  })
}

export function InvoiceAssistantCommand() {
  useLocale()
  const transport = createInvoiceImportTransport()
  const { push } = useNavigation()

  const [searchText, setSearchText] = useState('')
  const [filterKey, setFilterKey] = useState('ALL')
  const [templateId, setTemplateId] = useState(INVOICE_RENAME_TEMPLATES[0]!.id)
  const [invoices, setInvoices] = useState<InvoiceRecordItem[]>([])
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [isBusy, setIsBusy] = useState(false)
  const [engineStatus, setEngineStatus] = useState<ToolCapabilityStatus>('ready')

  const mountedRef = useRef(true)
  const invoicesRef = useRef<InvoiceRecordItem[]>(invoices)
  invoicesRef.current = invoices

  async function refreshCapabilities() {
    const cap = await probeInvoiceCapabilities()
    if (!mountedRef.current) return
    setEngineStatus(cap.status)
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function handleEnsureEngines(): Promise<boolean> {
    setIsBusy(true)
    try {
      const res = await ensureInvoiceEngines()
      if (!mountedRef.current) return false
      showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastEnsureEnginesOk') : t('toastEnsureEnginesFail'),
        message: res.ok ? undefined : res.error
      })
      await refreshCapabilities()
      return res.ok
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  async function runImport(task: () => Promise<FileImportResult>) {
    setIsBusy(true)
    try {
      const importRes = await task()
      if (importRes.canceled || importRes.files.length === 0) return
      const { added } = mergeByPath<{ path: string }>(invoicesRef.current, importRes.files, (f) => f.path)
      if (added.length === 0) return

      const parsed = await parseInvoiceFiles(added.map((f) => f.path))
      const merged = detectInvoiceAnomalies([...invoicesRef.current, ...parsed.invoices])
      invoicesRef.current = merged
      setInvoices(merged)
      const autoChecked = defaultCheckedInvoiceIds(parsed.invoices)
      setCheckedIds((prev) => Array.from(new Set([...prev, ...autoChecked])))

      if (parsed.parseErrors.length > 0) {
        showToast({
          style: parsed.invoices.length > 0 ? Toast.Style.Success : Toast.Style.Failure,
          title: t('toastImportPartial', { ok: parsed.invoices.length, fail: parsed.parseErrors.length }),
          message: parsed.parseErrors[0]?.error
        })
      } else {
        showToast({ style: Toast.Style.Success, title: t('toastImportOk', { count: parsed.invoices.length }) })
      }
    } catch (err) {
      showToast({ style: Toast.Style.Failure, title: t('toastImportFail'), message: friendlyFileError(err) })
    } finally {
      setIsBusy(false)
    }
  }

  function handlePickFiles() {
    void runImport(() => pickFiles(transport, INVOICE_IMPORT_RULES, { title: t('pickFilesTitle'), filterName: t('pickFilesFilter') }))
  }

  function handlePickFolder() {
    void runImport(async () => {
      const picked = await pickFolder(transport, { title: t('pickFolderTitle') })
      if (picked.canceled) return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
      if (picked.error || !picked.folderPath) {
        return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: false, error: resolveErrorMessage(picked, t('errNoFolderPicked')) }
      }
      if (isVolumeRoot(picked.folderPath)) {
        const ok = await confirmAlert({
          title: t('confirmRootTitle', { path: picked.folderPath }),
          message: t('confirmRootMsg'),
          primaryAction: { title: t('confirmRootAction'), style: 'default' }
        })
        if (!ok) return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
      }
      return collectFolderFiles(transport, picked.folderPath, INVOICE_IMPORT_RULES)
    })
  }

  function handleFileInput(input: NormalizedFileInput) {
    void runImport(() => expandInputPaths(transport, input.paths, INVOICE_IMPORT_RULES, { knownDirectories: input.directories }))
  }

  const selectedInvoices = invoices.filter((i) => checkedIds.includes(i.id))
  const mergeableSelectedInvoices = selectedInvoices.filter((i) => i.sourceKind === 'pdf' || i.sourceKind === 'image')
  const selectedSum = selectedInvoices.reduce((acc, i) => acc + (i.totalAmount ?? 0), 0)
  const incompleteCount = invoices.filter((i) => !isInvoiceComplete(i)).length
  const duplicateCount = invoices.filter((i) => i.isDuplicate).length

  const q = searchText.trim().toLowerCase()
  const visibleInvoices = invoices.filter((i) => {
    if (!matchesInvoiceFilter(i, filterKey)) return false
    if (!q) return true
    return (
      i.fileName.toLowerCase().includes(q) ||
      (i.invoiceNo ?? '').toLowerCase().includes(q) ||
      (i.sellerName ?? '').toLowerCase().includes(q) ||
      (i.buyerName ?? '').toLowerCase().includes(q)
    )
  })

  const selectableVisible = visibleInvoices.filter(isInvoiceSelectable)
  const allVisibleChecked = selectableVisible.length > 0 && selectableVisible.every((i) => checkedIds.includes(i.id))

  function toggleAllVisible() {
    const ids = selectableVisible.map((i) => i.id)
    setCheckedIds((prev) => (allVisibleChecked ? prev.filter((id) => !ids.includes(id)) : Array.from(new Set([...prev, ...ids]))))
  }

  async function handleMergePdf(targets: InvoiceRecordItem[]) {
    if (engineStatus === 'needs_provisioning') {
      const ready = await handleEnsureEngines()
      if (!ready) return
    }
    setIsBusy(true)
    try {
      const res = await mergeInvoicesToPdf(targets)
      showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastMergePdfOk') : t('toastMergePdfFail'),
        message: res.ok
          ? t('toastMergePdfMsg', { pages: res.pageCount, size: `${res.outputBytes} B`, path: res.outputPath })
          : res.error
      })
    } finally {
      setIsBusy(false)
    }
  }

  async function handleExportCsv(targets: InvoiceRecordItem[]) {
    setIsBusy(true)
    try {
      const res = await exportInvoicesCsv(targets, templateId)
      if (res.canceled) {
        showToast({ style: Toast.Style.Success, title: t('toastExportCsvCanceled') })
        return
      }
      showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastExportCsvOk') : t('toastExportCsvFail'),
        message: res.ok ? res.csvPath : res.error
      })
    } finally {
      setIsBusy(false)
    }
  }

  const items = visibleInvoices.map((inv) => {
    const complete = isInvoiceComplete(inv)
    const selectable = isInvoiceSelectable(inv)
    const isChecked = checkedIds.includes(inv.id)
    const sellerLabel = inv.sellerName ?? t('unrecognized')
    const dateLabel = inv.issueDate ?? t('unrecognized')
    const issues = describeInvoiceIssues(inv)

    return List.Item({
      id: inv.id,
      title: `${sellerLabel} · ${inv.fileName}`,
      subtitle: issues || `${dateLabel} · ${inv.invoiceNo ?? t('unrecognized')} · ${translateCategory(inv.category)}`,
      icon: { source: Icon.Document },
      checkable: selectable,
      checked: selectable && isChecked,
      onCheckChange: () => {
        if (!selectable) return
        setCheckedIds((prev) => (prev.includes(inv.id) ? prev.filter((id) => id !== inv.id) : [...prev, inv.id]))
      },
      accessories: [
        { tag: !complete ? t('tagIncomplete') : inv.isDuplicate ? t('tagDuplicate') : inv.isHeaderAbnormal ? t('tagHeaderAbnormal') : t('tagComplete') },
        { text: formatCurrency(inv.totalAmount) }
      ],
      actions: ActionPanel({
        title: inv.fileName,
        children: [
          Action({
            title: t('actionEditInvoice'),
            icon: Icon.Pencil,
            onAction: () => {
              push(
                InvoiceEditForm({
                  invoice: inv,
                  onSave: (values) => {
                    if (!invoicesRef.current.some((x) => x.id === inv.id)) return false
                    const updated = applyInvoiceEdits(invoicesRef.current, inv.id, values)
                    invoicesRef.current = updated
                    setInvoices(updated)
                    return true
                  }
                })
              )
            }
          }),
          Action({
            title: t('actionMergePdf', { count: selectedInvoices.length > 0 ? selectedInvoices.length : 1 }),
            icon: Icon.Document,
            onAction: () => handleMergePdf(selectedInvoices.length > 0 ? selectedInvoices : [inv])
          }),
          Action({
            title: t('actionExportCsv', { count: selectedInvoices.length }),
            icon: Icon.Download,
            onAction: () => handleExportCsv(selectedInvoices)
          }),
          Action({
            title: t('actionCopySummary'),
            icon: Icon.CopyClipboard,
            onAction: async () => {
              await Clipboard.copy(buildInvoiceSummaryText(inv))
              showToast({ style: Toast.Style.Success, title: t('toastCopySummaryOk') })
            }
          }),
          Action({
            title: t('actionRevealFile'),
            icon: Icon.Folder,
            onAction: async () => {
              if (!(await openInvoiceLocation(inv.path))) {
                showToast({ style: Toast.Style.Failure, title: t('toastRevealFail') })
              }
            }
          }),
          Action({
            title: t('actionRemoveItem'),
            icon: Icon.Trash,
            onAction: () => {
              const next = detectInvoiceAnomalies(invoicesRef.current.filter((x) => x.id !== inv.id))
              invoicesRef.current = next
              setInvoices(next)
              setCheckedIds((prev) => prev.filter((id) => id !== inv.id))
            }
          }),
          Action({
            title: t('actionTrashItem'),
            icon: Icon.Trash,
            onAction: async () => {
              await trashInvoiceFile(inv.path)
            }
          })
        ]
      })
    })
  })

  const fileInputProps = createImportInputProps(handleFileInput, {
    dropTitle: t('dropTitle'),
    dropSubtitle: t('dropSubtitle')
  })

  return List({
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isBusy,
    ...fileInputProps,
    filterBar: FilterBar({
      summaryText: t('subListSubtitle', { selected: selectedInvoices.length, sum: formatCurrency(selectedSum) }),
      actions:
        engineStatus === 'needs_provisioning'
          ? [
              {
                id: 'inv-ensure-engines',
                label: t('actionEnsureEngines'),
                title: t('actionEnsureEngines'),
                style: 'primary',
                onAction: () => {
                  void handleEnsureEngines()
                }
              },
              {
                id: 'inv-pick-files',
                label: t('actionPickFiles'),
                title: t('actionPickFiles'),
                style: 'secondary',
                onAction: handlePickFiles
              }
            ]
          : invoices.length === 0
          ? [
              {
                id: 'inv-pick-files',
                label: t('actionPickFiles'),
                title: t('actionPickFiles'),
                style: 'primary',
                onAction: handlePickFiles
              },
              {
                id: 'inv-pick-folder',
                label: t('actionPickFolder'),
                title: t('actionPickFolder'),
                style: 'secondary',
                onAction: handlePickFolder
              }
            ]
          : mergeableSelectedInvoices.length > 0
            ? [
                {
                  id: 'inv-merge-pdf',
                  label: t('actionMergePdf', { count: mergeableSelectedInvoices.length }),
                  title: t('actionMergePdf', { count: mergeableSelectedInvoices.length }),
                  style: 'primary',
                  onAction: () => {
                    void handleMergePdf(mergeableSelectedInvoices)
                  }
                },
                {
                  id: 'inv-pick-files',
                  label: t('actionPickFiles'),
                  title: t('actionPickFiles'),
                  style: 'secondary',
                  onAction: handlePickFiles
                }
              ]
            : [
                {
                  id: 'inv-pick-files',
                  label: t('actionPickFiles'),
                  title: t('actionPickFiles'),
                  style: 'primary',
                  onAction: handlePickFiles
                },
                {
                  id: 'inv-merge-pdf',
                  label: t('actionMergePdf', { count: 0 }),
                  title: t('actionMergePdf', { count: 0 }),
                  style: 'secondary',
                  disabled: true,
                  onAction: () => {
                    void handleMergePdf([])
                  }
                }
              ]
    }),
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: t('wbSubtitle'),
      fields: [
        {
          id: 'inv-filter',
          label: t('wbFilterLabel'),
          type: 'select',
          value: filterKey,
          onChange: setFilterKey,
          options: getInvoiceCategoryGroups().map((g) => ({ label: g.name, value: g.id }))
        },
        {
          id: 'inv-template',
          label: t('wbTemplateLabel'),
          type: 'select',
          value: templateId,
          onChange: setTemplateId,
          options: getInvoiceRenameTemplates().map((tpl) => ({ label: tpl.title, value: tpl.id }))
        }
      ],
      previewCard: {
        title: t('wbCardTitle'),
        ...(engineStatus === 'needs_provisioning'
          ? { badge: t('badgeEngineProvision') }
          : engineStatus === 'unsupported'
            ? { badge: t('badgeEngineUnsupported') }
            : {}),
        subtitle: t('cardNote'),
        metrics: [
          { label: t('metricTotalCount'), value: String(invoices.length) },
          { label: t('metricSelectedSum'), value: formatCurrency(selectedSum) },
          { label: t('metricIncomplete'), value: String(incompleteCount) },
          { label: t('metricDuplicate'), value: String(duplicateCount) }
        ]
      }
    },
    subList: {
      title: t('subListTitle', { count: visibleInvoices.length }),
      subtitle: t('subListSubtitle', { selected: selectedInvoices.length, sum: formatCurrency(selectedSum) }),
      emptyText: q && invoices.length > 0 ? t('emptyNoMatch') : t('emptyList'),
      checkable: selectableVisible.length > 0,
      checked: allVisibleChecked ? true : selectedInvoices.length > 0 ? 'indeterminate' : false,
      onCheckChange: toggleAllVisible,
      items
    },
    actions: ActionPanel({
      title: t('panelTitle'),
      children: [
        ...(engineStatus === 'needs_provisioning'
          ? [Action({ title: t('actionEnsureEngines'), icon: Icon.Download, onAction: () => { void handleEnsureEngines() } })]
          : []),
        Action({ title: t('actionPickFiles'), icon: Icon.Plus, onAction: handlePickFiles }),
        Action({ title: t('actionPickFolder'), icon: Icon.Folder, onAction: handlePickFolder }),
        Action({ title: t('actionMergePdf', { count: selectedInvoices.length }), icon: Icon.Document, onAction: () => handleMergePdf(selectedInvoices) }),
        Action({ title: t('actionExportCsv', { count: selectedInvoices.length }), icon: Icon.Download, onAction: () => handleExportCsv(selectedInvoices) }),
        Action({
          title: t('actionCopyTsv'),
          icon: Icon.CopyClipboard,
          onAction: async () => {
            await Clipboard.copy(buildInvoiceTsvTable(invoices, templateId))
            showToast({ style: Toast.Style.Success, title: t('toastCopyTsvOk') })
          }
        }),
        Action({ title: t('actionToggleAll'), icon: Icon.CheckCircle, onAction: toggleAllVisible }),
        Action({
          title: t('actionClearList'),
          icon: Icon.Trash,
          onAction: () => {
            invoicesRef.current = []
            setInvoices([])
            setCheckedIds([])
          }
        })
      ]
    }),
    children: [
      List.Section({
        title: t('sectionTitle', { count: visibleInvoices.length }),
        children: items
      })
    ]
  })
}

export default InvoiceAssistantCommand
