/**
 * Windows $Recycle.Bin\<SID>\$I* 二进制元数据头解析器与恢复目标安全校验器
 *
 * 格式规范（Windows Vista / 7 / 8 / 10 / 11）：
 * - Header v1 (Vista / Win7 / Win8):
 *     [0..7]   uint64le  version = 1
 *     [8..15]  uint64le  original file size in bytes
 *     [16..23] uint64le  deletion timestamp (Windows FILETIME: 100ns intervals since 1601-01-01 UTC)
 *     [24..543] 520 bytes fixed UTF-16LE NUL-terminated original path (260 WCHARs)
 * - Header v2 (Windows 10 / 11):
 *     [0..7]   uint64le  version = 2
 *     [8..15]  uint64le  original file size in bytes
 *     [16..23] uint64le  deletion timestamp (Windows FILETIME)
 *     [24..27] uint32le  path length in UTF-16 code units (including trailing NUL)
 *     [28..]   pathLen * 2 bytes variable-length UTF-16LE original path
 */

import { t } from "./i18n.js";

/** Windows FILETIME 纪元（1601-01-01）到 Unix 纪元（1970-01-01）的 100 纳秒差值 */
const FILETIME_EPOCH_DIFF_100NS = 116444736000000000n;
const TICKS_PER_MS = 10000n;
/** 合理时间上限（2200-01-01 UTC） */
const MAX_REASONABLE_UNIX_MS = Date.UTC(2200, 0, 1);

/** v1 路径区固定最大 UTF-16 code unit 数量（MAX_PATH = 260） */
const V1_MAX_PATH_CHARS = 260;
/** v2 变长路径最大允许 UTF-16 code unit 数量（NTFS 扩展路径上限 32768） */
const V2_MAX_PATH_CHARS = 32768;

export const FORBIDDEN_TARGET_PATTERN =
  /(^|[\\/])(Windows|System32|SysWOW64|Program Files|Program Files \(x86\)|\.\.)($|[\\/])/i;

export interface ParsedRecycleBinInfoSuccess {
  ok: true;
  headerVersion: 1 | 2;
  originalSizeBytes: number;
  deletedAtMs: number;
  originalPath: string;
  originalName: string;
}

export interface ParsedRecycleBinInfoFailure {
  ok: false;
  errorCode:
    | "INVALID_INPUT"
    | "TRUNCATED_HEADER"
    | "UNSUPPORTED_VERSION"
    | "INVALID_PATH_LENGTH"
    | "CORRUPT_PATH";
  error: string;
}

export type ParsedRecycleBinInfo = ParsedRecycleBinInfoSuccess | ParsedRecycleBinInfoFailure;

export interface RecoveryTargetValidationResult {
  ok: boolean;
  errorCode?: "EMPTY_TARGET" | "FORBIDDEN_TARGET" | "SAME_SOURCE_DRIVE";
  sourceDrive?: string;
  targetDrive?: string;
  error?: string;
}

/**
 * 将 Windows FILETIME（1601-01-01 起百纳秒整数）转换为 Unix 毫秒时间戳。
 * 输入为 0 或超出合理时间范围时返回 0（不编造伪时间）。
 */
export function filetimeToUnixMs(filetime: bigint): number {
  if (filetime <= FILETIME_EPOCH_DIFF_100NS) {
    return 0;
  }
  const unixMsBig = (filetime - FILETIME_EPOCH_DIFF_100NS) / TICKS_PER_MS;
  if (unixMsBig <= 0n || unixMsBig > BigInt(MAX_REASONABLE_UNIX_MS)) {
    return 0;
  }
  return Number(unixMsBig);
}

/**
 * 将标准 Base64 字符串解码为 Uint8Array（纯 JS 实现，兼容浏览器渲染层与 Node 测试环境）。
 */
export function decodeBase64ToBytes(base64: string): Uint8Array | null {
  if (typeof base64 !== "string") return null;
  const cleaned = base64.replace(/\s+/g, "");
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    return null;
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let padding = 0;
  if (cleaned.endsWith("==")) padding = 2;
  else if (cleaned.endsWith("=")) padding = 1;

  const outLen = (cleaned.length / 4) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = alphabet.indexOf(cleaned[i]);
    const c1 = alphabet.indexOf(cleaned[i + 1]);
    const c2 = cleaned[i + 2] === "=" ? 0 : alphabet.indexOf(cleaned[i + 2]);
    const c3 = cleaned[i + 3] === "=" ? 0 : alphabet.indexOf(cleaned[i + 3]);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null;

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < outLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}

/**
 * 从小端 UTF-16LE 字节片段解码字符串，遇到第一个 0x0000 终止符停止。
 */
function decodeUtf16LeUntilNul(view: DataView, byteOffset: number, charCount: number): string {
  const units: number[] = [];
  for (let i = 0; i < charCount; i += 1) {
    const codeUnit = view.getUint16(byteOffset + i * 2, true);
    if (codeUnit === 0) break;
    units.push(codeUnit);
  }
  // 分块 String.fromCharCode，避免超长路径（> 8192 字符）触发调用栈溢出
  let result = "";
  const chunkSize = 4096;
  for (let i = 0; i < units.length; i += chunkSize) {
    result += String.fromCharCode(...units.slice(i, i + chunkSize));
  }
  return result;
}

/**
 * 解析 Windows `$Recycle.Bin\<SID>\$I*` 二进制元数据文件。
 * 严格支持 v1（Vista/Win7/Win8 24 字节头 + 520 字节固定路径）与 v2（Win10/Win11 28 字节头 + 变长 UTF-16LE 路径），
 * 对截断头、非法版本、越界长度与损坏路径一律显式拒绝。
 */
export function parseRecycleBinInfoFile(bytes: Uint8Array): ParsedRecycleBinInfo {
  if (!(bytes instanceof Uint8Array)) {
    return { ok: false, errorCode: "INVALID_INPUT", error: "Expected Uint8Array for $I metadata" };
  }
  if (bytes.byteLength < 26) {
    return {
      ok: false,
      errorCode: "TRUNCATED_HEADER",
      error: `Recycle Bin $I header too short (${bytes.byteLength} bytes)`
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getBigUint64(0, true);
  const rawSize = view.getBigUint64(8, true);
  const rawFiletime = view.getBigUint64(16, true);

  if (rawSize > BigInt(Number.MAX_SAFE_INTEGER)) {
    return {
      ok: false,
      errorCode: "CORRUPT_PATH",
      error: "Original file size in $I header exceeds safe integer range"
    };
  }

  const originalSizeBytes = Number(rawSize);
  const deletedAtMs = filetimeToUnixMs(rawFiletime);

  let headerVersion: 1 | 2;
  let originalPath = "";

  if (version === 1n) {
    headerVersion = 1;
    // v1 规范总长为 544 字节（24 字节头 + 520 字节固定 UTF-16LE 路径区）；至少需含 24 字节头 + 1 个 UTF-16 字符
    const availableChars = Math.floor((bytes.byteLength - 24) / 2);
    if (availableChars < 1) {
      return {
        ok: false,
        errorCode: "TRUNCATED_HEADER",
        error: "v1 $I file missing UTF-16LE path payload"
      };
    }
    const charsToRead = Math.min(V1_MAX_PATH_CHARS, availableChars);
    originalPath = decodeUtf16LeUntilNul(view, 24, charsToRead);
  } else if (version === 2n) {
    headerVersion = 2;
    if (bytes.byteLength < 30) {
      return {
        ok: false,
        errorCode: "TRUNCATED_HEADER",
        error: `v2 $I header truncated (${bytes.byteLength} bytes)`
      };
    }
    const pathCharLen = view.getUint32(24, true);
    if (pathCharLen < 1 || pathCharLen > V2_MAX_PATH_CHARS) {
      return {
        ok: false,
        errorCode: "INVALID_PATH_LENGTH",
        error: `v2 $I path length out of range: ${pathCharLen}`
      };
    }
    const requiredBytes = 28 + pathCharLen * 2;
    if (requiredBytes > bytes.byteLength) {
      return {
        ok: false,
        errorCode: "TRUNCATED_HEADER",
        error: `v2 $I payload truncated: expected ${requiredBytes} bytes, got ${bytes.byteLength}`
      };
    }
    originalPath = decodeUtf16LeUntilNul(view, 28, pathCharLen);
  } else {
    return {
      ok: false,
      errorCode: "UNSUPPORTED_VERSION",
      error: `Unsupported $I header version: ${version.toString()}`
    };
  }

  const normalizedPath = originalPath.trim();
  if (!normalizedPath || /[\u0000-\u001f]/.test(normalizedPath)) {
    return {
      ok: false,
      errorCode: "CORRUPT_PATH",
      error: "Decoded original path in $I metadata is empty or contains control characters"
    };
  }

  const segments = normalizedPath.split(/[\\/]+/).filter(Boolean);
  const originalName = segments.length > 0 ? segments[segments.length - 1] : normalizedPath;

  return {
    ok: true,
    headerVersion,
    originalSizeBytes,
    deletedAtMs,
    originalPath: normalizedPath,
    originalName
  };
}

/**
 * 从路径或卷标识中提取规范大写 Windows 盘符（如 "C"）。
 * 支持格式："C:\\path"、"c:/path"、"\\\\.\\C:"、"\\\\?\\D:\\dir"、"E:"、"F"。
 */
export function extractDriveLetter(pathOrVolume: string): string | null {
  const raw = String(pathOrVolume || "").trim();
  if (!raw) return null;
  const extendedMatch = raw.match(/^\\\\[.?]\\([A-Za-z]):(?:[\\/]|$)/);
  if (extendedMatch) return extendedMatch[1].toUpperCase();
  const driveMatch = raw.match(/^([A-Za-z]):(?:[\\/]|$)/);
  if (driveMatch) return driveMatch[1].toUpperCase();
  const singleLetterMatch = raw.match(/^([A-Za-z])$/);
  if (singleLetterMatch) return singleLetterMatch[1].toUpperCase();
  return null;
}

/**
 * 恢复输出目录硬校验：
 * 1. 严禁为空；
 * 2. 严禁落在系统目录或包含 `..` 路径穿越；
 * 3. **严禁落在任何源待恢复分区所在盘符**（防止恢复写入覆盖尚未读取的待恢复扇区）。
 */
export function validateRecoveryOutputTarget(
  sourcePathsOrDrives: string | string[],
  targetDir: string
): RecoveryTargetValidationResult {
  const normalizedTarget = String(targetDir || "").trim().replace(/[\\/]+$/, "");
  if (!normalizedTarget) {
    return {
      ok: false,
      errorCode: "EMPTY_TARGET",
      error: t("desktopUnavailable")
    };
  }

  if (FORBIDDEN_TARGET_PATTERN.test(normalizedTarget)) {
    return {
      ok: false,
      errorCode: "FORBIDDEN_TARGET",
      error: t("forbiddenReason")
    };
  }

  const targetDrive = extractDriveLetter(normalizedTarget);
  const sourceList = Array.isArray(sourcePathsOrDrives) ? sourcePathsOrDrives : [sourcePathsOrDrives];
  if (targetDrive) {
    for (const src of sourceList) {
      const srcDrive = extractDriveLetter(src);
      if (srcDrive && srcDrive === targetDrive) {
        return {
          ok: false,
          errorCode: "SAME_SOURCE_DRIVE",
          sourceDrive: srcDrive,
          targetDrive,
          error: t("sameDriveTargetReason", { drive: targetDrive })
        };
      }
    }
  }

  return {
    ok: true,
    ...(targetDrive ? { targetDrive } : {})
  };
}
