import { type AnnotationToolId, type CaptureRegionAction, type CaptureRegionOptions, type CaptureRegionResult, type PickScreenColorResult, type PinImageOptions, type PinImageResult, type SelectScreenRegionResult } from "./bridge.js";
export type { AnnotationToolId, CaptureRegionAction, CaptureRegionOptions, CaptureRegionResult, PickScreenColorResult, PinImageOptions, PinImageResult, SelectScreenRegionResult };
export interface PickColorOptions {
    /** 取色结束后是否恢复发起调用的 ZTools 窗口（默认 true；no-view 全局热键模式可传 false） */
    restoreWindow?: boolean;
}
export interface SelectRegionOptions {
    /** 框选结束后是否恢复发起调用的 ZTools 窗口（默认 true） */
    restoreWindow?: boolean;
    /** 框选释放鼠标后是否直接确认返回 */
    autoFinishOnSelect?: boolean;
}
/**
 * 声明式插件标准跨平台屏幕交互能力
 */
export declare const Screen: {
    /**
     * 唤起宿主跨平台全屏像素放大镜吸管取色。
     * 用户按 Esc 或右键取消时返回 null；真实宿主失败时原样抛出错误（不伪造颜色）。
     */
    pickColor(options?: PickColorOptions): Promise<PickScreenColorResult | null>;
    /**
     * 唤起宿主跨平台交互式屏幕区域框选。
     * 用户取消时返回 null。
     */
    selectRegion(options?: SelectRegionOptions): Promise<SelectScreenRegionResult | null>;
    /**
     * 唤起宿主跨平台交互式屏幕区域截图（支持选区边界微调、内置标注工具栏、直接复制与落盘）。
     * 用户取消时统一返回 null；宿主失败时原样抛错（Fail-Fast）。
     */
    captureRegion(options?: CaptureRegionOptions): Promise<CaptureRegionResult | null>;
    /**
     * 将本地图片或 Data URL 贴图（置顶悬浮窗）到屏幕。
     * path 与 dataUrl 二选一必填；宿主失败时原样抛错（Fail-Fast）。
     */
    pinImage(options: PinImageOptions): Promise<PinImageResult>;
    /**
     * 关闭指定或全部屏幕贴图悬浮窗，返回实际关闭的数量。
     * 宿主失败时原样抛错（Fail-Fast）。
     */
    closePinnedImages(pinId?: string): Promise<number>;
};
