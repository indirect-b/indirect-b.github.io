/* Price Board Mini App — live token price board logic.
 *
 * Data comes from two places, and the app never mixes them up:
 * - The live price is fetched by THIS app from the Dexscreener /
 *   CoinGecko public APIs (no keys), the same endpoints the bot
 *   uses in price_api.py. Dexscreener by contract when one is
 *   configured, otherwise CoinGecko by ID. A 15s timeout, and an
 *   honest "unavailable" state when an API does not answer.
 * - The tracked token, the last price the bot itself saw, and the
 *   opener's registered alert come from a snapshot the bot encoded
 *   into the WebApp URL (?data=...). They are the bot's real state
 *   at open time — the app labels the last price with its time and
 *   never treats it as live.
 *
 * Momentum is shown as % change by window (Dexscreener m5/h1/h6/h24,
 * or CoinGecko 24h only). It is never drawn as a fake price series.
 *
 * A price alert and a token-change request go to the bot in ONE
 * payload via Telegram sendData. The bot re-checks everything
 * server-side (see webapp_price.py) — the client can never set a
 * price, a direction outside above/below, or a token the bot has
 * not validated against CoinGecko.
 *
 * Standalone mode (opened from the menu button, no snapshot): the
 * user types a CoinGecko ID and the board loads it.
 */

"use strict";

/* ---------- Constants ---------- */

var DEXSCREENER_BASE = "https://api.dexscreener.com/latest";
var COINGECKO_BASE = "https://api.coingecko.com/api/v3";
var FETCH_TIMEOUT_MS = 15000;
var REFRESH_MS = 30000;
var REVEAL_MAX_MS = 1400;
var COINGECKO_ID_RE = /^[a-z0-9][a-z0-9\-]*$/;
var MAX_COINGECKO_ID_LEN = 64;

/* ---------- Pure formatting ---------- */

function fmtPrice(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  if (n >= 1000) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  if (n >= 1) return "$" + n.toFixed(4);
  if (n >= 0.01) return "$" + n.toFixed(6);
  return "$" + n.toFixed(8);
}

function fmtChange(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
}

function fmtCompact(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  if (n >= 1e12) return "$" + (n / 1e12).toFixed(2) + "T";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + Math.round(n);
}

function fmtTime(ts) {
  var d = new Date(ts * 1000);
  var h = d.getHours();
  var m = d.getMinutes();
  return (h < 10 ? "0" + h : h) + ":" + (m < 10 ? "0" + m : m);
}

/* ---------- Validation (mirrors webapp_price.py) ---------- */

function validateCoingeckoId(value) {
  if (typeof value !== "string") return null;
  var id = value.trim().toLowerCase();
  if (!id || id.length > MAX_COINGECKO_ID_LEN) return null;
  if (!COINGECKO_ID_RE.test(id)) return null;
  return id;
}

function validateAlertPrice(value) {
  if (typeof value === "string" && value.trim() === "") return "Enter a price.";
  var n = Number(value);
  if (typeof value === "boolean" || !isFinite(n)) return "Enter a price above zero.";
  if (n <= 0) return "Enter a price above zero.";
  return null;
}

function validateDirection(value) {
  return value === "above" || value === "below" ? value : null;
}

/* ---------- Payload (app -> bot, sendData) ---------- */

function buildPricePayload(parts) {
  var payload = { version: 1, kind: "price" };
  if (parts.alert) {
    var err = validateAlertPrice(parts.alert.target);
    if (err) return { error: err };
    var dir = validateDirection(parts.alert.direction);
    if (!dir) return { error: "Pick whether the alert fires above or below the price." };
    payload.alert = { target: Number(parts.alert.target), direction: dir };
  }
  if (parts.tokenChange) {
    var id = validateCoingeckoId(parts.tokenChange.coingecko_id);
    if (!id) return { error: "That token ID does not look right — check it and try again." };
    payload.token_change = { coingecko_id: id };
  }
  if (!payload.alert && !payload.token_change) return { error: "Nothing to change." };
  return { json: JSON.stringify(payload), payload: payload };
}

/* ---------- API parsing (mirrors price_api.py) ---------- */

function parseCoingeckoItem(data) {
  if (!data || typeof data !== "object") return null;
  return {
    source: "CoinGecko",
    name: data.name || null,
    symbol: (data.symbol || "").toUpperCase(),
    coingecko_id: data.id || null,
    price_usd: typeof data.current_price === "number" ? data.current_price : null,
    change_24h: typeof data.price_change_percentage_24h === "number" ? data.price_change_percentage_24h : null,
    high_24h: typeof data.high_24h === "number" ? data.high_24h : null,
    low_24h: typeof data.low_24h === "number" ? data.low_24h : null,
    volume_24h: typeof data.total_volume === "number" ? data.total_volume : null,
    market_cap: typeof data.market_cap === "number" ? data.market_cap : null,
    momentum: null,
    liquidity_usd: null,
    pair_url: null,
  };
}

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
  var pc = best.priceChange || {};
  function num(v) { return typeof v === "number" && isFinite(v) ? v : null; }
  return {
    source: "Dexscreener",
    name: (best.baseToken && best.baseToken.name) || null,
    symbol: ((best.baseToken && best.baseToken.symbol) || "").toUpperCase(),
    price_usd: price,
    change_24h: num(pc.h24),
    high_24h: null,
    low_24h: null,
    volume_24h: (best.volume && best.volume.h24) || null,
    market_cap: best.marketCap || best.fdv || null,
    liquidity_usd: (best.liquidity && best.liquidity.usd) || null,
    pair_url: best.url || null,
    dex: best.dexId || null,
    chain: best.chainId || null,
    momentum: [
      { label: "5m", value: num(pc.m5) },
      { label: "1h", value: num(pc.h1) },
      { label: "6h", value: num(pc.h6) },
      { label: "24h", value: num(pc.h24) },
    ],
  };
}

/* Momentum rows for the board: % change by window, never a price series.
 * Dexscreener gives four windows; CoinGecko only the 24h one. */
function momentumRows(info) {
  if (!info) return [];
  if (info.momentum) return info.momentum;
  return [{ label: "24h", value: typeof info.change_24h === "number" ? info.change_24h : null }];
}

function tapeText(info) {
  if (!info || typeof info.price_usd !== "number") {
    return "Waiting for market data — live prices from Dexscreener and CoinGecko";
  }
  var parts = [
    (info.symbol || "") + " " + fmtPrice(info.price_usd) + " " + fmtChange(info.change_24h),
  ];
  if (typeof info.volume_24h === "number") parts.push("24h volume " + fmtCompact(info.volume_24h));
  if (typeof info.market_cap === "number") parts.push("Market cap " + fmtCompact(info.market_cap));
  parts.push("Source: " + (info.source || "—"));
  return parts.join("  ·  ");
}

/* ---------- Snapshot (bot -> app, ?data=...) ---------- */

function decodeSnapshot(encoded) {
  if (typeof encoded !== "string" || !encoded) return null;
  try {
    var padded = encoded + "=".repeat((4 - (encoded.length % 4)) % 4);
    var raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
    var data = JSON.parse(raw);
    if (!data || typeof data !== "object" || data.v !== 1) return null;
    return data;
  } catch (e) {
    return null;
  }
}

function snapshotFromUrl(search) {
  var params = new URLSearchParams(search || "");
  return decodeSnapshot(params.get("data"));
}

/* ---------- Telegram ---------- */

var tg = null;
if (typeof window !== "undefined" && window.Telegram && window.Telegram.WebApp) {
  tg = window.Telegram.WebApp;
}

/* ---------- DOM state ---------- */

var state = {
  token: null,          // {symbol, coingecko_id, contract, chain}
  isAdmin: false,
  standalone: false,
  info: null,           // last live parse (Dexscreener or CoinGecko)
  cgInfo: null,         // CoinGecko parse, for high/low when Dexscreener is primary
  lastPrice: null,
  sent: false,
  refreshTimer: null,
  revealed: false,
};

function $(id) { return document.getElementById(id); }

function applyTheme() {
  var scheme = "light";
  if (tg) {
    scheme = tg.colorScheme || "light";
    var p = tg.themeParams || {};
    if (p.bg_color) document.documentElement.style.setProperty("--tg-bg", p.bg_color);
    if (p.text_color) document.documentElement.style.setProperty("--tg-text", p.text_color);
    if (p.hint_color) document.documentElement.style.setProperty("--tg-hint", p.hint_color);
    if (p.button_color) document.documentElement.style.setProperty("--tg-accent", p.button_color);
  } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    scheme = "dark";
  }
  document.documentElement.setAttribute("data-theme", scheme);
}

function dismissReveal() {
  if (state.revealed) return;
  state.revealed = true;
  var reveal = $("reveal");
  var board = $("board");
  if (reveal) reveal.hidden = true;
  if (board) board.hidden = false;
}

/* ---------- Fetching ---------- */

function fetchJson(url, timeoutMs) {
  if (typeof fetch !== "function") return Promise.reject(new Error("no fetch"));
  var controller = null;
  var timer = null;
  var options = {};
  if (typeof AbortController !== "undefined") {
    controller = new AbortController();
    options.signal = controller.signal;
    timer = setTimeout(function () { controller.abort(); }, timeoutMs || FETCH_TIMEOUT_MS);
  }
  return fetch(url, options)
    .then(function (resp) {
      if (!resp.ok) throw new Error("http " + resp.status);
      return resp.json();
    })
    .finally(function () { if (timer) clearTimeout(timer); });
}

function fetchLive() {
  var token = state.token;
  if (!token || !token.coingecko_id) return Promise.resolve();
  var jobs = [];
  var dexJob = null;
  if (token.contract) {
    dexJob = fetchJson(DEXSCREENER_BASE + "/dex/tokens/" + encodeURIComponent(token.contract))
      .then(parseDexscreener)
      .catch(function () { return null; });
    jobs.push(dexJob);
  }
  var cgJob = fetchJson(
    COINGECKO_BASE + "/coins/markets?vs_currency=usd&ids=" + encodeURIComponent(token.coingecko_id)
  )
    .then(function (items) {
      if (!items || !items.length) return null;
      return parseCoingeckoItem(items[0]);
    })
    .catch(function () { return null; });
  jobs.push(cgJob);
  return Promise.all(jobs).then(function (results) {
    var dex = token.contract ? results[0] : null;
    var cg = token.contract ? results[1] : results[0];
    state.cgInfo = cg;
    state.info = dex || cg;
    renderAll();
    return state.info;
  });
}

function scheduleRefresh() {
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(function () { fetchLive(); }, REFRESH_MS);
}

/* ---------- Rendering ---------- */

function renderTokenLine() {
  var token = state.token;
  if (!token) {
    $("token-name").textContent = "No token yet";
    $("token-id").textContent = "Type a CoinGecko ID below to load a token.";
    return;
  }
  var name = state.info && state.info.name ? state.info.name : token.symbol;
  var sym = state.info && state.info.symbol ? state.info.symbol : token.symbol;
  $("token-name").textContent = name + " (" + sym + ")";
  $("token-id").textContent = "CoinGecko ID: " + token.coingecko_id +
    (token.contract ? " · DEX contract set" : " · CoinGecko only, no DEX contract");
  $("edition").textContent = "Live edition · " + token.symbol;
  $("masthead-sub").textContent = "One token, watched around the clock: " + token.symbol + ".";
}

function renderPrice() {
  var info = state.info;
  var priceEl = $("price");
  var prev = state.lastPrice;
  if (!info || typeof info.price_usd !== "number") {
    priceEl.textContent = "—";
    $("change-24h").textContent = "—";
    $("change-24h").className = "change";
    $("price-src").textContent = "";
    $("updated").textContent = "Price unavailable right now";
    $("price-error").hidden = false;
    $("price-error").textContent =
      "The market API did not answer. The price will retry automatically — nothing here is guessed.";
    return;
  }
  $("price-error").hidden = true;
  priceEl.textContent = fmtPrice(info.price_usd);
  var changeEl = $("change-24h");
  changeEl.textContent = fmtChange(info.change_24h);
  changeEl.className = "change " + (
    typeof info.change_24h === "number"
      ? (info.change_24h >= 0 ? "up" : "down")
      : ""
  );
  $("price-src").textContent = "· " + (info.source || "");
  var now = new Date();
  $("updated").textContent = "Updated " +
    (now.getHours() < 10 ? "0" + now.getHours() : now.getHours()) + ":" +
    (now.getMinutes() < 10 ? "0" + now.getMinutes() : now.getMinutes());
  if (prev !== null && info.price_usd !== prev) {
    priceEl.classList.remove("tick-up", "tick-down");
    void priceEl.offsetWidth;
    priceEl.classList.add(info.price_usd > prev ? "tick-up" : "tick-down");
  }
  state.lastPrice = info.price_usd;
}

function renderTape() {
  var track = $("tape-track");
  var text = tapeText(state.info);
  var half = '<span class="tape-item">' + text + "</span>";
  track.innerHTML = half + half;
}

function renderMomentum() {
  var rows = momentumRows(state.info);
  var host = $("momentum-rows");
  var available = rows.filter(function (r) { return typeof r.value === "number"; });
  var maxAbs = 0;
  available.forEach(function (r) { maxAbs = Math.max(maxAbs, Math.abs(r.value)); });
  if (maxAbs < 0.5) maxAbs = 0.5;
  host.innerHTML = "";
  rows.forEach(function (r) {
    var row = document.createElement("div");
    row.className = "mrow";
    var label = document.createElement("span");
    label.className = "mrow-label";
    label.textContent = r.label;
    var barWrap = document.createElement("span");
    barWrap.className = "mrow-bar";
    var bar = document.createElement("span");
    bar.className = "mrow-fill " + (typeof r.value === "number" ? (r.value >= 0 ? "up" : "down") : "none");
    bar.style.width = typeof r.value === "number"
      ? Math.max(2, (Math.abs(r.value) / maxAbs) * 100) + "%"
      : "0%";
    barWrap.appendChild(bar);
    var value = document.createElement("span");
    value.className = "mrow-value";
    value.textContent = fmtChange(r.value);
    row.appendChild(label);
    row.appendChild(barWrap);
    row.appendChild(value);
    host.appendChild(row);
  });
  var note = $("momentum-note");
  var hasIntraday = rows.some(function (r) { return r.label !== "24h"; });
  if (!hasIntraday) {
    note.hidden = false;
    note.textContent =
      "Intraday windows (5m, 1h, 6h) need a DEX contract. This token is tracked by CoinGecko only, so only the 24h window is available.";
  } else {
    note.hidden = true;
  }
}

function renderStats() {
  var info = state.info;
  var cg = state.cgInfo;
  var high = cg && typeof cg.high_24h === "number" ? cg.high_24h
    : (info && typeof info.high_24h === "number" ? info.high_24h : null);
  var low = cg && typeof cg.low_24h === "number" ? cg.low_24h
    : (info && typeof info.low_24h === "number" ? info.low_24h : null);
  $("stat-high").textContent = fmtPrice(high);
  $("stat-low").textContent = fmtPrice(low);
  $("stat-volume").textContent = fmtCompact(info ? info.volume_24h : null);
  $("stat-mcap").textContent = fmtCompact(info ? info.market_cap : null);
  $("stat-liq").textContent = fmtCompact(info ? info.liquidity_usd : null);
}

function renderChartLink() {
  var host = $("chart-link");
  var info = state.info;
  if (info && info.pair_url) {
    host.hidden = false;
    host.innerHTML = "";
    var a = document.createElement("a");
    a.href = info.pair_url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Open chart on Dexscreener";
    host.appendChild(a);
    if (info.dex) {
      var span = document.createElement("span");
      span.textContent = " · " + info.dex + (info.chain ? " (" + info.chain + ")" : "");
      host.appendChild(span);
    }
  } else if (state.token && state.token.coingecko_id) {
    host.hidden = false;
    host.innerHTML = "";
    var b = document.createElement("a");
    b.href = "https://www.coingecko.com/en/coins/" + encodeURIComponent(state.token.coingecko_id);
    b.target = "_blank";
    b.rel = "noopener";
    b.textContent = "View on CoinGecko";
    host.appendChild(b);
    var note = document.createElement("span");
    note.textContent = " · No DEX contract configured, so there is no Dexscreener chart.";
    host.appendChild(note);
  } else {
    host.hidden = true;
  }
}

function renderLastSeen(snapshot) {
  var el = $("last-seen");
  if (snapshot && typeof snapshot.last_price === "number") {
    el.textContent = "Last price the bot saw: " + fmtPrice(snapshot.last_price) +
      (typeof snapshot.last_price_at === "number" ? " at " + fmtTime(snapshot.last_price_at) : "");
  } else {
    el.textContent = "";
  }
}

function renderCurrentAlert(snapshot) {
  var el = $("current-alert");
  if (snapshot && snapshot.my_alert && state.token) {
    el.hidden = false;
    el.textContent = "Your alert: " + state.token.symbol + " " +
      (snapshot.my_alert.direction === "above" ? "above" : "below") + " " +
      fmtPrice(snapshot.my_alert.target);
  } else {
    el.hidden = true;
  }
}

function renderAll() {
  renderTokenLine();
  renderPrice();
  renderTape();
  renderMomentum();
  renderStats();
  renderChartLink();
}

/* ---------- Sending ---------- */

function sendToBot(parts) {
  if (state.sent) return { error: "Already sent — the bot is confirming it in the chat." };
  var built = buildPricePayload(parts);
  if (built.error) return { error: built.error };
  if (!tg || typeof tg.sendData !== "function") {
    return { error: "Open this board from the bot to send it." };
  }
  tg.sendData(built.json);
  state.sent = true;
  // Double-submit guard: sendData closes the app, but a fast second
  // tap before it closes must not send the same payload twice.
  document.querySelectorAll("#alert-form button, #change-form button").forEach(function (b) {
    b.disabled = true;
  });
  return { sent: true };
}

function showFieldError(id, message) {
  var el = $(id);
  if (!message) { el.hidden = true; el.textContent = ""; return; }
  el.hidden = false;
  el.textContent = message;
}

/* ---------- Init ---------- */

function init() {
  applyTheme();
  var snapshot = null;
  try {
    snapshot = snapshotFromUrl(window.location.search);
  } catch (e) {
    snapshot = null;
  }

  if (snapshot && snapshot.token && snapshot.token.coingecko_id) {
    state.token = {
      symbol: (snapshot.token.symbol || snapshot.token.coingecko_id).toUpperCase(),
      coingecko_id: snapshot.token.coingecko_id,
      contract: snapshot.token.contract || "",
      chain: snapshot.token.chain || "",
    };
    state.isAdmin = !!snapshot.is_admin;
    state.standalone = false;
    renderLastSeen(snapshot);
    renderCurrentAlert(snapshot);
  } else {
    state.standalone = true;
    $("standalone").hidden = false;
  }

  // Token-change section: admins from the snapshot, or anyone in
  // standalone mode (the bot still refuses non-admins server-side).
  if (state.isAdmin || state.standalone) {
    $("change-token").hidden = false;
  }

  $("footer-note").textContent = state.standalone
    ? "Standalone mode: opened without a bot snapshot."
    : "Snapshot from the bot at " + (snapshot ? fmtTime(snapshot.ts) : "—") + ".";

  renderAll();

  $("refresh-btn").addEventListener("click", function () {
    fetchLive();
  });

  $("token-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var id = validateCoingeckoId($("token-input").value);
    if (!id) {
      showFieldError("token-error", "That token ID does not look right — check it and try again.");
      return;
    }
    showFieldError("token-error", null);
    state.token = { symbol: id.toUpperCase(), coingecko_id: id, contract: "", chain: "" };
    state.info = null;
    state.cgInfo = null;
    state.lastPrice = null;
    renderAll();
    fetchLive();
  });

  $("alert-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var direction = "above";
    var radios = document.querySelectorAll('input[name="direction"]');
    for (var i = 0; i < radios.length; i++) {
      if (radios[i].checked) direction = radios[i].value;
    }
    var result = sendToBot({
      alert: { target: $("alert-price").value, direction: direction },
    });
    if (result.error) showFieldError("alert-error", result.error);
    else showFieldError("alert-error", null);
  });

  $("change-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var result = sendToBot({
      tokenChange: { coingecko_id: $("change-input").value },
    });
    if (result.error) showFieldError("change-error", result.error);
    else showFieldError("change-error", null);
  });

  if (tg) {
    tg.MainButton.setText("Send to bot");
    tg.MainButton.onClick(function () {
      var direction = "above";
      var radios = document.querySelectorAll('input[name="direction"]');
      for (var i = 0; i < radios.length; i++) {
        if (radios[i].checked) direction = radios[i].value;
      }
      var parts = {};
      if ($("alert-price").value.trim() !== "") {
        parts.alert = { target: $("alert-price").value, direction: direction };
      }
      if ($("change-input").value.trim() !== "") {
        parts.tokenChange = { coingecko_id: $("change-input").value };
      }
      var result = sendToBot(parts);
      if (result.error) {
        if (parts.alert) showFieldError("alert-error", result.error);
        else showFieldError("change-error", result.error);
      }
    });
    var updateMainButton = function () {
      var hasAlert = $("alert-price").value.trim() !== "";
      var hasChange = $("change-input").value.trim() !== "";
      if (hasAlert || hasChange) tg.MainButton.show();
      else tg.MainButton.hide();
    };
    $("alert-price").addEventListener("input", updateMainButton);
    $("change-input").addEventListener("input", updateMainButton);
    updateMainButton();
    tg.ready();
    tg.expand();
  }

  if (state.token) {
    fetchLive().finally(function () { dismissReveal(); });
    scheduleRefresh();
  } else {
    dismissReveal();
  }
  setTimeout(dismissReveal, REVEAL_MAX_MS);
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
    fmtPrice: fmtPrice,
    fmtChange: fmtChange,
    fmtCompact: fmtCompact,
    fmtTime: fmtTime,
    validateCoingeckoId: validateCoingeckoId,
    validateAlertPrice: validateAlertPrice,
    validateDirection: validateDirection,
    buildPricePayload: buildPricePayload,
    parseCoingeckoItem: parseCoingeckoItem,
    parseDexscreener: parseDexscreener,
    momentumRows: momentumRows,
    tapeText: tapeText,
    decodeSnapshot: decodeSnapshot,
    snapshotFromUrl: snapshotFromUrl,
    DEXSCREENER_BASE: DEXSCREENER_BASE,
    COINGECKO_BASE: COINGECKO_BASE,
    FETCH_TIMEOUT_MS: FETCH_TIMEOUT_MS,
  };
}
