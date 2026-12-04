/**
 * 截图历史与文字识别的类型定义
 */

export interface ScreenshotItem {
  readonly id: string;
  readonly filename: string;
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly dimensions: string;
  /** null 表示尚未读到真实大小；不能将其当成空文件。 */
  readonly sizeBytes: number | null;
  readonly formattedSize: string;
  readonly createdAt: number;
  readonly modifiedAt: number;
  readonly formattedDate: string;
  readonly pinned: boolean;
  readonly ocrText: string;
  readonly ocrStatus: "ready" | "pending" | "empty" | "failed";
  /** capture = 本次运行中「立即截取」得到的缓存文件；缺省为宿主扫描到的截图 */
  readonly source?: "capture" | undefined;
}

export type ScreenshotCategory = "all" | "pinned" | "recent" | "ocr";

export interface ScreenshotActionResult {
  readonly ok?: boolean | undefined;
  readonly success: boolean;
  readonly canceled?: boolean | undefined;
  readonly message: string;
  readonly screenshot?: ScreenshotItem | undefined;
  readonly ocrText?: string | undefined;
  readonly error?: string | undefined;
}
/** 本次扫描中未能读取的目录；不影响其它目录的有效截图。 */
export interface ScreenshotScanFailure {
  path: string;
  message: string;
}
