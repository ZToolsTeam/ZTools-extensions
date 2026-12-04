/**
 * 公共受控输出目录选择对话框封装（经 window_show_select_folder_dialog 获取递归读写授权）
 */
function asPlainRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value
        : null;
}
function trimString(value) {
    return typeof value === 'string' ? value.trim() : '';
}
export async function pickAuthorizedOutputDir(options) {
    const params = { title: options.title };
    if (options.defaultPath && options.defaultPath.trim()) {
        params.defaultPath = options.defaultPath.trim();
    }
    const res = await options.callTransport('window_show_select_folder_dialog', params);
    if (!res.ok) {
        const code = String(res.errorCode || '').trim().toUpperCase();
        const rawErr = String(res.error || '');
        if (code === 'METHOD_NOT_AVAILABLE' ||
            code === 'NOT_SUPPORTED' ||
            code === 'METHOD_NOT_FOUND' ||
            // i18n-allow: legacy host fallback
            /\b(?:METHOD_NOT_AVAILABLE|NOT_SUPPORTED|METHOD_NOT_FOUND)\b|未实现\s*window_show_select_folder_dialog/i.test(rawErr)) {
            return { canceled: false, methodUnavailable: true };
        }
        return {
            canceled: false,
            error: res.error ? options.formatError(res.error) : options.fallbackErrorMessage
        };
    }
    const rec = asPlainRecord(res.data);
    if (!rec || rec.canceled === true) {
        return { canceled: true };
    }
    const dirPath = trimString(rec.folderPath) ||
        trimString(rec.filePath) ||
        (Array.isArray(rec.filePaths) ? trimString(rec.filePaths[0]) : '');
    if (!dirPath) {
        return { canceled: true };
    }
    if (options.forbiddenPattern.test(dirPath)) {
        return { canceled: false, error: options.forbiddenMessage };
    }
    return { canceled: false, directoryPath: dirPath };
}
