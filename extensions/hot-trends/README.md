# 热搜榜 (Hot Trends)

实时聚合 **20 大主流中文平台** 热搜与热榜，支持自定义定时自动刷新、手动一键刷新、全平台关键词检索与纯键盘快速打开。

## 支持平台（共 20 个）

- **综合与社交**：微博热搜、知乎热榜、百度热搜、百度贴吧、豆瓣实时热门、V2EX 热议
- **视频与音乐**：抖音热榜、快手热榜、B站热搜、B站热门视频、QQ音乐热歌榜
- **新闻与资讯**：今日头条、腾讯新闻、澎湃新闻、网易新闻
- **科技与开发**：36氪热榜、IT之家、稀土掘金、少数派、CSDN 热榜

## 主要功能

- **自定义显示平台**：按 `⌘/Ctrl+E` 或在动作面板中打开「配置显示平台」，可按关键词搜索、按分类一键全选/取消，或一键切换「全选全部 / 常用精选（8 个）」。未启用的平台不会发起网络请求，定时刷新与下拉菜单均只保留已启用平台。
- **分类切榜与全榜聚合**：搜索框右侧下拉菜单按四大类别分区组织，支持一键切换单平台完整榜单或浏览「全部热榜」聚合视图（支持分组折叠与单组刷新）。
- **定时刷新与手动刷新**：
  - 默认每 5 分钟自动后台静默刷新，可在动作面板（`⌘/Ctrl+K`）中切换刷新间隔（1 分钟 / 5 分钟 / 10 分钟 / 15 分钟 / 30 分钟 / 关闭自动刷新），设置自动持久化到本地。
  - 顶部状态条提供「手动刷新」（`⌘/Ctrl+R`）与「暂停定时 / 开启定时」两个全局动作。
- **全键盘闭环**：
  - `Enter`：在系统默认浏览器中打开该热搜页面。
  - `⌘/Ctrl+Enter`：复制「标题 + 链接」到剪贴板。
  - `⌘/Ctrl+C`：复制标题；`⌘/Ctrl+Shift+C`：复制链接；`⌘/Ctrl+I`：查看条目详情。
- **真实缓存与容错隔离**：本地缓存最近一次成功获取的真实热搜快照；内置并发限流，单平台网络异常不影响其余平台展示，并在界面中如实标注失败原因与旧缓存时间，绝不展示模拟数据。

## 平台与要求

- 支持：Windows、macOS

## 权限与网络说明

本插件申请 `network` 与 `clipboard` 两项权限：

- **`clipboard`**：用于用户主动触发复制标题、链接或摘要。
- **`network`**：仅在用户打开插件、切换平台或定时刷新触发时，经客户端主进程向以下各平台公开热榜接口发起只读查询，不上传任何用户个人信息或账号凭据：
  - `https://weibo.com/ajax/side/hotSearch`（微博热搜）
  - `https://api.zhihu.com/topstory/hot-list?limit=50`（知乎热榜）
  - `https://top.baidu.com/api/board?platform=wise&tab=realtime`（百度热搜）
  - `https://tieba.baidu.com/hottopic/browse/topicList`（百度贴吧热议榜）
  - `https://m.douban.com/rexxar/api/v2/subject_collection/subject_real_time_hotest/items?count=30`（豆瓣实时热门）
  - `https://www.v2ex.com/api/topics/hot.json`（V2EX 热议）
  - `https://www.douyin.com/aweme/v1/web/hot/search/list/` 与 `https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/`（抖音热榜）
  - `https://www.kuaishou.com/graphql`（快手热榜 `visionHotRank` 公开查询）
  - `https://s.search.bilibili.com/main/hotword?limit=30`（B站热搜）
  - `https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all`（B站全站热门视频榜）
  - `https://u.y.qq.com/cgi-bin/musicu.fcg`（QQ音乐热歌榜）
  - `https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc`（今日头条热榜）
  - `https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=50`（腾讯新闻热榜）
  - `https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar`（澎湃新闻热榜）
  - `https://m.163.com/fe/api/hot/news/flow`（网易新闻热榜）
  - `https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot`（36氪热榜）
  - `https://api.ithome.com/json/newslist/news`（IT之家热讯）
  - `https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot`（稀土掘金文章热榜）
  - `https://sspai.com/api/v1/article/tag/page/get?limit=30&tag=%E7%83%AD%E9%97%A8%E6%96%87%E7%AB%A0`（少数派热门文章）
  - `https://blog.csdn.net/phoenix/web/blog/hot-rank?page=0&pageSize=30`（CSDN 热榜）
