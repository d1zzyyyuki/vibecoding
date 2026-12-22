/*
 * HLTV-AdBlocker · 中文辅助核心（可在扩展内容脚本与 Node 测试中共用）
 *
 * 这里只放不依赖页面 DOM 的逻辑：
 *   - MyMemory 的 q 参数按 UTF-8 字节预算分段（服务端上限 500 字节，这里默认 450）；
 *   - 分段前先把 CS 术语换成 ZXQTERM<n>QXZ 占位符，并且不切断占位符、代理对和字素簇；
 *   - 在线翻译的缓存、本地词表命中、429/离线重试与降级；
 *   - 失败结果不写入缓存，缓存读写由调用方通过回调接到隔离存储。
 */
(function (root, factory) {
    "use strict";
    var api = factory();
    if (typeof module === "object" && module && module.exports) {
        module.exports = api;
    } else {
        root.HLTVZhCore = api;
    }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    "use strict";

    // MyMemory 的 q 最大 500 个 UTF-8 字节；留出余量给编码和占位符。
    var MAX_QUERY_BYTES = 450;
    var HARD_QUERY_BYTE_LIMIT = 500;
    var TOKEN_SOURCE = "ZXQTERM\\d+QXZ";
    var TOKEN_RE = new RegExp(TOKEN_SOURCE, "g");
    var STORAGE_CLEAR_TOKEN_FIELD = "__hltv_zh_clear_v1";

    var graphemeSegmenter = null;
    try {
        if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
            graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        }
    } catch (e) {
        graphemeSegmenter = null;
    }

    function utf8ByteLength(text) {
        var value = String(text == null ? "" : text);
        var bytes = 0;
        for (var i = 0; i < value.length; i += 1) {
            var code = value.charCodeAt(i);
            if (code < 0x80) {
                bytes += 1;
            } else if (code < 0x800) {
                bytes += 2;
            } else if (code >= 0xD800 && code <= 0xDBFF) {
                var next = value.charCodeAt(i + 1);
                if (next >= 0xDC00 && next <= 0xDFFF) {
                    bytes += 4;
                    i += 1;
                } else {
                    bytes += 3;
                }
            } else {
                bytes += 3;
            }
        }
        return bytes;
    }

    function toWellFormed(text) {
        var value = String(text == null ? "" : text);
        if (typeof value.toWellFormed === "function") {
            return value.toWellFormed();
        }
        var out = "";
        for (var i = 0; i < value.length; i += 1) {
            var code = value.charCodeAt(i);
            if (code >= 0xD800 && code <= 0xDBFF) {
                var next = value.charCodeAt(i + 1);
                if (next >= 0xDC00 && next <= 0xDFFF) {
                    out += value.charAt(i) + value.charAt(i + 1);
                    i += 1;
                } else {
                    out += "\uFFFD";
                }
            } else if (code >= 0xDC00 && code <= 0xDFFF) {
                out += "\uFFFD";
            } else {
                out += value.charAt(i);
            }
        }
        return out;
    }

    function escapeRegExp(text) {
        return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function createTermProtector(keepTerms) {
        var terms = Array.isArray(keepTerms) ? keepTerms : [];
        var keys = terms.map(function (entry) {
            return entry[0];
        }).sort(function (a, b) {
            return b.length - a.length;
        });
        var map = Object.create(null);
        terms.forEach(function (entry) {
            map[entry[0]] = entry[1];
        });
        if (!keys.length) {
            return {
                protect: function (text) {
                    return { text: String(text == null ? "" : text), values: [] };
                },
                restore: function (text) {
                    return String(text == null ? "" : text);
                },
                pattern: ""
            };
        }
        var re = new RegExp(
            "(^|[^A-Za-z0-9_])(?:" + keys.map(escapeRegExp).join("|") + ")(?=[^A-Za-z0-9_]|$)",
            "g"
        );

        function protect(text) {
            var values = [];
            var out = String(text == null ? "" : text).replace(re, function (match, prefix) {
                var term = match.slice(prefix.length);
                var token = "ZXQTERM" + values.length + "QXZ";
                values.push([token, map[term]]);
                return prefix + token;
            });
            return { text: out, values: values };
        }

        function restore(text, values) {
            var out = String(text == null ? "" : text);
            (values || []).forEach(function (entry) {
                out = out.split(entry[0]).join(entry[1]);
            });
            return out;
        }

        return { protect: protect, restore: restore, pattern: re.source };
    }

    function protectTerms(text, keepTerms) {
        return createTermProtector(keepTerms).protect(text);
    }

    function restoreTerms(text, values) {
        var out = String(text == null ? "" : text);
        (values || []).forEach(function (entry) {
            out = out.split(entry[0]).join(entry[1]);
        });
        return out;
    }

    // 把文本拆成不可再分的最小单元：完整占位符、字素簇（或码点）。
    // 超长字素簇会退到码点，保证不会发出超过预算的单元。
    function graphemeUnits(text) {
        var units = [];
        if (graphemeSegmenter) {
            var iterator = graphemeSegmenter.segment(text)[Symbol.iterator]();
            var step;
            while (!(step = iterator.next()).done) {
                units.push({ index: step.value.index, segment: step.value.segment });
            }
            return units;
        }
        for (var i = 0; i < text.length; ) {
            var code = text.codePointAt(i);
            var width = code > 0xFFFF ? 2 : 1;
            units.push({ index: i, segment: text.slice(i, i + width) });
            i += width;
        }
        return units;
    }

    function makeAtom(segment) {
        return {
            text: segment,
            bytes: utf8ByteLength(segment),
            space: /^\s+$/.test(segment),
            sentence: /[.!?。！？]$/.test(segment)
        };
    }

    function buildAtoms(text, budget) {
        var spans = [];
        var match;
        TOKEN_RE.lastIndex = 0;
        while ((match = TOKEN_RE.exec(text))) {
            spans.push({ start: match.index, end: match.index + match[0].length });
        }
        var units = graphemeUnits(text);
        var atoms = [];
        var spanIndex = 0;
        var unitIndex = 0;
        while (unitIndex < units.length) {
            var unit = units[unitIndex];
            if (spanIndex < spans.length && unit.index === spans[spanIndex].start) {
                var span = spans[spanIndex];
                spanIndex += 1;
                atoms.push(makeAtom(text.slice(span.start, span.end)));
                while (unitIndex < units.length && units[unitIndex].index < span.end) {
                    unitIndex += 1;
                }
                continue;
            }
            var segment = unit.segment;
            if (utf8ByteLength(segment) > budget) {
                var pos = 0;
                while (pos < segment.length) {
                    var code = segment.codePointAt(pos);
                    var width = code > 0xFFFF ? 2 : 1;
                    atoms.push(makeAtom(segment.slice(pos, pos + width)));
                    pos += width;
                }
            } else {
                atoms.push(makeAtom(segment));
            }
            unitIndex += 1;
        }
        return atoms;
    }

    function joinAtoms(atoms, start, end) {
        var out = "";
        for (var i = start; i < end; i += 1) {
            out += atoms[i].text;
        }
        return out;
    }

    /*
     * 按 UTF-8 字节预算切分文本。
     *   - 占位符 ZXQTERM<n>QXZ 视为一个原子，绝不切开；
     *   - 不切断代理对/字素簇；
     *   - 尽量在 ". " 等句末或空白处切，但切点不早于预算的 40%；
     *   - 输出块去掉首尾空白，每块 utf8ByteLength(block) <= maxBytes。
     */
    function splitTextByBytes(text, maxBytes) {
        var budget = maxBytes === undefined ? MAX_QUERY_BYTES : Number(maxBytes);
        if (!isFinite(budget) || budget < 4) {
            throw new RangeError("maxBytes must be a number >= 4");
        }
        var rest = String(text == null ? "" : text).trim();
        if (!rest) {
            return [];
        }
        var atoms = buildAtoms(rest, budget);
        var prefix = [0];
        for (var i = 0; i < atoms.length; i += 1) {
            prefix.push(prefix[i] + atoms[i].bytes);
        }
        var parts = [];
        var start = 0;
        var minBytes = Math.max(1, Math.floor(budget * 0.4));
        while (start < atoms.length) {
            while (start < atoms.length && atoms[start].space) {
                start += 1;
            }
            if (start >= atoms.length) {
                break;
            }
            var end = start;
            while (end < atoms.length && prefix[end + 1] - prefix[start] <= budget) {
                end += 1;
            }
            if (end === atoms.length) {
                var tail = joinAtoms(atoms, start, end).trim();
                if (tail) {
                    parts.push(tail);
                }
                break;
            }
            if (end === start) {
                throw new RangeError("a single atom exceeds the byte budget: " + atoms[start].bytes);
            }
            var cut = -1;
            for (var s = end - 1; s >= start; s -= 1) {
                if (atoms[s].sentence && (s + 1 === end || atoms[s + 1].space) &&
                    prefix[s + 1] - prefix[start] >= minBytes) {
                    cut = s + 1;
                    break;
                }
            }
            if (cut < 0) {
                for (var w = end - 1; w >= start + 1; w -= 1) {
                    if (atoms[w].space && prefix[w] - prefix[start] >= minBytes) {
                        cut = w;
                        break;
                    }
                }
            }
            if (cut < 0 || cut <= start) {
                cut = end;
            }
            var chunk = joinAtoms(atoms, start, cut).trim();
            if (chunk) {
                parts.push(chunk);
            }
            start = cut;
        }
        return parts;
    }

    function translationError(kind, message, extra) {
        var error = new Error(message || kind || "translation failed");
        error.kind = kind || "translation";
        if (extra && typeof extra === "object") {
            Object.keys(extra).forEach(function (key) {
                error[key] = extra[key];
            });
        }
        return error;
    }

    function parseRetryAfterMs(value, nowMs) {
        if (value === null || value === undefined) {
            return null;
        }
        var text = String(value).trim();
        if (!text) {
            return null;
        }
        if (/^\d+(?:\.\d+)?$/.test(text)) {
            return Math.round(Number(text) * 1000);
        }
        var at = Date.parse(text);
        if (!isNaN(at)) {
            return Math.max(0, at - Number(nowMs || 0));
        }
        return null;
    }

    function getHeader(response, name) {
        try {
            if (response && response.headers && typeof response.headers.get === "function") {
                return response.headers.get(name);
            }
            if (response && response.headers && typeof response.headers === "object") {
                var lower = String(name).toLowerCase();
                var keys = Object.keys(response.headers);
                for (var i = 0; i < keys.length; i += 1) {
                    if (keys[i].toLowerCase() === lower) {
                        return response.headers[keys[i]];
                    }
                }
            }
        } catch (e) {
            // ignore malformed headers
        }
        return null;
    }

    function createTranslationService(options) {
        options = options || {};
        var api = options.api || "https://api.mymemory.translated.net/get";
        var apiEmail = options.apiEmail || "";
        var fetchImpl = options.fetchImpl || (typeof fetch === "function" ? function (url, init) {
            return fetch(url, init);
        } : null);
        var sleep = options.sleep || function (ms) {
            return new Promise(function (resolve) {
                setTimeout(resolve, ms);
            });
        };
        var now = options.now || function () {
            return Date.now();
        };
        var decodeEntities = options.decodeEntities || function (text) {
            return text;
        };
        var cleanResult = options.cleanResult || function (text) {
            return text;
        };
        var localTranslate = options.localTranslate || function () {
            return "";
        };
        var shouldSkip = options.shouldSkip || function () {
            return false;
        };
        var protector = createTermProtector(options.keepTerms || []);
        var maxQueryBytes = options.maxQueryBytes || MAX_QUERY_BYTES;
        if (maxQueryBytes > HARD_QUERY_BYTE_LIMIT) {
            maxQueryBytes = HARD_QUERY_BYTE_LIMIT;
        }
        var timeoutMs = options.timeoutMs === undefined ? 12000 : options.timeoutMs;
        var retryDelaysMs = Array.isArray(options.retryDelaysMs) ? options.retryDelaysMs.slice() : [1000, 2500];
        var offlineCooldownMs = options.offlineCooldownMs === undefined ? 60000 : options.offlineCooldownMs;
        var maxRetryAfterMs = options.maxRetryAfterMs === undefined ? 5000 : options.maxRetryAfterMs;
        var chunkDelayMs = options.chunkDelayMs === undefined ? 120 : options.chunkDelayMs;
        var maxCacheEntries = options.maxCacheEntries || 400;
        var onCacheChange = options.onCacheChange || function () {};
        var onStateChange = options.onStateChange || function () {};

        var cache = Object.create(null);
        var onlineEnabled = options.onlineEnabled === true;
        var quotaExhausted = false;
        var cooldownUntil = 0;
        var pausedKind = "";
        // 每停用一次或清缓存一次就推进 generation。任务在开始时记下令牌，
        // 之后每一个 await 回来都先比对：旧的令牌既不能继续分段/重试，也不能写回缓存。
        var generation = 0;
        var activeControllers = [];

        function getState() {
            return {
                onlineEnabled: onlineEnabled,
                quotaExhausted: quotaExhausted,
                cooldownUntil: cooldownUntil,
                pausedKind: pausedKind,
                cacheSize: Object.keys(cache).length
            };
        }

        function notifyState() {
            try {
                onStateChange(getState());
            } catch (e) {
                // UI 回调失败不应影响翻译流程
            }
        }

        function trimCache() {
            var keys = Object.keys(cache);
            if (keys.length > maxCacheEntries) {
                keys.slice(0, keys.length - maxCacheEntries).forEach(function (key) {
                    delete cache[key];
                });
            }
        }

        function notifyCache() {
            try {
                onCacheChange(cache);
            } catch (e) {
                // 存储失败时不中断翻译
            }
        }

        function cancelError() {
            return translationError("cancelled", "translation cancelled");
        }

        function abortActiveRequests() {
            if (!activeControllers.length) {
                return;
            }
            var pending = activeControllers.slice();
            activeControllers.length = 0;
            pending.forEach(function (controller) {
                try {
                    controller.abort();
                } catch (e) {
                    // 单个控制器的 abort 监听器抛错不应阻止其它请求被取消
                }
            });
        }

        function detachController(controller) {
            var index = activeControllers.indexOf(controller);
            if (index !== -1) {
                activeControllers.splice(index, 1);
            }
        }

        function remember(source, result, expectedGeneration) {
            if (!result) {
                return;
            }
            if (expectedGeneration !== undefined && expectedGeneration !== generation) {
                return;
            }
            var key = "t:" + source;
            if (cache[key] === result) {
                return;
            }
            cache[key] = result;
            trimCache();
            notifyCache();
        }

        function peek(rawText) {
            var source = String(rawText == null ? "" : rawText).trim();
            var key = "t:" + source;
            return Object.prototype.hasOwnProperty.call(cache, key) ? cache[key] : undefined;
        }

        function hydrateCache(entries) {
            if (!entries || typeof entries !== "object") {
                return;
            }
            Object.keys(entries).forEach(function (key) {
                if (key.indexOf("t:") === 0 && typeof entries[key] === "string" && entries[key]) {
                    cache[key] = entries[key];
                }
            });
            trimCache();
        }

        function clearCache() {
            var keys = Object.keys(cache);
            keys.forEach(function (key) {
                delete cache[key];
            });
            // 清缓存也推进代次并中止在途请求：旧任务不能把刚清掉的译文写回来。
            generation += 1;
            abortActiveRequests();
            notifyCache();
            return keys.length;
        }

        function getCacheSnapshot() {
            var snapshot = {};
            Object.keys(cache).forEach(function (key) {
                snapshot[key] = cache[key];
            });
            return snapshot;
        }

        function resetRuntime() {
            quotaExhausted = false;
            cooldownUntil = 0;
            pausedKind = "";
            notifyState();
        }

        function setOnlineEnabled(enabled) {
            enabled = !!enabled;
            if (enabled === onlineEnabled) {
                return;
            }
            onlineEnabled = enabled;
            // 停用（以及随后重新启用）都让旧任务失效；旧令牌不会因为 enabled 又变成 true 而复活。
            generation += 1;
            abortActiveRequests();
            if (enabled) {
                quotaExhausted = false;
                cooldownUntil = 0;
                pausedKind = "";
            }
            notifyState();
        }

        function buildUrl(chunk) {
            var url = api + "?q=" + encodeURIComponent(chunk) +
                "&langpair=" + encodeURIComponent("en|zh-CN");
            if (apiEmail) {
                url += "&de=" + encodeURIComponent(apiEmail);
            }
            return url;
        }

        function timeoutSignal() {
            if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
                return AbortSignal.timeout(timeoutMs);
            }
            return undefined;
        }

        // 每次请求一个 AbortController：同一 signal 既能被单次超时取消，
        // 也能在 setOnlineEnabled(false) / clearCache() 时被统一 abort。
        function makeRequestSignal() {
            if (typeof AbortController === "undefined") {
                return { controller: null, signal: timeoutSignal(), done: function () {} };
            }
            var controller = new AbortController();
            var timer = 0;
            if (typeof timeoutMs === "number" && isFinite(timeoutMs) && timeoutMs > 0) {
                timer = setTimeout(function () {
                    try {
                        controller.abort();
                    } catch (e) {
                        // ignore
                    }
                }, timeoutMs);
            }
            return {
                controller: controller,
                signal: controller.signal,
                done: function () {
                    if (timer) {
                        clearTimeout(timer);
                    }
                }
            };
        }

        async function classifyResponse(response) {
            var status = response && typeof response.status === "number" ? response.status : 0;
            var retryAfterMs = parseRetryAfterMs(getHeader(response, "retry-after"), now());
            if (status === 429) {
                try {
                    var rateLimitBody = await response.text();
                    if (/MYMEMORY WARNING/i.test(rateLimitBody || "")) {
                        return { kind: "quota", retryable: false };
                    }
                } catch (e) {
                    // 429 响应体不可读时仍按限流处理并做有限重试
                }
                return { kind: "rate_limited", retryable: true, retryAfterMs: retryAfterMs };
            }
            if (status === 408 || status >= 500) {
                return { kind: "offline", retryable: true, retryAfterMs: retryAfterMs };
            }
            if (!response || response.ok === false || status < 200 || status >= 300) {
                return { kind: "http", retryable: false, status: status };
            }
            var payload;
            try {
                payload = await response.json();
            } catch (e) {
                return { kind: "invalid", retryable: true };
            }
            var responseStatus = Number(payload && payload.responseStatus);
            var value = payload && payload.responseData && payload.responseData.translatedText;
            var warningText = String(value || "") + " " + String((payload && payload.responseDetails) || "");
            if (/MYMEMORY WARNING/i.test(warningText)) {
                return { kind: "quota", retryable: false };
            }
            if (responseStatus === 429) {
                return { kind: "rate_limited", retryable: true, retryAfterMs: retryAfterMs };
            }
            if (responseStatus >= 500 || responseStatus === 408) {
                return { kind: "offline", retryable: true, retryAfterMs: retryAfterMs };
            }
            if ((responseStatus && responseStatus >= 400) || typeof value !== "string" || !value ||
                /QUERY LENGTH LIMIT|INVALID/i.test(value)) {
                return { kind: "invalid", retryable: false };
            }
            return { kind: "ok", value: value };
        }

        function retryDelayFor(outcome, attempt) {
            var base = retryDelaysMs.length ? retryDelaysMs[Math.min(attempt, retryDelaysMs.length - 1)] : 0;
            if (outcome.retryAfterMs !== null && outcome.retryAfterMs !== undefined && isFinite(outcome.retryAfterMs)) {
                return Math.min(Math.max(0, outcome.retryAfterMs), maxRetryAfterMs);
            }
            return base;
        }

        async function requestChunk(chunk, generationAtStart) {
            var url = buildUrl(chunk);
            var attempts = retryDelaysMs.length + 1;
            var lastOutcome = null;
            for (var attempt = 0; attempt < attempts; attempt += 1) {
                if (generationAtStart !== generation) {
                    throw cancelError();
                }
                var outcome;
                var request = makeRequestSignal();
                if (request.controller) {
                    activeControllers.push(request.controller);
                }
                try {
                    if (!fetchImpl) {
                        throw new Error("fetch is unavailable");
                    }
                    var init = { method: "GET", credentials: "omit" };
                    if (request.signal) {
                        init.signal = request.signal;
                    }
                    var response = await fetchImpl(url, init);
                    if (generationAtStart !== generation) {
                        throw cancelError();
                    }
                    outcome = await classifyResponse(response);
                    if (generationAtStart !== generation) {
                        throw cancelError();
                    }
                } catch (error) {
                    if (generationAtStart !== generation || (error && error.kind === "cancelled")) {
                        throw cancelError();
                    }
                    outcome = { kind: "offline", retryable: true, cause: error };
                } finally {
                    request.done();
                    if (request.controller) {
                        detachController(request.controller);
                    }
                }
                if (outcome.kind === "ok") {
                    return outcome.value;
                }
                if (outcome.kind === "quota") {
                    quotaExhausted = true;
                    pausedKind = "quota";
                    notifyState();
                    throw translationError("quota", "MyMemory quota exhausted");
                }
                if (!outcome.retryable) {
                    throw translationError(outcome.kind || "http", "translation failed: " + (outcome.kind || "http"), {
                        status: outcome.status
                    });
                }
                lastOutcome = outcome;
                if (attempt < attempts - 1) {
                    var waitMs = retryDelayFor(outcome, attempt);
                    if (waitMs > 0) {
                        await sleep(waitMs);
                        if (generationAtStart !== generation) {
                            throw cancelError();
                        }
                    }
                }
            }
            if (lastOutcome && lastOutcome.kind === "rate_limited") {
                quotaExhausted = true;
                pausedKind = "rate_limited";
                notifyState();
                throw translationError("rate_limited", "translation rate limited (HTTP 429)");
            }
            cooldownUntil = now() + offlineCooldownMs;
            pausedKind = "offline";
            notifyState();
            throw translationError(lastOutcome && lastOutcome.kind === "invalid" ? "invalid" : "offline",
                "translation service unavailable", { cause: lastOutcome && lastOutcome.cause });
        }

        async function translateRemote(source, generationAtStart) {
            var protectedText = protector.protect(source);
            var chunks = splitTextByBytes(protectedText.text, maxQueryBytes);
            if (!chunks.length) {
                throw translationError("invalid", "empty translation query");
            }
            var translated = [];
            for (var i = 0; i < chunks.length; i += 1) {
                if (generationAtStart !== generation) {
                    throw cancelError();
                }
                var value = await requestChunk(chunks[i], generationAtStart);
                if (generationAtStart !== generation) {
                    throw cancelError();
                }
                translated.push(decodeEntities(value));
                if (i < chunks.length - 1 && chunkDelayMs > 0) {
                    await sleep(chunkDelayMs);
                    if (generationAtStart !== generation) {
                        throw cancelError();
                    }
                }
            }
            if (generationAtStart !== generation) {
                throw cancelError();
            }
            return protector.restore(translated.join(" ").trim(), protectedText.values);
        }

        async function translate(rawText) {
            var generationAtStart = generation;
            var source = toWellFormed(String(rawText == null ? "" : rawText)).trim();
            if (!source) {
                return "";
            }
            if (shouldSkip(source)) {
                return source;
            }
            var cached = peek(source);
            if (cached !== undefined) {
                return cached;
            }
            var known = localTranslate(source);
            if (known) {
                var localResult = cleanResult(known);
                if (localResult) {
                    remember(source, localResult, generationAtStart);
                    return localResult;
                }
            }
            if (!onlineEnabled) {
                return "";
            }
            if (quotaExhausted) {
                throw translationError(pausedKind || "quota", "translation paused: " + (pausedKind || "quota"));
            }
            if (now() < cooldownUntil) {
                throw translationError("offline", "translation cooling down");
            }
            if (pausedKind) {
                pausedKind = "";
                notifyState();
            }
            if (generationAtStart !== generation) {
                throw cancelError();
            }
            var rawResult = await translateRemote(source, generationAtStart);
            if (generationAtStart !== generation) {
                throw cancelError();
            }
            var result = cleanResult(rawResult || "");
            if (!result) {
                throw translationError("invalid", "empty translation");
            }
            remember(source, result, generationAtStart);
            return result;
        }

        return {
            translate: translate,
            peek: peek,
            hydrateCache: hydrateCache,
            getCacheSnapshot: getCacheSnapshot,
            clearCache: clearCache,
            setOnlineEnabled: setOnlineEnabled,
            resetRuntime: resetRuntime,
            getState: getState
        };
    }

    /*
     * 多标签页同步桥：把 chrome.storage.onChanged 的“本地设置/缓存”变化接到翻译服务上。
     *   - 设置变化：另一个标签页关闭/开启在线翻译时，本标签页也停用/启用（停用会 abort 在途请求）。
     *   - 清缓存：清空缓存时会写入一个随机令牌（stampCache）。其它标签页看到不同令牌就清空本地缓存、
     *     中止在途旧任务；写回自己清空后的 {} 会被 isApplyingRemote() 抑制，避免事件回声循环。
     *   - 没有 chrome.storage / onChanged 时 start() 返回 false，只保留内存状态，不抛错。
     */
    function createStorageSyncBridge(options) {
        options = options || {};
        var translator = options.translator;
        if (!translator || typeof translator.getState !== "function" ||
            typeof translator.setOnlineEnabled !== "function" ||
            typeof translator.clearCache !== "function" ||
            typeof translator.hydrateCache !== "function") {
            throw new TypeError("createStorageSyncBridge requires a translation service");
        }
        var settingsKey = options.settingsKey || "hltv_zh_settings_v1";
        var cacheKey = options.cacheKey || "hltv_zh_cache_v3";
        var tokenField = options.tokenField || STORAGE_CLEAR_TOKEN_FIELD;
        var onChanged = options.onChanged;
        if (onChanged === undefined) {
            try {
                if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
                    onChanged = chrome.storage.onChanged;
                } else {
                    onChanged = null;
                }
            } catch (e) {
                onChanged = null;
            }
        }
        var onSettingsApplied = options.onSettingsApplied || function () {};
        var onCacheApplied = options.onCacheApplied || function () {};
        var clearToken = null;
        var applyingRemote = false;
        var listening = false;

        function makeToken() {
            return String(Date.now()) + "-" + Math.random().toString(36).slice(2) +
                "-" + Math.random().toString(36).slice(2);
        }

        function cacheEntries(value) {
            var entries = {};
            if (!value || typeof value !== "object") {
                return entries;
            }
            Object.keys(value).forEach(function (key) {
                if (key.indexOf("t:") === 0 && typeof value[key] === "string" && value[key]) {
                    entries[key] = value[key];
                }
            });
            return entries;
        }

        function tokenOf(value) {
            if (!value || typeof value !== "object") {
                return null;
            }
            return typeof value[tokenField] === "string" && value[tokenField] ? value[tokenField] : null;
        }

        function applyRemoteClear(token, entries) {
            if (token) {
                clearToken = token;
            }
            applyingRemote = true;
            try {
                translator.clearCache();
                if (Object.keys(entries).length) {
                    translator.hydrateCache(entries);
                }
            } finally {
                applyingRemote = false;
            }
            try {
                onCacheApplied({ token: token || null, entries: Object.keys(entries).length });
            } catch (e) {
                // UI/重扫回调失败不应打断其它标签页的同步
            }
        }

        function handleCacheValue(value) {
            var token = tokenOf(value);
            var entries = cacheEntries(value);
            if (token && token === clearToken) {
                // 自己清空后的回声，或已经处理过的清空：只吸收其它标签页随后写入的新译文。
                if (Object.keys(entries).length) {
                    translator.hydrateCache(entries);
                }
                return false;
            }
            if (token || !Object.keys(entries).length) {
                // 新令牌，或没有令牌的空缓存（旧版本/外部清空）：清空本地并让旧任务失效。
                applyRemoteClear(token, entries);
                return true;
            }
            translator.hydrateCache(entries);
            return false;
        }

        function handleStorageChanges(changes, areaName) {
            if (areaName !== undefined && areaName !== null && areaName !== "local") {
                return false;
            }
            if (!changes || typeof changes !== "object") {
                return false;
            }
            var handled = false;
            if (Object.prototype.hasOwnProperty.call(changes, settingsKey)) {
                var change = changes[settingsKey];
                var nextEnabled = !!(change && change.newValue && change.newValue.onlineTranslation === true);
                if (translator.getState().onlineEnabled !== nextEnabled) {
                    translator.setOnlineEnabled(nextEnabled);
                    handled = true;
                    try {
                        onSettingsApplied(nextEnabled);
                    } catch (e) {
                        // 回调失败不影响已经同步到翻译服务上的开关
                    }
                }
            }
            if (Object.prototype.hasOwnProperty.call(changes, cacheKey)) {
                if (handleCacheValue(changes[cacheKey] && changes[cacheKey].newValue)) {
                    handled = true;
                }
            }
            return handled;
        }

        function start() {
            if (listening || !onChanged || typeof onChanged.addListener !== "function") {
                return false;
            }
            try {
                onChanged.addListener(handleStorageChanges);
                listening = true;
            } catch (e) {
                listening = false;
            }
            return listening;
        }

        function stop() {
            if (!listening) {
                return;
            }
            try {
                if (onChanged && typeof onChanged.removeListener === "function") {
                    onChanged.removeListener(handleStorageChanges);
                }
            } catch (e) {
                // ignore
            }
            listening = false;
        }

        return {
            start: start,
            stop: stop,
            handleStorageChanges: handleStorageChanges,
            beginLocalClear: function () {
                clearToken = makeToken();
                return clearToken;
            },
            noteStoredCache: function (value) {
                var token = tokenOf(value);
                if (token) {
                    clearToken = token;
                }
                return token;
            },
            stampCache: function (snapshot) {
                if (clearToken && snapshot && typeof snapshot === "object") {
                    snapshot[tokenField] = clearToken;
                }
                return snapshot;
            },
            cacheToken: function () {
                return clearToken;
            },
            isApplyingRemote: function () {
                return applyingRemote;
            },
            isListening: function () {
                return listening;
            }
        };
    }

    return {
        MAX_QUERY_BYTES: MAX_QUERY_BYTES,
        HARD_QUERY_BYTE_LIMIT: HARD_QUERY_BYTE_LIMIT,
        utf8ByteLength: utf8ByteLength,
        toWellFormed: toWellFormed,
        createTermProtector: createTermProtector,
        protectTerms: protectTerms,
        restoreTerms: restoreTerms,
        splitTextByBytes: splitTextByBytes,
        createTranslationService: createTranslationService,
        createStorageSyncBridge: createStorageSyncBridge,
        parseRetryAfterMs: parseRetryAfterMs
    };
});
