/*
 * HLTV-AdBlocker · 中文化辅助（优化版 v1.2.0）
 *
 * 只做三件事：
 *   1. 给 HLTV 新闻标题加一条灰色小字参考翻译
 *   2. 给新闻/比赛评论加一条灰色小字参考翻译
 *   3. 给常见战队、选手补灰色中文别称
 *
 * 在线翻译默认关闭：只有用户在页面上的“允许在线翻译”开关里明确开启后，
 * 未命中本地词表的标题/评论文字才会发送给第三方 MyMemory。
 * 开关状态与清缓存通过 chrome.storage.onChanged 在多个标签页之间同步。
 *
 * 与原版相比只改了实现：
 *   - 38 个名字的正则只编译一次（原版每个文本节点都要重编译一遍 + 排序两次）；
 *   - 同一个文本的并发翻译请求合并成一次；
 *   - MyMemory 日额度用完后自动停手，不再反复请求；
 *   - 自己插入节点时先断开/跳过观察器，避免自己触发自己再扫一遍。
 */
(function () {
    "use strict";

    if (window.__hltvZhLoaded) {
        return;
    }
    window.__hltvZhLoaded = true;

    var core = window.HLTVZhCore;
    if (!core) {
        return;
    }

    var DEBUG = false;
    function log() {
        if (!DEBUG) {
            return;
        }
        try {
            console.debug.apply(console, ["[hltv-zh]"].concat(Array.prototype.slice.call(arguments)));
        } catch (e) {
            // ignore
        }
    }

    var TEAM_NICKS = {
        "Vitality": "小蜜蜂",
        "Spirit": "绿龙",
        "Falcons": "猎鹰",
        "FaZe": "银河战舰",
        "Lynn Vision": "LVG",
        "BETBOOM": "BB",
        "BetBoom": "BB",
        "BetBoom Team": "BB",
        "Astralis": "A队",
        "FURIA": "黑豹",
        "MOUZ": "老鼠",
        "TYLOO": "天禄",
        "Liquid": "液体"
    };

    var PLAYER_NICKS = {
        "teses": "龙哥",
        "karrigan": "大表哥",
        "magixx": "马西西",
        "zont1x": "宗主",
        "z4kr": "三叶",
        "c4llm3su3": "三叶",
        "kyousuke": "京介",
        "sunpayus": "太阳神",
        "chopper": "大超",
        "s1mple": "森破",
        "m0nesy": "小孩",
        "niko": "尼公子",
        "twistzz": "总监",
        "yekindar": "狂哥",
        "cadian": "点子哥",
        "dev1ce": "阿汤哥",
        "dupreeh": "阿杜",
        "magisk": "魔男",
        "xyp9x": "九爷",
        "apex": "豆豆",
        "zywoo": "载物",
        "rain": "雨神",
        "elige": "鸡哥",
        "coldzera": "冷神",
        "fallen": "教父",
        "hunter-": "表哥",
        "olofmeister": "奥拉夫"
    };

    // 这些词是 CS 圈术语、赛事名或无需翻译的队名，机翻前先换成占位符，翻完再还原。
    var KEEP_TERMS = [
        ["Lynn Vision", "LVG"],
        ["BetBoom Team", "BB"],
        ["BETBOOM", "BB"],
        ["BetBoom", "BB"],
        ["Wildcard", "Wildcard"],
        ["Major", "Major"],
        ["device", "device"],
        ["FUT", "FUT"],
        ["MIBR", "MIBR"],
        ["IEM", "IEM"],
        ["ESL", "ESL"],
        ["BLAST", "BLAST"],
        ["PGL", "PGL"],
        ["HLTV", "HLTV"],
        ["CS2", "CS2"],
        ["CS:GO", "CS:GO"],
        ["MVP", "MVP"],
        ["EVP", "EVP"],
        ["Top 20", "Top 20"],
        ["VRS", "VRS"],
        ["LAN", "LAN"],
        ["Rating", "Rating"],
        ["KAST", "KAST"],
        ["ADR", "ADR"],
        ["Bo3", "Bo3"],
        ["Stage 1", "Stage 1"],
        ["Stage 2", "Stage 2"],
        ["Stage 3", "Stage 3"],
        ["Stage 4", "Stage 4"]
    ];

    var STYLE_CLASS = "hltv-zh-translation";
    var NICK_CLASS = "hltv-zh-nick";
    var CACHE_KEY = "hltv_zh_cache_v3";
    var LEGACY_CACHE_KEY = "hltv_zh_cache_v2";
    var SETTINGS_KEY = "hltv_zh_settings_v1";
    var CACHE_TOKEN_FIELD = "__hltv_zh_clear_v1";
    var UI_ID = "hltv-zh-settings";
    var API = "https://api.mymemory.translated.net/get";
    // 选填：填上自己的邮箱，MyMemory 的匿名额度会从 5000 字符/天 提到 50000 字符/天
    var API_EMAIL = "";

    // 这些区域不加别称/翻译（新闻链接、评论区自己会走翻译流程）
    var TEXT_SKIP = [
        ".hltv-zh-translation",
        ".forum-middle",
        ".thread-message-text",
        ".comment-body",
        ".comment-content",
        ".comment-text",
        ".comment-message",
        "script",
        "style",
        "textarea",
        "input",
        "option",
        "select",
        "button",
        'a[href*="/news/"]',
        ".newstext"
    ].join(",");

    var queue = [];
    var running = 0;
    var scanTimer = 0;
    var inflight = Object.create(null);
    var generation = 0;
    var writing = false;
    // 存储里的开关/缓存读完之前不要扫描或写缓存：否则首轮本地词表会把还没 hydrate 的旧缓存覆盖掉。
    var storedStateLoaded = false;

    // 扩展隔离存储。chrome.storage.local 只有扩展上下文能读写；
    // 没有该 API 时（例如被单独加载）设置与缓存仅保存在内存，不下沉到宿主页 localStorage。
    var storageArea = null;
    try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
            storageArea = chrome.storage.local;
        }
    } catch (e) {
        storageArea = null;
    }

    function escapeRegExp(text) {
        return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    // 把一张“名字 -> 别称”表编译成一条正则，只做一次；替代原版每个节点重编译 38 条正则
    function buildNameMatcher(table, caseInsensitive) {
        var keys = Object.keys(table).sort(function (a, b) {
            return b.length - a.length;
        });
        var map = Object.create(null);
        keys.forEach(function (key) {
            map[caseInsensitive ? key.toLowerCase() : key] = table[key];
        });
        var body = "(^|[^A-Za-z0-9_])(?:" + keys.map(escapeRegExp).join("|") + ")(?=[^A-Za-z0-9_]|$)";
        return {
            re: new RegExp(body, caseInsensitive ? "gi" : "g"),
            findRe: new RegExp(body, caseInsensitive ? "i" : ""),
            map: map,
            ci: !!caseInsensitive
        };
    }

    var TEAM_MATCHER = buildNameMatcher(TEAM_NICKS, false);
    var PLAYER_MATCHER = buildNameMatcher(PLAYER_NICKS, true);

    function matcherNickname(text, matcher) {
        var match = matcher.findRe.exec(text);
        if (!match) {
            return "";
        }
        var name = match[0].slice(match[1].length);
        return matcher.map[matcher.ci ? name.toLowerCase() : name] || "";
    }

    function applyNameMatcher(text, matcher) {
        return text.replace(matcher.re, function (match, prefix) {
            var name = match.slice(prefix.length);
            var nick = matcher.map[matcher.ci ? name.toLowerCase() : name];
            return nick ? prefix + nick : match;
        });
    }

    function isChinese(text) {
        var han = (text.match(/[\u4e00-\u9fff]/g) || []).length;
        return han > Math.max(2, text.length * 0.12);
    }

    function localizeNames(text) {
        return applyNameMatcher(applyNameMatcher(text, TEAM_MATCHER), PLAYER_MATCHER);
    }

    function cleanTranslatedText(text) {
        text = localizeNames(text);
        // 占位符没被 API 保留时的兜底；必须先处理“外卡...”再统一“战队”
        text = text.replace(/外卡战队|外卡球队|外卡队|外卡/g, "Wildcard");
        text = text.replace(/少校|特锦赛/g, "Major");
        text = text.replace(/林恩视觉|林恩视野/g, "LVG");
        text = text.replace(/贝特布姆/gi, "BB");
        // 阶段名统一下来，避免“第一阶段”和“第2阶段”混用
        text = text.replace(/第\s*1\s*阶段|第一阶段/g, "Stage 1");
        text = text.replace(/第\s*2\s*阶段|第二阶段/g, "Stage 2");
        text = text.replace(/第\s*3\s*阶段|第三阶段/g, "Stage 3");
        text = text.replace(/第\s*4\s*阶段|第四阶段/g, "Stage 4");
        // 机翻偶尔会用错战队称呼；CS 圈统一叫战队
        text = text.replace(/球队/g, "战队");
        return text;
    }

    // 常见的 CS 固定句式和术语，机翻很容易把 plant 译成“工厂”、shot 译成“镜头”。
    function translateKnownPhrase(text) {
        if (/^\s*(nice try|nt)[.!]*\s*$/i.test(text)) {
            return "尽力了";
        }
        var match = text.match(/^(.+?)\s+denies the plant with a crucial shot\.?$/i);
        if (match) {
            return match[1].trim() + "用关键一枪阻止了下包";
        }
        match = text.match(/^(.+?)\s+denies the plant\.?$/i);
        if (match) {
            return match[1].trim() + "阻止了下包";
        }
        match = text.match(/^(.+?)\s+defuses the bomb\.?$/i);
        if (match) {
            return match[1].trim() + "拆除了炸弹";
        }
        match = text.match(/^Frustration for (.+?) after (\d+-\d+) exit\.?$/i);
        if (match) {
            return "以" + match[2] + "出局后，" + match[1].trim() + "感到沮丧";
        }
        match = text.match(/^(.+?)\s+qualif(?:y|ies) for (Stage \d+) over (.+?)\.?$/i);
        if (match) {
            return match[1].trim() + "战胜" + match[3].trim() + "，晋级" + match[2];
        }
        match = text.match(/^(.+?)\s+qualif(?:y|ies) for (Stage \d+)\.?$/i);
        if (match) {
            return match[1].trim() + "晋级" + match[2];
        }
        match = text.match(/^(.+?)\s+advance(?:s)? to (Stage \d+)\.?$/i);
        if (match) {
            return match[1].trim() + "晋级" + match[2];
        }
        match = text.match(/^(.+?)\s+eliminate (.+?) from (.+?)\.?$/i);
        if (match) {
            return match[1].trim() + "将" + match[2].trim() + "淘汰出" + match[3].trim();
        }
        match = text.match(/^(.+?)\s+bench(?:es)? (.+?)\.?$/i);
        if (match) {
            return match[1].trim() + "将" + match[2].trim() + "放上替补席";
        }
        match = text.match(/^(.+?)\s+dispatch(?:es)? (.+?) to make (Stage \d+)\.?$/i);
        if (match) {
            return match[1].trim() + "战胜" + match[2].trim() + "，晋级" + match[3];
        }
        match = text.match(/^(.+?)\s+outlast(?:s)? (.+?) to progress to (Stage \d+)\.?$/i);
        if (match) {
            return match[1].trim() + "战胜" + match[2].trim() + "，晋级" + match[3];
        }
        return "";
    }

    function decodeEntities(text) {
        var area = document.createElement("textarea");
        area.innerHTML = text;
        return area.value;
    }

    // ---------------------------------------------------------------- 在线翻译、隔离存储与设置面板

    var translator = core.createTranslationService({
        api: API,
        apiEmail: API_EMAIL,
        keepTerms: KEEP_TERMS,
        decodeEntities: decodeEntities,
        cleanResult: cleanTranslatedText,
        localTranslate: translateKnownPhrase,
        shouldSkip: isChinese,
        onCacheChange: function (nextCache) {
            persistCache(nextCache);
        },
        onStateChange: function () {
            syncUiState();
        }
    });

    function getStorageOnChanged() {
        try {
            if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged &&
                typeof chrome.storage.onChanged.addListener === "function") {
                return chrome.storage.onChanged;
            }
        } catch (e) {
            // chrome.storage 不可用时退回内存状态
        }
        return null;
    }

    // 跨标签页同步：另一个标签页停用在线翻译/清缓存时，本页也停用/清空并重建翻译。
    var storageSync = core.createStorageSyncBridge({
        translator: translator,
        settingsKey: SETTINGS_KEY,
        cacheKey: CACHE_KEY,
        tokenField: CACHE_TOKEN_FIELD,
        onChanged: getStorageOnChanged(),
        onSettingsApplied: function () {
            syncUiState();
            resetTranslations();
        },
        onCacheApplied: function () {
            clearLegacyLocalCache();
            syncUiState();
            resetTranslations();
        }
    });

    function storageRequest(method, argument) {
        return new Promise(function (resolve) {
            if (!storageArea || typeof storageArea[method] !== "function") {
                resolve(undefined);
                return;
            }
            var settled = false;
            function finish(value) {
                if (!settled) {
                    settled = true;
                    resolve(value);
                }
            }
            try {
                var maybe = storageArea[method](argument, function (value) {
                    finish(value);
                });
                if (maybe && typeof maybe.then === "function") {
                    maybe.then(finish, function () {
                        finish(undefined);
                    });
                }
            } catch (e) {
                finish(undefined);
            }
        });
    }

    function storageSet(key, value) {
        if (!storageArea) {
            return;
        }
        var data = {};
        data[key] = value;
        storageRequest("set", data);
    }

    function persistCache(nextCache) {
        // 远程清空触发的 clearCache 不应把自己清空后的 {} 再写回存储（否则会形成事件回声）。
        if (!storageArea || storageSync.isApplyingRemote()) {
            return;
        }
        var snapshot = {};
        Object.keys(nextCache || {}).forEach(function (key) {
            snapshot[key] = nextCache[key];
        });
        // 清缓存令牌随快照写入，其它标签页据此区分“新的清空”和自己的回声。
        storageSync.stampCache(snapshot);
        storageSet(CACHE_KEY, snapshot);
    }

    function saveSettings() {
        storageSet(SETTINGS_KEY, {
            onlineTranslation: translator.getState().onlineEnabled === true
        });
    }

    function clearLegacyLocalCache() {
        try {
            // 旧版把译文缓存在宿主页 localStorage 里，页面脚本可读写；不再读取，直接清理。
            window.localStorage.removeItem(LEGACY_CACHE_KEY);
        } catch (e) {
            // 宿主页禁用 localStorage 时忽略
        }
    }

    function defaultStatusText(state) {
        return state.onlineEnabled
            ? "在线翻译已开启。"
            : "在线翻译已关闭，仅使用本地词表和本地缓存。";
    }

    function uiHost() {
        return document.getElementById(UI_ID);
    }

    function setUiStatus(text) {
        var host = uiHost();
        var status = host && host.querySelector("#hltv-zh-settings-status");
        if (status) {
            status.textContent = text || "";
        }
    }

    function syncUiState() {
        var host = uiHost();
        if (!host) {
            return;
        }
        var state = translator.getState();
        var toggle = host.querySelector("#hltv-zh-online-toggle");
        if (toggle) {
            toggle.checked = state.onlineEnabled === true;
        }
        var status = host.querySelector("#hltv-zh-settings-status");
        if (status && (!status.textContent || /^(在线翻译已开启|在线翻译已关闭|已开启在线翻译|已关闭在线翻译)/.test(status.textContent))) {
            status.textContent = defaultStatusText(state);
        }
    }

    function makeElement(tag, className, text) {
        var el = document.createElement(tag);
        if (className) {
            el.className = className;
        }
        if (text !== undefined) {
            el.textContent = text;
        }
        return el;
    }

    function ensureUi() {
        if (!document.body || uiHost()) {
            return;
        }
        var host = document.createElement("div");
        host.id = UI_ID;
        host.setAttribute("data-hltv-zh-ui", "1");
        host.setAttribute("role", "region");
        host.setAttribute("aria-label", "HLTV 中文辅助设置");

        host.appendChild(makeElement("div", "hltv-zh-settings-title", "HLTV 中文辅助"));

        var label = makeElement("label", "hltv-zh-settings-toggle");
        var toggle = document.createElement("input");
        toggle.type = "checkbox";
        toggle.id = "hltv-zh-online-toggle";
        label.appendChild(toggle);
        label.appendChild(makeElement("span", "", "允许在线翻译（默认关闭）"));
        host.appendChild(label);

        host.appendChild(makeElement("p", "hltv-zh-settings-note",
            "开启后，未命中本地词表的新闻标题和评论文字会发送给第三方 MyMemory（api.mymemory.translated.net）进行机器翻译。" +
            "关闭时不发起翻译请求，仅使用本地词表和本地缓存。"));

        var actions = makeElement("div", "hltv-zh-settings-actions");
        var clear = document.createElement("button");
        clear.type = "button";
        clear.id = "hltv-zh-clear-cache";
        clear.textContent = "清除翻译缓存";
        actions.appendChild(clear);
        var status = makeElement("span", "", "");
        status.id = "hltv-zh-settings-status";
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        actions.appendChild(status);
        host.appendChild(actions);
        document.body.appendChild(host);

        toggle.addEventListener("change", function () {
            translator.setOnlineEnabled(toggle.checked);
            saveSettings();
            setUiStatus(toggle.checked
                ? "已开启在线翻译：未命中本地词表时将请求 MyMemory。"
                : "已关闭在线翻译：仅使用本地词表和本地缓存。");
            resetTranslations();
        });
        clear.addEventListener("click", function () {
            // 先换一次清缓存令牌，随后的 persistCache 会把它写入快照，供其它标签页识别。
            storageSync.beginLocalClear();
            var removed = translator.clearCache();
            clearLegacyLocalCache();
            setUiStatus(removed > 0 ? "已清除 " + removed + " 条翻译缓存。" : "本地没有翻译缓存。");
            resetTranslations();
        });
        syncUiState();
    }

    function reportTranslationError(error) {
        var kind = error && error.kind;
        if (kind === "cancelled") {
            // 停用/清缓存/其它标签页同步导致的失效不是故障，不改状态栏。
            return;
        }
        if (kind === "quota" || kind === "rate_limited") {
            setUiStatus("MyMemory 额度或频率受限，已暂停在线翻译；继续使用本地词表。");
        } else if (kind === "offline") {
            setUiStatus("在线翻译暂时不可用，已降级为本地词表。");
        } else if (kind === "http" || kind === "invalid") {
            setUiStatus("在线翻译失败，已降级为本地词表。");
        }
    }

    function resetTranslations() {
        generation += 1;
        queue.length = 0;
        inflight = Object.create(null);
        try {
            document.querySelectorAll('[data-hltv-zh-line="1"]').forEach(function (line) {
                line.remove();
            });
            document.querySelectorAll("[data-hltv-zh-news], [data-hltv-zh-comment], [data-hltv-zh]").forEach(function (el) {
                el.removeAttribute("data-hltv-zh-news");
                el.removeAttribute("data-hltv-zh-comment");
                el.removeAttribute("data-hltv-zh");
            });
        } catch (e) {
            log("resetTranslations", e);
        }
        scan();
    }

    function loadStoredState() {
        clearLegacyLocalCache();
        if (!storageArea) {
            storedStateLoaded = true;
            resetTranslations();
            syncUiState();
            storageSync.start();
            return;
        }
        storageRequest("get", [CACHE_KEY, SETTINGS_KEY]).then(function (stored) {
            if (stored && typeof stored === "object") {
                storageSync.noteStoredCache(stored[CACHE_KEY]);
                translator.hydrateCache(stored[CACHE_KEY]);
                var settings = stored[SETTINGS_KEY];
                if (settings && settings.onlineTranslation === true) {
                    translator.setOnlineEnabled(true);
                }
            }
            storedStateLoaded = true;
            resetTranslations();
            syncUiState();
            // 初始状态就绪后开始监听其它标签页的设置/清缓存变化。
            storageSync.start();
        });
    }

    async function translateText(text) {
        return translator.translate(text);
    }

    function settle(key, value) {
        var waiters = inflight[key] || [];
        delete inflight[key];
        for (var i = 0; i < waiters.length; i++) {
            try {
                waiters[i](value);
            } catch (e) {
                log("translation callback", e);
            }
        }
    }

    function pump() {
        while (running < 2 && queue.length) {
            var job = queue.shift();
            running += 1;
            translateText(job.text).then(function (value) {
                settle(job.key, value || "");
            }).catch(function (error) {
                log("translate failed", error);
                reportTranslationError(error);
                settle(job.key, "");
            }).finally(function () {
                running -= 1;
                pump();
            });
        }
    }

    function enqueue(text, done) {
        var source = String(text == null ? "" : text).trim();
        var cached = translator.peek(source);
        if (cached !== undefined) {
            done(cached);
            return;
        }
        // 同一代扫描里，同一段英文同时出现在多处时只发一次请求
        var key = generation + "|t:" + source;
        if (inflight[key]) {
            inflight[key].push(done);
            return;
        }
        inflight[key] = [done];
        queue.push({ key: key, text: source });
        pump();
    }

    function addTranslationAfter(element, text, prefix) {
        if (!element || !text || element.getAttribute("data-hltv-zh") === "1") {
            return;
        }
        element.setAttribute("data-hltv-zh", "1");
        var line = document.createElement("div");
        line.className = STYLE_CLASS;
        line.setAttribute("data-hltv-zh-line", "1");
        line.textContent = prefix ? "参考翻译：翻译中…" : "翻译中…";
        element.insertAdjacentElement("afterend", line);
        enqueue(text, function (value) {
            if (!value) {
                line.remove();
                return;
            }
            line.textContent = (prefix ? "参考翻译：" : "") + value;
        });
    }

    function scanNews() {
        document.querySelectorAll('a[href*="/news/"]').forEach(function (anchor) {
            if (anchor.getAttribute("data-hltv-zh-news") === "1") {
                return;
            }
            if (anchor.closest("nav, header, footer, .footer")) {
                return;
            }
            var title = anchor.matches(".newstext") ? anchor :
                anchor.querySelector(".newstext, h2, h3, .news-header, .news-title");
            if (!title) {
                return;
            }
            var text = (title.textContent || "").replace(/\s+/g, " ").trim();
            if (text.length < 8 || isChinese(text)) {
                return;
            }
            anchor.setAttribute("data-hltv-zh-news", "1");
            addTranslationAfter(anchor, text, false);
        });
    }

    function scanComments() {
        var selectors = [
            ".forum-middle",
            ".thread-message-text",
            ".comment-body",
            ".comment-content",
            ".comment-text",
            ".comment-message"
        ];
        var seen = new Set();
        selectors.forEach(function (selector) {
            document.querySelectorAll(selector).forEach(function (element) {
                if (seen.has(element) || element.getAttribute("data-hltv-zh-comment") === "1") {
                    return;
                }
                if (element.closest("." + STYLE_CLASS) || element.querySelector(".thread-message-text")) {
                    return;
                }
                var text = (element.textContent || "").trim();
                if (text.length < 8 || isChinese(text)) {
                    return;
                }
                // 登录提示不是评论，不要给它加参考翻译
                if (/Login or register|登录或注册|add your comment to the discussion/i.test(text)) {
                    return;
                }
                seen.add(element);
                element.setAttribute("data-hltv-zh-comment", "1");
                addTranslationAfter(element, text, true);
            });
        });
    }

    function addNick(element, nickname) {
        if (!element || !nickname || element.querySelector("." + NICK_CLASS) ||
            element.closest("." + STYLE_CLASS) || element.closest(".forum-middle") ||
            element.getAttribute("data-hltv-zh-nick") === "1") {
            return;
        }
        element.setAttribute("data-hltv-zh-nick", "1");
        var span = document.createElement("span");
        span.className = NICK_CLASS;
        span.textContent = "（" + nickname + "）";
        element.appendChild(span);
    }

    function decorateNameText() {
        try {
            if (!document.body) {
                return;
            }
            var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
            var node = walker.nextNode();
            while (node) {
                var text = node.nodeValue ? node.nodeValue.trim() : "";
                if (text && text.length <= 80) {
                    var parent = node.parentElement;
                    if (parent && !parent.closest(TEXT_SKIP)) {
                        var nickname = matcherNickname(text, PLAYER_MATCHER) ||
                            matcherNickname(text, TEAM_MATCHER);
                        if (nickname) {
                            addNick(parent, nickname);
                        }
                    }
                }
                node = walker.nextNode();
            }
        } catch (e) {
            log("decorateNameText", e);
        }
    }

    function decorateNames() {
        var players = new Set();
        document.querySelectorAll('.playerNickname, a[href*="/player/"]').forEach(function (el) {
            players.add(el);
        });
        players.forEach(function (el) {
            if (el.querySelector(".playerNickname") && !el.matches(".playerNickname")) {
                return;
            }
            var text = (el.textContent || "").trim();
            if (!text) {
                return;
            }
            addNick(el, matcherNickname(text, PLAYER_MATCHER));
        });

        var teams = new Set();
        document.querySelectorAll('.teamName, .team-name, a[href*="/team/"]').forEach(function (el) {
            teams.add(el);
        });
        teams.forEach(function (el) {
            if ((el.querySelector(".teamName, .team-name")) &&
                !el.matches(".teamName, .team-name")) {
                return;
            }
            var text = (el.textContent || "").trim();
            if (!text) {
                return;
            }
            addNick(el, matcherNickname(text, TEAM_MATCHER));
        });
    }

    function scanInner() {
        decorateNames();
        decorateNameText();
        scanNews();
        scanComments();
    }

    function scan() {
        if (!storedStateLoaded) {
            return;
        }
        // 扫描期间自己插入的节点不要反过来触发新一轮扫描
        writing = true;
        try {
            scanInner();
        } finally {
            window.setTimeout(function () {
                writing = false;
            }, 0);
        }
    }

    function scheduleScan() {
        if (scanTimer) {
            return;
        }
        scanTimer = window.setTimeout(function () {
            scanTimer = 0;
            scan();
        }, 500);
    }

    var observer = null;
    function onMutations() {
        if (writing) {
            return;
        }
        scheduleScan();
    }

    function onReady() {
        ensureUi();
        scan();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", onReady, { once: true });
    } else {
        onReady();
    }

    try {
        observer = new MutationObserver(onMutations);
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true
        });
    } catch (e) {
        log("observer", e);
    }
    window.addEventListener("load", scheduleScan, { once: true });

    // 评论/新闻是异步加载的，前 30 秒再兜底扫几次
    var ticks = 0;
    var timer = window.setInterval(function () {
        scan();
        ticks += 1;
        if (ticks >= 15) {
            window.clearInterval(timer);
        }
    }, 2000);

    // 先清理宿主页 localStorage 里的旧缓存，再读取扩展隔离存储中的新缓存和开关。
    loadStoredState();
})();
