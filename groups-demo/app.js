/* Control Room Mini App — the switchboard for a multi-group bot.
 *
 * Data comes from one place only: a snapshot the bot encoded into the
 * WebApp URL (?data=...). Every group, stat, ban, watchword, pending
 * broadcast and audit row is the bot's real database at open time —
 * the app labels them with the snapshot time and never invents a
 * value. There is no live price feed and no other API here: if the
 * snapshot is missing or unreadable, the app says so and shows honest
 * empty states instead of guessing.
 *
 * Admin changes are collected as pending changes and sent to the bot
 * in ONE payload via Telegram sendData (the MainButton). The bot
 * re-checks every value server-side (see webapp_groups.py) — the
 * client can never change a setting outside the whitelist, a group
 * it does not manage, or anything at all as a non-admin.
 *
 * Failure paths are handled, not hidden: wrong input is rejected
 * with a plain hint next to the field, a failed send leaves the app
 * open with the reason on screen, and sending twice is impossible —
 * the first send locks the button.
 */

"use strict";

/* ---------- Constants ---------- */

var SETTING_DEFS = [
  { key: "welcome_enabled", label: "Welcome messages", desc: "Greet new members when they join" },
  { key: "link_filter", label: "Link filter", desc: "Delete links from non-admins" },
];

var FLOOD_MIN = 1;
var FLOOD_MAX = 50;
var MAX_WELCOME_LEN = 500;
var MAX_BROADCAST_LEN = 4000;
var MAX_REASON_LEN = 200;
var MAX_WATCHWORD_LEN = 50;
var FLAG_ACTIONS = ["auto_flag", "watchword_hit"];

/* ---------- Pure formatting ---------- */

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

function pad2(n) {
  return (n < 10 ? "0" : "") + n;
}

function fmtScheduleTime(ts) {
  var d = new Date(ts * 1000);
  return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" +
    pad2(d.getUTCDate()) + " " + pad2(d.getUTCHours()) + ":" +
    pad2(d.getUTCMinutes()) + " UTC";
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

/* ---------- Validation (mirrors webapp_groups.py limits) ---------- */

function validateUserId(raw) {
  if (typeof raw !== "string") return null;
  var t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  var n = Number(t);
  if (!isFinite(n) || n <= 0 || Math.floor(n) !== n) return null;
  return n;
}

function validateWatchword(raw) {
  if (typeof raw !== "string") return null;
  var t = raw.trim().toLowerCase();
  if (!t || t.length > MAX_WATCHWORD_LEN) return null;
  return t;
}

function validateBroadcastText(raw) {
  if (typeof raw !== "string") return null;
  var t = raw.trim();
  if (!t || t.length > MAX_BROADCAST_LEN) return null;
  return t;
}

function validateWelcomeText(raw) {
  // Empty string is valid: it resets the group to the default welcome.
  if (typeof raw !== "string") return null;
  var t = raw.trim();
  if (t.length > MAX_WELCOME_LEN) return null;
  return t;
}

function validateReason(raw) {
  if (typeof raw !== "string") return null;
  var t = raw.trim();
  if (t.length > MAX_REASON_LEN) return null;
  return t;
}

function parseScheduleInput(value) {
  // datetime-local value, read as UTC to match the bot's /schedule.
  if (typeof value !== "string") return null;
  var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  var y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5];
  var ts = Math.floor(Date.UTC(y, mo - 1, d, h, mi) / 1000);
  if (!isFinite(ts)) return null;
  // Date.UTC rolls invalid dates over (month 13, Feb 30) — reject those.
  var back = new Date(ts * 1000);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 ||
      back.getUTCDate() !== d || back.getUTCHours() !== h ||
      back.getUTCMinutes() !== mi) return null;
  if (ts <= Math.floor(Date.now() / 1000)) return null; // must be future
  return ts;
}

/* ---------- Stats helpers (real DB values only) ---------- */

function topGroups(groups) {
  if (!Array.isArray(groups) || !groups.length) return [];
  var sorted = groups.slice().sort(function (a, b) {
    return (b.member_count || 0) - (a.member_count || 0);
  });
  var max = sorted[0].member_count || 0;
  return sorted.map(function (g) {
    var count = g.member_count || 0;
    return {
      chat_id: g.chat_id,
      title: g.title || String(g.chat_id),
      member_count: count,
      share: max > 0 ? count / max : 0,
    };
  });
}

function flagRows(audit) {
  if (!Array.isArray(audit)) return [];
  return audit.filter(function (row) {
    return FLAG_ACTIONS.indexOf(row.action) !== -1;
  });
}

/* ---------- Payload (app -> bot, sendData) ---------- */

function buildPayload(pending) {
  var payload = { version: 1, kind: "groups" };
  var changed = 0;
  var settings = [];
  Object.keys(pending.settings || {}).forEach(function (chatId) {
    Object.keys(pending.settings[chatId]).forEach(function (key) {
      settings.push({
        chat_id: Number(chatId),
        key: key,
        value: pending.settings[chatId][key],
      });
      changed += 1;
    });
  });
  if (settings.length) payload.settings = settings;

  var floods = [];
  Object.keys(pending.floodLimits || {}).forEach(function (chatId) {
    floods.push({ chat_id: Number(chatId), limit: pending.floodLimits[chatId] });
    changed += 1;
  });
  if (floods.length) payload.flood_limits = floods;

  var texts = [];
  Object.keys(pending.welcomeTexts || {}).forEach(function (chatId) {
    texts.push({ chat_id: Number(chatId), text: pending.welcomeTexts[chatId] });
    changed += 1;
  });
  if (texts.length) payload.welcome_texts = texts;

  if (pending.broadcast) {
    payload.broadcast = pending.broadcast;
    changed += 1;
  }
  if (pending.schedules && pending.schedules.length) {
    payload.schedules = pending.schedules.slice();
    changed += pending.schedules.length;
  }
  if (pending.unschedule && pending.unschedule.length) {
    payload.unschedule = pending.unschedule.slice();
    changed += pending.unschedule.length;
  }
  if (pending.globalban && pending.globalban.length) {
    payload.globalban = pending.globalban.slice();
    changed += pending.globalban.length;
  }
  if (pending.unglobalban && pending.unglobalban.length) {
    payload.unglobalban = pending.unglobalban.slice();
    changed += pending.unglobalban.length;
  }
  if (pending.watchwordAdd && pending.watchwordAdd.length) {
    payload.watchword_add = pending.watchwordAdd.slice();
    changed += pending.watchwordAdd.length;
  }
  if (pending.watchwordRemove && pending.watchwordRemove.length) {
    payload.watchword_remove = pending.watchwordRemove.slice();
    changed += pending.watchwordRemove.length;
  }
  if (pending.lockdown) {
    payload.lockdown = pending.lockdown;
    changed += 1;
  }
  if (!changed) return null;
  payload._changes = changed;
  return payload;
}

function countPending(pending) {
  var p = buildPayload(pending);
  return p ? p._changes : 0;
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

/* ---------- sendData availability (menu vs inline launch) ---------- */

// Telegram delivers sendData ONLY for apps launched from the bot's
// INLINE button. A menu-button launch gets no usable sendData path:
// initData carries a query_id, or the client has no sendData at all
// — either way the send silently never reaches the bot (live,
// 6 Dec 2026). Detect it and fall back to a visible deep link
// instead of a MainButton that silently does nothing.
function sendDataAvailable(initDataUnsafe) {
  return !(initDataUnsafe && initDataUnsafe.query_id);
}

function canSendData() {
  return !!tg && typeof tg.sendData === "function" &&
    sendDataAvailable(tg.initDataUnsafe);
}

// The menu-launch fallback: a link back to the bot that re-opens the
// Control Room from the bot's own message, where sendData works.
// The whole pending payload cannot ride a deep link (start params
// allow only [A-Za-z0-9_-], max 64 chars, and one payload can hold a
// 4000-char broadcast), so the link re-opens the app instead of
// pretending to carry the changes.
function buildControlRoomDeepLink(botUsername) {
  if (!botUsername) return null;
  return "https://t.me/" + botUsername + "?start=controlroom";
}

// The fallback notice, kept visible whenever sendData cannot deliver
// the queued changes (menu launch, or no sendData at all).
function showSendNote(show) {
  var note = el("send-note");
  if (!note) return;
  if (!show) { note.hidden = true; return; }
  var link = el("send-deeplink");
  var url = buildControlRoomDeepLink(state.botUsername);
  if (url && link) {
    link.href = url;
    link.textContent = "Open the bot to apply →";
  }
  note.hidden = false;
}

// Appended to "queued" hints when this view cannot send: the change
// is queued locally only, and the note at the top is where to finish it.
function menuSuffix() {
  return canSendData()
    ? ""
    : " This view can't send to the bot — use the link at the top.";
}

/* ---------- State ---------- */

function freshPending() {
  return {
    settings: {},
    floodLimits: {},
    welcomeTexts: {},
    broadcast: null,
    schedules: [],
    unschedule: [],
    globalban: [],
    unglobalban: [],
    watchwordAdd: [],
    watchwordRemove: [],
    lockdown: null,
  };
}

var state = {
  snapshot: null,
  tab: "groups",
  sending: false,
  barsGrown: false,
  pending: freshPending(),
  broadcastTargets: "all", // "all" | [chat_id, ...]
  expanded: {}, // chat_id -> bool
  botUsername: "indirect_groups_demo_bot",
  welcomeNotes: {}, // chat_id -> last queue-note text (survives re-render)
};

function isAdmin() {
  return !!(state.snapshot && state.snapshot.is_admin);
}

function groups() {
  return (state.snapshot && state.snapshot.groups) || [];
}

function groupById(chatId) {
  var found = null;
  groups().forEach(function (g) {
    if (g.chat_id === chatId) found = g;
  });
  return found;
}

function baseSettings(chatId) {
  var g = groupById(chatId);
  if (g && g.settings) return g.settings;
  return { welcome_enabled: true, link_filter: true, flood_limit: 5, welcome_text: "" };
}

function currentSetting(chatId, key) {
  var p = state.pending.settings[chatId];
  if (p && Object.prototype.hasOwnProperty.call(p, key)) return p[key];
  return !!baseSettings(chatId)[key];
}

function currentFlood(chatId) {
  if (Object.prototype.hasOwnProperty.call(state.pending.floodLimits, chatId)) {
    return state.pending.floodLimits[chatId];
  }
  return baseSettings(chatId).flood_limit || 5;
}

function currentWelcome(chatId) {
  if (Object.prototype.hasOwnProperty.call(state.pending.welcomeTexts, chatId)) {
    return state.pending.welcomeTexts[chatId];
  }
  return baseSettings(chatId).welcome_text || "";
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

function showSendStatus(text) {
  var box = el("send-status");
  box.textContent = text;
  box.hidden = false;
}

function hideSendStatus() {
  el("send-status").hidden = true;
}

function renderHeader() {
  var snap = state.snapshot;
  var pill = el("status-pill");
  if (!snap) {
    el("board-line").textContent = "All groups, one board.";
    pill.textContent = "No snapshot";
    pill.classList.add("warn");
    el("snapshot-time").textContent = "—";
    el("snapshot-note").textContent = "";
    return;
  }
  var totals = snap.totals || { groups: 0, members: 0, locked: 0 };
  el("board-line").textContent =
    totals.groups + (totals.groups === 1 ? " group" : " groups") +
    " · " + fmtCount(totals.members) + " members";
  if (totals.locked > 0) {
    pill.textContent = "Lockdown active";
    pill.classList.add("alert");
    pill.classList.remove("warn");
  } else {
    pill.textContent = totals.groups ? "All open" : "No groups";
    pill.classList.remove("alert");
    pill.classList.add("warn");
  }
  el("snapshot-time").textContent = timeOfDay(snap.ts);
  el("snapshot-note").textContent =
    "Snapshot from " + timeOfDay(snap.ts) +
    " — reopen the app to refresh the numbers.";
}

function renderTotals() {
  var snap = state.snapshot;
  var box = el("totals");
  box.innerHTML = "";
  if (!snap) return;
  var t = snap.totals || { groups: 0, members: 0, bans: 0, pending: 0 };
  var tiles = [
    ["Groups", fmtCount(t.groups)],
    ["Members", fmtCount(t.members)],
    ["Global bans", fmtCount(t.bans)],
    ["Scheduled", fmtCount(t.pending)],
  ];
  tiles.forEach(function (tile) {
    var div = document.createElement("div");
    div.className = "total-tile";
    div.innerHTML = '<span class="total-value mono">' + tile[1] + '</span>' +
      '<span class="total-label">' + tile[0] + "</span>";
    box.appendChild(div);
  });
}

function groupRowHTML(g, maxMembers) {
  var share = maxMembers > 0 ? (g.member_count || 0) / maxMembers : 0;
  var dirty = state.pending.settings[g.chat_id] ||
    Object.prototype.hasOwnProperty.call(state.pending.floodLimits, g.chat_id) ||
    Object.prototype.hasOwnProperty.call(state.pending.welcomeTexts, g.chat_id);
  var open = !!state.expanded[g.chat_id];
  var welcomeNote = state.welcomeNotes[g.chat_id] || "";
  return '<article class="group-row' + (dirty ? " dirty" : "") + '" data-chat="' + g.chat_id + '">' +
    '<button type="button" class="group-head" aria-expanded="' + open + '">' +
      '<span class="group-top">' +
        '<span class="group-name">' + escapeHtml(g.title || String(g.chat_id)) + "</span>" +
        '<span class="group-count mono">' + fmtCount(g.member_count || 0) +
          ((g.member_count || 0) === 1 ? " member" : " members") + "</span>" +
      "</span>" +
      '<span class="group-bar" aria-hidden="true"><i data-bar style="width:' +
        Math.round(share * 100) + '%"></i></span>' +
      '<span class="group-foot">' +
        (g.locked ? '<span class="lock-stamp">Locked</span>' : '<span class="group-ok">Open</span>') +
        '<span class="group-chevron" aria-hidden="true">' + (open ? "▴" : "▾") + "</span>" +
      "</span>" +
    "</button>" +
    '<div class="group-settings" ' + (open ? "" : "hidden") + ">" +
      '<div class="toggle-list" data-toggles></div>' +
      '<div class="field flood-field">' +
        '<span class="field-label" id="flood-label-' + g.chat_id + '">Flood limit — messages per minute</span>' +
        '<div class="stepper" role="group" aria-labelledby="flood-label-' + g.chat_id + '">' +
          '<button type="button" class="step-btn" data-step="-1" aria-label="Lower flood limit">−</button>' +
          '<span class="step-value mono" data-flood-value>' + currentFlood(g.chat_id) + "</span>" +
          '<button type="button" class="step-btn" data-step="1" aria-label="Raise flood limit">+</button>' +
        "</div>" +
      "</div>" +
      '<div class="field">' +
        '<label for="welcome-' + g.chat_id + '">Custom welcome text</label>' +
        '<textarea id="welcome-' + g.chat_id + '" rows="2" maxlength="500" placeholder="Welcome to {group}, {name}! Please read the pinned rules."></textarea>' +
        '<p class="hint">{name} is the new member, {group} is the group name. Empty means the default welcome.</p>' +
      "</div>" +
      '<button type="button" class="ghost-btn queue-welcome">Queue welcome text</button>' +
      '<p class="hint queue-note"' + (welcomeNote ? "" : " hidden") + ">" +
        escapeHtml(welcomeNote) + "</p>" +
    "</div>" +
  "</article>";
}

function toggleRowHTML(def, chatId) {
  var on = currentSetting(chatId, def.key);
  var dirty = state.pending.settings[chatId] &&
    Object.prototype.hasOwnProperty.call(state.pending.settings[chatId], def.key);
  return '<div class="toggle-row' + (dirty ? " dirty" : "") + '" data-toggle="' + def.key + '">' +
    '<div class="toggle-text"><strong>' + escapeHtml(def.label) + "</strong>" +
    "<p>" + escapeHtml(def.desc) + "</p></div>" +
    '<button type="button" class="switch' + (on ? " on" : "") + '" role="switch" ' +
    'aria-checked="' + on + '" aria-label="' + escapeHtml(def.label) + '"' +
    (isAdmin() ? "" : " disabled") + "></button></div>";
}

function renderGroups() {
  var list = groups();
  var board = el("group-board");
  board.innerHTML = "";
  el("groups-empty").hidden = list.length > 0 || !state.snapshot;
  if (!state.snapshot) return;
  var max = 0;
  list.forEach(function (g) { max = Math.max(max, g.member_count || 0); });
  list.forEach(function (g) {
    var wrap = document.createElement("div");
    wrap.innerHTML = groupRowHTML(g, max);
    var row = wrap.firstChild;
    var head = row.querySelector(".group-head");
    head.addEventListener("click", function () {
      state.expanded[g.chat_id] = !state.expanded[g.chat_id];
      haptic("select");
      renderGroups();
    });
    // Toggles.
    var toggleBox = row.querySelector("[data-toggles]");
    SETTING_DEFS.forEach(function (def) {
      var tWrap = document.createElement("div");
      tWrap.innerHTML = toggleRowHTML(def, g.chat_id);
      var tRow = tWrap.firstChild;
      var btn = tRow.querySelector(".switch");
      btn.addEventListener("click", function () {
        if (!isAdmin()) return;
        var base = !!baseSettings(g.chat_id)[def.key];
        var next = !currentSetting(g.chat_id, def.key);
        if (!state.pending.settings[g.chat_id]) state.pending.settings[g.chat_id] = {};
        if (next === base) {
          delete state.pending.settings[g.chat_id][def.key];
          if (!Object.keys(state.pending.settings[g.chat_id]).length) {
            delete state.pending.settings[g.chat_id];
          }
        } else {
          state.pending.settings[g.chat_id][def.key] = next;
        }
        haptic("select");
        renderGroups();
        updateMainButton();
      });
      toggleBox.appendChild(tRow);
    });
    // Flood stepper.
    var stepValue = row.querySelector("[data-flood-value]");
    row.querySelectorAll(".step-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (!isAdmin()) return;
        var next = currentFlood(g.chat_id) + Number(btn.dataset.step);
        if (next < FLOOD_MIN) next = FLOOD_MIN;
        if (next > FLOOD_MAX) next = FLOOD_MAX;
        var base = baseSettings(g.chat_id).flood_limit || 5;
        if (next === base) delete state.pending.floodLimits[g.chat_id];
        else state.pending.floodLimits[g.chat_id] = next;
        haptic("select");
        renderGroups();
        updateMainButton();
      });
    });
    stepValue.textContent = String(currentFlood(g.chat_id));
    // Welcome text.
    var area = row.querySelector("#welcome-" + g.chat_id);
    area.value = currentWelcome(g.chat_id);
    area.disabled = !isAdmin();
    var queueBtn = row.querySelector(".queue-welcome");
    var note = row.querySelector(".queue-note");
    queueBtn.disabled = !isAdmin();
    queueBtn.addEventListener("click", function () {
      if (!isAdmin()) return;
      var text = validateWelcomeText(area.value);
      if (text === null) {
        note.textContent = "Welcome text is too long (max 500 characters).";
        note.hidden = false;
        area.classList.add("invalid");
        haptic("error");
        return;
      }
      area.classList.remove("invalid");
      var base = baseSettings(g.chat_id).welcome_text || "";
      if (text === base) {
        delete state.pending.welcomeTexts[g.chat_id];
        // Kept in state, not on the DOM node: renderGroups rebuilds
        // the row right after this, which used to wipe the note.
        state.welcomeNotes[g.chat_id] = "Matches the current text — nothing queued.";
      } else {
        state.pending.welcomeTexts[g.chat_id] = text;
        state.welcomeNotes[g.chat_id] = text
          ? "Welcome text queued — apply below." + menuSuffix()
          : "Reset to the default welcome queued — apply below." + menuSuffix();
      }
      haptic("select");
      renderGroups();
      updateMainButton();
    });
    board.appendChild(row);
  });
  // Grow the bars after first paint only (no-op under reduced motion,
  // and no re-animation on later re-renders from toggle clicks).
  if (state.barsGrown) return;
  state.barsGrown = true;
  if (window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  board.querySelectorAll("[data-bar]").forEach(function (bar) {
    var target = bar.style.width;
    bar.style.width = "0%";
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { bar.style.width = target; });
    });
  });
}

function renderBroadcast() {
  var hasGroups = groups().length > 0;
  var admin = isAdmin();
  var chips = el("bc-targets");
  chips.innerHTML = "";
  var allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "chip" + (state.broadcastTargets === "all" ? " on" : "");
  allBtn.textContent = "All groups";
  allBtn.setAttribute("aria-pressed", state.broadcastTargets === "all" ? "true" : "false");
  allBtn.disabled = !admin || !hasGroups;
  allBtn.addEventListener("click", function () {
    state.broadcastTargets = "all";
    haptic("select");
    renderBroadcast();
  });
  chips.appendChild(allBtn);
  groups().forEach(function (g) {
    var selected = Array.isArray(state.broadcastTargets) &&
      state.broadcastTargets.indexOf(g.chat_id) !== -1;
    var chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip" + (selected ? " on" : "");
    chip.textContent = g.title || String(g.chat_id);
    chip.setAttribute("aria-pressed", selected ? "true" : "false");
    chip.disabled = !admin;
    chip.addEventListener("click", function () {
      var current = Array.isArray(state.broadcastTargets)
        ? state.broadcastTargets.slice() : [g.chat_id];
      // Clicking a group chip while "All" is on starts a custom pick.
      if (state.broadcastTargets === "all") current = [g.chat_id];
      else {
        var i = current.indexOf(g.chat_id);
        if (i === -1) current.push(g.chat_id);
        else current.splice(i, 1);
      }
      state.broadcastTargets = current.length ? current : "all";
      haptic("select");
      renderBroadcast();
    });
    chips.appendChild(chip);
  });

  var count = el("bc-text").value.length;
  el("bc-count").textContent = String(count);
  el("bc-send-now").disabled = !admin || !hasGroups;
  el("sched-queue").disabled = !admin || !hasGroups;
  if (!hasGroups && state.snapshot) {
    el("bc-note").textContent = "No groups yet — add the bot to a group as an admin first.";
  } else if (!canSendData()) {
    el("bc-note").textContent = "This view can't send to the bot — queue here, " +
      "then use the link at the top to open the bot and apply.";
  } else {
    el("bc-note").textContent = "Queued broadcasts go to the bot when you apply.";
  }

  // Queued this visit.
  var queued = el("bc-queued");
  queued.innerHTML = "";
  var hasQueued = !!state.pending.broadcast || state.pending.schedules.length > 0;
  el("bc-queued-block").hidden = !hasQueued;
  if (state.pending.broadcast) {
    var li = document.createElement("li");
    li.className = "queued-row";
    var targets = state.pending.broadcast.targets === "all"
      ? "All groups"
      : state.pending.broadcast.targets.length + " group(s)";
    li.innerHTML = '<span class="queued-kind">Send now · ' + escapeHtml(targets) + "</span>" +
      '<span class="queued-text">' + escapeHtml(state.pending.broadcast.text) + "</span>";
    var rm = document.createElement("button");
    rm.type = "button";
    rm.className = "mini-btn";
    rm.textContent = "Remove";
    rm.addEventListener("click", function () {
      state.pending.broadcast = null;
      haptic("select");
      renderBroadcast();
      updateMainButton();
    });
    li.appendChild(rm);
    queued.appendChild(li);
  }
  state.pending.schedules.forEach(function (s, idx) {
    var row = document.createElement("li");
    row.className = "queued-row";
    row.innerHTML = '<span class="queued-kind">Scheduled · ' + fmtScheduleTime(s.send_at) + "</span>" +
      '<span class="queued-text">' + escapeHtml(s.text) + "</span>";
    var rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "mini-btn";
    rmBtn.textContent = "Remove";
    rmBtn.addEventListener("click", function () {
      state.pending.schedules.splice(idx, 1);
      haptic("select");
      renderBroadcast();
      updateMainButton();
    });
    row.appendChild(rmBtn);
    queued.appendChild(row);
  });

  // Pending scheduled broadcasts from the bot.
  var list = el("sched-list");
  list.innerHTML = "";
  var sched = (state.snapshot && state.snapshot.schedules) || [];
  el("sched-empty").hidden = sched.length > 0 || !state.snapshot;
  sched.forEach(function (s) {
    var cancelled = state.pending.unschedule.indexOf(s.id) !== -1;
    var item = document.createElement("li");
    item.className = "sched-row" + (cancelled ? " cancelled" : "");
    item.innerHTML = '<span class="sched-time mono">' + fmtScheduleTime(s.send_at) + "</span>" +
      '<span class="sched-text">' + escapeHtml(s.text) + "</span>";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mini-btn";
    btn.textContent = cancelled ? "Undo cancel" : "Cancel";
    btn.disabled = !admin;
    btn.addEventListener("click", function () {
      var i = state.pending.unschedule.indexOf(s.id);
      if (i === -1) state.pending.unschedule.push(s.id);
      else state.pending.unschedule.splice(i, 1);
      haptic("select");
      renderBroadcast();
      updateMainButton();
    });
    item.appendChild(btn);
    list.appendChild(item);
  });
}

function renderSafety() {
  var snap = state.snapshot;
  var admin = isAdmin();
  var locked = snap && snap.totals ? snap.totals.locked || 0 : 0;
  var queuedLock = state.pending.lockdown;
  var lockState = el("lockdown-state");
  if (queuedLock) {
    lockState.textContent = queuedLock.on
      ? "Lockdown queued — apply below to lock every group." + menuSuffix()
      : "Unlock queued — apply below to open every group." + menuSuffix();
  } else if (locked > 0) {
    lockState.textContent = locked + (locked === 1 ? " group is" : " groups are") +
      " locked right now. Only admins can post there.";
  } else {
    lockState.textContent = "All groups open.";
  }
  el("lock-all").disabled = !admin;
  el("unlock-all").disabled = !admin;
  el("ban-add").disabled = !admin;
  el("word-add").disabled = !admin;

  // Bans.
  var bans = (snap && snap.bans) || [];
  var banList = el("ban-list");
  banList.innerHTML = "";
  el("ban-empty").hidden = bans.length > 0 ||
    state.pending.globalban.length > 0 || !snap;
  bans.forEach(function (b) {
    var queuedRemove = state.pending.unglobalban.indexOf(b.user_id) !== -1;
    var li = document.createElement("li");
    li.className = "ban-row" + (queuedRemove ? " queued-remove" : "");
    var who = b.username ? "@" + b.username + " · user " + b.user_id : "user " + b.user_id;
    li.innerHTML = '<span class="ban-who mono">' + escapeHtml(who) + "</span>" +
      '<span class="ban-reason">' + escapeHtml(b.reason || "No reason given") + "</span>" +
      '<span class="ban-when mono">' + relativeTime(b.banned_at) + "</span>";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mini-btn";
    btn.textContent = queuedRemove ? "Undo remove" : "Remove";
    btn.disabled = !admin;
    btn.addEventListener("click", function () {
      var i = state.pending.unglobalban.indexOf(b.user_id);
      if (i === -1) state.pending.unglobalban.push(b.user_id);
      else state.pending.unglobalban.splice(i, 1);
      haptic("select");
      renderSafety();
      updateMainButton();
    });
    li.appendChild(btn);
    banList.appendChild(li);
  });
  state.pending.globalban.forEach(function (entry, idx) {
    var li = document.createElement("li");
    li.className = "ban-row queued-new";
    li.innerHTML = '<span class="ban-who mono">user ' + entry.user_id + ' · queued</span>' +
      '<span class="ban-reason">' + escapeHtml(entry.reason || "No reason given") + "</span>" +
      '<span class="ban-when mono">not sent yet</span>';
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mini-btn";
    btn.textContent = "Remove";
    btn.addEventListener("click", function () {
      state.pending.globalban.splice(idx, 1);
      haptic("select");
      renderSafety();
      updateMainButton();
    });
    li.appendChild(btn);
    banList.appendChild(li);
  });

  // Watchwords.
  var words = (snap && snap.watchwords) || [];
  var chips = el("word-chips");
  chips.innerHTML = "";
  var shown = words.filter(function (w) {
    return state.pending.watchwordRemove.indexOf(w) === -1;
  });
  state.pending.watchwordAdd.forEach(function (w) { shown.push(w); });
  el("word-empty").hidden = shown.length > 0 || !snap;
  shown.forEach(function (w) {
    var queued = state.pending.watchwordAdd.indexOf(w) !== -1;
    var chip = document.createElement("span");
    chip.className = "chip word-chip" + (queued ? " queued" : "");
    chip.textContent = w;
    var x = document.createElement("button");
    x.type = "button";
    x.className = "chip-x";
    x.textContent = "×";
    x.setAttribute("aria-label", "Stop watching " + w);
    x.disabled = !admin;
    x.addEventListener("click", function () {
      if (queued) {
        state.pending.watchwordAdd.splice(state.pending.watchwordAdd.indexOf(w), 1);
      } else if (state.pending.watchwordRemove.indexOf(w) === -1) {
        state.pending.watchwordRemove.push(w);
      }
      haptic("select");
      renderSafety();
      updateMainButton();
    });
    chip.appendChild(x);
    chips.appendChild(chip);
  });
  // Words queued for removal still show in the count below.
  if (state.pending.watchwordRemove.length) {
    var note = document.createElement("p");
    note.className = "hint";
    note.textContent = state.pending.watchwordRemove.length +
      " watchword(s) queued for removal — apply below.";
    chips.appendChild(note);
  }

  // Auto-flags.
  var flags = flagRows(snap ? snap.audit : []);
  var flagList = el("flag-list");
  flagList.innerHTML = "";
  el("flag-empty").hidden = flags.length > 0 || !snap;
  flags.forEach(function (row) {
    var li = document.createElement("li");
    li.className = "flag-row";
    li.innerHTML = '<span class="flag-action mono">' + escapeHtml(row.action) + "</span>" +
      '<span class="flag-detail">' + escapeHtml(row.detail || "") + "</span>" +
      '<span class="flag-time mono">' + relativeTime(row.ts) + "</span>";
    flagList.appendChild(li);
  });
}

function renderActivity() {
  var snap = state.snapshot;
  var stats = (snap && snap.stats) || {};
  var totals = (snap && snap.totals) || { groups: 0, members: 0, bans: 0 };
  var box = el("stats");
  box.innerHTML = "";
  var rows = [
    ["Groups managed", totals.groups],
    ["Total members", totals.members],
    ["Messages moderated", stats.messages_moderated || 0],
    ["Members joined", stats.members_joined || 0],
    ["Broadcasts sent", stats.broadcasts_sent || 0],
    ["Lockdowns triggered", stats.lockdowns_triggered || 0],
    ["Flags raised", stats.flags_raised || 0],
    ["Global bans", totals.bans],
  ];
  var total = 0;
  rows.forEach(function (r) { total += r[1]; });
  rows.forEach(function (r) {
    var tile = document.createElement("div");
    tile.className = "stat";
    tile.innerHTML = '<span class="stat-value mono">' + fmtCount(r[1]) + "</span>" +
      '<span class="stat-label">' + r[0] + "</span>";
    box.appendChild(tile);
  });
  el("stats-empty").hidden = total > 0 || !snap;

  var top = topGroups(snap ? snap.groups : []);
  var topList = el("top-list");
  topList.innerHTML = "";
  el("top-empty").hidden = top.length > 0 || !snap;
  top.forEach(function (g, i) {
    var li = document.createElement("li");
    li.className = "top-row";
    li.innerHTML = '<span class="top-rank mono">' + (i + 1) + "</span>" +
      '<span class="top-main"><span class="top-name">' + escapeHtml(g.title) + "</span>" +
      '<span class="top-bar" aria-hidden="true"><i style="width:' +
        Math.round(g.share * 100) + '%"></i></span></span>' +
      '<span class="top-count mono">' + fmtCount(g.member_count) + "</span>";
    topList.appendChild(li);
  });

  var audit = (snap && snap.audit) || [];
  var auditList = el("audit-list");
  auditList.innerHTML = "";
  el("audit-empty").hidden = audit.length > 0 || !snap;
  var now = Math.floor(Date.now() / 1000);
  audit.forEach(function (row) {
    var li = document.createElement("li");
    li.className = "audit-row";
    var admin = row.admin_id ? "admin " + row.admin_id : "system";
    li.innerHTML = '<span class="audit-action mono">' + escapeHtml(row.action) + "</span>" +
      '<span class="audit-detail">' + escapeHtml(row.detail || "") + "</span>" +
      '<span class="audit-meta mono">' + escapeHtml(admin) + " · " +
        relativeTime(row.ts, now) + "</span>";
    auditList.appendChild(li);
  });
}

function renderTabs() {
  document.querySelectorAll(".tabs [data-tab]").forEach(function (btn) {
    var active = btn.dataset.tab === state.tab;
    btn.setAttribute("aria-selected", active ? "true" : "false");
    btn.classList.toggle("active", active);
  });
  ["groups", "broadcast", "safety", "activity"].forEach(function (name) {
    el("tab-" + name).hidden = name !== state.tab;
  });
}

function renderAll() {
  renderHeader();
  renderTotals();
  renderGroups();
  renderBroadcast();
  renderSafety();
  renderActivity();
  renderTabs();
}

function updateMainButton() {
  var n = countPending(state.pending);
  if (!tg) return;
  var btn = tg.MainButton;
  if (!n || state.sending) { btn.hide(); showSendNote(false); return; }
  if (!canSendData()) {
    // Menu launch: the MainButton's sendData would never arrive.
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
  if (state.sending) return; // double-submit guard: one send per visit
  var payload = buildPayload(state.pending);
  if (!payload) return;
  delete payload._changes;
  if (!tg) {
    showSendStatus("Open Control Room from the bot to apply changes — " +
      "nothing was sent from this preview.");
    return;
  }
  if (!canSendData()) {
    // Menu launch: sendData would never reach the bot. Never
    // pretend the send worked — stay open and point at the note.
    showSendNote(true);
    haptic("error");
    return;
  }
  state.sending = true;
  updateMainButton();
  try {
    tg.sendData(JSON.stringify(payload));
  } catch (e) {
    // API down / send failed: stay open, say so honestly, allow retry.
    state.sending = false;
    showSendStatus("Could not send — check your connection and try again. " +
      "Your changes are still queued.");
    updateMainButton();
    haptic("error");
    return;
  }
  haptic("success");
  setTimeout(function () { try { tg.close(); } catch (e) {} }, 1200);
}

/* ---------- Branded loading reveal ---------- */

function dismissReveal() {
  var r = el("reveal");
  if (!r || r.dataset.done) return;
  r.dataset.done = "1";
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    r.hidden = true;
    return;
  }
  r.classList.add("reveal-out");
  setTimeout(function () { r.hidden = true; }, 600);
}

/* ---------- Init ---------- */

function init() {
  if (typeof document === "undefined") return;
  var snap = null;
  if (typeof window !== "undefined" && window.location) {
    snap = snapshotFromURL(window.location.search || "");
  }
  state.snapshot = snap;
  if (snap && snap.bot_username) state.botUsername = snap.bot_username;

  if (document.readyState === "complete") dismissReveal();
  else window.addEventListener("load", dismissReveal);
  setTimeout(dismissReveal, 1200);

  // No snapshot at all (opened without ?data, or the data was
  // unreadable): say so honestly instead of rendering an empty board.
  // Outside Telegram the preview note shows instead.
  if (!snap) {
    var note = el("outside-note");
    if (tg) {
      note.textContent = "No group data arrived with this link. " +
        "Open Control Room from the bot to load your groups.";
    }
    note.hidden = false;
  } else if (!tg) {
    el("outside-note").hidden = false;
  }

  if (tg) {
    tg.ready();
    tg.expand();
    applyTheme();
    tg.onEvent("themeChanged", applyTheme);
  }
  if (snap && !snap.is_admin) {
    el("notadmin-note").hidden = false;
  }

  renderAll();

  document.querySelectorAll(".tabs [data-tab]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      state.tab = btn.dataset.tab;
      haptic("select");
      renderTabs();
    });
  });

  el("bc-text").addEventListener("input", function () {
    el("bc-count").textContent = String(el("bc-text").value.length);
  });

  el("bc-send-now").addEventListener("click", function () {
    if (!isAdmin() || !groups().length) return;
    var text = validateBroadcastText(el("bc-text").value);
    var note = el("bc-note");
    if (text === null) {
      note.textContent = "Write the broadcast first (1–4000 characters).";
      el("bc-text").classList.add("invalid");
      haptic("error");
      return;
    }
    el("bc-text").classList.remove("invalid");
    state.pending.broadcast = {
      text: text,
      targets: state.broadcastTargets === "all"
        ? "all" : state.broadcastTargets.slice(),
    };
    note.textContent = "Broadcast queued — apply below to send it." + menuSuffix();
    haptic("select");
    renderBroadcast();
    updateMainButton();
  });

  el("sched-queue").addEventListener("click", function () {
    if (!isAdmin() || !groups().length) return;
    var hint = el("sched-hint");
    var sendAt = parseScheduleInput(el("sched-when").value);
    var text = validateBroadcastText(el("sched-text").value);
    if (sendAt === null) {
      hint.textContent = "Pick a future date and time (UTC).";
      el("sched-when").classList.add("invalid");
      haptic("error");
      return;
    }
    el("sched-when").classList.remove("invalid");
    if (text === null) {
      hint.textContent = "Write the scheduled message (1–4000 characters).";
      el("sched-text").classList.add("invalid");
      haptic("error");
      return;
    }
    el("sched-text").classList.remove("invalid");
    var duplicate = state.pending.schedules.some(function (s) {
      return s.send_at === sendAt && s.text === text;
    }) || ((state.snapshot && state.snapshot.schedules) || []).some(function (s) {
      return s.send_at === sendAt && s.text === text;
    });
    if (duplicate) {
      hint.textContent = "That broadcast is already scheduled for that time.";
      haptic("error");
      return;
    }
    state.pending.schedules.push({ send_at: sendAt, text: text });
    hint.textContent = "Scheduled broadcast queued — apply below." + menuSuffix();
    el("sched-when").value = "";
    el("sched-text").value = "";
    haptic("select");
    renderBroadcast();
    updateMainButton();
  });

  el("lock-all").addEventListener("click", function () {
    if (!isAdmin()) return;
    state.pending.lockdown = { on: true };
    haptic("select");
    renderSafety();
    updateMainButton();
  });

  el("unlock-all").addEventListener("click", function () {
    if (!isAdmin()) return;
    state.pending.lockdown = { on: false };
    haptic("select");
    renderSafety();
    updateMainButton();
  });

  el("ban-add").addEventListener("click", function () {
    if (!isAdmin()) return;
    var hint = el("ban-hint");
    var userId = validateUserId(el("ban-user").value);
    if (userId === null) {
      hint.textContent = "Enter a Telegram user ID — digits only, e.g. 123456789.";
      el("ban-user").classList.add("invalid");
      haptic("error");
      return;
    }
    el("ban-user").classList.remove("invalid");
    var reason = validateReason(el("ban-reason").value);
    if (reason === null) {
      hint.textContent = "Reason is too long (max 200 characters).";
      el("ban-reason").classList.add("invalid");
      haptic("error");
      return;
    }
    el("ban-reason").classList.remove("invalid");
    var already = ((state.snapshot && state.snapshot.bans) || []).some(function (b) {
      return b.user_id === userId;
    }) || state.pending.globalban.some(function (b) {
      return b.user_id === userId;
    });
    if (already) {
      hint.textContent = "User " + userId + " is already on the shared ban list.";
      haptic("error");
      return;
    }
    state.pending.globalban.push({ user_id: userId, reason: reason });
    hint.textContent = "Global ban queued — apply below." + menuSuffix();
    el("ban-user").value = "";
    el("ban-reason").value = "";
    haptic("select");
    renderSafety();
    updateMainButton();
  });

  el("word-add").addEventListener("click", function () {
    if (!isAdmin()) return;
    var hint = el("word-hint");
    var word = validateWatchword(el("word-input").value);
    if (word === null) {
      hint.textContent = "Enter a word or short phrase (1–50 characters).";
      el("word-input").classList.add("invalid");
      haptic("error");
      return;
    }
    el("word-input").classList.remove("invalid");
    var already = ((state.snapshot && state.snapshot.watchwords) || []).indexOf(word) !== -1 ||
      state.pending.watchwordAdd.indexOf(word) !== -1;
    if (already) {
      hint.textContent = "“" + word + "” is already watched.";
      haptic("error");
      return;
    }
    // Re-adding a word queued for removal just cancels the removal.
    var rmIdx = state.pending.watchwordRemove.indexOf(word);
    if (rmIdx !== -1) state.pending.watchwordRemove.splice(rmIdx, 1);
    else state.pending.watchwordAdd.push(word);
    hint.textContent = "Watchword queued — apply below." + menuSuffix();
    el("word-input").value = "";
    haptic("select");
    renderSafety();
    updateMainButton();
  });

  if (tg) {
    tg.MainButton.onClick(applyChanges);
  }
  updateMainButton();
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
    SETTING_DEFS: SETTING_DEFS,
    FLOOD_MIN: FLOOD_MIN,
    FLOOD_MAX: FLOOD_MAX,
    MAX_WELCOME_LEN: MAX_WELCOME_LEN,
    MAX_BROADCAST_LEN: MAX_BROADCAST_LEN,
    MAX_REASON_LEN: MAX_REASON_LEN,
    MAX_WATCHWORD_LEN: MAX_WATCHWORD_LEN,
    fmtCount: fmtCount,
    relativeTime: relativeTime,
    timeOfDay: timeOfDay,
    fmtScheduleTime: fmtScheduleTime,
    decodeSnapshot: decodeSnapshot,
    snapshotFromURL: snapshotFromURL,
    validateUserId: validateUserId,
    validateWatchword: validateWatchword,
    validateBroadcastText: validateBroadcastText,
    validateWelcomeText: validateWelcomeText,
    validateReason: validateReason,
    parseScheduleInput: parseScheduleInput,
    topGroups: topGroups,
    flagRows: flagRows,
    buildPayload: buildPayload,
    countPending: countPending,
    sendDataAvailable: sendDataAvailable,
    canSendData: canSendData,
    buildControlRoomDeepLink: buildControlRoomDeepLink,
  };
}
