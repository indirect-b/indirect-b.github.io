/* Crypto HQ Mini App — group command center logic.
 *
 * Data comes from two places, and the app never mixes them up:
 * - The token pulse is fetched LIVE by this app from the Dexscreener /
 *   CoinGecko public APIs (no keys). Nothing about the price is cached
 *   from the bot.
 * - Group numbers (health, watch log, holders, raffle, settings) come
 *   from a snapshot the bot encoded into the WebApp URL (?data=...).
 *   They are the bot's real database numbers at open time — the app
 *   labels them with the snapshot time and never invents a value.
 *
 * Admin changes are collected as pending changes and sent to the bot
 * in ONE payload via Telegram sendData (the MainButton). The bot
 * re-checks every value server-side (see webapp_admin.py) — the
 * client can never change a price, a setting outside the whitelist,
 * or a group it is not an admin of.
 *
 * sendData only works when the app was launched from a reply-keyboard
 * button. From an inline button or the menu button it throws — the
 * app detects that launch (initData carries a query_id there) and
 * never pretends to send: it shows a notice, and for a price alert
 * it offers a deep link (t.me/<bot>?start=alert_<price>) that the
 * bot handles as /start. Swallowing the sendData error and closing
 * the app used to make "Set alert" silently do nothing (live bug,
 * 6 Dec 2026).
 */

"use strict";

/* ---------- Constants ---------- */

var TOGGLES = [
  { key: "verification_enabled", label: "Verification", desc: "New members prove they are human" },
  { key: "link_filter_enabled", label: "Link filter", desc: "Delete links from new members" },
  { key: "flood_filter_enabled", label: "Flood filter", desc: "Rate-limit fast posters" },
  { key: "spam_filter_enabled", label: "Spam filter", desc: "Block known spam phrases" },
  { key: "whale_alerts_enabled", label: "Whale alerts", desc: "Post when trading activity spikes" },
  { key: "gate_required", label: "Holder-only chat", desc: "Only verified holders can post" },
  { key: "pulse_enabled", label: "Market Pulse", desc: "Daily digest, posted by the bot" },
];

var FLOOD_LIMITS = [3, 5, 10];
var LOCKDOWN_MINUTES = [0, 30, 60]; // 0 = until lifted
var DEXSCREENER_BASE = "https://api.dexscreener.com/latest";
var COINGECKO_BASE = "https://api.coingecko.com/api/v3";

/* ---------- Pure formatting ---------- */

function money(n) {
  return "$" + Number(n).toLocaleString("en-US");
}

function fmtPrice(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  if (n >= 1000) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (n >= 1) return "$" + n.toFixed(2);
  return "$" + n.toFixed(6);
}

function fmtChange(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
}

function fmtCompact(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + Math.round(n);
}

function fmtCount(n) {
  return Number(n).toLocaleString("en-US");
}

function relativeTime(ts, nowSec) {
  var now = nowSec || Math.floor(Date.now() / 1000);
  var diff = now - ts;
  if (diff < 0) diff = 0;
  if (diff < 60) return "just now";
  if (diff < 3600) return Math.floor(diff / 60) + "m ago";
  if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
  return Math.floor(diff / 86400) + "d ago";
}

function timeOfDay(ts) {
  var d = new Date(ts * 1000);
  var h = d.getHours();
  var m = d.getMinutes();
  return (h < 10 ? "0" + h : h) + ":" + (m < 10 ? "0" + m : m);
}

/* ---------- Wallet / contract validation (mirrors gating.py) ---------- */

var BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function validateContract(address) {
  if (typeof address !== "string") return null;
  var a = address.trim();
  if (!a) return null;
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return { address: a, chain: "evm" };
  if (a.length >= 32 && a.length <= 44) {
    for (var i = 0; i < a.length; i++) {
      if (BASE58.indexOf(a[i]) === -1) return null;
    }
    return { address: a, chain: "solana" };
  }
  return null;
}

/* ---------- Price parsing (mirrors price.py / onchain.py) ---------- */

function parseDexscreener(data) {
  var pairs = data && data.pairs;
  if (!pairs || !pairs.length) return null;
  var best = pairs[0];
  for (var i = 1; i < pairs.length; i++) {
    var liq = (pairs[i].liquidity && pairs[i].liquidity.usd) || 0;
    var bestLiq = (best.liquidity && best.liquidity.usd) || 0;
    if (liq > bestLiq) best = pairs[i];
  }
  var price = best.priceUsd != null ? Number(best.priceUsd) : null;
  if (price != null && !isFinite(price)) price = null;
  var txns = (best.txns && best.txns.h24) || {};
  var volume = (best.volume && best.volume.h24) || null;
  var pc = best.priceChange || {};
  var momentum = [
    { label: "5m", value: typeof pc.m5 === "number" ? pc.m5 : null },
    { label: "1h", value: typeof pc.h1 === "number" ? pc.h1 : null },
    { label: "6h", value: typeof pc.h6 === "number" ? pc.h6 : null },
    { label: "24h", value: typeof pc.h24 === "number" ? pc.h24 : null },
  ];
  return {
    source: "Dexscreener",
    name: (best.baseToken && best.baseToken.name) || null,
    symbol: ((best.baseToken && best.baseToken.symbol) || "").toUpperCase(),
    price_usd: price,
    change_24h: typeof pc.h24 === "number" ? pc.h24 : null,
    volume_usd: volume != null ? Number(volume) : null,
    buys: typeof txns.buys === "number" ? txns.buys : null,
    sells: typeof txns.sells === "number" ? txns.sells : null,
    liquidity_usd: (best.liquidity && best.liquidity.usd) || null,
    dex: best.dexId || null,
    chain: best.chainId || null,
    pair_url: best.url || null,
    momentum: momentum,
  };
}

function parseCoingecko(items) {
  if (!items || !items.length) return null;
  var d = items[0];
  return {
    source: "CoinGecko",
    name: d.name || null,
    symbol: (d.symbol || "").toUpperCase(),
    price_usd: typeof d.current_price === "number" ? d.current_price : null,
    change_24h: typeof d.price_change_percentage_24h === "number"
      ? d.price_change_percentage_24h : null,
    volume_usd: typeof d.total_volume === "number" ? d.total_volume : null,
    buys: null,
    sells: null,
    liquidity_usd: null,
    dex: null,
    chain: null,
    pair_url: null,
    momentum: [
      { label: "5m", value: null },
      { label: "1h", value: null },
      { label: "6h", value: null },
      { label: "24h", value: typeof d.price_change_percentage_24h === "number"
        ? d.price_change_percentage_24h : null },
    ],
  };
}

/* Momentum bars: each bar is the % change over its own window (5m / 1h /
 * 6h / 24h). They are NOT a price series — the labels say so. */
function momentumBars(info) {
  if (!info || !info.momentum) return [];
  return info.momentum.filter(function (m) { return typeof m.value === "number"; });
}

/* ---------- Snapshot (bot -> app, ?data=<base64url>) ---------- */

function decodeSnapshot(encoded) {
  if (typeof encoded !== "string" || !encoded) return null;
  try {
    var b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    var raw;
    if (typeof atob !== "undefined") {
      raw = decodeURIComponent(
        Array.prototype.map.call(atob(b64), function (c) {
          return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
        }).join("")
      );
    } else if (typeof Buffer !== "undefined") {
      raw = Buffer.from(b64, "base64").toString("utf-8");
    } else {
      return null;
    }
    var data = JSON.parse(raw);
    if (!data || typeof data !== "object" || data.v !== 1) return null;
    return data;
  } catch (e) {
    return null;
  }
}

function snapshotFromURL(search) {
  if (typeof search !== "string") return null;
  var m = /(?:^|[?&])data=([^&]+)/.exec(search);
  if (!m) return null;
  try {
    return decodeSnapshot(decodeURIComponent(m[1]));
  } catch (e) {
    return null;
  }
}

/* ---------- Payload (app -> bot, sendData) ---------- */

function buildPayload(pending, chatId) {
  var payload = { version: 1, kind: "hq", chat_id: chatId };
  var changed = 0;
  if (pending.settings && Object.keys(pending.settings).length) {
    payload.settings = pending.settings;
    changed += Object.keys(pending.settings).length;
  }
  if (pending.floodLimit != null) {
    payload.flood_limit = pending.floodLimit;
    changed += 1;
  }
  if (pending.lockdown) {
    payload.lockdown = pending.lockdown;
    changed += 1;
  }
  if (pending.pulseNow) {
    payload.pulse_now = true;
    changed += 1;
  }
  if (pending.raffle) {
    payload.raffle = pending.raffle;
    changed += 1;
  }
  if (pending.alert) {
    payload.alert = pending.alert;
    changed += 1;
  }
  if (!changed) return null;
  payload._changes = changed;
  return payload;
}

function countPending(pending) {
  var p = buildPayload(pending, 0);
  return p ? p._changes : 0;
}

function validateAlertTarget(raw) {
  if (typeof raw !== "string") return null;
  var n = Number(raw.trim().replace(",", "."));
  if (!isFinite(n) || n <= 0) return null;
  return n;
}

/* ---------- sendData availability ---------- */

// Telegram delivers sendData ONLY for apps launched from a
// reply-keyboard button (KeyboardButton.web_app). Inline-keyboard and
// menu-button launches carry a query_id in initData instead — there
// the app must answer via answerWebAppQuery (needs a backend) and
// sendData throws. initData is empty for keyboard launches, so the
// presence of a query_id is the launch-mode signal.
function sendDataAvailable(initDataUnsafe) {
  return !(initDataUnsafe && initDataUnsafe.query_id);
}

function canSendData() {
  // sendData exists only on reply-keyboard launches. Two ways it
  // can be missing: the launch carries a query_id (inline / menu),
  // or the client simply has no sendData function at all (menu
  // launches on some clients carry no query_id AND no sendData —
  // live, 6 Dec 2026: "Set alert" queued an alert the app could
  // never send). Both must fall back to the deep link.
  return !!tg && typeof tg.sendData === "function" &&
    sendDataAvailable(tg.initDataUnsafe);
}

// Deep-link start params allow only [A-Za-z0-9_-]: the decimal point
// in a price becomes "_", e.g. 0.05 -> "0_05". The bot decodes it
// back (see features.decode_alert_target).
function encodeAlertTarget(target) {
  return String(target).replace(".", "_");
}

function buildAlertDeepLink(botUsername, target) {
  if (!botUsername || target == null) return null;
  return "https://t.me/" + botUsername + "?start=alert_" +
    encodeAlertTarget(target);
}

function showSendNote(show) {
  var note = el("send-note");
  if (note) note.hidden = !show;
}

// The alert deep link, kept visible whenever sendData cannot
// deliver the alert (inline / menu launch, or no sendData at all).
// It is rendered from the current input on every keystroke and at
// init — NOT only behind a click handler or an exception — so the
// user always sees a tappable way to set the alert (live bug,
// 6 Dec 2026: tapping "Set alert" from the menu launch did nothing
// at all — no notice, no link, no confirmation — because the tap
// never reached the handler, see dismissReveal / styles.css).
function renderAlertLink() {
  var linkWrap = el("alert-link-wrap");
  var link = el("alert-deeplink");
  if (!linkWrap || !link) return;
  var target = validateAlertTarget(el("input-alert").value);
  if (target == null || canSendData()) {
    linkWrap.hidden = true;
    return;
  }
  var url = buildAlertDeepLink(state.botUsername, target);
  if (!url) {
    linkWrap.hidden = true;
    return;
  }
  link.href = url;
  link.textContent = "Set a $" + target + " alert in chat →";
  linkWrap.hidden = false;
}

function validateRaffleTitle(raw) {
  if (typeof raw !== "string") return null;
  var t = raw.trim();
  if (!t || t.length > 100) return null;
  return t;
}

/* ---------- Telegram bridge (safe outside Telegram) ---------- */

var tg = null;
if (typeof window !== "undefined" && window.Telegram && window.Telegram.WebApp) {
  tg = window.Telegram.WebApp;
}

function haptic(kind) {
  try {
    if (tg && tg.HapticFeedback) {
      if (kind === "success") tg.HapticFeedback.notificationOccurred("success");
      else if (kind === "error") tg.HapticFeedback.notificationOccurred("error");
      else if (kind === "select") tg.HapticFeedback.selectionChanged();
      else tg.HapticFeedback.impactOccurred("light");
    }
  } catch (e) { /* haptics are best-effort */ }
}

/* ---------- State ---------- */

var state = {
  snapshot: null,
  token: { symbol: "BTC", contract: "", chain: "solana", coingecko_id: "bitcoin" },
  // Fallback when the app opens with no snapshot (menu button): this
  // demo bot's own public username, used for the alert deep link.
  botUsername: "indirect_crypto_demo_bot",
  live: null, // parsed price info + fetchedAt
  liveError: null,
  pending: { settings: {}, floodLimit: null, lockdown: null, pulseNow: false, raffle: null, alert: null },
  refreshTimer: null,
};

function isAdmin() {
  return !!(state.snapshot && state.snapshot.is_admin);
}

function chatId() {
  return state.snapshot ? state.snapshot.chat_id || 0 : 0;
}

function currentSetting(key) {
  if (Object.prototype.hasOwnProperty.call(state.pending.settings, key)) {
    return state.pending.settings[key];
  }
  if (state.snapshot && state.snapshot.settings) {
    return !!state.snapshot.settings[key];
  }
  return false;
}

function currentFloodLimit() {
  if (state.pending.floodLimit != null) return state.pending.floodLimit;
  if (state.snapshot && state.snapshot.settings) {
    return state.snapshot.settings.flood_limit || 5;
  }
  return 5;
}

/* ---------- Rendering (browser only) ---------- */

function el(id) { return document.getElementById(id); }

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function applyTheme() {
  if (!tg) {
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      document.documentElement.classList.add("dark");
    }
    return;
  }
  var p = tg.themeParams || {};
  var root = document.documentElement.style;
  if (p.bg_color) root.setProperty("--page", p.bg_color);
  if (p.secondary_bg_color) root.setProperty("--card", p.secondary_bg_color);
  if (p.text_color) root.setProperty("--text", p.text_color);
  if (p.hint_color) root.setProperty("--text-3", p.hint_color);
  if (p.button_color) root.setProperty("--button", p.button_color);
  if (p.button_text_color) root.setProperty("--button-text", p.button_text_color);
  if (tg.colorScheme === "dark") document.documentElement.classList.add("dark");
  else document.documentElement.classList.remove("dark");
}

function setLiveBadge(mode) {
  var b = el("live-badge");
  b.textContent = mode;
  b.classList.toggle("off", mode !== "Live");
}

function renderHeader() {
  var snap = state.snapshot;
  if (snap && snap.chat_id) {
    el("group-line").textContent = snap.group
      ? "Command center — " + snap.group
      : "Command center";
    el("snapshot-time").textContent = timeOfDay(snap.ts);
    el("snapshot-note").textContent =
      "Snapshot from " + timeOfDay(snap.ts) +
      " — reopen the app to refresh group data.";
  } else {
    el("snapshot-time").textContent = "—";
    el("snapshot-note").textContent = "";
  }
}

function renderPulse() {
  var info = state.live;
  el("pulse-symbol").textContent =
    (info && info.symbol) || state.token.symbol || "Token";
  var priceEl = el("pulse-price");
  var changeEl = el("pulse-change");
  if (!info) {
    priceEl.textContent = "—";
    changeEl.textContent = "—";
    changeEl.className = "change";
    el("pulse-updated").textContent = state.liveError
      ? "Price unavailable — " + state.liveError
      : "Waiting for price data…";
    return;
  }
  priceEl.textContent = fmtPrice(info.price_usd);
  var chg = info.change_24h;
  changeEl.textContent = fmtChange(chg) + " / 24h";
  changeEl.className = "change " + (chg == null ? "" : chg >= 0 ? "up" : "down");
  var meta = [];
  if (info.volume_usd != null) meta.push(["24h volume", fmtCompact(info.volume_usd)]);
  if (info.buys != null && info.sells != null) {
    meta.push(["Buys / sells (24h)", fmtCount(info.buys) + " / " + fmtCount(info.sells)]);
  }
  if (info.liquidity_usd != null) meta.push(["Liquidity", fmtCompact(info.liquidity_usd)]);
  if (info.dex) meta.push(["DEX", escapeHtml(info.dex + (info.chain ? " · " + info.chain : ""))]);
  if (info.pair_url) {
    meta.push(["Chart", '<a href="' + escapeHtml(info.pair_url) + '" target="_blank" rel="noopener">Dexscreener ↗</a>']);
  }
  el("pulse-meta").innerHTML = meta.map(function (m) {
    return '<div class="meta-item"><span class="meta-label">' + m[0] +
      '</span><span class="meta-value mono">' + m[1] + "</span></div>";
  }).join("");
  renderMomentum(info);
  el("pulse-updated").textContent =
    "Updated " + timeOfDay(Math.floor(info.fetchedAt / 1000)) +
    " · Source: " + info.source;
  el("pulse-error").hidden = true;
}

function renderMomentum(info) {
  var svg = el("spark");
  var note = el("spark-note");
  var bars = momentumBars(info);
  if (!bars.length) {
    svg.innerHTML = "";
    note.textContent = "Trend unavailable for this token.";
    return;
  }
  note.textContent = "Change by window — 5m, 1h, 6h, 24h";
  var maxAbs = 0;
  bars.forEach(function (b) { maxAbs = Math.max(maxAbs, Math.abs(b.value)); });
  if (maxAbs === 0) maxAbs = 1;
  var W = 320, H = 48, mid = H / 2, gap = 8;
  var bw = (W - gap * (bars.length - 1)) / bars.length;
  var html = "";
  bars.forEach(function (b, i) {
    var h = Math.max(3, (Math.abs(b.value) / maxAbs) * (mid - 4));
    var x = i * (bw + gap);
    var y = b.value >= 0 ? mid - h : mid;
    var cls = b.value >= 0 ? "bar-up" : "bar-down";
    html += '<rect class="' + cls + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) +
      '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2"/>';
    html += '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 2) +
      '" text-anchor="middle" class="bar-label">' + b.label + "</text>";
  });
  html += '<line x1="0" y1="' + mid + '" x2="' + W + '" y2="' + mid + '" class="bar-mid"/>';
  svg.innerHTML = html;
}

function renderStats() {
  var snap = state.snapshot;
  var box = el("stats");
  box.innerHTML = "";
  if (!snap || !snap.chat_id) {
    el("stats-empty").hidden = true;
    return;
  }
  var stats = snap.stats || {};
  var rows = [
    ["Members joined", stats.members_joined],
    ["Messages deleted", stats.messages_deleted],
    ["Verifications passed", stats.verifications_passed],
    ["Warnings / mutes / bans",
      (stats.warnings_issued || 0) + " / " + (stats.mutes_issued || 0) +
      " / " + (stats.bans_issued || 0)],
    ["Holders verified", stats.holders_verified],
    ["Alerts / raffles / pulses",
      (stats.alerts_triggered || 0) + " / " + (stats.raffles_run || 0) +
      " / " + (stats.pulses_posted || 0)],
  ];
  var total = 0;
  rows.forEach(function (r) {
    if (typeof r[1] === "number") total += r[1];
  });
  rows.forEach(function (r) {
    var tile = document.createElement("div");
    tile.className = "stat";
    tile.innerHTML = '<span class="stat-value mono">' +
      (typeof r[1] === "number" ? fmtCount(r[1]) : escapeHtml(String(r[1]))) +
      '</span><span class="stat-label">' + r[0] + "</span>";
    box.appendChild(tile);
  });
  el("stats-empty").hidden = total > 0;
}

function renderLog() {
  var snap = state.snapshot;
  var list = el("log");
  list.innerHTML = "";
  if (!snap || !snap.chat_id || !snap.log || !snap.log.length) {
    el("log-empty").hidden = !(snap && snap.chat_id);
    return;
  }
  el("log-empty").hidden = true;
  var now = Math.floor(Date.now() / 1000);
  snap.log.forEach(function (entry) {
    var li = document.createElement("li");
    li.className = "log-row";
    var who = entry.username ? "@" + entry.username : "user " + entry.user;
    li.innerHTML =
      '<span class="log-action mono">' + escapeHtml(entry.action) + "</span>" +
      '<span class="log-who">' + escapeHtml(who) + "</span>" +
      '<span class="log-reason">' + escapeHtml(entry.reason || "—") + "</span>" +
      '<span class="log-time mono">' + relativeTime(entry.ts, now) + "</span>";
    list.appendChild(li);
  });
}

function toggleRowHTML(t) {
  var on = currentSetting(t.key);
  var dirty = Object.prototype.hasOwnProperty.call(state.pending.settings, t.key);
  return '<div class="toggle-row' + (dirty ? " dirty" : "") + '" data-toggle="' + t.key + '">' +
    '<div class="toggle-text"><strong>' + escapeHtml(t.label) + "</strong>" +
    '<p>' + escapeHtml(t.desc) + "</p></div>" +
    '<button type="button" class="switch' + (on ? " on" : "") + '" role="switch" ' +
    'aria-checked="' + on + '" aria-label="' + escapeHtml(t.label) + '"' +
    (isAdmin() ? "" : " disabled") + "></button></div>";
}

function renderControls() {
  var snap = state.snapshot;
  var box = el("toggles");
  box.innerHTML = "";
  TOGGLES.forEach(function (t) {
    var wrap = document.createElement("div");
    wrap.innerHTML = toggleRowHTML(t);
    var row = wrap.firstChild;
    var btn = row.querySelector(".switch");
    btn.addEventListener("click", function () {
      if (!isAdmin()) return;
      var base = snap && snap.settings ? !!snap.settings[t.key] : false;
      var next = !currentSetting(t.key);
      if (next === base) delete state.pending.settings[t.key];
      else state.pending.settings[t.key] = next;
      haptic("select");
      renderControls();
      updateMainButton();
    });
    box.appendChild(row);
  });

  var seg = el("flood-seg");
  seg.querySelectorAll("button").forEach(function (b) {
    var v = Number(b.dataset.flood);
    b.classList.toggle("on", v === currentFloodLimit());
    b.disabled = !isAdmin();
  });

  var lockBtn = el("lock-btn");
  var locked = snap && snap.settings ? !!snap.settings.lockdown : false;
  var pendingLock = state.pending.lockdown;
  var showLocked = pendingLock ? pendingLock.on : locked;
  lockBtn.textContent = showLocked ? "Lift lockdown" : "Lock down";
  lockBtn.disabled = !isAdmin();
  el("lock-minutes").disabled = !isAdmin() || showLocked;
  el("pulse-now").disabled = !isAdmin();
  el("pulse-now").textContent = state.pending.pulseNow
    ? "Pulse queued — apply below" : "Post Market Pulse now";
  el("admin-note").hidden = isAdmin() || !snap || !snap.chat_id;
  el("controls-sub").textContent = snap && snap.chat_id
    ? "Flip a switch, then apply. Changes go to the bot at once."
    : "Open Crypto HQ from your group to change these.";
}

function renderHolders() {
  var snap = state.snapshot;
  var list = el("holders-list");
  list.innerHTML = "";
  if (!snap || !snap.chat_id || !snap.holders || !snap.holders.length) {
    el("holders-empty").hidden = !(snap && snap.chat_id);
    return;
  }
  el("holders-empty").hidden = true;
  snap.holders.forEach(function (h) {
    var li = document.createElement("li");
    li.className = "holder-row";
    li.innerHTML =
      '<span class="holder-tier">' + escapeHtml(h.tier) + "</span>" +
      '<span class="holder-name">' + escapeHtml(h.name) + "</span>" +
      '<span class="holder-balance mono">' + fmtCount(h.balance) + " " +
      escapeHtml(state.token.symbol || "") + "</span>";
    list.appendChild(li);
  });
}

function renderRaffle() {
  var snap = state.snapshot;
  var raffle = snap && snap.raffle ? snap.raffle : null;
  if (!snap || !snap.chat_id) {
    el("raffle-status").textContent = "Open Crypto HQ from your group to run a raffle.";
    el("raffle-entries").innerHTML = "";
    el("raffle-start-field").hidden = true;
    el("raffle-start").hidden = true;
    el("raffle-draw").hidden = true;
    el("raffle-close").hidden = true;
    return;
  }
  var admin = isAdmin();
  if (raffle) {
    el("raffle-status").textContent =
      "Open now: " + raffle.title + " — " + raffle.entries +
      (raffle.entries === 1 ? " entry" : " entries") + ".";
    var list = el("raffle-entries");
    list.innerHTML = "";
    raffle.names.forEach(function (n) {
      var li = document.createElement("li");
      li.textContent = n;
      list.appendChild(li);
    });
    el("raffle-start-field").hidden = true;
    el("raffle-start").hidden = true;
    el("raffle-draw").hidden = !admin;
    el("raffle-close").hidden = !admin;
  } else {
    el("raffle-status").textContent = "No raffle is open right now.";
    el("raffle-entries").innerHTML = "";
    el("raffle-start-field").hidden = !admin;
    el("raffle-start").hidden = !admin;
    el("raffle-draw").hidden = true;
    el("raffle-close").hidden = true;
  }
  el("raffle-start").disabled = !admin;
  el("raffle-draw").disabled = !admin;
  el("raffle-close").disabled = !admin;
}

function updateMainButton() {
  var n = countPending(state.pending);
  if (!tg) return;
  var btn = tg.MainButton;
  if (!n) { btn.hide(); showSendNote(false); return; }
  if (!canSendData()) {
    // Inline / menu launch: the MainButton's sendData would throw.
    // Don't show a button that silently does nothing — the notice
    // tells the user where to apply the change instead.
    btn.hide();
    showSendNote(true);
    return;
  }
  showSendNote(false);
  btn.setText("Apply " + n + (n === 1 ? " change" : " changes"));
  btn.show();
}

function applyChanges() {
  var payload = buildPayload(state.pending, chatId());
  if (!payload) return;
  delete payload._changes;
  if (!tg) {
    // Preview mode (outside Telegram): nothing was sent. The note at the
    // top of the app already says to open it inside Telegram to apply.
    return;
  }
  if (!canSendData()) {
    // Never pretend the send worked: stay open and point at the
    // notice (and, for an alert, at the deep link in the alert card).
    showSendNote(true);
    haptic("error");
    return;
  }
  try {
    tg.sendData(JSON.stringify(payload));
  } catch (e) {
    // sendData failed (client restriction, closed app, ...): say so
    // and stay open instead of closing on a failed send.
    showSendNote(true);
    haptic("error");
    return;
  }
  haptic("success");
  setTimeout(function () { try { tg.close(); } catch (e) {} }, 1200);
}

/* ---------- Live price ---------- */

function priceUrl() {
  if (state.token.contract) {
    return DEXSCREENER_BASE + "/dex/tokens/" + encodeURIComponent(state.token.contract);
  }
  return COINGECKO_BASE + "/coins/markets?vs_currency=usd&ids=" +
    encodeURIComponent(state.token.coingecko_id || "bitcoin");
}

async function fetchPrice() {
  var controller = null;
  var timeoutId = null;
  try {
    if (typeof AbortController !== "undefined") {
      controller = new AbortController();
      timeoutId = setTimeout(function () { controller.abort(); }, 15000);
    }
    var resp = await fetch(priceUrl(), controller ? { signal: controller.signal } : undefined);
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    var data = await resp.json();
    var info = state.token.contract ? parseDexscreener(data) : parseCoingecko(data);
    if (!info || info.price_usd == null) throw new Error("no price data");
    info.fetchedAt = Date.now();
    state.live = info;
    state.liveError = null;
    setLiveBadge("Live");
  } catch (e) {
    state.liveError = "could not reach the price API";
    setLiveBadge("Offline");
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
  renderPulse();
}

/* ---------- Branded loading reveal ---------- */

function dismissReveal() {
  var r = el("reveal");
  if (!r || r.dataset.done) return;
  r.dataset.done = "1";
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    r.hidden = true;
    // Inline display:none as well: the stylesheet sets
    // `#reveal { display: flex }`, which overrides the UA's
    // `[hidden] { display: none }` — without this the overlay stays
    // rendered (invisible, opacity 0) over the whole viewport at
    // z-index 50 and eats EVERY tap. That is exactly why "Set alert"
    // did nothing live from the menu launch (6 Dec 2026): the app
    // rendered and the pulse worked, but no button could be tapped.
    // The styles.css `#reveal[hidden]` rule is the same fix from
    // the CSS side; this inline style covers a stale cached CSS.
    r.style.display = "none";
    return;
  }
  r.classList.add("reveal-out");
  setTimeout(function () {
    r.hidden = true;
    r.style.display = "none";
  }, 600);
}

/* ---------- Init ---------- */

function loadStoredToken() {
  try {
    var raw = localStorage.getItem("crypto-hq-token");
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (parsed && parsed.contract) return parsed;
  } catch (e) { /* ignore */ }
  return null;
}

function storeToken(token) {
  try {
    localStorage.setItem("crypto-hq-token", JSON.stringify(token));
  } catch (e) { /* private mode — token just won't persist */ }
}

function init() {
  if (typeof document === "undefined") return;
  var snap = null;
  if (typeof window !== "undefined" && window.location) {
    snap = snapshotFromURL(window.location.search || "");
  }
  state.snapshot = snap;
  if (snap) {
    if (snap.bot_username) state.botUsername = snap.bot_username;
    if (snap.token) {
      state.token = {
        symbol: snap.token.symbol || state.token.symbol,
        contract: snap.token.contract || "",
        chain: snap.token.chain || "solana",
        coingecko_id: snap.token.coingecko_id || "bitcoin",
      };
    }
    if (snap.chat_id) {
      ["health", "watchlog", "controls", "holders", "raffle"].forEach(function (id) {
        el(id).hidden = false;
      });
      el("nogroup-note").hidden = true;
    } else {
      ["health", "watchlog", "controls", "holders", "raffle"].forEach(function (id) {
        el(id).hidden = true;
      });
      el("nogroup-note").hidden = false;
    }
  } else {
    var stored = loadStoredToken();
    if (stored) {
      state.token.contract = stored.contract;
      state.token.symbol = stored.symbol || state.token.symbol;
    }
    el("token-setup").hidden = false;
    ["health", "watchlog", "controls", "holders", "raffle"].forEach(function (id) {
      el(id).hidden = true;
    });
    el("nogroup-note").hidden = false;
  }

  if (document.readyState === "complete") dismissReveal();
  else window.addEventListener("load", dismissReveal);
  setTimeout(dismissReveal, 1200);

  if (!tg) {
    el("outside-note").hidden = false;
  } else {
    tg.ready();
    tg.expand();
    applyTheme();
    tg.onEvent("themeChanged", applyTheme);
  }

  renderHeader();
  renderPulse();
  renderStats();
  renderLog();
  renderControls();
  renderHolders();
  renderRaffle();

  el("refresh-price").addEventListener("click", function () {
    haptic("select");
    fetchPrice();
  });

  el("flood-seg").querySelectorAll("button").forEach(function (b) {
    b.addEventListener("click", function () {
      if (!isAdmin()) return;
      var v = Number(b.dataset.flood);
      var base = state.snapshot && state.snapshot.settings
        ? (state.snapshot.settings.flood_limit || 5) : 5;
      state.pending.floodLimit = v === base ? null : v;
      haptic("select");
      renderControls();
      updateMainButton();
    });
  });

  el("lock-btn").addEventListener("click", function () {
    if (!isAdmin()) return;
    var locked = state.snapshot && state.snapshot.settings
      ? !!state.snapshot.settings.lockdown : false;
    var pendingLock = state.pending.lockdown;
    var showLocked = pendingLock ? pendingLock.on : locked;
    if (showLocked) {
      // Queue "lift lockdown" — or cancel the queued lock.
      if (pendingLock && pendingLock.on) state.pending.lockdown = null;
      else state.pending.lockdown = { on: false, minutes: 0 };
    } else {
      var minutes = Number(el("lock-minutes").value);
      if (LOCKDOWN_MINUTES.indexOf(minutes) === -1) minutes = 0;
      state.pending.lockdown = { on: true, minutes: minutes };
    }
    haptic("select");
    renderControls();
    updateMainButton();
  });

  el("pulse-now").addEventListener("click", function () {
    if (!isAdmin()) return;
    state.pending.pulseNow = !state.pending.pulseNow;
    haptic("select");
    renderControls();
    updateMainButton();
  });

  el("raffle-start").addEventListener("click", function () {
    if (!isAdmin()) return;
    var title = validateRaffleTitle(el("input-raffle").value);
    var hint = el("raffle-hint");
    if (!title) {
      hint.textContent = "Give the raffle a title (1–100 characters).";
      el("input-raffle").classList.add("invalid");
      haptic("error");
      return;
    }
    el("input-raffle").classList.remove("invalid");
    state.pending.raffle = { action: "start", title: title };
    hint.textContent = "Raffle queued — apply below to start it.";
    haptic("select");
    updateMainButton();
  });

  el("raffle-draw").addEventListener("click", function () {
    if (!isAdmin()) return;
    state.pending.raffle = { action: "draw" };
    haptic("select");
    updateMainButton();
  });

  el("raffle-close").addEventListener("click", function () {
    if (!isAdmin()) return;
    state.pending.raffle = { action: "close" };
    haptic("select");
    updateMainButton();
  });

  el("alert-set").addEventListener("click", function () {
    var target = validateAlertTarget(el("input-alert").value);
    var hint = el("alert-hint");
    var linkWrap = el("alert-link-wrap");
    if (target == null) {
      hint.textContent = "Enter a price above zero, e.g. 0.05.";
      el("input-alert").classList.add("invalid");
      if (linkWrap) linkWrap.hidden = true;
      haptic("error");
      return;
    }
    el("input-alert").classList.remove("invalid");
    if (!canSendData()) {
      // Inline / menu launch: sendData cannot deliver this alert.
      // Offer the deep link that sets the same alert from the bot's
      // DM instead of queueing a send that will never arrive.
      renderAlertLink();
      if (el("alert-link-wrap").hidden) {
        hint.textContent = "This view can't send to the bot — set it with /alert " + target + " in chat.";
      } else {
        hint.textContent = "This view can't send to the bot — tap the link to set the alert.";
      }
      state.pending.alert = null;
      haptic("select");
      updateMainButton();
      return;
    }
    if (linkWrap) linkWrap.hidden = true;
    state.pending.alert = { target: target };
    hint.textContent = "Alert queued — apply below. The bot DMs you when it crosses.";
    haptic("select");
    updateMainButton();
  });

  // Keep the deep link in sync with what the user types, so it is
  // already visible before any tap in an inline / menu launch.
  el("input-alert").addEventListener("input", renderAlertLink);

  el("set-token").addEventListener("click", function () {
    var parsed = validateContract(el("input-contract").value);
    var hint = el("contract-hint");
    if (!parsed) {
      hint.textContent = "That does not look like a contract address — check it and try again.";
      el("input-contract").classList.add("invalid");
      haptic("error");
      return;
    }
    el("input-contract").classList.remove("invalid");
    state.token.contract = parsed.address;
    state.token.chain = parsed.chain;
    var sym = el("input-symbol").value.trim().toUpperCase();
    if (sym) state.token.symbol = sym;
    storeToken({ contract: parsed.address, symbol: state.token.symbol });
    el("token-setup").hidden = true;
    hint.textContent = "Solana mint or 0x address.";
    haptic("success");
    fetchPrice();
  });

  if (tg) {
    tg.MainButton.onClick(applyChanges);
  }
  updateMainButton();
  renderAlertLink();
  fetchPrice();
  state.refreshTimer = setInterval(fetchPrice, 60000);
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
}

/* Node test hook: `node tests/test_webapp.js` */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    TOGGLES: TOGGLES,
    FLOOD_LIMITS: FLOOD_LIMITS,
    LOCKDOWN_MINUTES: LOCKDOWN_MINUTES,
    money: money,
    fmtPrice: fmtPrice,
    fmtChange: fmtChange,
    fmtCompact: fmtCompact,
    fmtCount: fmtCount,
    relativeTime: relativeTime,
    validateContract: validateContract,
    parseDexscreener: parseDexscreener,
    parseCoingecko: parseCoingecko,
    momentumBars: momentumBars,
    decodeSnapshot: decodeSnapshot,
    snapshotFromURL: snapshotFromURL,
    buildPayload: buildPayload,
    countPending: countPending,
    validateAlertTarget: validateAlertTarget,
    validateRaffleTitle: validateRaffleTitle,
    sendDataAvailable: sendDataAvailable,
    encodeAlertTarget: encodeAlertTarget,
    buildAlertDeepLink: buildAlertDeepLink,
  };
}
