/* Helpdesk Mini App — support tickets in the user's pocket.
 *
 * Data comes from one place only: a snapshot the bot encoded into the
 * WebApp URL (?data=...). Every ticket, status, reply and canned reply
 * shown here is the bot's real database state at open time — the app
 * never invents a ticket, a count, or a status. Each action (new ticket,
 * reply, canned reply, close, rating) is sent back as ONE payload via
 * Telegram sendData; the bot re-checks every value server-side
 * (see webapp_support.py) and the app closes after sending.
 *
 * Pure logic is exported for Node tests (tests/test_webapp.js); the DOM
 * code only runs when `document` exists.
 *
 * sendData only works when the app was launched from a reply-keyboard
 * button. From the menu button (or an inline button) the app gets no
 * usable sendData path: initData carries a query_id there, or the
 * client has no sendData at all — and a ticket "sent" that way never
 * reaches the bot (live bug, 6 Dec 2026). The app detects that launch
 * and never claims success: every submit action shows a visible deep
 * link (t.me/<bot>?start=<payload>) that continues the same action
 * in chat instead. The bot parses the link in handlers._start_deeplink
 * (see webapp_support.parse_start_payload).
 */

"use strict";

/* ---------- Constants (mirror database.py exactly) ---------- */

var CATEGORIES = [
  { id: "billing", label: "Billing" },
  { id: "technical", label: "Technical" },
  { id: "general", label: "General" },
];
var PRIORITIES = [
  { id: "low", label: "Low" },
  { id: "normal", label: "Normal" },
  { id: "urgent", label: "Urgent" },
];
var STATUSES = ["open", "answered", "closed"];
var MAX_DESCRIPTION_LEN = 2000;
var MAX_TEXT_LEN = 2000;
var MAX_SUMMARY_LEN = 500;

/* ---------- Pure formatting ---------- */

function formatAge(ts, nowSec) {
  var now = nowSec || Math.floor(Date.now() / 1000);
  var seconds = Math.max(0, now - ts);
  if (seconds < 60) return seconds + "s";
  var minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  var hours = Math.floor(minutes / 60);
  var remMin = minutes % 60;
  if (hours < 24) return remMin ? hours + "h " + remMin + "m" : hours + "h";
  var days = Math.floor(hours / 24);
  var remH = hours % 24;
  return remH ? days + "d " + remH + "h" : days + "d";
}

function categoryLabel(id) {
  for (var i = 0; i < CATEGORIES.length; i++) {
    if (CATEGORIES[i].id === id) return CATEGORIES[i].label;
  }
  return id;
}

function priorityLabel(id) {
  for (var i = 0; i < PRIORITIES.length; i++) {
    if (PRIORITIES[i].id === id) return PRIORITIES[i].label;
  }
  return id;
}

function statusLabel(status) {
  if (status === "open") return "Open";
  if (status === "answered") return "Answered";
  if (status === "closed") return "Closed";
  return status;
}

function isValidCategory(id) {
  return CATEGORIES.some(function (c) { return c.id === id; });
}

function isValidPriority(id) {
  return PRIORITIES.some(function (p) { return p.id === id; });
}

/* Urgent first, then oldest first — the same order /tickets shows. */
function sortQueue(tickets) {
  var weight = { urgent: 0, normal: 1, low: 2 };
  return tickets.slice().sort(function (a, b) {
    var wa = weight[a.priority] == null ? 3 : weight[a.priority];
    var wb = weight[b.priority] == null ? 3 : weight[b.priority];
    if (wa !== wb) return wa - wb;
    return a.created_at - b.created_at;
  });
}

function countsOf(tickets) {
  var open = 0, closed = 0;
  tickets.forEach(function (t) {
    if (t.status === "closed") closed += 1; else open += 1;
  });
  return { open: open, closed: closed };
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
    if (!Array.isArray(data.tickets)) return null;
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

/* ---------- Payloads (app -> bot, sendData) ---------- */

function validateNewTicket(form) {
  var errors = {};
  if (!isValidCategory(form.category)) errors.category = "Pick a category.";
  if (!isValidPriority(form.priority)) errors.priority = "Pick a priority.";
  var desc = typeof form.description === "string" ? form.description.trim() : "";
  if (!desc) errors.description = "Describe the problem in a few words first.";
  else if (desc.length > MAX_DESCRIPTION_LEN) {
    errors.description = "Keep the description under 2000 characters.";
  }
  return errors;
}

function buildNewTicketPayload(form) {
  return {
    version: 1,
    kind: "support",
    action: "new_ticket",
    category: form.category,
    priority: form.priority,
    description: form.description.trim(),
  };
}

function validateMessageText(raw) {
  var text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "Write a message first.";
  if (text.length > MAX_TEXT_LEN) return "Keep it under 2000 characters.";
  return null;
}

function buildReplyPayload(ticketId, text) {
  return {
    version: 1, kind: "support", action: "reply",
    ticket_id: ticketId, text: text.trim(),
  };
}

function buildCannedReplyPayload(ticketId, cannedKey) {
  return {
    version: 1, kind: "support", action: "reply_canned",
    ticket_id: ticketId, canned_key: cannedKey,
  };
}

function buildClosePayload(ticketId, summary) {
  var payload = {
    version: 1, kind: "support", action: "close", ticket_id: ticketId,
  };
  var s = typeof summary === "string" ? summary.trim() : "";
  if (s) payload.summary = s;
  return payload;
}

function buildRatePayload(ticketId, rating) {
  return {
    version: 1, kind: "support", action: "rate",
    ticket_id: ticketId, rating: rating,
  };
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ---------- sendData availability ---------- */

// Telegram delivers sendData ONLY for apps launched from a
// reply-keyboard button. Inline-keyboard and menu-button launches
// carry a query_id in initData instead — there the app must not
// pretend to send. initData is empty for keyboard launches, so the
// presence of a query_id is the launch-mode signal.
function sendDataAvailable(initDataUnsafe) {
  return !(initDataUnsafe && initDataUnsafe.query_id);
}

function canSendData() {
  // Two ways sendData can be missing: the launch carries a query_id
  // (inline / menu), or the client simply has no sendData function
  // at all (menu launches on some clients carry no query_id AND no
  // sendData — live, 6 Dec 2026: a ticket "sent" that way never
  // reached the bot). Both must fall back to the deep link.
  return !!tg && typeof tg.sendData === "function" &&
    sendDataAvailable(tg.initDataUnsafe);
}

// Deep-link start params allow only [A-Za-z0-9_-] and at most 64
// characters, so the link carries ids and short keys only — free
// text (description, reply, summary) is collected in chat after
// the tap. The bot parses these in webapp_support.parse_start_payload.
function buildDeepLink(botUsername, startParam) {
  if (!botUsername || !startParam) return null;
  return "https://t.me/" + botUsername + "?start=" + startParam;
}

var CANNED_KEY_RE = /^[A-Za-z0-9_-]{1,50}$/;

function deepLinkForPayload(payload, botUsername) {
  if (!payload || !botUsername) return null;
  var param = null;
  var label = null;
  if (payload.action === "new_ticket") {
    if (!isValidCategory(payload.category) || !isValidPriority(payload.priority)) {
      return null;
    }
    param = "ticket_" + payload.category + "_" + payload.priority;
    label = "Open your " + categoryLabel(payload.category) + " · " +
      priorityLabel(payload.priority) + " ticket in chat →";
  } else if (payload.action === "reply") {
    param = "reply_" + payload.ticket_id;
    label = "Send your reply in chat →";
  } else if (payload.action === "reply_canned") {
    // A canned key with characters outside the start-param alphabet
    // cannot ride in the link — fall back to the plain reply link
    // and let the bot ask for the text.
    if (typeof payload.canned_key === "string" && CANNED_KEY_RE.test(payload.canned_key)) {
      param = "canned_" + payload.ticket_id + "_" + payload.canned_key;
      label = "Send the '" + payload.canned_key + "' reply in chat →";
    } else {
      param = "reply_" + payload.ticket_id;
      label = "Send your reply in chat →";
    }
  } else if (payload.action === "close") {
    param = "close_" + payload.ticket_id;
    label = "Close ticket #" + payload.ticket_id + " in chat →";
  } else if (payload.action === "rate") {
    param = "rate_" + payload.ticket_id + "_" + (payload.rating === 1 ? "up" : "down");
    label = "Rate ticket #" + payload.ticket_id + " in chat →";
  } else {
    return null;
  }
  var url = buildDeepLink(botUsername, param);
  if (!url) return null;
  return { url: url, label: label };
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
  screen: "tickets",
  detailTicket: null,
  detailFromQueue: false,
  form: { category: null, priority: null },
  // Fallback when the app opens with no snapshot (menu button): this
  // demo bot's own public username, used for the deep links.
  botUsername: "indirect_support_demo_bot",
};

function el(id) { return document.getElementById(id); }

function isAdmin() {
  return !!(state.snapshot && state.snapshot.is_admin);
}

function allTickets() {
  if (!state.snapshot) return [];
  return state.snapshot.tickets || [];
}

function findTicket(id, fromQueue) {
  var list = fromQueue
    ? (state.snapshot.queue || [])
    : allTickets().concat(state.snapshot.queue || []);
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === id) return list[i];
  }
  return null;
}

/* ---------- Sending ---------- */

// The deep-link fallback, shown instead of a success note whenever
// sendData cannot deliver (menu / inline launch). `which` is "form"
// (new-ticket screen) or "detail" (ticket detail screen).
function showFallback(which, link) {
  var box = el(which === "form" ? "form-deeplink" : "detail-deeplink");
  var anchor = el(which === "form" ? "form-deeplink-anchor" : "detail-deeplink-anchor");
  var text = el(which === "form" ? "form-deeplink-text" : "detail-deeplink-text");
  if (!box || !anchor || !text) return;
  text.textContent = "This view can't send to the bot — tap the link to continue in chat:";
  anchor.href = link.url;
  anchor.textContent = link.label;
  box.hidden = false;
}

function hideFallbacks() {
  ["form-deeplink", "detail-deeplink"].forEach(function (id) {
    var box = el(id);
    if (box) box.hidden = true;
  });
}

// Live deep link for the new-ticket form: rendered whenever the
// category and priority are picked and sendData cannot deliver, so
// the user sees a tappable way to open the ticket before submitting.
function renderNewTicketLink() {
  var box = el("form-deeplink");
  if (!box) return;
  if (canSendData() || !state.form.category || !state.form.priority) {
    box.hidden = true;
    return;
  }
  var link = deepLinkForPayload(
    {
      action: "new_ticket",
      category: state.form.category,
      priority: state.form.priority,
    },
    state.botUsername
  );
  if (!link) {
    box.hidden = true;
    return;
  }
  showFallback("form", link);
}

function sendPayload(payload, doneNote) {
  if (!tg) {
    showError("Open this from the bot to send it.");
    return false;
  }
  if (!canSendData()) {
    // Menu / inline launch: sendData cannot deliver this action.
    // Never claim it was sent — show the deep link that continues
    // the same action in chat, and stay open.
    var link = deepLinkForPayload(payload, state.botUsername);
    if (link) {
      showFallback(state.screen === "detail" ? "detail" : "form", link);
    } else {
      showError("This view can't send to the bot — open the bot chat and continue there.");
    }
    haptic("error");
    return false;
  }
  try {
    tg.sendData(JSON.stringify(payload));
  } catch (e) {
    showError("Could not send that — please try again.");
    return false;
  }
  haptic("success");
  var note = el("sent-note");
  if (note && doneNote) {
    note.textContent = doneNote;
    note.hidden = false;
  }
  setTimeout(function () { try { tg.close(); } catch (e) {} }, 1200);
  return true;
}

function showError(text) {
  var target = state.screen === "detail" ? el("detail-error") : el("form-error");
  if (target) {
    target.textContent = text;
    target.hidden = false;
  }
  haptic("error");
}

/* ---------- Rendering ---------- */

function ticketRowHtml(t, showOwner) {
  var spine = "ledger-spine";
  if (t.status === "answered") spine += " is-answered";
  if (t.status === "closed") spine += " is-closed";
  if (t.priority === "urgent" && t.status !== "closed") spine += " is-urgent";
  var who = "";
  if (showOwner) {
    who = '<span class="ledger-who">' +
      escapeHtml(t.username ? "@" + t.username : "user " + t.user_id) +
      "</span>";
  }
  return (
    '<li><button type="button" class="ledger-row" data-ticket="' + t.id + '">' +
    '<span class="' + spine + '" aria-hidden="true"></span>' +
    '<span class="ledger-body">' +
    '<span class="ledger-top"><span class="ledger-no">#' + t.id + "</span>" +
    '<span class="ledger-cat">' + escapeHtml(categoryLabel(t.category)) + "</span>" +
    "</span>" +
    '<span class="ledger-desc">' + escapeHtml(t.description) + "</span>" +
    '<span class="ledger-foot">' +
    '<span class="pill pill-' + escapeHtml(t.status) + '">' + statusLabel(t.status) + "</span>" +
    (t.priority === "urgent"
      ? '<span class="tag tag-urgent">Urgent</span>'
      : '<span class="tag">' + escapeHtml(priorityLabel(t.priority)) + "</span>") +
    '<span class="age">' + formatAge(t.created_at) + " ago</span>" +
    who +
    "</span></span>" +
    '<span class="ledger-chev" aria-hidden="true">›</span>' +
    "</button></li>"
  );
}

function renderTickets() {
  var tickets = allTickets();
  var counts = state.snapshot.counts || countsOf(tickets);
  var countsEl = el("counts");
  countsEl.hidden = false;
  el("count-open").textContent = String(counts.open);
  el("count-closed").textContent = String(counts.closed);
  var list = el("ticket-list");
  var empty = el("tickets-empty");
  if (!tickets.length) {
    list.innerHTML = "";
    empty.hidden = false;
  } else {
    empty.hidden = true;
    list.innerHTML = tickets.map(function (t) { return ticketRowHtml(t, false); }).join("");
  }
  bindRows(list, false);
}

function renderQueue() {
  var queue = sortQueue(state.snapshot.queue || []);
  var list = el("queue-list");
  var empty = el("queue-empty");
  if (!queue.length) {
    list.innerHTML = "";
    empty.hidden = false;
  } else {
    empty.hidden = true;
    list.innerHTML = queue.map(function (t) { return ticketRowHtml(t, true); }).join("");
  }
  bindRows(list, true);
}

function bindRows(listEl, fromQueue) {
  var rows = listEl.querySelectorAll("[data-ticket]");
  rows.forEach(function (row) {
    row.addEventListener("click", function () {
      openDetail(parseInt(row.getAttribute("data-ticket"), 10), fromQueue);
    });
  });
}

function renderDetail() {
  var t = state.detailTicket;
  if (!t) return;
  el("detail-no").textContent = "#" + t.id;
  el("detail-title").textContent =
    categoryLabel(t.category) + " · " + priorityLabel(t.priority);
  el("detail-meta").innerHTML =
    '<span class="pill pill-' + escapeHtml(t.status) + '">' + statusLabel(t.status) + "</span>" +
    '<span class="age">Opened ' + formatAge(t.created_at) + " ago</span>" +
    '<span class="ledger-who">' +
    escapeHtml(t.username ? "@" + t.username : "user " + t.user_id) +
    "</span>";
  el("detail-desc").textContent = t.description;

  var summary = el("detail-summary");
  if (t.status === "closed" && t.close_summary) {
    summary.innerHTML = "<strong>Close summary</strong>" + escapeHtml(t.close_summary);
    summary.hidden = false;
  } else {
    summary.hidden = true;
  }

  var thread = el("detail-thread");
  var messages = t.messages || [];
  if (!messages.length) {
    thread.innerHTML = "<li><p class=\"thread-text\">No replies yet.</p></li>";
  } else {
    thread.innerHTML = messages.map(function (m) {
      var support = m.sender === "admin";
      return (
        '<li class="' + (support ? "is-support" : "") + '">' +
        '<p class="thread-who' + (support ? " is-support" : "") + '">' +
        (support ? "Support" : "You") + "</p>" +
        '<p class="thread-text">' + escapeHtml(m.text) + "</p>" +
        '<p class="thread-time">' + formatAge(m.ts) + " ago</p>" +
        "</li>"
      );
    }).join("");
  }

  var mine = state.snapshot && t.user_id === state.snapshot.user_id;
  var rateBox = el("rate-box");
  var rateDone = el("rate-done");
  if (t.status === "closed" && mine && t.rating == null) {
    rateBox.hidden = false;
    rateDone.hidden = true;
  } else {
    rateBox.hidden = true;
    if (t.status === "closed" && mine && t.rating != null) {
      rateDone.textContent =
        t.rating === 1 ? "You rated this ticket Helpful." : "You rated this ticket Not helpful.";
      rateDone.hidden = false;
    } else {
      rateDone.hidden = true;
    }
  }

  var replyBox = el("reply-box");
  var closeBtn = el("open-close");
  if (t.status === "closed") {
    replyBox.hidden = true;
  } else {
    replyBox.hidden = false;
    el("input-reply").value = "";
    el("error-reply").hidden = true;
    el("detail-error").hidden = true;
    el("sent-note").hidden = true;
    el("close-box").hidden = true;
    closeBtn.hidden = !isAdmin();
  }

  var cannedRow = el("canned-row");
  var select = el("canned-select");
  if (isAdmin() && t.status !== "closed") {
    cannedRow.hidden = false;
    var canned = state.snapshot.canned || [];
    select.innerHTML = '<option value="">Write your own reply…</option>' +
      canned.map(function (c) {
        return '<option value="' + escapeHtml(c.key) + '">' +
          escapeHtml(c.key) + "</option>";
      }).join("");
  } else {
    cannedRow.hidden = true;
  }
}

/* ---------- Navigation ---------- */

function showScreen(name) {
  state.screen = name;
  hideFallbacks();
  ["tickets", "new", "queue", "detail"].forEach(function (n) {
    el("screen-" + n).hidden = n !== name;
  });
  document.querySelectorAll(".tab").forEach(function (tab) {
    var active = tab.getAttribute("data-tab") === name ||
      (name === "detail" && tab.getAttribute("data-tab") === "tickets") ||
      (name === "detail" && tab.getAttribute("data-tab") === "queue" && state.detailFromQueue);
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  });
  updateMainButton();
  window.scrollTo(0, 0);
}

function openDetail(ticketId, fromQueue) {
  var t = findTicket(ticketId, fromQueue);
  if (!t) return;
  state.detailTicket = t;
  state.detailFromQueue = !!fromQueue;
  renderDetail();
  showScreen("detail");
}

function updateMainButton() {
  if (!tg) return;
  var btn = tg.MainButton;
  if (state.screen === "new") {
    if (!canSendData()) {
      // Menu / inline launch: the MainButton's sendData would throw.
      // Don't show a button that silently does nothing — the live
      // deep link in the form is the way to open the ticket.
      btn.hide();
      renderNewTicketLink();
      return;
    }
    btn.setText("Open ticket");
    btn.show();
  } else {
    btn.hide();
  }
}

/* ---------- New ticket form ---------- */

function readForm() {
  return {
    category: state.form.category,
    priority: state.form.priority,
    description: el("input-description").value,
  };
}

function markFormErrors(errors) {
  el("error-category").hidden = !errors.category;
  el("error-priority").hidden = !errors.priority;
  el("error-description").hidden = !errors.description;
  el("category-chips").classList.toggle("chip-group-invalid", !!errors.category);
  el("priority-chips").classList.toggle("chip-group-invalid", !!errors.priority);
  el("input-description").classList.toggle("invalid", !!errors.description);
  return Object.keys(errors).length === 0;
}

function submitNewTicket() {
  var form = readForm();
  var errors = validateNewTicket(form);
  if (!markFormErrors(errors)) {
    haptic("error");
    return;
  }
  el("form-error").hidden = true;
  sendPayload(
    buildNewTicketPayload(form),
    "Ticket sent — the bot will confirm it here."
  );
}

/* ---------- Detail actions ---------- */

function submitReply() {
  var t = state.detailTicket;
  if (!t) return;
  var cannedKey = isAdmin() ? el("canned-select").value : "";
  if (cannedKey) {
    sendPayload(
      buildCannedReplyPayload(t.id, cannedKey),
      "Reply sent to the customer."
    );
    return;
  }
  var text = el("input-reply").value;
  var err = validateMessageText(text);
  el("error-reply").hidden = !err;
  el("input-reply").classList.toggle("invalid", !!err);
  if (err) { haptic("error"); return; }
  sendPayload(
    buildReplyPayload(t.id, text),
    isAdmin() ? "Reply sent to the customer." : "Added to your ticket."
  );
}

function submitClose() {
  var t = state.detailTicket;
  if (!t) return;
  var summary = el("input-summary").value;
  if (summary.trim().length > MAX_SUMMARY_LEN) {
    showError("The close summary is too long (max 500 characters).");
    return;
  }
  sendPayload(buildClosePayload(t.id, summary), "Ticket closed.");
}

function submitRating(rating) {
  var t = state.detailTicket;
  if (!t) return;
  sendPayload(
    buildRatePayload(t.id, rating),
    "Thanks for rating — your feedback was recorded."
  );
}

/* ---------- Loading reveal ---------- */

function dismissReveal() {
  var r = el("reveal");
  if (!r || r.dataset.done) return;
  r.dataset.done = "1";
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    r.hidden = true;
    return;
  }
  r.classList.add("reveal-out");
  setTimeout(function () { r.hidden = true; }, 500);
}

/* ---------- Boot (DOM only) ---------- */

function init() {
  state.snapshot = snapshotFromURL(window.location.search);
  if (state.snapshot) {
    if (state.snapshot.bot_username) state.botUsername = state.snapshot.bot_username;
    el("tab-queue").hidden = !state.snapshot.is_admin;
    var note = el("snapshot-note");
    var d = new Date(state.snapshot.ts * 1000);
    note.textContent = "Snapshot from " +
      d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) +
      " — reopen from the bot to refresh.";
    note.hidden = false;
    renderTickets();
    renderQueue();
  } else {
    el("tickets-empty").hidden = false;
    el("tickets-empty").textContent =
      "No ticket data yet. Open this app from the bot and your tickets will show up here.";
  }
  if (!tg) el("outside-note").hidden = false;

  document.querySelectorAll(".tab").forEach(function (tab) {
    tab.addEventListener("click", function () {
      showScreen(tab.getAttribute("data-tab"));
    });
  });

  el("category-chips").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-category]");
    if (!btn) return;
    state.form.category = btn.getAttribute("data-category");
    el("category-chips").querySelectorAll(".chip").forEach(function (c) {
      c.classList.toggle("is-selected", c === btn);
    });
    el("error-category").hidden = true;
    renderNewTicketLink();
    haptic("select");
  });
  el("priority-chips").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-priority]");
    if (!btn) return;
    state.form.priority = btn.getAttribute("data-priority");
    el("priority-chips").querySelectorAll(".chip").forEach(function (c) {
      c.classList.toggle("is-selected", c === btn);
    });
    el("error-priority").hidden = true;
    renderNewTicketLink();
    haptic("select");
  });
  el("input-description").addEventListener("input", function () {
    el("desc-count").textContent = String(el("input-description").value.length);
  });
  el("new-form").addEventListener("submit", function (e) {
    e.preventDefault();
    submitNewTicket();
  });

  el("detail-back").addEventListener("click", function () {
    showScreen(state.detailFromQueue ? "queue" : "tickets");
  });
  el("send-reply").addEventListener("click", submitReply);
  el("rate-up").addEventListener("click", function () { submitRating(1); });
  el("rate-down").addEventListener("click", function () { submitRating(-1); });
  el("open-close").addEventListener("click", function () {
    el("close-box").hidden = false;
    el("reply-box").hidden = true;
  });
  el("cancel-close").addEventListener("click", function () {
    el("close-box").hidden = true;
    el("reply-box").hidden = false;
  });
  el("confirm-close").addEventListener("click", submitClose);

  if (tg) {
    try {
      tg.ready();
      tg.expand();
      tg.MainButton.onClick(submitNewTicket);
    } catch (e) { /* outside Telegram this is skipped */ }
  }
  updateMainButton();
  dismissReveal();
  setTimeout(dismissReveal, 1200);
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    CATEGORIES: CATEGORIES,
    PRIORITIES: PRIORITIES,
    STATUSES: STATUSES,
    formatAge: formatAge,
    categoryLabel: categoryLabel,
    priorityLabel: priorityLabel,
    statusLabel: statusLabel,
    sortQueue: sortQueue,
    countsOf: countsOf,
    decodeSnapshot: decodeSnapshot,
    snapshotFromURL: snapshotFromURL,
    validateNewTicket: validateNewTicket,
    buildNewTicketPayload: buildNewTicketPayload,
    validateMessageText: validateMessageText,
    buildReplyPayload: buildReplyPayload,
    buildCannedReplyPayload: buildCannedReplyPayload,
    buildClosePayload: buildClosePayload,
    buildRatePayload: buildRatePayload,
    escapeHtml: escapeHtml,
    sendDataAvailable: sendDataAvailable,
    buildDeepLink: buildDeepLink,
    deepLinkForPayload: deepLinkForPayload,
  };
}
