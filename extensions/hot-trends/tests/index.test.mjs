import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHost, mount, tick } from "../../shared/test-harness.mjs";
import { setRuntimeLocale } from "@ztools/declarative-ui";
import Command from "../dist/index.js";
import {
  CACHE_STORAGE_KEY,
  DEFAULT_SETTINGS,
  PLATFORM_GROUPS,
  PLATFORM_ORDER,
  POPULAR_PLATFORMS,
  SETTINGS_STORAGE_KEY,
  HotTrendsError,
  fetchPlatformsTrends,
  fetchSinglePlatform,
  filterTrendItems,
  formatHotNumber,
  normalizeEnabledPlatforms,
  parseBaiduHotBoard,
  parseBilibiliHotword,
  parseBilibiliPopularVideos,
  parseCachedSnapshots,
  parseCsdnHotRank,
  parseDoubanHot,
  parseDouyinHotSearch,
  parseHostHttpResponse,
  parseIthomeNews,
  parseJuejinHotArticles,
  parseKr36HotRank,
  parseKuaishouHotRank,
  parseNeteaseHotNews,
  parseQqMusicHotSongs,
  parseSspaiHotArticles,
  parseStoredSettings,
  parseTencentHotNews,
  parseThepaperHotNews,
  parseTiebaHotTopics,
  parseToutiaoHotBoard,
  parseV2exHotTopics,
  parseWeiboHotSearch,
  parseZhihuHotList,
  requestJson,
  resolveItemHotText,
  sanitizeHttpUrl
} from "../dist/sources.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, "..");

/* ========================== 20 平台真实响应样本 ========================== */

const WEIBO_SAMPLE = {
  ok: 1,
  data: {
    realtime: [
      { word: "国产大飞机新航线首飞", note: "国产大飞机新航线首飞", word_scheme: "#国产大飞机新航线首飞#", num: 2997380, label_name: "热" },
      { word: "商业广告词条", note: "商业广告词条", num: 999999, is_ad: 1, topic_ad: 1 },
      { word: "人工智能开源模型发布", note: "人工智能开源模型发布", num: 865000, icon_desc: "新" }
    ]
  }
};

const ZHIHU_SAMPLE = {
  data: [
    {
      card_id: "Q_2113782904920739994",
      detail_text: "1296 万热度",
      debut: true,
      target: {
        id: 2113782904920740000,
        title: "如何看待新一代开源端侧大模型的推理加速方案？",
        url: "https://api.zhihu.com/questions/2113782904920739994",
        excerpt: "近期多家团队公开了量化与算子融合细节，显著降低桌面端内存占用。"
      }
    },
    {
      card_id: "A_987654321",
      detail_text: "320 万热度",
      target: {
        title: "桌面效率工具架构演进专栏",
        url: "https://api.zhihu.com/articles/987654321",
        excerpt: "从单进程脚本到轻量级声明式渲染器的实践。"
      }
    }
  ]
};

const BAIDU_SAMPLE = {
  success: true,
  data: {
    cards: [
      {
        content: [
          {
            content: [
              { isTop: true, word: "置顶公告词条" },
              { isTop: false, word: "商业推广词条", hotTag: "2" },
              { isTop: false, word: "新能源电池快充技术突破", newHotName: "热", hotScore: "4982000", desc: "实现 10 分钟充电至 80%。" }
            ]
          }
        ]
      }
    ]
  }
};

const TIEBA_SAMPLE = {
  data: {
    bang_topic: {
      topic_list: [
        {
          topic_id: 28374102,
          topic_name: "贴吧热议社区新动态",
          topic_desc: "大量吧友围绕新版本更新展开讨论。",
          tag: 2,
          discuss_num: 2512560,
          topic_url: "https://tieba.baidu.com/hottopic/browse/hottopic?topic_id=28374102&amp;topic_name=test"
        }
      ]
    }
  }
};

const DOUBAN_SAMPLE = {
  subject_collection_items: [
    {
      id: "37100984",
      title: "后会友期",
      url: "https://www.douban.com/doubanapp/dispatch/movie/37100984",
      rating: { value: 8.7, count: 77211 },
      card_subtitle: "2026 / 中国大陆 / 真人秀"
    }
  ]
};

const V2EX_SAMPLE = [
  {
    id: 1263447,
    title: "开源桌面端架构实践分享",
    url: "https://www.v2ex.com/t/1263447",
    replies: 94,
    node: { title: "程序员" },
    content: "分享一下轻量级跨平台架构设计。"
  }
];

const DOUYIN_WEB_SAMPLE = {
  data: {
    word_list: [
      { word: "漠河迎极寒天气", hot_value: 12150840, label: 3, sentence_id: "2791399" },
      { word: "航空科技展精彩瞬间", hot_value: 9800120, label: 1, sentence_id: "2791400" }
    ]
  }
};

const DOUYIN_IES_SAMPLE = {
  status_code: 0,
  word_list: [{ word: "抖音备用接口热点词", hot_value: 6543210, label: 4 }]
};

const KUAISHOU_SAMPLE = {
  data: {
    visionHotRank: {
      items: [
        { rank: 1, id: "k1", name: "快手冰雪节直播盛况", hotValue: "1318.6万", photoIds: ["3xbifjf7j2a83ic"] },
        { rank: 2, id: "k2", name: "非遗手艺人现场展示", hotValue: null, photoIds: [] }
      ]
    }
  }
};

const BILIBILI_SAMPLE = {
  code: 0,
  list: [
    { hot_id: 286310, keyword: "自制复古机械键盘全过程", show_name: "自制复古机械键盘全过程", heat_score: 2867109, word_type: 4, stat_datas: { is_commercial: "0" } },
    { hot_id: 286311, keyword: "商业推广活动", show_name: "商业推广活动", heat_score: 500000, word_type: 5, stat_datas: { is_commercial: "1" } }
  ]
};

const BILIBILI_HOT_SAMPLE = {
  code: 0,
  data: {
    list: [
      {
        bvid: "BV1uPCvzzEGC",
        title: "自研物理引擎演示视频",
        tname: "科技",
        owner: { name: "极客实验室" },
        stat: { view: 3898678 },
        desc: "从零手写刚体碰撞检测。"
      }
    ]
  }
};

const QQMUSIC_SAMPLE = {
  toplist: {
    data: {
      data: {
        song: [{ songId: 764256, title: "一眼万年", singerName: "林俊杰" }]
      }
    }
  }
};

const TOUTIAO_SAMPLE = {
  data: [
    {
      ClusterId: 7717437187444183000,
      ClusterIdStr: "7717437187444182591",
      Title: "全球芯片供应链最新季度报告",
      HotValue: "28041077",
      LabelDesc: "解读",
      Url: "https://www.toutiao.com/trending/7717437187444182591/?tracker=1"
    }
  ]
};

const TENCENT_SAMPLE = {
  idlist: [
    {
      newslist: [
        { id: "TIP2022042216544300", articletype: "560", title: "每10分钟更新一次提示横幅" },
        {
          id: "20261209A0BYV000",
          articletype: "0",
          title: "国内多条高铁新线进入联调联试阶段",
          url: "https://view.inews.qq.com/a/20261209A0BYV000",
          hotEvent: { hotScore: 513233 },
          abstract: "预计年底具备开通运营条件。"
        }
      ]
    }
  ]
};

const THEPAPER_SAMPLE = {
  data: {
    hotNews: [{ contId: "34661542", name: "深度调查：城市算力中心绿色转型", praiseTimes: "1349", nodeInfo: { name: "澎湃评论" } }]
  }
};

const NETEASE_SAMPLE = {
  data: {
    list: [{ docid: "LDPESUB20523WUD9", title: "冬季北方多地迎来降雪降温", source: "气象快讯", url: "https://m.163.com/news/article/LDPESUB20523WUD9.html" }]
  }
};

const KR36_SAMPLE = {
  data: {
    hotRankList: [
      {
        itemId: 4104721621370632,
        templateMaterial: { widgetTitle: "AI 原生硬件供应链年度观察", statRead: 28389, authorName: "36氪研究院" }
      }
    ]
  }
};

const ITHOME_SAMPLE = {
  newslist: [
    {
      newsid: 1039770,
      title: "新一代桌面处理器实测功耗下降 25%",
      url: "/1/039/770.htm",
      description: "采用全新制程工艺，能效比表现显著提升。",
      commentcount: 128
    }
  ]
};

const JUEJIN_SAMPLE = {
  data: [
    {
      content: { content_id: "7716747988887453747", title: "前端 HTML 转 PDF 分页问题终极解决方案" },
      content_counter: { hot_rank: 1269, view: 2282 },
      author: { name: "前端工程师" }
    }
  ]
};

const SSPAI_SAMPLE = {
  data: [{ id: 120053, title: "提升桌面效率的 7 款开源工具推荐", summary: "精选跨平台轻量级效率软件。", like_count: 37 }]
};

const CSDN_SAMPLE = {
  data: [
    {
      productId: "172116848",
      articleTitle: "高性能 SQLite 索引调优实战指南",
      articleDetailUrl: "https://blog.csdn.net/demo/article/details/172116848",
      hotRankScore: "14305"
    }
  ]
};

function okResponse(bodyObj) {
  return {
    success: true,
    data: {
      statusCode: 200,
      statusText: "OK",
      body: JSON.stringify(bodyObj)
    }
  };
}

function createAllPlatformsIpcHandler(overrides = {}) {
  return async (params) => {
    const url = String(params?.url || "");
    for (const [pattern, handler] of Object.entries(overrides)) {
      if (url.includes(pattern)) {
        return typeof handler === "function" ? handler(params) : handler;
      }
    }
    if (url.includes("weibo.com")) return okResponse(WEIBO_SAMPLE);
    if (url.includes("api.zhihu.com")) return okResponse(ZHIHU_SAMPLE);
    if (url.includes("top.baidu.com")) return okResponse(BAIDU_SAMPLE);
    if (url.includes("tieba.baidu.com")) return okResponse(TIEBA_SAMPLE);
    if (url.includes("m.douban.com")) return okResponse(DOUBAN_SAMPLE);
    if (url.includes("v2ex.com")) return okResponse(V2EX_SAMPLE);
    if (url.includes("douyin.com/aweme")) return okResponse(DOUYIN_WEB_SAMPLE);
    if (url.includes("iesdouyin.com")) return okResponse(DOUYIN_IES_SAMPLE);
    if (url.includes("kuaishou.com/graphql")) {
      assert.equal(params.method, "POST");
      assert.ok(typeof params.body === "string" && params.body.includes("visionHotRank"));
      return okResponse(KUAISHOU_SAMPLE);
    }
    if (url.includes("search.bilibili.com")) return okResponse(BILIBILI_SAMPLE);
    if (url.includes("api.bilibili.com/x/web-interface/ranking")) return okResponse(BILIBILI_HOT_SAMPLE);
    if (url.includes("u.y.qq.com")) return okResponse(QQMUSIC_SAMPLE);
    if (url.includes("toutiao.com")) return okResponse(TOUTIAO_SAMPLE);
    if (url.includes("r.inews.qq.com")) return okResponse(TENCENT_SAMPLE);
    if (url.includes("thepaper.cn")) return okResponse(THEPAPER_SAMPLE);
    if (url.includes("m.163.com")) return okResponse(NETEASE_SAMPLE);
    if (url.includes("gateway.36kr.com")) {
      assert.equal(params.method, "POST");
      return okResponse(KR36_SAMPLE);
    }
    if (url.includes("api.ithome.com")) return okResponse(ITHOME_SAMPLE);
    if (url.includes("api.juejin.cn")) return okResponse(JUEJIN_SAMPLE);
    if (url.includes("sspai.com")) return okResponse(SSPAI_SAMPLE);
    if (url.includes("blog.csdn.net")) return okResponse(CSDN_SAMPLE);
    throw new Error(`未预期的测试 URL: ${url}`);
  };
}

/* ========================== 1. 清单与 20 平台解析测试 ========================== */

test("plugin.json 清单元数据与 20 平台分组注册完整性", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, "plugin.json"), "utf8"));
  assert.equal(manifest.id, "hot-trends");
  assert.equal(manifest.entry, "dist/index.js");
  assert.equal(manifest.defaultLocale, "zh-CN");
  assert.equal(manifest.minAppVersion, "1.3.2.2");
  assert.deepEqual(manifest.permissions, ["network", "clipboard"]);
  assert.equal(manifest.targets.length, 2);
  const winTarget = manifest.targets.find((target) => target.platform === "windows");
  const macTarget = manifest.targets.find((target) => target.platform === "macos");
  assert.equal(winTarget?.minAppVersion, "1.3.3.2");
  assert.equal(macTarget?.minAppVersion, "1.3.2.2");
  assert.equal(PLATFORM_GROUPS.length, 4);
  assert.equal(PLATFORM_ORDER.length, 20);
  assert.equal(new Set(PLATFORM_ORDER).size, 20);
});

test("综合与社交平台解析（微博、知乎、百度、百度贴吧、豆瓣、V2EX）", () => {
  setRuntimeLocale("zh-CN");

  const weibo = parseWeiboHotSearch(WEIBO_SAMPLE);
  assert.equal(weibo.length, 2);
  assert.equal(weibo[0].badge, "热");
  assert.equal(weibo[0].hotText, "299.7万");

  const zhihu = parseZhihuHotList(ZHIHU_SAMPLE);
  assert.equal(zhihu[0].url, "https://www.zhihu.com/question/2113782904920739994");
  assert.equal(zhihu[1].url, "https://zhuanlan.zhihu.com/p/987654321");

  const baidu = parseBaiduHotBoard(BAIDU_SAMPLE);
  assert.equal(baidu.length, 1);
  assert.equal(baidu[0].title, "新能源电池快充技术突破");

  const tieba = parseTiebaHotTopics(TIEBA_SAMPLE);
  assert.equal(tieba.length, 1);
  assert.equal(tieba[0].badge, "热");
  assert.equal(tieba[0].url, "https://tieba.baidu.com/hottopic/browse/hottopic?topic_id=28374102&topic_name=test");

  const douban = parseDoubanHot(DOUBAN_SAMPLE);
  assert.equal(douban[0].url, "https://movie.douban.com/subject/37100984/");
  assert.equal(resolveItemHotText(douban[0], "zh-CN"), "8.7 分");

  const v2ex = parseV2exHotTopics(V2EX_SAMPLE);
  assert.equal(v2ex[0].badge, "程序员");
  assert.equal(resolveItemHotText(v2ex[0], "zh-CN"), "94 回复");
});

test("视频与音乐平台解析（抖音主备切换、快手、B站热搜、B站热门视频、QQ音乐）", async () => {
  setRuntimeLocale("zh-CN");

  const dyWeb = parseDouyinHotSearch(DOUYIN_WEB_SAMPLE);
  assert.equal(dyWeb[0].badge, "热");
  const dyFallback = await fetchSinglePlatform("douyin", async (url) => {
    if (url.includes("douyin.com/aweme")) return { statusCode: 500, body: "" };
    return okResponse(DOUYIN_IES_SAMPLE);
  });
  assert.equal(dyFallback.items[0].title, "抖音备用接口热点词");

  const ks = parseKuaishouHotRank(KUAISHOU_SAMPLE);
  assert.equal(ks.length, 2);
  assert.equal(ks[0].url, "https://www.kuaishou.com/short-video/3xbifjf7j2a83ic");
  assert.equal(ks[0].hotText, "1318.6万");
  assert.ok(ks[1].url.startsWith("https://www.kuaishou.com/search/video?searchKey="));

  const biliSearch = parseBilibiliHotword(BILIBILI_SAMPLE);
  assert.equal(biliSearch.length, 1);
  assert.equal(biliSearch[0].title, "自制复古机械键盘全过程");

  const biliHot = parseBilibiliPopularVideos(BILIBILI_HOT_SAMPLE);
  assert.equal(biliHot[0].url, "https://www.bilibili.com/video/BV1uPCvzzEGC");
  assert.equal(biliHot[0].badge, "科技");
  assert.equal(resolveItemHotText(biliHot[0], "zh-CN"), "389.9万 播放");

  const qqm = parseQqMusicHotSongs(QQMUSIC_SAMPLE);
  assert.equal(qqm[0].title, "一眼万年 - 林俊杰");
  assert.equal(qqm[0].url, "https://y.qq.com/n/ryqq/songDetail/764256");
});

test("新闻与科技开发平台解析（头条、腾讯、澎湃、网易、36氪、IT之家、掘金、少数派、CSDN）", () => {
  setRuntimeLocale("zh-CN");

  assert.equal(parseToutiaoHotBoard(TOUTIAO_SAMPLE)[0].url, "https://www.toutiao.com/trending/7717437187444182591/");

  const tencent = parseTencentHotNews(TENCENT_SAMPLE);
  assert.equal(tencent.length, 1); // 自动跳过 articletype=560 横幅
  assert.equal(tencent[0].url, "https://view.inews.qq.com/a/20261209A0BYV000");

  const thepaper = parseThepaperHotNews(THEPAPER_SAMPLE);
  assert.equal(thepaper[0].url, "https://www.thepaper.cn/newsDetail_forward_34661542");
  assert.equal(resolveItemHotText(thepaper[0], "zh-CN"), "1349 赞");

  const netease = parseNeteaseHotNews(NETEASE_SAMPLE);
  assert.equal(netease[0].url, "https://www.163.com/dy/article/LDPESUB20523WUD9.html");

  const kr36 = parseKr36HotRank(KR36_SAMPLE);
  assert.equal(kr36[0].url, "https://36kr.com/p/4104721621370632");

  const ithome = parseIthomeNews(ITHOME_SAMPLE);
  assert.equal(ithome[0].url, "https://www.ithome.com/1/039/770.htm");

  const juejin = parseJuejinHotArticles(JUEJIN_SAMPLE);
  assert.equal(juejin[0].url, "https://juejin.cn/post/7716747988887453747");

  const sspai = parseSspaiHotArticles(SSPAI_SAMPLE);
  assert.equal(sspai[0].url, "https://sspai.com/post/120053");

  const csdn = parseCsdnHotRank(CSDN_SAMPLE);
  assert.equal(csdn[0].url, "https://blog.csdn.net/demo/article/details/172116848");
});

/* ========================== 2. 边界与破坏性异常测试 ========================== */

test("安全边界：拦截危险协议、超大响应体、HTTP 错误、超时与非法 JSON", async () => {
  assert.equal(sanitizeHttpUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeHttpUrl("file:///etc/passwd"), null);
  assert.equal(formatHotNumber(0, "zh-CN"), "");
  assert.equal(formatHotNumber(125_000_000, "zh-CN"), "1.3亿");
  assert.equal(formatHotNumber(125_000_000, "en-US"), "125.0M");

  assert.throws(
    () => parseHostHttpResponse({ statusCode: 200, body: "x".repeat(200) }, 100),
    (err) => err instanceof HotTrendsError && err.code === "INVALID_RESPONSE"
  );
  await assert.rejects(
    () => requestJson(async () => ({ statusCode: 503, body: "{}" }), "https://example.com"),
    (err) => err instanceof HotTrendsError && err.code === "HTTP_ERROR" && err.statusCode === 503
  );
  await assert.rejects(
    () =>
      requestJson(async () => {
        throw Object.assign(new Error("timeout"), { code: "REQUEST_TIMEOUT" });
      }, "https://example.com"),
    (err) => err instanceof HotTrendsError && err.code === "TIMEOUT"
  );
  await assert.rejects(
    () => requestJson(async () => ({ statusCode: 200, body: "<html>bad</html>" }), "https://example.com"),
    (err) => err instanceof HotTrendsError && err.code === "INVALID_RESPONSE"
  );
});

test("并发限流与容错：单平台失败保留旧缓存并标注 stale，且并发数不超过上限", async () => {
  let inflight = 0;
  let peakInflight = 0;
  const now = Date.now();
  const merged = await fetchPlatformsTrends(
    PLATFORM_ORDER,
    async (url, opts) => {
      inflight += 1;
      peakInflight = Math.max(peakInflight, inflight);
      await new Promise((r) => setTimeout(r, 5));
      inflight -= 1;
      if (url.includes("api.zhihu.com")) throw Object.assign(new Error("timeout"), { code: "REQUEST_TIMEOUT" });
      return createAllPlatformsIpcHandler()({ url, method: opts.method, body: opts.body });
    },
    {
      zhihu: {
        platform: "zhihu",
        fetchedAt: now - 60_000,
        items: [{ id: "z-old", platform: "zhihu", rank: 1, title: "旧知乎热榜", url: "https://www.zhihu.com/question/1" }]
      }
    },
    now
  );

  assert.ok(peakInflight <= 6, `峰值并发 ${peakInflight} 不应超过限流上限 6`);
  assert.equal(merged.kuaishou.items[0].title, "快手冰雪节直播盛况");
  assert.equal(merged.tieba.items[0].title, "贴吧热议社区新动态");
  assert.equal(merged.zhihu.stale, true);
  assert.equal(merged.zhihu.items[0].title, "旧知乎热榜");

  assert.deepEqual(parseStoredSettings({ refreshIntervalMs: 999999, selectedPlatform: "unknown" }), DEFAULT_SETTINGS);
  const parsedCache = parseCachedSnapshots(
    {
      weibo: {
        platform: "weibo",
        fetchedAt: now - 10_000,
        items: [
          { id: "w1", platform: "weibo", rank: 1, title: "有效词条", url: "https://s.weibo.com/weibo?q=ok" },
          { id: "w2", platform: "weibo", rank: 2, title: "恶意链接", url: "javascript:alert(1)" }
        ]
      }
    },
    now
  );
  assert.equal(parsedCache.weibo.items.length, 1);
  assert.equal(filterTrendItems(parseZhihuHotList(ZHIHU_SAMPLE), "开源 量化", "知乎热榜").length, 1);
});

/* ========================== 3. 声明式 UI 真实挂载与交互测试 ========================== */

test("UI 集成：加载全部 20 平台、切至快手/贴吧单榜、搜索、手动刷新与复制", async (t) => {
  const host = createHost();
  let fetchCount = 0;
  host.ipc.network_http_request = async (params) => {
    fetchCount += 1;
    return createAllPlatformsIpcHandler()(params);
  };

  const view = await mount(Command, host);
  t.after(() => view.unmount());
  await tick(25);

  assert.equal(fetchCount, PLATFORM_ORDER.length);
  // 全部热榜默认使用卡片视图（每卡默认展示前 10 条高度、可滚动看前 20 条）
  assert.equal(view.tree().props.sectionLayout, "cards");
  assert.equal(view.tree().props.sectionCardVisibleItems, 10);
  // 顶栏 2 个快捷按钮：手动刷新 + 显示平台
  const topActions = view.tree().props.filterBar.actions;
  assert.equal(topActions.length, 2);
  assert.equal(topActions[0].id, "manual-refresh");
  assert.equal(topActions[0].title, "手动刷新");
  assert.equal(topActions[1].id, "manage-platforms");
  assert.equal(topActions[1].title, "显示平台");

  const text = view.text();
  assert.ok(text.includes("国产大飞机新航线首飞"));
  assert.ok(text.includes("快手冰雪节直播盛况"));
  assert.ok(text.includes("贴吧热议社区新动态"));
  assert.ok(text.includes("自研物理引擎演示视频"));

  // 下拉切换至快手热榜：自动切回全宽列表查看完整榜
  await view.dropdown("kuaishou");
  assert.equal(view.tree().props.sectionLayout, "list");
  assert.equal(view.items().length, 2);
  assert.ok(view.items()[0].props.title.includes("快手冰雪节直播盛况"));

  // 触发手动刷新：只刷新当前快手单榜
  const beforeManual = fetchCount;
  const manualBtn = view.tree().props.filterBar.actions.find((a) => a.id === "manual-refresh");
  manualBtn.onAction();
  await tick(15);
  assert.equal(fetchCount, beforeManual + 1);
  assert.equal(host.lastToast().title, "热搜榜已更新");

  // 复制标题与链接
  await view.run(view.items()[0], "复制标题与链接");
  assert.ok(host.clipboard.text.includes("https://www.kuaishou.com/short-video/3xbifjf7j2a83ic"));

  // 搜索空结果展示 EmptyView
  await view.search("绝对搜不到的关键字XYZ");
  assert.equal(view.items().length, 0);
  assert.ok(view.emptyView());
});

test("UI 集成：卡片前 20 条截断、卡片/列表视图切换与定时刷新启停持久化", async (t) => {
  const host = createHost();
  const largeWeiboSample = {
    ok: 1,
    data: {
      realtime: Array.from({ length: 25 }, (_, i) => ({
        word: `微博热点词条${i + 1}`,
        note: `微博热点词条${i + 1}`,
        num: 1_000_000 - i * 10_000
      }))
    }
  };
  host.storage.set(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({
      refreshIntervalMs: 300_000,
      autoRefreshEnabled: true,
      selectedPlatform: "all",
      enabledPlatforms: ["weibo"]
    })
  );
  host.ipc.network_http_request = createAllPlatformsIpcHandler({
    "weibo.com": () => okResponse(largeWeiboSample)
  });

  const view = await mount(Command, host);
  t.after(() => view.unmount());
  await tick(25);

  // 卡片模式下单平台最多渲染前 20 条供卡片内滚动查看（卡片视口默认展示前 10 条）
  assert.equal(view.tree().props.sectionLayout, "cards");
  assert.equal(view.tree().props.sectionCardVisibleItems, 10);
  assert.equal(view.items().length, 20);

  // 通过动作面板切换为列表视图：保留 10 条预览并持久化
  await view.run(view.items()[0], "切换为列表视图");
  assert.equal(view.tree().props.sectionLayout, "list");
  assert.equal(view.items().length, 10);
  assert.equal(JSON.parse(host.storage.get(SETTINGS_STORAGE_KEY)).viewMode, "list");

  // 切换回卡片视图
  await view.run(view.items()[0], "切换为卡片视图");
  assert.equal(view.tree().props.sectionLayout, "cards");
  assert.equal(view.items().length, 20);

  // 通过动作面板启停定时刷新与修改刷新间隔
  await view.run(view.items()[0], "暂停定时");
  assert.equal(JSON.parse(host.storage.get(SETTINGS_STORAGE_KEY)).autoRefreshEnabled, false);

  await view.run(view.items()[0], "每 1 分钟");
  const saved = JSON.parse(host.storage.get(SETTINGS_STORAGE_KEY));
  assert.equal(saved.refreshIntervalMs, 60_000);
  assert.equal(saved.autoRefreshEnabled, true);
  assert.ok(view.tree().props.filterBar.summaryText.includes("每 1 分钟自动刷新"));
});

test("UI 集成：宿主不支持网络通道、存储写入失败与英文语言热切换", async (t) => {
  const hostNoNet = createHost();
  globalThis.__ztoolsElectron = {};
  const viewErr = await mount(Command, hostNoNet);
  try {
    await tick(10);
    assert.equal(viewErr.items().length, 0);
    assert.ok(viewErr.emptyView().props.description.includes("升级 ZTools"));
  } finally {
    viewErr.unmount();
  }

  const hostEn = createHost({ locale: "en-US" });
  hostEn.ipc.network_http_request = createAllPlatformsIpcHandler();
  hostEn.faults.storageWrite = new Error("disk full");
  const viewEn = await mount(Command, hostEn);
  t.after(() => viewEn.unmount());
  await tick(25);
  assert.equal(viewEn.tree().props.navigationTitle, "Hot Trends");
  assert.equal(viewEn.tree().props.filterBar.actions[0].title, "Refresh");
  assert.equal(viewEn.tree().props.filterBar.actions[1].title, "Platforms");
  assert.ok(viewEn.tree().props.filterBar.summaryText.includes("Loaded 20/20 sources"));
  assert.equal(hostEn.storage.get(CACHE_STORAGE_KEY), undefined);
});

test("平台自定义配置：仅请求已启用平台、防呆至少保留 1 个、二级配置页交互与按需补拉", async (t) => {
  // 1. 纯函数防御：非法值过滤、空数组回退全部、隐藏当前单平台时自动切回 all
  assert.deepEqual(normalizeEnabledPlatforms(["tieba", "weibo", "invalid", "weibo"]), ["weibo", "tieba"]);
  assert.deepEqual(normalizeEnabledPlatforms([]), PLATFORM_ORDER);
  const parsed = parseStoredSettings({
    refreshIntervalMs: 300_000,
    autoRefreshEnabled: true,
    enabledPlatforms: ["weibo", "kuaishou"],
    selectedPlatform: "zhihu"
  });
  assert.deepEqual(parsed.enabledPlatforms, ["weibo", "kuaishou"]);
  assert.equal(parsed.selectedPlatform, "all");

  // 2. 预设仅启用 3 个平台：挂载时只请求这 3 个平台，绝不请求其余 17 个
  const host = createHost();
  host.storage.set(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({
      refreshIntervalMs: 300_000,
      autoRefreshEnabled: true,
      selectedPlatform: "all",
      enabledPlatforms: ["weibo", "kuaishou", "tieba"]
    })
  );
  const requestedUrls = [];
  host.ipc.network_http_request = async (params) => {
    requestedUrls.push(String(params.url));
    return createAllPlatformsIpcHandler()(params);
  };

  const view = await mount(Command, host);
  t.after(() => view.unmount());
  await tick(15);
  assert.equal(requestedUrls.length, 3);
  assert.ok(view.tree().props.filterBar.summaryText.includes("已加载 3/3 个平台"));
  assert.ok(view.text().includes("快手冰雪节直播盛况"));
  assert.ok(view.text().includes("贴吧热议社区新动态"));
  assert.ok(!view.text().includes("自研物理引擎演示视频"));

  // 3. 通过顶栏「显示平台」按钮直接推入二级配置页并挂载
  const manageBtn = view.tree().props.filterBar.actions.find((a) => a.id === "manage-platforms");
  assert.ok(manageBtn, "顶栏应直接露出显示平台快捷按钮");
  manageBtn.onAction();
  await tick(5);
  assert.equal(host.pushed.length, 1, "应向导航栈推入二级配置页工厂函数");
  const configView = await mount(host.pushed[0], host);
  t.after(() => configView.unmount());
  await tick(5);

  // 搜索平台名称
  await configView.search("快手");
  assert.equal(configView.items().length, 1);
  assert.equal(configView.items()[0].props.id, "cfg-kuaishou");
  await configView.search("");

  // 依次取消勾选快手与贴吧（剩余微博 1 个），再尝试取消微博应被拦截
  configView.item("cfg-kuaishou").props.onCheckChange(false);
  await tick(5);
  configView.item("cfg-tieba").props.onCheckChange(false);
  await tick(5);
  assert.deepEqual(JSON.parse(host.storage.get(SETTINGS_STORAGE_KEY)).enabledPlatforms, ["weibo"]);

  configView.item("cfg-weibo").props.onCheckChange(false);
  await tick(5);
  assert.equal(host.lastToast().title, "至少保留 1 个平台");
  assert.deepEqual(JSON.parse(host.storage.get(SETTINGS_STORAGE_KEY)).enabledPlatforms, ["weibo"]);

  // 点击顶部「常用精选」按钮：切至 8 个常用平台并触发主控制器按需补拉缺失平台
  const popularBtn = configView.tree().props.filterBar.actions.find((a) => a.id === "config-select-popular");
  assert.ok(popularBtn);
  const beforePreset = requestedUrls.length;
  popularBtn.onAction();
  await tick(20);
  assert.deepEqual(JSON.parse(host.storage.get(SETTINGS_STORAGE_KEY)).enabledPlatforms, POPULAR_PLATFORMS);
  assert.ok(requestedUrls.length > beforePreset, "新启用未缓存平台应按需补拉数据");
});
