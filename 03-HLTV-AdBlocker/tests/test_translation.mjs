/*
 * 03 翻译核心回归：不访问真实 MyMemory，只使用合成 fetch 替身、本机回环 HTTP 和内存存储总线。
 * 覆盖 UTF-8 字节分段、代理对/字素簇、术语占位符、429 重试、额度暂停、离线退避、失败不缓存，
 * 以及停用/清缓存时取消旧任务、缓存 epoch 和多标签页 storage.onChanged 同步。
 */
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const core = require("../extension/zh-core.js");

const encoder = new TextEncoder();
const bytes = (text) => encoder.encode(text).length;
const CHINESE_RE = /[\u4e00-\u9fff]/;
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function graphemeCount(text) {
  return Array.from(graphemeSegmenter.segment(text)).length;
}

function okResponse(translatedText, status = 200, headers = {}) {
  return new Response(JSON.stringify({
    responseStatus: 200,
    responseData: { translatedText }
  }), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

function normalized(text) {
  return text.replace(/\s+/g, " ").trim();
}

function sleepSpy() {
  const calls = [];
  return {
    calls,
    sleep(ms) {
      calls.push(ms);
      return Promise.resolve();
    }
  };
}

function echoFetch() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const parsed = new URL(url);
    const q = parsed.searchParams.get("q");
    calls.push({ url, init, parsed, q });
    return okResponse(q);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function noRetry() {
  return {
    retryDelaysMs: [],
    chunkDelayMs: 0,
    sleep: async () => {},
    now: () => 1000000
  };
}

// 模拟 chrome.storage.local + chrome.storage.onChanged：写入后异步通知所有标签页，
// 与本进程外真实存储无关，也不会发出任何网络请求。
function createStorageBus(initial = {}) {
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const data = {};
  Object.keys(initial).forEach((key) => {
    data[key] = clone(initial[key]);
  });
  const listeners = new Set();
  const writes = [];
  const errors = [];
  const emit = (changes) => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(clone(changes), "local");
      } catch (error) {
        errors.push(error);
      }
    }
  };
  const area = {
    set(object, callback) {
      const changes = {};
      Object.keys(object || {}).forEach((key) => {
        changes[key] = { oldValue: clone(data[key]), newValue: clone(object[key]) };
        data[key] = clone(object[key]);
      });
      writes.push(clone(object));
      queueMicrotask(() => emit(changes));
      if (typeof callback === "function") {
        queueMicrotask(callback);
      }
    }
  };
  const onChanged = {
    addListener(listener) {
      listeners.add(listener);
    },
    removeListener(listener) {
      listeners.delete(listener);
    }
  };
  return {
    data,
    area,
    onChanged,
    writes,
    errors,
    listenerCount: () => listeners.size,
    async flush() {
      for (let round = 0; round < 6; round += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
  };
}

async function expectReject(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

export async function runTranslationTests(check) {
  const {
    utf8ByteLength,
    splitTextByBytes,
    createTermProtector,
    protectTerms,
    restoreTerms,
    createTranslationService,
    createStorageSyncBridge
  } = core;

  const SYNC_SETTINGS_KEY = "hltv_zh_settings_v1";
  const SYNC_CACHE_KEY = "hltv_zh_cache_v3";
  const bridgeSupported = typeof createStorageSyncBridge === "function";

  // 近似 zh.js 的接线：每个“标签页”有自己的 translator 和 bridge，共用同一个存储总线。
  function createSyncedTab(bus, options = {}) {
    const resets = [];
    let bridge = null;
    const translator = createTranslationService({
      onlineEnabled: options.onlineEnabled === true,
      retryDelaysMs: options.retryDelaysMs || [],
      chunkDelayMs: options.chunkDelayMs || 0,
      sleep: options.sleep || (async () => {}),
      now: options.now || (() => 1000000),
      fetchImpl: options.fetchImpl || (async () => okResponse("tab default")),
      onCacheChange: (cache) => {
        if (!bridge || bridge.isApplyingRemote()) {
          return;
        }
        const snapshot = {};
        Object.keys(cache || {}).forEach((key) => {
          snapshot[key] = cache[key];
        });
        bridge.stampCache(snapshot);
        bus.area.set({ [SYNC_CACHE_KEY]: snapshot });
      }
    });
    bridge = createStorageSyncBridge({
      translator,
      settingsKey: SYNC_SETTINGS_KEY,
      cacheKey: SYNC_CACHE_KEY,
      onChanged: bus.onChanged,
      onSettingsApplied: (enabled) => {
        resets.push("settings:" + enabled);
      },
      onCacheApplied: () => {
        resets.push("cache");
      }
    });
    if (options.cache) {
      bridge.noteStoredCache(options.cache);
      translator.hydrateCache(options.cache);
    }
    bridge.start();
    return { translator, bridge, resets };
  }

  // ------------------------------------------------------------ UTF-8 计数与分段
  check(
    "utf8: byte counts match TextEncoder for ASCII, accents, CJK and emoji",
    ["abc", "é", "中文", "🙂", "aé中🙂"].every((text) => utf8ByteLength(text) === bytes(text)),
    ["abc", "é", "中文", "🙂", "aé中🙂"].map((text) => `${utf8ByteLength(text)}`).join("/")
  );
  check(
    "utf8: lone surrogate is counted like TextEncoder without throwing",
    utf8ByteLength("a\uD83Db") === bytes("a\uD83Db") && utf8ByteLength("a\uD83Db") === 5,
    String(utf8ByteLength("a\uD83Db"))
  );

  {
    const source = "é".repeat(300);
    const chunks = splitTextByBytes(source);
    check(
      "split: 300 é produce multiple chunks, each <= 450 UTF-8 bytes (instead of one 600-byte query)",
      chunks.length >= 2 &&
        chunks.every((chunk) => utf8ByteLength(chunk) <= 450 && utf8ByteLength(chunk) <= 500) &&
        chunks.join("") === source,
      `chunks=${chunks.length} bytes=${chunks.map(bytes).join(",")}`
    );
  }

  {
    const source = "🙂".repeat(226);
    const chunks = splitTextByBytes(source);
    check(
      "split: 226 emoji never cut a surrogate pair and all chunks are well-formed",
      chunks.length >= 2 &&
        chunks.every((chunk) => utf8ByteLength(chunk) <= 450 && chunk.isWellFormed() && !chunk.includes("\uFFFD")) &&
        chunks.join("") === source,
      `chunks=${chunks.length} bytes=${chunks.map(bytes).join(",")}`
    );
  }

  {
    const family = "👨‍👩‍👧‍👦";
    const source = family.repeat(40);
    const chunks = splitTextByBytes(source);
    check(
      "split: ZWJ emoji grapheme clusters stay intact across chunk boundaries",
      chunks.length >= 2 &&
        chunks.every((chunk) => !chunk.startsWith("\u200D") && !chunk.endsWith("\u200D") && chunk.isWellFormed()) &&
        chunks.reduce((sum, chunk) => sum + graphemeCount(chunk), 0) === graphemeCount(source) &&
        chunks.join("") === source,
      `chunks=${chunks.length} graphemes=${graphemeCount(source)}`
    );
  }

  {
    const source = ("Café 中文测试 🙂🙂 Lynn Vision Major Stage 2 ").repeat(30).trim();
    const chunks = splitTextByBytes(source);
    check(
      "split: mixed CJK, accents, emoji and terms respect the byte budget",
      chunks.length > 1 &&
        chunks.every((chunk) => utf8ByteLength(chunk) <= 450 && chunk.isWellFormed()) &&
        normalized(chunks.join(" ")) === normalized(source),
      `chunks=${chunks.length} maxBytes=${Math.max(...chunks.map(bytes))}`
    );
  }

  {
    const source = "x".repeat(1000) + "🙂".repeat(150) + "é".repeat(300);
    const chunks = splitTextByBytes(source);
    check(
      "split: a long unbroken token stream is cut at code point boundaries",
      chunks.length > 1 &&
        chunks.every((chunk) => utf8ByteLength(chunk) <= 450 && chunk.isWellFormed()) &&
        chunks.join("") === source,
      `chunks=${chunks.length}`
    );
  }

  {
    const source = Array.from({ length: 30 }, (_, index) =>
      `This is sentence number ${index} with enough extra words for the fixture.`).join(" ");
    const chunks = splitTextByBytes(source);
    check(
      "split: complete sentences are preferred as chunk boundaries",
      chunks.length > 1 &&
        chunks.slice(0, -1).every((chunk) => /[.!?]$/.test(chunk)) &&
        normalized(chunks.join(" ")) === normalized(source),
      `chunks=${chunks.length}`
    );
  }

  check(
    "split: empty and whitespace-only input produce no chunks",
    splitTextByBytes("").length === 0 && splitTextByBytes("   \n\t ").length === 0
  );

  {
    let threw = false;
    try {
      splitTextByBytes("hello", 2);
    } catch (error) {
      threw = error instanceof RangeError;
    }
    check("split: an unusable byte budget is rejected loudly", threw);
  }

  // ------------------------------------------------------------ 术语占位符
  {
    const terms = [["Lynn Vision", "LVG"], ["Major", "Major"], ["Stage 2", "Stage 2"]];
    const protector = createTermProtector(terms);
    const source = "Lynn Vision Major Stage 2 and Major again";
    const protectedText = protector.protect(source);
    const expected = "LVG Major Stage 2 and Major again";
    check(
      "terms: placeholders replace all terms and restore maps duplicates",
      protectedText.values.length === 4 &&
        !/Lynn Vision|Major|Stage 2/.test(protectedText.text) &&
        protectedText.text.includes("ZXQTERM0QXZ") &&
        protectedText.text.includes("ZXQTERM3QXZ") &&
        protector.restore(protectedText.text, protectedText.values) === expected,
      `values=${protectedText.values.length}`
    );
  }

  {
    let boundaryOk = true;
    let boundaryDetail = "";
    for (let prefixLength = 438; prefixLength <= 452; prefixLength += 1) {
      const source = "a".repeat(prefixLength) + "(Major)" + "x".repeat(20);
      const protector = createTermProtector([["Major", "Major"]]);
      const protectedText = protector.protect(source);
      const chunks = splitTextByBytes(protectedText.text, 450);
      const token = "ZXQTERM0QXZ";
      const intact = protectedText.values.length === 1 &&
        chunks.filter((chunk) => chunk.includes(token)).length === 1 &&
        chunks.every((chunk) => {
          const stripped = chunk.replace(/ZXQTERM\d+QXZ/g, "");
          return !/ZXQ|QXZ|TERM/.test(stripped);
        });
      const budgetOk = chunks.every((chunk) => utf8ByteLength(chunk) <= 450 && chunk.isWellFormed());
      const contentOk = chunks.join("") === protectedText.text;
      if (!(intact && budgetOk && contentOk)) {
        boundaryOk = false;
        boundaryDetail = `prefixLength=${prefixLength} chunks=${chunks.map((chunk) => chunk.length).join(",")}`;
        break;
      }
    }
    check(
      "terms: a placeholder stays intact for every split boundary around byte 450",
      boundaryOk,
      boundaryDetail
    );
  }

  {
    const terms = [["Lynn Vision", "LVG"], ["Major", "Major"], ["Stage 2", "Stage 2"]];
    const protector = createTermProtector(terms);
    const source = "é".repeat(200) + " Major " + "🙂".repeat(60) + " Stage 2 " +
      " Lynn Vision " + "x".repeat(200);
    const protectedText = protector.protect(source);
    const chunks = splitTextByBytes(protectedText.text, 450);
    const allTokensIntact = protectedText.values.every(([token]) =>
      chunks.filter((chunk) => chunk.includes(token)).length === 1);
    const noPartial = chunks.every((chunk) => {
      const stripped = chunk.replace(/ZXQTERM\d+QXZ/g, "");
      return !/ZXQ|QXZ|TERM/.test(stripped);
    });
    const restored = restoreTerms(chunks.join(" "), protectedText.values);
    const expected = normalized(source.split("Lynn Vision").join("LVG"));
    check(
      "terms: multiple placeholders across chunks are intact and restore to the source terms",
      protectedText.values.length === 3 &&
        allTokensIntact &&
        noPartial &&
        !/ZXQTERM|QXZ/.test(restored) &&
        normalized(restored) === expected &&
        restored.includes("Major") &&
        restored.includes("Stage 2") &&
        restored.includes("LVG") &&
        !restored.includes("Lynn Vision"),
      `chunks=${chunks.length}`
    );
  }

  // ------------------------------------------------------------ 在线开关与本地词表
  {
    let fetchCalls = 0;
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: false,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("online translation must not be called while the toggle is off");
      },
      localTranslate: (text) => (text === "nice try" ? "尽力了" : ""),
      shouldSkip: (text) => CHINESE_RE.test(text)
    });
    const local = await service.translate("nice try");
    const unknown = await service.translate("an unknown sentence");
    const cached = await service.translate("nice try");
    check(
      "service: online off uses only local phrases, sends zero requests and does not cache a miss",
      local === "尽力了" &&
        cached === "尽力了" &&
        unknown === "" &&
        fetchCalls === 0 &&
        service.peek("nice try") === "尽力了" &&
        service.peek("an unknown sentence") === undefined,
      `fetchCalls=${fetchCalls}`
    );
  }

  // ------------------------------------------------------------ 按字节分段的真实请求构造
  {
    const fetchImpl = echoFetch();
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: true,
      fetchImpl,
      apiEmail: "review@example.test"
    });
    const source = "é".repeat(300);
    const result = await service.translate(source);
    const second = await service.translate(source);
    const queries = fetchImpl.calls.map((call) => call.q);
    check(
      "service: 300 é requests stay <= 450 UTF-8 bytes and carry GET/omit/langpair/email",
      fetchImpl.calls.length === 2 &&
        queries.every((q) => utf8ByteLength(q) <= 450 && utf8ByteLength(q) <= 500) &&
        fetchImpl.calls.every((call) =>
          call.init.method === "GET" &&
          call.init.credentials === "omit" &&
          call.init.signal &&
          call.parsed.searchParams.get("langpair") === "en|zh-CN" &&
          call.parsed.searchParams.get("de") === "review@example.test"),
      `queries=${fetchImpl.calls.length} bytes=${queries.map(bytes).join(",")}`
    );
    check(
      "service: multi-byte chunks are assembled and a cached repeat call sends no request",
      result.replace(/\s+/g, "") === source &&
        second === result &&
        fetchImpl.calls.length === 2 &&
        typeof service.peek(source) === "string",
      `calls=${fetchImpl.calls.length}`
    );
  }

  {
    const fetchImpl = echoFetch();
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: true,
      fetchImpl
    });
    const source = "🙂".repeat(226);
    let error = null;
    let result = "";
    try {
      result = await service.translate(source);
    } catch (caught) {
      error = caught;
    }
    check(
      "service: 226 emoji are translated without URIError and every q is valid and <= 500 bytes",
      !error &&
        fetchImpl.calls.length >= 2 &&
        fetchImpl.calls.every((call) =>
          utf8ByteLength(call.q) <= 450 && call.q.isWellFormed() &&
          call.q === decodeURIComponent(encodeURIComponent(call.q))) &&
        result.replace(/\s+/g, "") === source,
      error ? error.message : `calls=${fetchImpl.calls.length}`
    );
  }

  {
    const terms = [["Lynn Vision", "LVG"], ["Major", "Major"], ["Stage 2", "Stage 2"]];
    const fetchImpl = echoFetch();
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: true,
      keepTerms: terms,
      fetchImpl
    });
    const source = "a".repeat(444) + "(Major) " + "🙂".repeat(40) + " Stage 2 " +
      " Lynn Vision " + "é".repeat(120);
    let error = null;
    let result = "";
    try {
      result = await service.translate(source);
    } catch (caught) {
      error = caught;
    }
    const queries = fetchImpl.calls.map((call) => call.q);
    const noPartial = queries.every((q) => {
      const stripped = q.replace(/ZXQTERM\d+QXZ/g, "");
      return !/ZXQ|QXZ|TERM/.test(stripped);
    });
    const expected = normalized(source.split("Lynn Vision").join("LVG"));
    check(
      "service: protected placeholders survive chunking, the synthetic request and restore",
      !error &&
        queries.length >= 2 &&
        queries.every((q) => utf8ByteLength(q) <= 450) &&
        queries.some((q) => q.includes("ZXQTERM0QXZ")) &&
        noPartial &&
        !/ZXQTERM|QXZ/.test(result) &&
        result.replace(/\s+/g, "") === expected.replace(/\s+/g, "") &&
        result.includes("Major") &&
        result.includes("Stage 2") &&
        result.includes("LVG") &&
        !result.includes("Lynn Vision"),
      error ? error.message : `queries=${queries.length}`
    );
  }

  // ------------------------------------------------------------ 429 / 额度
  {
    let calls = 0;
    const sleep = sleepSpy();
    const service = createTranslationService({
      onlineEnabled: true,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ responseStatus: 429, responseDetails: "too many requests" }), {
            status: 429,
            headers: { "retry-after": "2", "content-type": "application/json" }
          });
        }
        return okResponse("恢复成功");
      },
      sleep: sleep.sleep,
      now: () => 1000000,
      retryDelaysMs: [100, 200],
      chunkDelayMs: 0,
      offlineCooldownMs: 60000
    });
    let error = null;
    let result = "";
    try {
      result = await service.translate("hello from the fixture");
    } catch (caught) {
      error = caught;
    }
    check(
      "service: HTTP 429 honors Retry-After, retries and then succeeds",
      !error && calls === 2 && result === "恢复成功" &&
        sleep.calls.length === 1 && sleep.calls[0] === 2000 &&
        service.getState().quotaExhausted === false,
      error ? error.message : `calls=${calls} sleeps=${sleep.calls.join(",")}`
    );
  }

  {
    let calls = 0;
    const sleep = sleepSpy();
    const service = createTranslationService({
      onlineEnabled: true,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({ responseStatus: 429, responseDetails: "busy" }), {
          status: 429,
          headers: { "content-type": "application/json" }
        });
      },
      sleep: sleep.sleep,
      now: () => 5000000,
      retryDelaysMs: [100, 200],
      chunkDelayMs: 0,
      offlineCooldownMs: 60000
    });
    const first = await expectReject(service.translate("rate limited text"));
    const afterFirst = calls;
    const second = await expectReject(service.translate("another text"));
    check(
      "service: exhausted 429 retries pause online requests and cache no failure",
      calls === 3 &&
        sleep.calls.length === 2 && sleep.calls[0] === 100 && sleep.calls[1] === 200 &&
        first && first.kind === "rate_limited" &&
        afterFirst === 3 && calls === 3 &&
        second && second.kind === "rate_limited" &&
        service.getState().quotaExhausted === true &&
        service.getState().pausedKind === "rate_limited" &&
        service.peek("rate limited text") === undefined &&
        Object.keys(service.getCacheSnapshot()).length === 0,
      first ? `first=${first.kind} calls=${calls} sleeps=${sleep.calls.join(",")}` : "no error"
    );
    service.setOnlineEnabled(false);
    service.setOnlineEnabled(true);
    const third = await expectReject(service.translate("rate limited text"));
    check(
      "service: re-enabling online translation resets the pause for a fresh bounded attempt",
      calls === 6 && sleep.calls.length === 4 && third && third.kind === "rate_limited" &&
        Object.keys(service.getCacheSnapshot()).length === 0,
      `calls=${calls} sleeps=${sleep.calls.length}`
    );
  }

  {
    let calls = 0;
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: true,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({
          responseStatus: 200,
          responseData: { translatedText: "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY" }
        }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
    });
    const first = await expectReject(service.translate("quota text"));
    const second = await expectReject(service.translate("quota text two"));
    check(
      "service: MYMEMORY WARNING pauses immediately without retry and is not cached",
      calls === 1 && first && first.kind === "quota" && second && second.kind === "quota" &&
        service.getState().quotaExhausted === true &&
        service.peek("quota text") === undefined,
      `calls=${calls}`
    );
  }

  {
    let calls = 0;
    const sleep = sleepSpy();
    const service = createTranslationService({
      onlineEnabled: true,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({
          responseStatus: 429,
          responseData: { translatedText: "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY" },
          responseDetails: "MYMEMORY WARNING"
        }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "5" }
        });
      },
      sleep: sleep.sleep,
      now: () => 7000000,
      retryDelaysMs: [100, 200],
      chunkDelayMs: 0
    });
    const error = await expectReject(service.translate("quota 429 text"));
    check(
      "service: an HTTP 429 carrying MYMEMORY WARNING pauses immediately without retry",
      calls === 1 && sleep.calls.length === 0 && error && error.kind === "quota" &&
        service.getState().quotaExhausted === true && service.peek("quota 429 text") === undefined,
      error ? `calls=${calls} sleeps=${sleep.calls.length} kind=${error.kind}` : "no error"
    );
  }

  // ------------------------------------------------------------ 离线 / 5xx / 4xx
  {
    let now = 1000000;
    let calls = 0;
    const sleep = sleepSpy();
    const service = createTranslationService({
      onlineEnabled: true,
      fetchImpl: async () => {
        calls += 1;
        throw new TypeError("network is unreachable");
      },
      sleep: sleep.sleep,
      now: () => now,
      retryDelaysMs: [1000, 2500],
      chunkDelayMs: 0,
      offlineCooldownMs: 60000,
      localTranslate: (text) => (text === "nice try" ? "尽力了" : "")
    });
    const first = await expectReject(service.translate("offline one"));
    const afterFirst = calls;
    check(
      "service: network failure retries with backoff, then enters cooldown and caches no failure",
      calls === 3 &&
        sleep.calls.length === 2 && sleep.calls[0] === 1000 && sleep.calls[1] === 2500 &&
        first && first.kind === "offline" &&
        service.getState().cooldownUntil === now + 60000 &&
        service.getState().pausedKind === "offline" &&
        service.peek("offline one") === undefined &&
        Object.keys(service.getCacheSnapshot()).length === 0,
      `calls=${calls} sleeps=${sleep.calls.join(",")}`
    );
    const second = await expectReject(service.translate("offline two"));
    const localWhileCooling = await service.translate("nice try");
    check(
      "service: during offline cooldown no request is sent, while local phrases still work",
      calls === afterFirst && second && second.kind === "offline" &&
        localWhileCooling === "尽力了" && service.peek("offline two") === undefined,
      `calls=${calls} afterFirst=${afterFirst}`
    );
    now += 60000;
    const third = await expectReject(service.translate("offline three"));
    check(
      "service: after the cooldown expires the next call probes online again",
      calls === afterFirst + 3 && third && third.kind === "offline" &&
        sleep.calls.length === 4 &&
        service.getState().cooldownUntil === now + 60000,
      `calls=${calls} cooldownUntil=${service.getState().cooldownUntil}`
    );
  }

  {
    let calls = 0;
    const sleep = sleepSpy();
    const service = createTranslationService({
      onlineEnabled: true,
      fetchImpl: async () => {
        calls += 1;
        return new Response("upstream unavailable", { status: 503 });
      },
      sleep: sleep.sleep,
      now: () => 2000000,
      retryDelaysMs: [10, 20],
      chunkDelayMs: 0,
      offlineCooldownMs: 1000
    });
    const error = await expectReject(service.translate("server error text"));
    check(
      "service: HTTP 503 is retried with backoff, then degrades via cooldown without caching",
      calls === 3 && sleep.calls.join(",") === "10,20" &&
        error && error.kind === "offline" &&
        service.getState().cooldownUntil === 2001000 &&
        service.peek("server error text") === undefined,
      error ? `calls=${calls} sleeps=${sleep.calls.join(",")}` : "no error"
    );
  }

  {
    let calls = 0;
    const sleep = sleepSpy();
    const service = createTranslationService({
      onlineEnabled: true,
      fetchImpl: async () => {
        calls += 1;
        return new Response("bad request", { status: 400 });
      },
      sleep: sleep.sleep,
      now: () => 3000000,
      retryDelaysMs: [10, 20],
      chunkDelayMs: 0,
      offlineCooldownMs: 1000
    });
    const error = await expectReject(service.translate("bad request text"));
    check(
      "service: HTTP 400 is not retried, not cached and does not start a cooldown",
      calls === 1 && sleep.calls.length === 0 &&
        error && error.kind === "http" &&
        service.getState().cooldownUntil === 0 &&
        service.peek("bad request text") === undefined,
      error ? `calls=${calls} kind=${error.kind}` : "no error"
    );
  }

  {
    // 合成 HTTP 端点只监听 127.0.0.1，且故意不响应；用来验证 AbortSignal.timeout 生效。
    const server = http.createServer(() => {});
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const port = server.address().port;
    const service = createTranslationService({
      ...noRetry(),
      api: `http://127.0.0.1:${port}/get`,
      onlineEnabled: true,
      timeoutMs: 120,
      offlineCooldownMs: 0
    });
    const started = Date.now();
    let error = null;
    try {
      await service.translate("hanging synthetic endpoint");
    } catch (caught) {
      error = caught;
    }
    const elapsed = Date.now() - started;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    check(
      "service: a hanging synthetic HTTP endpoint is aborted by the request timeout",
      error && error.kind === "offline" && elapsed < 3000,
      error ? `elapsed=${elapsed}ms kind=${error.kind}` : `elapsed=${elapsed}ms no error`
    );
  }

  // ------------------------------------------------------------ 缓存读写
  {
    let persisted = -1;
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: false,
      fetchImpl: async () => {
        throw new Error("cache hit must not fetch");
      },
      onCacheChange: (nextCache) => {
        persisted = Object.keys(nextCache).length;
      }
    });
    service.hydrateCache({ "t:hello": "你好", "bad": 123, "other": "x", "t:empty": "" });
    const hit = await service.translate("hello");
    const count = service.clearCache();
    check(
      "service: hydrated cache is used offline, invalid entries are ignored and clearCache empties it",
      hit === "你好" &&
        service.peek("hello") === undefined &&
        count === 1 &&
        persisted === 0 &&
        Object.keys(service.getCacheSnapshot()).length === 0 &&
        service.peek("bad") === undefined,
      `count=${count} persisted=${persisted}`
    );
  }

  // ------------------------------------------------------------ 停用 / 清缓存：取消旧任务与缓存代次
  {
    const source = "x".repeat(900);
    const calls = [];
    const sleeps = [];
    let service = null;
    service = createTranslationService({
      onlineEnabled: true,
      retryDelaysMs: [],
      chunkDelayMs: 7,
      now: () => 1000000,
      fetchImpl: async (url) => {
        calls.push(new URL(url).searchParams.get("q") || "");
        return okResponse("translated");
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        service.setOnlineEnabled(false);
        service.clearCache();
      }
    });
    const error = await expectReject(service.translate(source));
    check(
      "service: disabling and clearing during a 900-byte chunked translation stops the second chunk",
      calls.length === 1 &&
        sleeps.length === 1 &&
        sleeps[0] === 7 &&
        error && error.kind === "cancelled" &&
        service.getState().onlineEnabled === false &&
        service.getState().quotaExhausted === false &&
        Object.keys(service.getCacheSnapshot()).length === 0 &&
        service.peek(source) === undefined,
      error ? `calls=${calls.length} sleeps=${sleeps.length} kind=${error.kind}` : `calls=${calls.length} no error`
    );
  }

  {
    let calls = 0;
    const sleeps = [];
    let service = null;
    service = createTranslationService({
      onlineEnabled: true,
      retryDelaysMs: [5],
      chunkDelayMs: 0,
      now: () => 1000000,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({ responseStatus: 429, responseDetails: "busy" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "1" }
        });
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        service.setOnlineEnabled(false);
        service.clearCache();
      }
    });
    const error = await expectReject(service.translate("a synthetic phrase that is rate limited"));
    check(
      "service: disabling and clearing while waiting to retry a 429 stops the retry and caches nothing",
      calls === 1 &&
        sleeps.length === 1 && sleeps[0] === 1000 &&
        error && error.kind === "cancelled" &&
        service.getState().onlineEnabled === false &&
        service.getState().quotaExhausted === false &&
        service.getState().pausedKind === "" &&
        Object.keys(service.getCacheSnapshot()).length === 0,
      error ? `calls=${calls} sleeps=${sleeps.join(",")} kind=${error.kind}` : `calls=${calls} no error`
    );
  }

  {
    const calls = [];
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: true,
      fetchImpl: (url, init) => {
        const record = {
          q: new URL(url).searchParams.get("q") || "",
          signal: init && init.signal,
          aborted: false
        };
        calls.push(record);
        return new Promise((resolve, reject) => {
          // 旧实现不会 abort；30ms 后放行，让修复前的回归能快速得到明确失败而不是挂起。
          const fallback = setTimeout(() => resolve(okResponse("translated")), 30);
          if (record.signal) {
            record.signal.addEventListener("abort", () => {
              clearTimeout(fallback);
              record.aborted = true;
              reject(Object.assign(new Error("aborted by synthetic fetch"), { name: "AbortError" }));
            }, { once: true });
          }
        });
      }
    });
    const first = expectReject(service.translate("first in-flight synthetic sentence"));
    const second = expectReject(service.translate("second in-flight synthetic sentence"));
    const started = calls.length === 2 &&
      calls.every((call) => call.signal && typeof call.signal.aborted === "boolean" && call.signal.aborted === false);
    service.setOnlineEnabled(false);
    const aborted = calls.every((call) => call.signal && call.signal.aborted === true && call.aborted === true);
    const firstError = await first;
    const secondError = await second;
    const offline = await service.translate("third sentence while disabled");
    check(
      "service: disabling aborts every in-flight fetch signal and rejects those tasks without caching",
      started &&
        aborted &&
        calls.length === 2 &&
        firstError && firstError.kind === "cancelled" &&
        secondError && secondError.kind === "cancelled" &&
        offline === "" &&
        service.getState().onlineEnabled === false &&
        service.getState().quotaExhausted === false &&
        Object.keys(service.getCacheSnapshot()).length === 0,
      `calls=${calls.length} aborted=${aborted} kinds=${firstError && firstError.kind}/${secondError && secondError.kind}`
    );
  }

  {
    const staleSource = "y".repeat(700);
    const freshSource = "fresh sentence after re-enable";
    const calls = [];
    let releaseFirst = null;
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: true,
      fetchImpl: (url, init) => {
        calls.push({
          q: new URL(url).searchParams.get("q") || "",
          signal: init && init.signal
        });
        if (calls.length === 1) {
          return new Promise((resolve) => {
            releaseFirst = () => resolve(okResponse("STALE FIRST CHUNK"));
          });
        }
        return Promise.resolve(okResponse("FRESH RESULT"));
      }
    });
    const oldTask = expectReject(service.translate(staleSource));
    const oldSignal = calls[0] && calls[0].signal;
    service.setOnlineEnabled(false);
    const abortedAtDisable = !!(oldSignal && oldSignal.aborted === true);
    service.setOnlineEnabled(true);
    releaseFirst();
    const oldError = await oldTask;
    const callsBeforeFresh = calls.length;
    const fresh = await service.translate(freshSource);
    check(
      "service: disabling then immediately enabling does not revive the old task; only the new task requests",
      callsBeforeFresh === 1 &&
        abortedAtDisable &&
        oldError && oldError.kind === "cancelled" &&
        fresh === "FRESH RESULT" &&
        calls.length === 2 &&
        calls[1].q === freshSource &&
        service.peek(staleSource) === undefined &&
        service.peek(freshSource) === "FRESH RESULT" &&
        Object.keys(service.getCacheSnapshot()).length === 1,
      oldError
        ? `callsBeforeFresh=${callsBeforeFresh} calls=${calls.length} kind=${oldError.kind}`
        : `callsBeforeFresh=${callsBeforeFresh} calls=${calls.length} old task resolved`
    );
  }

  {
    const calls = [];
    let release = null;
    const service = createTranslationService({
      ...noRetry(),
      onlineEnabled: true,
      fetchImpl: (url, init) => {
        calls.push({
          q: new URL(url).searchParams.get("q") || "",
          signal: init && init.signal
        });
        return new Promise((resolve) => {
          release = () => resolve(okResponse("OLD RESULT"));
        });
      }
    });
    service.hydrateCache({ "t:kept": "旧缓存" });
    const pending = expectReject(service.translate("old result after clear"));
    const cleared = service.clearCache();
    const aborted = !!(calls[0] && calls[0].signal && calls[0].signal.aborted === true);
    release();
    const error = await pending;
    check(
      "service: clearCache invalidates in-flight work and the old result cannot write the cache back",
      cleared === 1 &&
        aborted &&
        calls.length === 1 &&
        error && error.kind === "cancelled" &&
        Object.keys(service.getCacheSnapshot()).length === 0 &&
        service.peek("kept") === undefined &&
        service.peek("old result after clear") === undefined &&
        service.getState().onlineEnabled === true,
      error ? `cleared=${cleared} aborted=${aborted} kind=${error.kind}` : `cleared=${cleared} aborted=${aborted} old task resolved`
    );
  }

  {
    const source = "z".repeat(900);
    const calls = [];
    const sleeps = [];
    let service = null;
    service = createTranslationService({
      onlineEnabled: true,
      retryDelaysMs: [],
      chunkDelayMs: 3,
      now: () => 1000000,
      fetchImpl: async (url) => {
        calls.push(new URL(url).searchParams.get("q") || "");
        return okResponse("translated");
      },
      sleep: async (ms) => {
        sleeps.push(ms);
        service.clearCache();
      }
    });
    const error = await expectReject(service.translate(source));
    check(
      "service: clearCache alone stops the remaining chunks of an in-flight 900-byte translation",
      calls.length === 1 &&
        sleeps.length === 1 &&
        error && error.kind === "cancelled" &&
        Object.keys(service.getCacheSnapshot()).length === 0 &&
        service.getState().onlineEnabled === true,
      error ? `calls=${calls.length} kind=${error.kind}` : `calls=${calls.length} no error`
    );
  }

  // ------------------------------------------------------------ 多标签页 storage.onChanged 同步
  if (!bridgeSupported) {
    check(
      "storage sync: createStorageSyncBridge is exported for cross-tab settings and cache sync",
      false,
      "createStorageSyncBridge missing from zh-core.js"
    );
  } else {
    // 标签页 A 关闭在线开关：标签页 B 的在途请求被中止并重置。
    {
      const bus = createStorageBus({
        [SYNC_SETTINGS_KEY]: { onlineTranslation: true },
        [SYNC_CACHE_KEY]: {}
      });
      let callsA = 0;
      const tabA = createSyncedTab(bus, {
        onlineEnabled: true,
        cache: bus.data[SYNC_CACHE_KEY],
        fetchImpl: async () => {
          callsA += 1;
          return okResponse("A");
        }
      });
      const requestsB = [];
      let callsB = 0;
      const tabB = createSyncedTab(bus, {
        onlineEnabled: true,
        cache: bus.data[SYNC_CACHE_KEY],
        fetchImpl: (url, init) => {
          callsB += 1;
          const record = {
            q: new URL(url).searchParams.get("q") || "",
            signal: init && init.signal,
            aborted: false
          };
          requestsB.push(record);
          return new Promise((resolve, reject) => {
            if (record.signal) {
              record.signal.addEventListener("abort", () => {
                record.aborted = true;
                reject(Object.assign(new Error("aborted across tabs"), { name: "AbortError" }));
              }, { once: true });
            }
            record.resolve = () => resolve(okResponse("B STALE"));
          });
        }
      });
      const inFlight = expectReject(tabB.translator.translate("sentence in flight in tab b"));
      const beforeDisable = {
        callsA,
        callsB,
        signal: !!(requestsB[0] && requestsB[0].signal && typeof requestsB[0].signal.aborted === "boolean")
      };
      tabA.translator.setOnlineEnabled(false);
      bus.area.set({ [SYNC_SETTINGS_KEY]: { onlineTranslation: false } });
      await bus.flush();
      const error = await inFlight;
      const offline = await tabB.translator.translate("blocked in tab b after disable");
      check(
        "storage sync: disabling online in one tab aborts the other tab's in-flight request and resets it",
        beforeDisable.callsA === 0 && beforeDisable.callsB === 1 && beforeDisable.signal &&
          requestsB.length === 1 &&
          requestsB[0].signal.aborted === true && requestsB[0].aborted === true &&
          error && error.kind === "cancelled" &&
          offline === "" &&
          tabB.translator.getState().onlineEnabled === false &&
          tabB.translator.peek("sentence in flight in tab b") === undefined &&
          tabB.resets.join(",") === "settings:false" &&
          tabA.resets.length === 0 &&
          callsA === 0 && callsB === 1 &&
          bus.errors.length === 0 &&
          bus.listenerCount() === 2,
        `callsA=${callsA} callsB=${callsB} aborted=${requestsB[0] && requestsB[0].aborted} error=${error && error.kind} resetsB=${tabB.resets.join("|")} resetsA=${tabA.resets.join("|")}`
      );
    }

    // 标签页 A 关闭后马上重新开启：B 的旧任务仍被取消，只有新任务会请求。
    {
      const bus = createStorageBus({
        [SYNC_SETTINGS_KEY]: { onlineTranslation: true },
        [SYNC_CACHE_KEY]: {}
      });
      let callsA = 0;
      const tabA = createSyncedTab(bus, {
        onlineEnabled: true,
        cache: bus.data[SYNC_CACHE_KEY],
        fetchImpl: async () => {
          callsA += 1;
          return okResponse("A");
        }
      });
      let mode = "pending";
      const requestsB = [];
      const tabB = createSyncedTab(bus, {
        onlineEnabled: true,
        cache: bus.data[SYNC_CACHE_KEY],
        fetchImpl: (url, init) => {
          const record = {
            q: new URL(url).searchParams.get("q") || "",
            signal: init && init.signal,
            aborted: false
          };
          requestsB.push(record);
          if (mode !== "pending") {
            return Promise.resolve(okResponse("FRESH RESULT"));
          }
          return new Promise((resolve, reject) => {
            record.resolve = () => resolve(okResponse("STALE RESULT"));
            if (record.signal) {
              record.signal.addEventListener("abort", () => {
                record.aborted = true;
                reject(Object.assign(new Error("aborted across tabs"), { name: "AbortError" }));
              }, { once: true });
            }
          });
        }
      });
      const oldTask = expectReject(tabB.translator.translate("old task in tab b"));
      tabA.translator.setOnlineEnabled(false);
      bus.area.set({ [SYNC_SETTINGS_KEY]: { onlineTranslation: false } });
      await bus.flush();
      tabA.translator.setOnlineEnabled(true);
      bus.area.set({ [SYNC_SETTINGS_KEY]: { onlineTranslation: true } });
      await bus.flush();
      mode = "resolve";
      const fresh = await tabB.translator.translate("new task in tab b");
      const oldError = await oldTask;
      check(
        "storage sync: re-enabling online in one tab lets only new tasks in the other tab request",
        oldError && oldError.kind === "cancelled" &&
          requestsB.length === 2 &&
          requestsB[0].aborted === true &&
          requestsB[1].q === "new task in tab b" &&
          fresh === "FRESH RESULT" &&
          tabB.translator.getState().onlineEnabled === true &&
          tabB.translator.peek("old task in tab b") === undefined &&
          tabB.translator.peek("new task in tab b") === "FRESH RESULT" &&
          tabB.resets.join(",") === "settings:false,settings:true" &&
          tabA.resets.length === 0 &&
          callsA === 0 &&
          bus.errors.length === 0,
        `requestsB=${requestsB.length} old=${oldError && oldError.kind} fresh=${fresh} resets=${tabB.resets.join("|")}`
      );
    }

    // 标签页 A 清缓存：B 的本地缓存被清空，在途旧结果被中止且不能回写。
    {
      const bus = createStorageBus({
        [SYNC_SETTINGS_KEY]: { onlineTranslation: true },
        [SYNC_CACHE_KEY]: { "t:existing": "旧译文" }
      });
      const tabA = createSyncedTab(bus, {
        onlineEnabled: true,
        cache: bus.data[SYNC_CACHE_KEY],
        fetchImpl: async () => okResponse("A")
      });
      let mode = "pending";
      const requestsB = [];
      const tabB = createSyncedTab(bus, {
        onlineEnabled: true,
        cache: bus.data[SYNC_CACHE_KEY],
        fetchImpl: (url, init) => {
          const record = {
            q: new URL(url).searchParams.get("q") || "",
            signal: init && init.signal,
            aborted: false
          };
          requestsB.push(record);
          if (mode !== "pending") {
            return Promise.resolve(okResponse("FRESH RESULT"));
          }
          return new Promise((resolve, reject) => {
            if (record.signal) {
              record.signal.addEventListener("abort", () => {
                record.aborted = true;
                reject(Object.assign(new Error("aborted across tabs"), { name: "AbortError" }));
              }, { once: true });
            }
            record.resolve = () => resolve(okResponse("STALE RESULT"));
          });
        }
      });
      const inFlight = expectReject(tabB.translator.translate("pending in-flight sentence"));
      tabA.bridge.beginLocalClear();
      const clearedOnA = tabA.translator.clearCache();
      await bus.flush();
      const error = await inFlight;
      const writesAfterClear = bus.writes.length;
      check(
        "storage sync: clearing cache in one tab clears the other tab and blocks its in-flight write-back",
        clearedOnA === 1 &&
          requestsB.length === 1 &&
          requestsB[0].aborted === true &&
          error && error.kind === "cancelled" &&
          Object.keys(tabB.translator.getCacheSnapshot()).length === 0 &&
          tabB.translator.peek("existing") === undefined &&
          tabB.translator.peek("pending in-flight sentence") === undefined &&
          tabB.resets.join(",") === "cache" &&
          tabA.resets.length === 0 &&
          writesAfterClear === 1 &&
          tabA.translator.getState().onlineEnabled === true &&
          tabB.translator.getState().onlineEnabled === true &&
          bus.errors.length === 0 &&
          bus.data[SYNC_CACHE_KEY] &&
          Object.keys(bus.data[SYNC_CACHE_KEY]).every((key) => key.indexOf("t:") !== 0),
        `clearedOnA=${clearedOnA} requestsB=${requestsB.length} aborted=${requestsB[0] && requestsB[0].aborted} error=${error && error.kind} writes=${writesAfterClear} resetsB=${tabB.resets.join("|")} resetsA=${tabA.resets.join("|")}`
      );
      mode = "resolve";
      const fresh = await tabB.translator.translate("fresh sentence after remote clear");
      await bus.flush();
      check(
        "storage sync: a new post-clear result syncs to the other tab without another reset or write loop",
        fresh === "FRESH RESULT" &&
          requestsB.length === 2 &&
          tabB.translator.peek("fresh sentence after remote clear") === "FRESH RESULT" &&
          tabA.translator.peek("fresh sentence after remote clear") === "FRESH RESULT" &&
          tabB.resets.join(",") === "cache" &&
          tabA.resets.length === 0 &&
          bus.writes.length === 2 &&
          bus.errors.length === 0 &&
          bus.listenerCount() === 2,
        `fresh=${fresh} requestsB=${requestsB.length} writes=${bus.writes.length} resetsB=${tabB.resets.join("|")} resetsA=${tabA.resets.join("|")}`
      );
    }

    // chrome.storage / onChanged 不可用：只保留内存状态，开关和清缓存仍然可用。
    {
      let threw = false;
      let bridge = null;
      let translator = null;
      let started = null;
      let cleared = null;
      try {
        translator = createTranslationService({
          ...noRetry(),
          onlineEnabled: false,
          fetchImpl: async () => {
            throw new Error("memory fallback must not fetch");
          }
        });
        bridge = createStorageSyncBridge({ translator });
        started = bridge.start();
        translator.setOnlineEnabled(true);
        translator.setOnlineEnabled(false);
        translator.hydrateCache({ "t:memory": "内存译文" });
        bridge.beginLocalClear();
        cleared = translator.clearCache();
        bridge.stop();
      } catch (error) {
        threw = true;
      }
      check(
        "storage sync: without chrome.storage or onChanged the bridge stays memory-only and still toggles and clears",
        !threw &&
          bridge &&
          started === false &&
          cleared === 1 &&
          translator.getState().onlineEnabled === false &&
          Object.keys(translator.getCacheSnapshot()).length === 0 &&
          translator.peek("memory") === undefined &&
          bridge.isListening() === false,
        threw ? "threw" : `started=${started} cleared=${cleared}`
      );
    }
  }
}

// 也可以单独运行：node tests/test_translation.mjs（不启动 Edge，不访问真实网络）。
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let passed = 0;
  let failed = 0;
  await runTranslationTests((name, condition, detail = "") => {
    if (condition) {
      passed += 1;
      console.log(`PASS  ${name}${detail ? " :: " + detail : ""}`);
    } else {
      failed += 1;
      console.log(`FAIL  ${name}${detail ? " :: " + detail : ""}`);
    }
  });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}
