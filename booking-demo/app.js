/* Demo Cuts Mini App — the appointment book.
 *
 * Everything shown here comes from the snapshot the bot encodes in the
 * WebApp URL (?data=<base64url>): real services with real prices and
 * durations, free slots the server computed from its database, and the
 * user's own bookings. The client never invents availability — a slot
 * the snapshot does not list cannot be picked, and the bot re-checks
 * the slot against the database before it writes anything.
 *
 * Pure logic is exported for Node tests; the DOM code only runs when
 * `document` exists, so requiring this file from Node is safe.
 */

"use strict";

/* ---------- Pure logic ---------- */

/* Grid of slot starts (HH:MM) for one service length, open..close. */
function slotGrid(durationMinutes, openHour, closeHour) {
  var starts = [];
  var cur = openHour * 60;
  var close = closeHour * 60;
  while (cur + durationMinutes <= close) {
    starts.push(
      String(Math.floor(cur / 60)).padStart(2, "0") +
        ":" +
        String(cur % 60).padStart(2, "0")
    );
    cur += durationMinutes;
  }
  return starts;
}

/* Bitmask ("1" = free) back to the free slot starts, in grid order. */
function decodeMask(mask, durationMinutes, openHour, closeHour) {
  var grid = slotGrid(durationMinutes, openHour, closeHour);
  if (typeof mask !== "string" || mask.length !== grid.length) return [];
  var free = [];
  for (var i = 0; i < grid.length; i++) {
    if (mask[i] === "1") free.push(grid[i]);
  }
  return free;
}

/* Free slots for one service on one day, from the snapshot. */
function freeSlotsFor(snapshot, serviceId, day) {
  if (!snapshot || !snapshot.slots) return [];
  var perService = snapshot.slots[String(serviceId)];
  if (!perService) return [];
  var mask = perService[day];
  if (typeof mask !== "string") return [];
  var service = (snapshot.services || []).find(function (s) { return s.id === serviceId; });
  if (!service) return [];
  return decodeMask(mask, service.duration_minutes, snapshot.open_hour, snapshot.close_hour);
}

/* "10:00" + 30 min -> "10:30". */
function endTime(start, durationMinutes) {
  var parts = start.split(":");
  var total = Number(parts[0]) * 60 + Number(parts[1]) + durationMinutes;
  return String(Math.floor(total / 60)).padStart(2, "0") +
    ":" + String(total % 60).padStart(2, "0");
}

/* "10:00" + 30 min -> "10:00 – 10:30". */
function slotLabel(start, durationMinutes) {
  return start + " – " + endTime(start, durationMinutes);
}

/* "2026-12-06" -> "Sat 6 Dec". */
function formatDay(dateStr) {
  var d = new Date(dateStr + "T12:00:00");
  if (isNaN(d.getTime())) return dateStr;
  var days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return days[d.getDay()] + " " + d.getDate() + " " + months[d.getMonth()];
}

/* Day strip label: "Today", "Tomorrow", or "Sat 6 Dec". */
function dayLabel(dateStr, todayStr) {
  if (dateStr === todayStr) return "Today";
  var today = new Date(todayStr + "T12:00:00");
  var tomorrow = new Date(today.getTime() + 86400000);
  var iso = tomorrow.toISOString().slice(0, 10);
  if (dateStr === iso) return "Tomorrow";
  return formatDay(dateStr);
}

/* "2026-12-06" -> "Sat" (weekday short, for the day strip). */
function weekdayShort(dateStr) {
  var d = new Date(dateStr + "T12:00:00");
  if (isNaN(d.getTime())) return "";
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()];
}

/* "2026-12-06" -> "6" (day number, for the day strip). */
function dayNumber(dateStr) {
  var d = new Date(dateStr + "T12:00:00");
  if (isNaN(d.getTime())) return "";
  return String(d.getDate());
}

/* Next N days from today, as YYYY-MM-DD strings. */
function nextDays(todayStr, count) {
  var days = [];
  var base = new Date(todayStr + "T12:00:00");
  for (var i = 0; i < count; i++) {
    var d = new Date(base.getTime() + i * 86400000);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function formatPrice(price) {
  return "$" + (Number.isInteger(price) ? String(price) : price.toFixed(2));
}

/* Name validation: returns an error string, or "" when fine. */
function validateName(name) {
  if (typeof name !== "string" || name.trim().length < 2) return "Enter your name.";
  if (name.trim().length > 100) return "That name is too long.";
  return "";
}

/* Payload builders — only ids, dates and times go to the bot. Prices and
 * availability are never sent: the server looks them up and re-checks. */
function buildBookPayload(serviceId, date, start, name) {
  return {
    version: 1,
    kind: "book",
    service_id: serviceId,
    date: date,
    start: start,
    name: String(name).trim(),
  };
}

function buildCancelPayload(bookingId) {
  return { version: 1, kind: "cancel", booking_id: bookingId };
}

function buildReschedulePayload(bookingId, date, start) {
  return { version: 1, kind: "reschedule", booking_id: bookingId, date: date, start: start };
}

/* Base64url decode that works in the browser and in Node. */
function decodeBase64Url(encoded) {
  var b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  if (typeof Buffer !== "undefined") {
    return Buffer.from(b64, "base64").toString("utf-8");
  }
  var bin = atob(b64);
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/* Parse the ?data= snapshot. Returns null on any malformed input. */
function decodeSnapshot(encoded) {
  if (typeof encoded !== "string" || !encoded) return null;
  try {
    var data = JSON.parse(decodeBase64Url(encoded));
    if (!data || typeof data !== "object" || data.v !== 1) return null;
    if (!Array.isArray(data.services) || typeof data.slots !== "object") return null;
    return data;
  } catch (e) {
    return null;
  }
}

/* ---------- sendData availability (menu vs inline launch) ---------- */

// Telegram delivers sendData ONLY for apps launched from the bot's
// INLINE button. A menu-button launch gets no usable sendData path:
// initData carries a query_id, or the client has no sendData at all
// — either way the send silently never reaches the bot (live,
// 6 Dec 2026). Detect it and fall back to a visible deep link
// instead of a confirm button that silently does nothing.
function sendDataAvailable(initDataUnsafe) {
  return !(initDataUnsafe && initDataUnsafe.query_id);
}

function canSendData(tgObj) {
  return !!tgObj && typeof tgObj.sendData === "function" &&
    sendDataAvailable(tgObj.initDataUnsafe);
}

/* Deep-link start params allow only [A-Za-z0-9_-] and are at most 64
 * characters, so times use "-" instead of ":". The booking name is
 * not carried — the bot fills it from the Telegram user. */
function encodeStart(start) {
  return String(start).replace(":", "-");
}

function buildBookDeepLink(botUsername, serviceId, date, start) {
  if (!botUsername || serviceId == null || !date || !start) return null;
  return "https://t.me/" + botUsername + "?start=book_" +
    serviceId + "_" + date + "_" + encodeStart(start);
}

function buildCancelDeepLink(botUsername, bookingId) {
  if (!botUsername || bookingId == null) return null;
  return "https://t.me/" + botUsername + "?start=cancel_" + bookingId;
}

function buildRescheduleDeepLink(botUsername, bookingId, date, start) {
  if (!botUsername || bookingId == null || !date || !start) return null;
  return "https://t.me/" + botUsername + "?start=resched_" +
    bookingId + "_" + date + "_" + encodeStart(start);
}

/* ---------- Exports for Node tests ---------- */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    slotGrid: slotGrid,
    decodeMask: decodeMask,
    freeSlotsFor: freeSlotsFor,
    endTime: endTime,
    slotLabel: slotLabel,
    formatDay: formatDay,
    dayLabel: dayLabel,
    weekdayShort: weekdayShort,
    dayNumber: dayNumber,
    nextDays: nextDays,
    formatPrice: formatPrice,
    validateName: validateName,
    buildBookPayload: buildBookPayload,
    buildCancelPayload: buildCancelPayload,
    buildReschedulePayload: buildReschedulePayload,
    decodeSnapshot: decodeSnapshot,
    sendDataAvailable: sendDataAvailable,
    canSendData: canSendData,
    buildBookDeepLink: buildBookDeepLink,
    buildCancelDeepLink: buildCancelDeepLink,
    buildRescheduleDeepLink: buildRescheduleDeepLink,
  };
}

/* ---------- DOM app ---------- */
if (typeof document !== "undefined") {
  (function () {
    var tg =
      typeof window !== "undefined" && window.Telegram && window.Telegram.WebApp
        ? window.Telegram.WebApp
        : null;

    var params = new URLSearchParams(window.location.search);
    var snapshot = decodeSnapshot(params.get("data"));

    var reveal = document.getElementById("reveal");
    var appEl = document.getElementById("app");
    var noSnapshotEl = document.getElementById("no-snapshot");

    function dismissReveal() {
      if (!reveal) return;
      reveal.classList.add("done");
      setTimeout(function () {
        reveal.hidden = true;
        reveal.style.display = "none";
        reveal.style.pointerEvents = "none";
      }, 450);
    }

    if (!snapshot) {
      if (reveal) {
        reveal.hidden = true;
        reveal.style.display = "none";
        reveal.style.pointerEvents = "none";
      }
      if (noSnapshotEl) noSnapshotEl.hidden = false;
      return;
    }

    // Bot handle for the menu-launch fallback deep links (public
    // identity, from the snapshot; the known handle if absent).
    var botUsername = snapshot.bot_username || "indirect_booking_demo_bot";

    /* --- Telegram theme --- */
    if (tg) {
      try {
        tg.ready();
        tg.expand();
        var scheme = tg.colorScheme || "light";
        document.documentElement.setAttribute("data-theme", scheme);
        var tp = tg.themeParams || {};
        var root = document.documentElement.style;
        if (tp.bg_color) root.setProperty("--tg-bg", tp.bg_color);
        if (tp.text_color) root.setProperty("--tg-text", tp.text_color);
        if (tp.hint_color) root.setProperty("--tg-hint", tp.hint_color);
        if (tp.secondary_bg_color) root.setProperty("--tg-surface", tp.secondary_bg_color);
      } catch (e) { /* outside Telegram: fall back to the paper palette */ }
    } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      document.documentElement.setAttribute("data-theme", "dark");
    }

    /* --- State --- */
    var state = {
      tab: "book",
      mode: "book", // "book" | "reschedule"
      rescheduleId: null,
      serviceId: null,
      day: snapshot.today,
      slot: null,
      armedCancelId: null,
    };

    var serviceList = document.getElementById("service-list");
    var dayStrip = document.getElementById("day-strip");
    var slotList = document.getElementById("slot-list");
    var slotEmpty = document.getElementById("slot-empty");
    var nameInput = document.getElementById("name-input");
    var nameError = document.getElementById("name-error");
    var entry = document.getElementById("entry");
    var confirmBtn = document.getElementById("confirm-btn");
    var sendNote = document.getElementById("send-note");
    var bookingList = document.getElementById("booking-list");
    var mineEmpty = document.getElementById("mine-empty");
    var mineCount = document.getElementById("mine-count");
    var menuLinkWrap = document.getElementById("menu-link-wrap");
    var menuDeeplink = document.getElementById("menu-deeplink");
    var mineLinkWrap = document.getElementById("mine-link-wrap");
    var mineDeeplink = document.getElementById("mine-deeplink");

    var tgName = "";
    if (tg && tg.initDataUnsafe && tg.initDataUnsafe.user) {
      tgName = tg.initDataUnsafe.user.first_name || "";
    }
    nameInput.value = snapshot.user_name || tgName;

    function serviceById(id) {
      return snapshot.services.find(function (s) { return s.id === id; }) || null;
    }

    function bookingById(id) {
      return (snapshot.bookings || []).find(function (b) { return b.id === id; }) || null;
    }

    /* --- Services --- */
    function renderServices() {
      serviceList.innerHTML = "";
      snapshot.services.forEach(function (service) {
        var li = document.createElement("li");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ledger-row" + (state.serviceId === service.id ? " selected" : "");
        btn.setAttribute("aria-pressed", state.serviceId === service.id ? "true" : "false");
        var name = document.createElement("span");
        name.className = "ledger-name";
        name.textContent = service.name;
        var meta = document.createElement("span");
        meta.className = "ledger-meta";
        meta.textContent = service.duration_minutes + " min · " + formatPrice(service.price_usd);
        btn.appendChild(name);
        btn.appendChild(meta);
        btn.addEventListener("click", function () {
          state.serviceId = service.id;
          state.slot = null;
          if (tg && tg.HapticFeedback) tg.HapticFeedback.selectionChanged();
          renderServices();
          renderSlots();
          renderEntry();
        });
        li.appendChild(btn);
        serviceList.appendChild(li);
      });
    }

    /* --- Days --- */
    function renderDays() {
      dayStrip.innerHTML = "";
      nextDays(snapshot.today, snapshot.days_ahead || 7).forEach(function (day) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "day" + (state.day === day ? " selected" : "");
        btn.setAttribute("aria-pressed", state.day === day ? "true" : "false");
        var wd = document.createElement("span");
        wd.className = "day-wd";
        wd.textContent = weekdayShort(day);
        var num = document.createElement("span");
        num.className = "day-num";
        num.textContent = dayNumber(day);
        var lbl = document.createElement("span");
        lbl.className = "day-lbl";
        lbl.textContent = dayLabel(day, snapshot.today);
        btn.appendChild(wd);
        btn.appendChild(num);
        btn.appendChild(lbl);
        btn.addEventListener("click", function () {
          state.day = day;
          state.slot = null;
          if (tg && tg.HapticFeedback) tg.HapticFeedback.selectionChanged();
          renderDays();
          renderSlots();
          renderEntry();
        });
        dayStrip.appendChild(btn);
      });
    }

    /* --- Slots (vertical time ledger) --- */
    function renderSlots() {
      slotList.innerHTML = "";
      var service = serviceById(state.serviceId);
      if (!service) {
        slotEmpty.hidden = true;
        return;
      }
      var free = freeSlotsFor(snapshot, service.id, state.day);
      slotEmpty.hidden = free.length !== 0;
      free.forEach(function (start) {
        var li = document.createElement("li");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "slot" + (state.slot === start ? " selected" : "");
        btn.setAttribute("aria-pressed", state.slot === start ? "true" : "false");
        var time = document.createElement("span");
        time.className = "slot-time";
        time.textContent = start;
        var range = document.createElement("span");
        range.className = "slot-range";
        range.textContent = slotLabel(start, service.duration_minutes);
        var open = document.createElement("span");
        open.className = "slot-open";
        open.textContent = state.slot === start ? "Chosen" : "Open";
        btn.appendChild(time);
        btn.appendChild(range);
        btn.appendChild(open);
        btn.addEventListener("click", function () {
          state.slot = start;
          if (tg && tg.HapticFeedback) tg.HapticFeedback.selectionChanged();
          renderSlots();
          renderEntry();
        });
        li.appendChild(btn);
        slotList.appendChild(li);
      });
    }

    /* --- Menu-launch fallback: visible deep links --- */

    // The book/reschedule deep link, kept visible whenever sendData
    // cannot deliver the action (menu launch, or no sendData at
    // all). Rendered from the current selection on every render —
    // NOT only behind a click handler — so the user always sees a
    // tappable way to finish the booking.
    function renderMenuLink() {
      if (!menuLinkWrap || !menuDeeplink) return;
      if (canSendData(tg)) { menuLinkWrap.hidden = true; return; }
      var url = null;
      var label = "";
      if (state.mode === "reschedule") {
        if (!state.rescheduleId || !state.slot) { menuLinkWrap.hidden = true; return; }
        url = buildRescheduleDeepLink(botUsername, state.rescheduleId, state.day, state.slot);
        label = "Move it to " + formatDay(state.day) + ", " + state.slot + " in chat →";
      } else {
        if (!state.serviceId || !state.slot) { menuLinkWrap.hidden = true; return; }
        var service = serviceById(state.serviceId);
        url = buildBookDeepLink(botUsername, state.serviceId, state.day, state.slot);
        label = "Book " + (service ? service.name : "") + " · " +
          formatDay(state.day) + ", " + state.slot + " in chat →";
      }
      if (!url) { menuLinkWrap.hidden = true; return; }
      menuDeeplink.href = url;
      menuDeeplink.textContent = label;
      menuLinkWrap.hidden = false;
    }

    function renderCancelLink(bookingId) {
      if (!mineLinkWrap || !mineDeeplink) return;
      var url = buildCancelDeepLink(botUsername, bookingId);
      if (!url) { mineLinkWrap.hidden = true; return; }
      mineDeeplink.href = url;
      mineDeeplink.textContent =
        "Cancel BK-" + String(bookingId).padStart(4, "0") + " in chat →";
      mineLinkWrap.hidden = false;
    }

    /* --- Entry + confirm --- */
    function selectionComplete() {
      if (state.mode === "reschedule") return !!state.rescheduleId && !!state.slot;
      return !!state.serviceId && !!state.day && !!state.slot;
    }

    function currentPayload() {
      var nameErr = validateName(nameInput.value);
      if (state.mode === "reschedule") {
        if (!selectionComplete()) return null;
        return buildReschedulePayload(state.rescheduleId, state.day, state.slot);
      }
      if (!selectionComplete() || nameErr) return null;
      return buildBookPayload(state.serviceId, state.day, state.slot, nameInput.value);
    }

    function renderEntry() {
      var service = serviceById(state.serviceId);
      var complete = selectionComplete();
      var nameErr = validateName(nameInput.value);
      if (nameError) {
        nameError.hidden = !nameErr || state.mode === "reschedule";
        nameError.textContent = nameErr || "";
      }
      if (complete && service && state.slot) {
        entry.hidden = false;
        var when = formatDay(state.day) + ", " + slotLabel(state.slot, service.duration_minutes);
        if (state.mode === "reschedule") {
          var booking = bookingById(state.rescheduleId);
          document.getElementById("entry-service").textContent =
            "Moving " + (booking ? booking.service_name : service.name) + " to a new time";
          document.getElementById("entry-when").textContent = when;
          document.getElementById("entry-price").textContent =
            formatPrice(service.price_usd) + " · " + service.duration_minutes + " min";
          confirmBtn.textContent = "Move it to " + formatDay(state.day) + ", " + state.slot;
        } else {
          document.getElementById("entry-service").textContent = service.name;
          document.getElementById("entry-when").textContent = when;
          document.getElementById("entry-price").textContent =
            formatPrice(service.price_usd) + " · " + service.duration_minutes + " min";
          confirmBtn.textContent =
            "Book " + service.name + " · " + formatDay(state.day) + ", " + state.slot + " · " + formatPrice(service.price_usd);
        }
        confirmBtn.disabled = state.mode === "book" && !!nameErr;
      } else {
        entry.hidden = true;
        confirmBtn.disabled = true;
        confirmBtn.textContent = state.mode === "reschedule"
          ? "Pick a new day and time"
          : "Choose a service, day and time";
      }
      if (tg && tg.MainButton) {
        // Menu launch: the MainButton's sendData would never arrive.
        // Hide it — the deep link above is the way to finish.
        if (complete && (state.mode === "reschedule" || !nameErr) && canSendData(tg)) {
          tg.MainButton.setText(confirmBtn.textContent);
          tg.MainButton.show();
        } else {
          tg.MainButton.hide();
        }
      }
      renderMenuLink();
      if (sendNote) sendNote.hidden = !!tg;
    }

    function sendCurrent() {
      var payload = currentPayload();
      if (!payload) return;
      if (!tg) {
        sendNote.hidden = false;
        sendNote.textContent = "This preview runs outside Telegram, so nothing was sent. Open it from the bot to book.";
        return;
      }
      if (!canSendData(tg)) {
        // Menu launch: sendData would never reach the bot. Never
        // claim the booking was sent — show the deep link instead.
        renderMenuLink();
        sendNote.hidden = false;
        sendNote.textContent = "This view can't send to the bot — tap the link above to finish it in chat.";
        if (tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("error");
        return;
      }
      if (sendPayload(payload)) {
        if (tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("success");
      }
    }

    /* One send per visit: Telegram closes the app on sendData, but a
     * double-tap (or a slow close) must never send the same action
     * twice. After the first send, every send path is dead. */
    var sent = false;
    function sendPayload(payload) {
      if (sent) return false;
      if (tg && !canSendData(tg)) return false;
      sent = true;
      confirmBtn.disabled = true;
      if (tg && tg.MainButton) tg.MainButton.hide();
      try {
        tg.sendData(JSON.stringify(payload));
      } catch (e) {
        // sendData failed (client restriction, closed app, ...):
        // stay open, say so honestly, allow retry.
        sent = false;
        confirmBtn.disabled = false;
        renderEntry();
        sendNote.hidden = false;
        sendNote.textContent = "Could not send — check your connection and try again. Nothing was booked.";
        if (tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("error");
        return false;
      }
      return true;
    }

    confirmBtn.addEventListener("click", sendCurrent);
    nameInput.addEventListener("input", renderEntry);
    if (tg && tg.MainButton) tg.MainButton.onClick(sendCurrent);

    /* --- My bookings --- */
    function renderBookings() {
      bookingList.innerHTML = "";
      state.armedCancelId = null;
      var bookings = snapshot.bookings || [];
      mineEmpty.hidden = bookings.length !== 0;
      mineCount.hidden = bookings.length === 0;
      mineCount.textContent = String(bookings.length);
      bookings.forEach(function (booking) {
        var li = document.createElement("li");
        li.className = "booking";
        var head = document.createElement("div");
        head.className = "booking-head";
        var name = document.createElement("span");
        name.className = "ledger-name";
        name.textContent = booking.service_name;
        var id = document.createElement("span");
        id.className = "ledger-meta";
        id.textContent = "BK-" + String(booking.id).padStart(4, "0");
        head.appendChild(name);
        head.appendChild(id);
        var when = document.createElement("p");
        when.className = "booking-when";
        when.textContent =
          formatDay(booking.date) + ", " +
          slotLabel(booking.start_time, booking.duration_minutes) +
          " · " + formatPrice(booking.price_usd) +
          " · " + booking.status.charAt(0).toUpperCase() + booking.status.slice(1);
        var actions = document.createElement("div");
        actions.className = "booking-actions";
        var resBtn = document.createElement("button");
        resBtn.type = "button";
        resBtn.className = "mini-btn";
        resBtn.textContent = "Reschedule";
        resBtn.addEventListener("click", function () { startReschedule(booking.id); });
        var cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "mini-btn danger";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", function () {
          if (state.armedCancelId === booking.id) {
            if (!tg) {
              sendNote.hidden = false;
              sendNote.textContent = "This preview runs outside Telegram, so nothing was sent. Open it from the bot to cancel.";
              return;
            }
            if (!canSendData(tg)) {
              // Menu launch: offer the deep link instead of a send
              // that would never arrive.
              renderCancelLink(booking.id);
              return;
            }
            sendPayload(buildCancelPayload(booking.id));
            return;
          }
          state.armedCancelId = booking.id;
          cancelBtn.textContent = "Tap again to cancel";
          cancelBtn.classList.add("armed");
          setTimeout(function () {
            if (state.armedCancelId === booking.id) {
              state.armedCancelId = null;
              cancelBtn.textContent = "Cancel";
              cancelBtn.classList.remove("armed");
            }
          }, 4000);
        });
        actions.appendChild(resBtn);
        actions.appendChild(cancelBtn);
        li.appendChild(head);
        li.appendChild(when);
        li.appendChild(actions);
        bookingList.appendChild(li);
      });
    }

    function startReschedule(bookingId) {
      var booking = bookingById(bookingId);
      if (!booking) return;
      state.mode = "reschedule";
      state.rescheduleId = bookingId;
      state.serviceId = booking.service_id;
      state.day = snapshot.today;
      state.slot = null;
      showTab("book", true);
      renderServices();
      renderDays();
      renderSlots();
      renderEntry();
      document.getElementById("screen-book").scrollIntoView({ behavior: "smooth", block: "start" });
    }

    /* --- Tabs --- */
    function showTab(tab, keepMode) {
      state.tab = tab;
      document.getElementById("tab-book").classList.toggle("active", tab === "book");
      document.getElementById("tab-mine").classList.toggle("active", tab === "mine");
      document.getElementById("tab-book").setAttribute("aria-selected", tab === "book" ? "true" : "false");
      document.getElementById("tab-mine").setAttribute("aria-selected", tab === "mine" ? "true" : "false");
      document.getElementById("screen-book").hidden = tab !== "book";
      document.getElementById("screen-mine").hidden = tab !== "mine";
      if (tab === "book" && !keepMode && state.mode === "reschedule") {
        // Tapping Book abandons the reschedule and goes back to plain booking.
        state.mode = "book";
        state.rescheduleId = null;
        renderEntry();
      }
    }
    document.getElementById("tab-book").addEventListener("click", function () { showTab("book"); });
    document.getElementById("tab-mine").addEventListener("click", function () { showTab("mine"); });

    /* --- First render --- */
    renderServices();
    renderDays();
    renderSlots();
    renderBookings();
    renderEntry();
    appEl.hidden = false;
    setTimeout(dismissReveal, 900);
  })();
}
