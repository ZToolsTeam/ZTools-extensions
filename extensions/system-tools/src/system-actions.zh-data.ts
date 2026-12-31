/** 系统快捷操作的中文检索关键词表 */
export const SYSTEM_ACTION_ZH_KEYWORDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "lock-screen": ["锁屏", "锁定", "锁定屏幕"],
  "sleep": ["睡眠", "待机"],
  "hibernate": ["休眠", "深度休眠"],
  "restart": ["重启", "重新启动"],
  "shut-down": ["关机"],
  "log-out": ["注销", "登出"],
  "shutdown-10m": ["定时关机", "倒计时关机", "自动关机", "延迟关机", "延时关机", "10分钟后关机", "10分钟关机"],
  "shutdown-30m": ["定时关机", "倒计时关机", "自动关机", "延迟关机", "延时关机", "30分钟后关机", "30分钟关机", "半小时后关机"],
  "shutdown-60m": ["定时关机", "倒计时关机", "自动关机", "延迟关机", "延时关机", "1小时后关机", "60分钟后关机", "一小时后关机"],
  "shutdown-120m": ["定时关机", "倒计时关机", "自动关机", "延迟关机", "延时关机", "2小时后关机", "120分钟后关机", "两小时后关机"],
  "cancel-shutdown": ["取消关机", "取消定时关机", "停止关机", "撤销关机", "取消关机计划"],
  "toggle-mute": ["静音", "恢复声音"],
  "volume-up": ["调高音量", "音量加", "大声"],
  "volume-down": ["调低音量", "音量减", "小声"],
  "toggle-hidden-files": ["隐藏文件", "显示隐藏文件"],
  "empty-trash": ["清空回收站"],
  "toggle-caffeinate": ["防休眠", "防止熄屏", "常亮"],
  "toggle-dark-mode": ["暗黑模式", "深色模式", "浅色模式", "深浅色切换", "外观切换", "主题切换"]
});

/** 生成动态或预设定时关机的中文检索词条 */
export function buildScheduledShutdownZhKeywords(minutes: number): readonly string[] {
  return ["定时关机", "倒计时关机", "自动关机", `${minutes}分钟`, `${minutes}分钟后关机`];
}
