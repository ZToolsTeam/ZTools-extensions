import { getLocale } from "@ztools/declarative-ui";

/**
 * 调用 ZTools 宿主能力（复制图片到剪贴板、另存为文件）
 */

const QR_HOST_MESSAGES: Record<string, {
  methodUnsupported: (method: string) => string;
  unrecognizedResult: string;
  methodFailed: (method: string) => string;
  saveDialogTitle: string;
  saveDialogFilters: string;
}> = {
  "zh-CN": {
    methodUnsupported: (method) => `当前环境不支持 ${method}`,
    unrecognizedResult: "宿主返回了无法识别的结果",
    methodFailed: (method) => `${method} 调用失败`,
    saveDialogTitle: "保存二维码图片",
    saveDialogFilters: "PNG 图片|png"
  },
  "en-US": {
    methodUnsupported: (method) => `${method} is not supported in the current environment`,
    unrecognizedResult: "Host returned an unrecognized result",
    methodFailed: (method) => `${method} call failed`,
    saveDialogTitle: "Save QR Code Image",
    saveDialogFilters: "PNG Image|png"
  }
};

function qrHostStrings() {
  const locale = getLocale();
  return QR_HOST_MESSAGES[locale] ?? QR_HOST_MESSAGES["en-US"];
}

let seq = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function callHost<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const s = qrHostStrings();
  const g = globalThis as {
    window?: { __ztoolsElectron?: { transport?: { methods?: Record<string, unknown> } } };
    __ztoolsElectron?: { transport?: { methods?: Record<string, unknown> } };
  };
  const methods = g.window?.__ztoolsElectron?.transport?.methods ?? g.__ztoolsElectron?.transport?.methods;
  const fn = methods?.[method];
  if (typeof fn !== "function") throw new Error(s.methodUnsupported(method));
  seq = (seq + 1) % 1_000_000;
  const envelope = await (fn as (req: Record<string, unknown>) => Promise<unknown>)({
    messageId: `qr_${Date.now()}_${seq}`,
    params
  });
  if (!isRecord(envelope)) throw new Error(s.unrecognizedResult);
  if (envelope.success === false) {
    const err = envelope.error;
    const msg = isRecord(err) ? String(err.message || err.code || s.methodFailed(method)) : String(err || s.methodFailed(method));
    throw new Error(msg);
  }
  return ("data" in envelope ? envelope.data : envelope) as T;
}

export async function copyPngToClipboard(pngBase64: string): Promise<void> {
  await callHost("clipboard_copy_image", { image: `data:image/png;base64,${pngBase64}` });
}

/** 弹出系统保存窗口并写入 PNG；用户取消时返回 null */
export async function savePngFile(pngBase64: string, defaultName: string): Promise<string | null> {
  const s = qrHostStrings();
  const picked = await callHost<{ canceled: boolean; filePath?: string }>("window_show_save_dialog", {
    title: s.saveDialogTitle,
    defaultName,
    filters: s.saveDialogFilters
  });
  if (!picked || picked.canceled || !picked.filePath) return null;
  await callHost("filesystem_write_file", { path: picked.filePath, content: pngBase64, encoding: "base64" });
  return picked.filePath;
}
