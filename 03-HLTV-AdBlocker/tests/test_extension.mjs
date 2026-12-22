#!/usr/bin/env node
/*
 * 03 扩展测试。
 *
 * 默认（完整模式）必须找到 Edge、实际跑完浏览器用例才算通过；找不到 Edge 会明确失败。
 * 本地只想跑静态契约与翻译单元回归时，显式使用：
 *     node tests/test_extension.mjs --static-only
 * 或设置环境变量 HLTV_TEST_STATIC_ONLY=1。静态模式会打印被跳过的浏览器用例数，且不计为通过。
 * CI 使用完整模式，并显式设置 HLTV_TEST_REQUIRE_BROWSER=1 与预先检查 Edge。
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runTranslationTests } from "./test_translation.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionRoot = path.resolve(here, "..", "extension");
const fixturePath = path.join(here, "fixtures", "hltv-fixture.html");
const ONLINE_ONLY_TEXT = "This online-only sentence is not covered by the local phrase table.";
const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, "manifest.json"), "utf8"));
const rules = JSON.parse(fs.readFileSync(path.join(extensionRoot, "rules.json"), "utf8"));
const zhSource = fs.readFileSync(path.join(extensionRoot, "zh.js"), "utf8");
const zhCoreSource = fs.readFileSync(path.join(extensionRoot, "zh-core.js"), "utf8");

const EXPECTED_STATIC_CHECKS = 12;
const EXPECTED_UNIT_CHECKS = 41;
const EXPECTED_BROWSER_CHECKS = 26;

const EDGE_START_TIMEOUT_MS = 30000;
const FIXTURE_READY_TIMEOUT_MS = 20000;
const CDP_FETCH_TIMEOUT_MS = 10000;
const CDP_SOCKET_OPEN_TIMEOUT_MS = 10000;
const CDP_REQUEST_TIMEOUT_MS = 15000;
const UI_UPDATE_TIMEOUT_MS = 10000;

const args = process.argv.slice(2);
const truthyEnv = (name) => /^(1|true|yes)$/i.test(process.env[name] || "");
let staticOnly = truthyEnv("HLTV_TEST_STATIC_ONLY");
let requireBrowser = truthyEnv("HLTV_TEST_REQUIRE_BROWSER");

for (const arg of args) {
  if (arg === "--static-only") {
    staticOnly = true;
  } else if (arg === "--require-browser") {
    requireBrowser = true;
  } else if (arg === "--help" || arg === "-h") {
    console.log("Usage: node tests/test_extension.mjs [--static-only | --require-browser]");
    console.log("  (default)          run static + translation unit + Edge/CDP browser checks; Edge is required");
    console.log("  --static-only      run static + translation unit only; browser checks are explicitly skipped");
    console.log("  --require-browser  explicitly require browser checks (fails if combined with --static-only)");
    console.log("Env: HLTV_TEST_STATIC_ONLY=1, HLTV_TEST_REQUIRE_BROWSER=1, EDGE_EXE=<path to msedge.exe>");
    process.exit(0);
  } else {
    console.error(`Unknown argument: ${arg}`);
    console.error("Use --static-only for a local static-only run, or --help for usage.");
    process.exit(2);
  }
}

if (staticOnly && requireBrowser) {
  console.error("Conflicting options: --static-only/HLTV_TEST_STATIC_ONLY cannot be combined with --require-browser/HLTV_TEST_REQUIRE_BROWSER.");
  process.exit(2);
}

let passed = 0;
let failed = 0;
let skipped = 0;
let staticChecksRun = 0;
let browserChecksRun = 0;
let unitChecksRun = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? " :: " + detail : ""}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? " :: " + detail : ""}`);
  }
}

function checkStatic(name, condition, detail = "") {
  staticChecksRun += 1;
  check(name, condition, detail);
}

function checkBrowser(name, condition, detail = "") {
  browserChecksRun += 1;
  check(name, condition, detail);
}

function summary() {
  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
  if (staticOnly) {
    console.log(`MODE static-only: ${skipped} Edge browser checks were NOT run and are NOT counted as passed.`);
  } else {
    console.log(`MODE full (browser required): ${browserChecksRun}/${EXPECTED_BROWSER_CHECKS} Edge browser checks executed.`);
  }
  process.exit(failed === 0 ? 0 : 1);
}

// ---------------------------------------------------------------- Static contract checks
checkStatic("manifest is MV3", manifest.manifest_version === 3);
checkStatic("manifest version is 1.2.1", manifest.version === "1.2.1", manifest.version);
checkStatic("stable extension key is present", typeof manifest.key === "string" && manifest.key.length > 100);
checkStatic("content script is top-frame only", !manifest.content_scripts?.[0]?.all_frames);
checkStatic("only HLTV host permission is declared", JSON.stringify(manifest.host_permissions) === JSON.stringify(["*://*.hltv.org/*"]));
checkStatic("rules.json has declarative rules", Array.isArray(rules) && rules.length > 0, String(rules.length) + " rules");
checkStatic("rules target HLTV pages", rules.every((rule) => JSON.stringify(rule).includes("hltv.org") || JSON.stringify(rule.condition || {}).includes("hltv.org")));
checkStatic(
  "manifest declares storage permission for extension-isolated storage",
  Array.isArray(manifest.permissions) && manifest.permissions.includes("storage"),
  JSON.stringify(manifest.permissions)
);
checkStatic(
  "zh-core.js is loaded before zh.js and exists",
  Array.isArray(manifest.content_scripts?.[0]?.js) &&
    manifest.content_scripts[0].js.includes("zh-core.js") &&
    manifest.content_scripts[0].js.indexOf("zh-core.js") < manifest.content_scripts[0].js.indexOf("zh.js") &&
    fs.existsSync(path.join(extensionRoot, "zh-core.js"))
);
checkStatic(
  "content script never reads/writes translation data through host-page localStorage",
  !/localStorage\.(?:getItem|setItem|clear)\s*\(/.test(zhSource) &&
    /chrome\.storage/.test(zhSource) &&
    zhSource.includes("hltv_zh_cache_v3")
);
checkStatic(
  "content script carries the third-party online-translation disclosure",
  ["第三方", "MyMemory", "发送给", "默认关闭"].every((token) => zhSource.includes(token))
);
checkStatic(
  "zh.js subscribes to chrome.storage.onChanged and syncs settings/cache through the core bridge",
  /chrome\.storage\.onChanged/.test(zhSource) &&
    zhSource.includes("createStorageSyncBridge") &&
    zhSource.includes("storageSync.start()") &&
    zhSource.includes("beginLocalClear") &&
    zhSource.includes("isApplyingRemote") &&
    zhSource.includes("stampCache") &&
    zhCoreSource.includes("createStorageSyncBridge") &&
    /onChanged\.addListener/.test(zhCoreSource)
);
if (staticChecksRun !== EXPECTED_STATIC_CHECKS) {
  console.log(`FAIL  static check count mismatch :: ran ${staticChecksRun}/${EXPECTED_STATIC_CHECKS}`);
  failed += 1;
}

// ---------------------------------------------------------------- Translation unit regression (no Edge, no real MyMemory)
console.log("\n# Translation unit regression (synthetic fetch / loopback HTTP only)");
try {
  await runTranslationTests((name, condition, detail) => {
    unitChecksRun += 1;
    check(name, condition, detail);
  });
} catch (error) {
  failed += 1;
  console.log(`FAIL  translation unit suite crashed :: ${error.stack || error.message}`);
}
if (unitChecksRun !== EXPECTED_UNIT_CHECKS) {
  failed += 1;
  console.log(`FAIL  translation unit check count mismatch :: ran ${unitChecksRun}/${EXPECTED_UNIT_CHECKS}`);
}

if (staticOnly) {
  skipped += EXPECTED_BROWSER_CHECKS;
  console.log(`\nSKIP  Edge browser checks (${EXPECTED_BROWSER_CHECKS}) were NOT run: --static-only / HLTV_TEST_STATIC_ONLY is set.`);
  console.log("      Browser checks are not counted as passed; use the default mode or CI to run them.");
  summary();
}

// ---------------------------------------------------------------- Edge / CDP browser fixture
const explicitEdge = process.env.EDGE_EXE;
const edgeCandidates = explicitEdge
  ? [explicitEdge]
  : [
      process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
    ].filter(Boolean);
const edge = edgeCandidates.find((candidate) => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
});

if (!edge) {
  failed += 1;
  console.log("FAIL  Microsoft Edge is required for the browser fixture but was not found.");
  console.log(`      Checked: ${edgeCandidates.length ? edgeCandidates.join(" | ") : "(no candidates)"}`);
  console.log("      Set EDGE_EXE to msedge.exe, or use --static-only / HLTV_TEST_STATIC_ONLY=1 for an explicit local static-only run.");
  console.log(`      Browser checks executed: 0/${EXPECTED_BROWSER_CHECKS}. CI must never use static-only mode.`);
  summary();
}

const html = fs.readFileSync(fixturePath, "utf8");
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const serverPort = server.address().port;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hltv-adb-ci-"));
const url = `http://hltv.org:${serverPort}/fixture.html`;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const edgeArgs = [
  "--headless=new",
  "--no-sandbox",
  "--disable-gpu",
  "--disable-gpu-sandbox",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--metrics-recording-only",
  "--no-first-run",
  "--no-default-browser-check",
  "--no-proxy-server",
  "--remote-debugging-port=0",
  `--user-data-dir=${profile}`,
  `--load-extension=${extensionRoot}`,
  "--host-resolver-rules=MAP hltv.org 127.0.0.1, MAP api.mymemory.translated.net 127.0.0.1",
  "about:blank"
];

const devtoolsFile = path.join(profile, "DevToolsActivePort");
const child = spawn(edge, edgeArgs, { stdio: "ignore", windowsHide: true });
let childError = null;
let childExit = null;
child.on("error", (error) => {
  childError = error;
});
child.on("exit", (code, signal) => {
  childExit = { code, signal };
});

function stopEdge() {
  if (!child.pid) {
    return;
  }
  try {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      timeout: 10000,
      windowsHide: true
    });
  } catch {
    // The process may already be gone; child.kill() below is best effort.
  }
  try {
    child.kill();
  } catch {
    // ignore
  }
}

async function fetchJsonWithDeadline(targetUrl, timeoutMs, label, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(targetUrl, { ...init, signal: controller.signal });
    if (!response.ok) {
      throw new Error(`${label}: HTTP ${response.status}`);
    }
    return await response.json();
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error(`${label} timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readTargets(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      return await fetchJsonWithDeadline(`http://127.0.0.1:${port}/json`, Math.min(3000, Math.max(500, deadline - Date.now())), "CDP /json");
    } catch (error) {
      lastError = error;
      await delay(150);
    }
  }
  throw lastError || new Error("CDP /json was not reachable before the deadline");
}

async function openCdpSocket(socketUrl, timeoutMs) {
  const ws = new WebSocket(socketUrl);
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("error", onError);
      if (error) {
        try { ws.close(); } catch { /* ignore */ }
        reject(error);
      } else {
        resolve();
      }
    };
    const onOpen = () => finish();
    const onError = () => finish(new Error("CDP WebSocket failed to open"));
    const timer = setTimeout(() => finish(new Error(`CDP WebSocket open timed out after ${timeoutMs}ms`)), timeoutMs);
    ws.addEventListener("open", onOpen, { once: true });
    ws.addEventListener("error", onError, { once: true });
  });
  return ws;
}

function createCdpClient(ws, requestTimeoutMs) {
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  let socketClosed = false;

  ws.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const waiter = pending.get(message.id);
      if (!waiter) {
        return;
      }
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) {
        waiter.reject(new Error(`CDP ${waiter.method} failed: ${message.error.message || JSON.stringify(message.error)}`));
      } else {
        waiter.resolve(message.result);
      }
      return;
    }
    for (const listener of listeners) {
      try {
        listener(message);
      } catch {
        // A listener must never break CDP response handling.
      }
    }
  });

  ws.addEventListener("close", () => {
    socketClosed = true;
    for (const [id, waiter] of pending) {
      pending.delete(id);
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`CDP connection closed before ${waiter.method} responded`));
    }
  });

  function send(method, params = {}, timeoutMs = requestTimeoutMs) {
    return new Promise((resolve, reject) => {
      if (socketClosed || ws.readyState !== 1) {
        reject(new Error(`CDP socket is not open for ${method}`));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer, method });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  function onEvent(listener) {
    listeners.push(listener);
  }

  return { send, onEvent, pendingCount: () => pending.size };
}

let dom = "";
let browserError = null;
let ws = null;
let tab2ws = null;
let cdp = null;
let debugProbe = null;

try {
  let devtoolsPort = "";
  const startDeadline = Date.now() + EDGE_START_TIMEOUT_MS;
  while (Date.now() < startDeadline) {
    if (fs.existsSync(devtoolsFile)) {
      try {
        const content = fs.readFileSync(devtoolsFile, "utf8").trim().split(/\r?\n/)[0];
        if (content) {
          devtoolsPort = content;
          break;
        }
      } catch {
        // Edge may still be writing the file; retry until the deadline.
      }
    }
    if (childError) {
      throw new Error(`failed to launch Edge: ${childError.message}`);
    }
    if (childExit) {
      throw new Error(`Edge exited before opening DevTools (code=${childExit.code}, signal=${childExit.signal})`);
    }
    await delay(100);
  }
  if (!devtoolsPort) {
    throw new Error(`DevToolsActivePort was not created within ${EDGE_START_TIMEOUT_MS}ms`);
  }

  const targets = await readTargets(devtoolsPort, CDP_FETCH_TIMEOUT_MS);
  const page = Array.isArray(targets) ? targets.find((target) => target.type === "page") : null;
  if (!page || !page.webSocketDebuggerUrl) {
    throw new Error("no page target with a webSocketDebuggerUrl");
  }

  ws = await openCdpSocket(page.webSocketDebuggerUrl, CDP_SOCKET_OPEN_TIMEOUT_MS);
  cdp = createCdpClient(ws, CDP_REQUEST_TIMEOUT_MS);

  const mymemoryAttempts = [];
  const syntheticQueries = [];
  const requestUrls = [];
  let syntheticOnlineMode = false;
  cdp.onEvent((message) => {
    if (message.method === "Network.requestWillBeSent" && message.params?.request?.url) {
      requestUrls.push(message.params.request.url);
    }
    if (message.method === "Fetch.requestPaused") {
      const request = message.params?.request;
      const requestUrl = request?.url || "";
      if (/mymemory\.translated\.net/i.test(requestUrl)) {
        mymemoryAttempts.push(requestUrl);
        let parsed = null;
        try {
          parsed = new URL(requestUrl);
        } catch {
          parsed = null;
        }
        const q = parsed ? (parsed.searchParams.get("q") || "") : "";
        syntheticQueries.push({
          q,
          langpair: parsed ? (parsed.searchParams.get("langpair") || "") : ""
        });
        if (syntheticOnlineMode) {
          // 合成 HTTP 替身：不访问真实 MyMemory，只验证扩展自己的请求构造、响应解析与缓存。
          const payload = {
            responseStatus: 200,
            responseData: { translatedText: "SYNTHETIC:" + q },
            responseDetails: ""
          };
          cdp.send("Fetch.fulfillRequest", {
            requestId: message.params.requestId,
            responseCode: 200,
            responseHeaders: [
              { name: "Content-Type", value: "application/json; charset=utf-8" },
              { name: "Access-Control-Allow-Origin", value: "*" }
            ],
            body: Buffer.from(JSON.stringify(payload), "utf8").toString("base64")
          }).catch(() => {});
        } else {
          // 测试绝不访问真实 MyMemory：开关关闭时若有请求出现，直接拦截并让断言失败。
          cdp.send("Fetch.failRequest", {
            requestId: message.params.requestId,
            errorReason: "BlockedByClient"
          }).catch(() => {});
        }
      } else {
        cdp.send("Fetch.continueRequest", { requestId: message.params.requestId }).catch(() => {});
      }
    }
  });

  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Fetch.enable", {
    patterns: [{ urlPattern: "*mymemory.translated.net*", requestStage: "Request" }]
  });

  const evaluate = async (expression) => {
    const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(`Runtime.evaluate exception: ${result.exceptionDetails.text || "unknown"}`);
    }
    return result.result ? result.result.value : undefined;
  };

  const waitForExpression = async (expression, timeoutMs, label) => {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(expression)) {
          return;
        }
      } catch (error) {
        lastError = error;
      }
      await delay(100);
    }
    throw new Error(`${label} timed out after ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ""}`);
  };

  const fixtureReadyExpression = `(() => {
    const watermark = document.getElementById("hltv-adblocker-watermark");
    const host = document.getElementById("hltv-zh-settings");
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const clear = document.getElementById("hltv-zh-clear-cache");
    const lines = Array.from(document.querySelectorAll(".hltv-zh-translation")).map((el) => el.textContent || "");
    return !!(watermark && host && toggle && clear &&
      lines.some((text) => text === "参考翻译：尽力了") &&
      lines.some((text) => text.includes("PARIVISION战胜LVG") && text.includes("Stage 2")) &&
      lines.some((text) => text.includes("Imperial战胜Wildcard") && text.includes("Stage 2")) &&
      document.querySelectorAll('[data-hltv-zh-line="1"]').length >= 3);
  })()`;

  const probeUiExpression = `(() => {
    const host = document.getElementById("hltv-zh-settings");
    if (!host) return { present: false };
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const clear = document.getElementById("hltv-zh-clear-cache");
    const note = host.querySelector(".hltv-zh-settings-note");
    const status = document.getElementById("hltv-zh-settings-status");
    const rect = host.getBoundingClientRect();
    const style = getComputedStyle(host);
    return {
      present: true,
      togglePresent: !!toggle,
      toggleType: toggle ? toggle.type : "",
      toggleChecked: toggle ? !!toggle.checked : null,
      toggleLabel: toggle && toggle.closest("label") ? toggle.closest("label").textContent.replace(/\\s+/g, " ").trim() : "",
      clearPresent: !!clear,
      clearText: clear ? (clear.textContent || "").trim() : "",
      note: note ? (note.textContent || "").replace(/\\s+/g, " ").trim() : "",
      status: status ? (status.textContent || "").trim() : "",
      visible: style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0,
      position: style.position,
      zIndex: style.zIndex
    };
  })()`;

  const navigateAndWait = async () => {
    const navigation = await cdp.send("Page.navigate", { url });
    if (navigation && navigation.errorText) {
      throw new Error(`Page.navigate failed: ${navigation.errorText}`);
    }
    await waitForExpression(fixtureReadyExpression, FIXTURE_READY_TIMEOUT_MS, "fixture readiness");
  };

  debugProbe = async () => ({
    ui: await evaluate(probeUiExpression),
    lines: await evaluate(`Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).map((el) => el.textContent || "")`),
    attempts: mymemoryAttempts.slice(),
    queries: syntheticQueries.slice(),
    mymemoryNetworkRequests: requestUrls.filter((requestUrl) => /mymemory\.translated\.net/i.test(requestUrl))
  });

  await navigateAndWait();
  dom = await evaluate("document.documentElement.outerHTML");

  // ------------------------------------------------------------ existing 11 DOM checks
  checkBrowser("HLTV logo container is kept", dom.includes('class="logoCon"') && !/class="logoCon"[^>]*style="[^"]*display:\s*none/.test(dom));
  checkBrowser("partner link is hidden", /data-hl-ad="1"[^>]*href="\/out2\/partner"|href="\/out2\/partner"[^>]*data-hl-ad="1"/.test(dom));
  checkBrowser("ad element is hidden", dom.includes('data-hl-ad="1"'));
  checkBrowser("betting/odds section is kept", dom.includes("Odds 1.85") && !/class="betting"[^>]*style="[^"]*display:\s*none/.test(dom));
  checkBrowser("comment is translated", dom.includes("参考翻译：尽力了"));
  checkBrowser("login prompt is not translated", !dom.includes("参考翻译：登录") && !dom.includes("参考翻译：Login"));
  checkBrowser("dispatch headline is fixed", dom.includes("PARIVISION战胜LVG，晋级Stage 2"));
  checkBrowser("outlast headline is fixed", dom.includes("Imperial战胜Wildcard，晋级Stage 2"));
  checkBrowser("olofmeister nickname is added", dom.includes("（奥拉夫）"));
  checkBrowser("watermark is present in top page", dom.includes('id="hltv-adblocker-watermark"') && dom.includes("by cbd"));
  checkBrowser("translated ad-like text is not hidden", dom.includes('id="keep-translation"') && !/id="keep-translation"[^>]*style="[^"]*display:\s*none/.test(dom));

  // ------------------------------------------------------------ privacy UI and storage checks
  const ui = await evaluate(probeUiExpression);
  checkBrowser(
    "visible translation settings panel is rendered in the page",
    ui && ui.present && ui.visible && ui.position === "fixed",
    ui ? `position=${ui.position} zIndex=${ui.zIndex}` : "no probe"
  );
  checkBrowser(
    "online translation toggle is a visible checkbox that is off by default",
    ui && ui.togglePresent && ui.toggleType === "checkbox" && ui.toggleChecked === false &&
      ui.toggleLabel.includes("允许在线翻译") && ui.toggleLabel.includes("默认关闭"),
    ui ? `label=${ui.toggleLabel}` : "no probe"
  );
  checkBrowser(
    "UI disclosure says text is sent to third-party MyMemory and no request is made when off",
    ui && ui.note.includes("第三方") && ui.note.includes("MyMemory") &&
      ui.note.includes("api.mymemory.translated.net") && ui.note.includes("发送给") &&
      ui.note.includes("关闭时不发起翻译请求"),
    ui ? ui.note : "no probe"
  );
  checkBrowser(
    "clear-cache control is visible and labelled",
    ui && ui.clearPresent && ui.clearText === "清除翻译缓存",
    ui ? ui.clearText : "no probe"
  );

  const localStorageProbe = await evaluate(`(() => ({
    keys: Object.keys(localStorage),
    legacy: localStorage.getItem("hltv_zh_cache_v2"),
    current: localStorage.getItem("hltv_zh_cache_v3")
  }))()`);
  checkBrowser(
    "translation cache is absent from the host-page localStorage (kept in extension storage)",
    localStorageProbe && localStorageProbe.legacy === null && localStorageProbe.current === null &&
      localStorageProbe.keys.every((key) => !key.startsWith("hltv_zh")),
    localStorageProbe ? `keys=${JSON.stringify(localStorageProbe.keys)}` : "no probe"
  );
  const initialMymemoryRequests = mymemoryAttempts.length;
  const initialHostRequests = requestUrls.filter((requestUrl) => /mymemory\.translated\.net/i.test(requestUrl));
  checkBrowser(
    "no MyMemory request is attempted while the online toggle is off (local phrases only)",
    initialMymemoryRequests === 0 && initialHostRequests.length === 0,
    `paused=${initialMymemoryRequests} network=${initialHostRequests.length}`
  );

  // 旧版把缓存写在宿主页 localStorage。这里故意写入一个旧键，刷新后应被清理且不再读取。
  await evaluate(`localStorage.setItem("hltv_zh_cache_v2", JSON.stringify({ "t:poison": "poisoned" })); true`);
  await cdp.send("Page.reload");
  await waitForExpression(fixtureReadyExpression, FIXTURE_READY_TIMEOUT_MS, "fixture readiness after reload");
  const legacyAfterReload = await evaluate(`localStorage.getItem("hltv_zh_cache_v2")`);
  checkBrowser(
    "legacy shared-localStorage cache (v2) is removed on page start",
    legacyAfterReload === null,
    legacyAfterReload === null ? "removed" : `still present: ${legacyAfterReload}`
  );

  // 清缓存：点击按钮后清空内存/扩展存储缓存并重建当前页面的本地词表翻译，不发起在线请求。
  await evaluate(`document.getElementById("hltv-zh-clear-cache").click(); true`);
  await waitForExpression(`(() => {
    const host = document.getElementById("hltv-zh-settings");
    const status = host ? host.querySelector("#hltv-zh-settings-status") : null;
    const lines = Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).map((el) => el.textContent || "");
    return !!(status && /^已清除 \\d+ 条翻译缓存。$/.test((status.textContent || "").trim()) &&
      lines.some((text) => text === "参考翻译：尽力了") &&
      lines.some((text) => text.includes("PARIVISION战胜LVG")) &&
      lines.some((text) => text.includes("Imperial战胜Wildcard")));
  })()`, UI_UPDATE_TIMEOUT_MS, "clear-cache action");
  const afterClear = await evaluate(probeUiExpression);
  checkBrowser(
    "clear-cache entry reports how many entries were cleared and local translations are rebuilt without a request",
    afterClear && /^已清除 \d+ 条翻译缓存。$/.test(afterClear.status) &&
      mymemoryAttempts.length === 0,
    afterClear ? `status=${afterClear.status} attempts=${mymemoryAttempts.length}` : "no probe"
  );

  // 开启开关：未知评论通过 CDP Fetch 域截获并返回合成响应，绝不访问真实 MyMemory。
  syntheticOnlineMode = true;
  await evaluate(`document.getElementById("hltv-zh-online-toggle").click(); true`);
  await waitForExpression(`(() => {
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const status = document.getElementById("hltv-zh-settings-status");
    const lines = Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).map((el) => el.textContent || "");
    return !!(toggle && toggle.checked === true && status && (status.textContent || "").includes("已开启在线翻译") &&
      lines.some((text) => text.includes("SYNTHETIC:This online-only sentence")));
  })()`, UI_UPDATE_TIMEOUT_MS, "online toggle on and synthetic translation");
  const enabledUi = await evaluate(probeUiExpression);
  checkBrowser(
    "online toggle can be enabled and shows the opt-in notice",
    enabledUi && enabledUi.toggleChecked === true && enabledUi.status.includes("已开启在线翻译"),
    enabledUi ? `status=${enabledUi.status}` : "no probe"
  );
  const syntheticLine = await evaluate(`(() => {
    const lines = Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).map((el) => el.textContent || "");
    return lines.find((text) => text.includes("SYNTHETIC:This online-only sentence")) || "";
  })()`);
  const firstQuery = syntheticQueries[0] || { q: "", langpair: "" };
  const expectedSyntheticLine = "参考翻译：SYNTHETIC:" + ONLINE_ONLY_TEXT;
  checkBrowser(
    "enabling online translation sends the unknown comment once to the synthetic MyMemory endpoint and renders it",
    mymemoryAttempts.length === 1 && syntheticQueries.length === 1 &&
      firstQuery.q === ONLINE_ONLY_TEXT && firstQuery.langpair === "en|zh-CN" &&
      Buffer.byteLength(firstQuery.q, "utf8") <= 500 &&
      syntheticLine === expectedSyntheticLine,
    `attempts=${mymemoryAttempts.length} qBytes=${Buffer.byteLength(firstQuery.q, "utf8")} line=${JSON.stringify(syntheticLine)}`
  );

  await cdp.send("Page.reload");
  await waitForExpression(fixtureReadyExpression, FIXTURE_READY_TIMEOUT_MS, "fixture readiness after enabling toggle");
  await waitForExpression(
    `Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).some((el) => (el.textContent || "").includes("SYNTHETIC:This online-only sentence"))`,
    UI_UPDATE_TIMEOUT_MS,
    "cached synthetic translation after reload"
  );
  const persistedEnabled = await evaluate(probeUiExpression);
  checkBrowser(
    "enabled toggle and successful translation cache persist across reload without a new MyMemory request",
    persistedEnabled && persistedEnabled.toggleChecked === true && mymemoryAttempts.length === 1,
    persistedEnabled ? `checked=${persistedEnabled.toggleChecked} attempts=${mymemoryAttempts.length}` : "no probe"
  );

  await evaluate(`document.getElementById("hltv-zh-online-toggle").click(); true`);
  await waitForExpression(`(() => {
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const status = document.getElementById("hltv-zh-settings-status");
    return !!(toggle && toggle.checked === false && status && (status.textContent || "").includes("已关闭在线翻译"));
  })()`, UI_UPDATE_TIMEOUT_MS, "online toggle off");
  await cdp.send("Page.reload");
  await waitForExpression(fixtureReadyExpression, FIXTURE_READY_TIMEOUT_MS, "fixture readiness after disabling toggle");
  const persistedDisabled = await evaluate(probeUiExpression);
  checkBrowser(
    "disabling the online toggle persists the opt-out across reload",
    persistedDisabled && persistedDisabled.toggleChecked === false && mymemoryAttempts.length === 1,
    persistedDisabled ? `checked=${persistedDisabled.toggleChecked} attempts=${mymemoryAttempts.length}` : "no probe"
  );
  const cachedSyntheticWhileOff = await evaluate(`Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).some((el) => (el.textContent || "").includes("SYNTHETIC:This online-only sentence"))`);
  checkBrowser(
    "the persisted online translation is still rendered from extension storage after reload while online is off",
    cachedSyntheticWhileOff === true && mymemoryAttempts.length === 1,
    `cached=${cachedSyntheticWhileOff} attempts=${mymemoryAttempts.length}`
  );
  // ------------------------------------------------------------ real cross-tab sync (isolated profile, real chrome.storage.onChanged)
  // 第一个标签页重新打开开关（缓存里已有 SYNTHETIC 译文，所以不会发新请求）。
  await evaluate(`document.getElementById("hltv-zh-online-toggle").click(); true`);
  await waitForExpression(`(() => {
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const lines = Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).map((el) => el.textContent || "");
    return !!(toggle && toggle.checked === true && lines.some((text) => text.includes("SYNTHETIC:This online-only sentence")));
  })()`, UI_UPDATE_TIMEOUT_MS, "re-enable online before opening the second tab");
  await delay(300);
  const openedTab = await fetchJsonWithDeadline(
    `http://127.0.0.1:${devtoolsPort}/json/new?about:blank`,
    CDP_FETCH_TIMEOUT_MS,
    "CDP second tab",
    { method: "PUT" }
  );
  if (!openedTab || !openedTab.webSocketDebuggerUrl) {
    throw new Error("second tab target has no webSocketDebuggerUrl");
  }
  tab2ws = await openCdpSocket(openedTab.webSocketDebuggerUrl, CDP_SOCKET_OPEN_TIMEOUT_MS);
  const tab2 = createCdpClient(tab2ws, CDP_REQUEST_TIMEOUT_MS);
  const tab2Mymemory = [];
  tab2.onEvent((message) => {
    if (message.method === "Fetch.requestPaused") {
      const requestUrl = message.params?.request?.url || "";
      if (/mymemory\.translated\.net/i.test(requestUrl)) {
        // 第二个标签页绝不允许访问真实 MyMemory；一旦出现请求就拦截并计入失败。
        tab2Mymemory.push(requestUrl);
        tab2.send("Fetch.failRequest", { requestId: message.params.requestId, errorReason: "BlockedByClient" }).catch(() => {});
      } else {
        tab2.send("Fetch.continueRequest", { requestId: message.params.requestId }).catch(() => {});
      }
    }
  });
  await tab2.send("Page.enable");
  await tab2.send("Runtime.enable");
  await tab2.send("Fetch.enable", {
    patterns: [{ urlPattern: "*mymemory.translated.net*", requestStage: "Request" }]
  });
  const evaluateTab2 = async (expression) => {
    const result = await tab2.send("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(`second tab evaluate exception: ${result.exceptionDetails.text || "unknown"}`);
    }
    return result.result ? result.result.value : undefined;
  };
  const waitForTab2 = async (expression, timeoutMs, label) => {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        if (await evaluateTab2(expression)) {
          return;
        }
      } catch (error) {
        lastError = error;
      }
      await delay(100);
    }
    throw new Error(`${label} timed out after ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ""}`);
  };
  const tab2Navigation = await tab2.send("Page.navigate", { url });
  if (tab2Navigation && tab2Navigation.errorText) {
    throw new Error(`second tab Page.navigate failed: ${tab2Navigation.errorText}`);
  }
  await waitForTab2(`(() => {
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const lines = Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).map((el) => el.textContent || "");
    return !!(toggle && toggle.checked === true &&
      lines.some((text) => text.includes("SYNTHETIC:This online-only sentence")) &&
      lines.some((text) => text === "参考翻译：尽力了"));
  })()`, FIXTURE_READY_TIMEOUT_MS, "second tab readiness");
  checkBrowser(
    "a second tab in the same profile reuses the shared opt-in state and cached translation without a MyMemory request",
    tab2Mymemory.length === 0 && mymemoryAttempts.length === 1,
    `secondTabRequests=${tab2Mymemory.length} firstTabAttempts=${mymemoryAttempts.length}`
  );

  // 第一个标签页关闭开关：真实 chrome.storage.onChanged 让第二个标签页也关闭。
  await evaluate(`document.getElementById("hltv-zh-online-toggle").click(); true`);
  await waitForTab2(`(() => {
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const status = document.getElementById("hltv-zh-settings-status");
    return !!(toggle && toggle.checked === false && status && (status.textContent || "").includes("在线翻译已关闭"));
  })()`, UI_UPDATE_TIMEOUT_MS, "second tab follows online opt-out");

  // 第一个标签页清缓存：第二个标签页清空本地缓存、重建本地词表翻译，SYNTHETIC 缓存行消失。
  await evaluate(`document.getElementById("hltv-zh-clear-cache").click(); true`);
  await waitForTab2(`(() => {
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const lines = Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).map((el) => el.textContent || "");
    return !!(toggle && toggle.checked === false &&
      !lines.some((text) => text.includes("SYNTHETIC:This online-only sentence")) &&
      lines.some((text) => text === "参考翻译：尽力了") &&
      lines.some((text) => text.includes("PARIVISION战胜LVG")) &&
      lines.some((text) => text.includes("Imperial战胜Wildcard")));
  })()`, UI_UPDATE_TIMEOUT_MS, "second tab follows cache clear");
  const tab2AfterClear = await evaluateTab2(`(() => {
    const toggle = document.getElementById("hltv-zh-online-toggle");
    const lines = Array.from(document.querySelectorAll('[data-hltv-zh-line="1"]')).map((el) => el.textContent || "");
    return { checked: !!(toggle && toggle.checked), lines };
  })()`);
  checkBrowser(
    "disabling online and clearing cache in one tab reach another tab through chrome.storage.onChanged",
    tab2AfterClear && tab2AfterClear.checked === false &&
      !tab2AfterClear.lines.some((text) => text.includes("SYNTHETIC:This online-only sentence")) &&
      tab2AfterClear.lines.some((text) => text === "参考翻译：尽力了") &&
      tab2AfterClear.lines.some((text) => text.includes("PARIVISION战胜LVG")) &&
      tab2AfterClear.lines.some((text) => text.includes("Imperial战胜Wildcard")) &&
      tab2Mymemory.length === 0 && mymemoryAttempts.length === 1,
    `secondTabChecked=${tab2AfterClear && tab2AfterClear.checked} secondTabSynthetic=${tab2AfterClear && tab2AfterClear.lines.some((text) => text.includes("SYNTHETIC:"))} secondTabMyMemory=${tab2Mymemory.length} firstTabAttempts=${mymemoryAttempts.length}`
  );
  try {
    await tab2.send("Page.close");
  } catch {
    // Page.close may close the socket before it answers.
  }
  tab2ws.close();
  tab2ws = null;

  ws.close();
  ws = null;
} catch (error) {
  browserError = error;
  failed += 1;
  console.log(`FAIL  Edge fixture run :: ${error.message}`);
  if (debugProbe) {
    try {
      console.log(`DEBUG  state :: ${JSON.stringify(await debugProbe())}`);
    } catch (probeError) {
      console.log(`DEBUG  state unavailable :: ${probeError.message}`);
    }
  }
} finally {
  try {
    if (ws) {
      ws.close();
    }
  } catch {
    // ignore
  }
  try {
    if (tab2ws) {
      tab2ws.close();
    }
  } catch {
    // ignore
  }
  stopEdge();
  try {
    server.closeAllConnections?.();
  } catch {
    // ignore
  }
  await new Promise((resolve) => server.close(() => resolve()));
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Edge may still hold the profile briefly; the temp directory is safe to leave behind.
  }
}

if (!browserError && browserChecksRun !== EXPECTED_BROWSER_CHECKS) {
  failed += 1;
  console.log(`FAIL  browser check count mismatch :: ran ${browserChecksRun}/${EXPECTED_BROWSER_CHECKS}; browser fixture did not complete all checks`);
}

summary();
