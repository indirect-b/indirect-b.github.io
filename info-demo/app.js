/* Demo Cuts Mini App.
   All content comes from the snapshot the bot puts in the ?s= URL
   parameter (see webapp.py). Nothing here hardcodes a price, an hour
   or an answer: without a valid snapshot the app shows an error.
   Pure helpers are exported for tests when loaded under Node.
   sendData only works when the app was launched from a reply-keyboard
   button. From the menu button (or an inline button) the app gets no
   usable sendData path: initData carries a query_id there, or the
   client has no sendData at all — and a callback "sent" that way
   never reaches the bot (live bug, 6 Dec 2026, same as the crypto
   demo's alert bug). The app detects that launch and never claims
   success: it shows a visible deep link
   (t.me/<bot>?start=callback_<service>) that continues the request
   in chat, where the bot asks for the phone number.
   The callback number is always the customer's own: Telegram's
   initData user object carries no phone number, so the app asks the
   customer to type it (never the shop's number — presenting the
   shop's number as the callback number was a live bug, 6 Dec 2026). */
(function () {
  "use strict";

  var PAYLOAD_TYPE = "request-callback";
  var MAX_NAME_LEN = 60;
  var MAX_NOTE_LEN = 200;

  /* --- Snapshot -------------------------------------------------------- */

  function b64urlDecode(token) {
    var padded = token + "=".repeat((4 - (token.length % 4)) % 4);
    var binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function b64urlEncode(text) {
    var bytes = new TextEncoder().encode(text);
    var binary = "";
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function validateSnapshot(snap) {
    if (!snap || typeof snap !== "object") return false;
    if (snap.v !== 1) return false;
    var b = snap.business;
    if (!b || typeof b !== "object") return false;
    // Every contact field the app renders must be a non-empty string:
    // a forged or truncated token must fail here, never render
    // "undefined" into the visit block.
    if (typeof b.name !== "string" || !b.name) return false;
    if (typeof b.tagline !== "string" || !b.tagline) return false;
    if (typeof b.phone !== "string" || !b.phone) return false;
    if (typeof b.email !== "string" || !b.email) return false;
    if (typeof b.address !== "string" || !b.address) return false;
    if (typeof b.maps_url !== "string" || !b.maps_url) return false;
    if (!Array.isArray(snap.services) || snap.services.length === 0) return false;
    for (var i = 0; i < snap.services.length; i++) {
      var s = snap.services[i];
      if (s.id !== i) return false;
      if (typeof s.name !== "string" || !s.name) return false;
      if (typeof s.price !== "number") return false;
      if (typeof s.desc !== "string") return false;
    }
    if (!Array.isArray(snap.hours) || snap.hours.length !== 7) return false;
    for (var h = 0; h < snap.hours.length; h++) {
      if (typeof snap.hours[h].day !== "string" || typeof snap.hours[h].hours !== "string") return false;
    }
    if (!Array.isArray(snap.faq) || snap.faq.length === 0) return false;
    for (var f = 0; f < snap.faq.length; f++) {
      var entry = snap.faq[f];
      if (typeof entry.q !== "string" || typeof entry.a !== "string") return false;
      if (!Array.isArray(entry.keywords)) return false;
    }
    return true;
  }

  function parseSnapshot(search) {
    var params = new URLSearchParams(search || "");
    var token = params.get("s");
    if (!token) return null;
    var snap;
    try {
      snap = JSON.parse(b64urlDecode(token));
    } catch (e) {
      return null;
    }
    return validateSnapshot(snap) ? snap : null;
  }

  /* --- FAQ search (mirrors the bot's keyword search) ------------------- */

  function searchFaq(faq, query) {
    var words = (query || "").toLowerCase().split(/\s+/).filter(function (w) {
      return w.length >= 3;
    });
    if (!words.length) return faq.slice();
    var scored = [];
    faq.forEach(function (entry) {
      var haystack = (entry.q + " " + entry.a + " " + entry.keywords.join(" ")).toLowerCase();
      var score = 0;
      words.forEach(function (word) {
        if (haystack.indexOf(word) !== -1) score += 2;
        for (var k = 0; k < entry.keywords.length; k++) {
          var kw = entry.keywords[k].toLowerCase();
          if (word.indexOf(kw) !== -1 || kw.indexOf(word) !== -1) {
            score += 1;
            break;
          }
        }
      });
      if (score) scored.push({ score: score, entry: entry });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.map(function (item) { return item.entry; });
  }

  /* --- Opening hours ---------------------------------------------------- */

  var DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  function parseHoursRange(text) {
    if (!text || /closed/i.test(text)) return null;
    var m = text.match(/(\d{1,2}):(\d{2})\s*[–-]\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return {
      open: parseInt(m[1], 10) * 60 + parseInt(m[2], 10),
      close: parseInt(m[3], 10) * 60 + parseInt(m[4], 10),
    };
  }

  function isOpenNow(hours, now) {
    var dayName = DAY_NAMES[now.getDay()];
    var today = null;
    hours.forEach(function (row) {
      if (row.day === dayName) today = row;
    });
    if (!today) return { open: false, label: "Hours unavailable" };
    var range = parseHoursRange(today.hours);
    if (!range) return { open: false, label: "Closed today" };
    var minutes = now.getHours() * 60 + now.getMinutes();
    if (minutes >= range.open && minutes < range.close) {
      return { open: true, label: "Open now · closes " + today.hours.split(/[–-]/)[1].trim() };
    }
    if (minutes < range.open) {
      return { open: false, label: "Closed · opens " + today.hours.split(/[–-]/)[0].trim() + " today" };
    }
    return { open: false, label: "Closed for today" };
  }

  /* --- Callback payload ------------------------------------------------- */

  function formatPrice(price) {
    return "$" + price;
  }

  // The customer's own number, typed in the app (Telegram's
  // initData user object has no phone field, so it cannot be
  // prefilled). Mirrors webapp.clean_phone on the server: "" for
  // empty, normalized digits (leading + kept) for a plausible
  // number, null for anything else.
  function validatePhone(raw) {
    if (raw == null) return "";
    if (typeof raw !== "string") return null;
    var text = raw.trim();
    if (!text) return "";
    if (/[^0-9+\-(). ]/.test(text)) return null;
    if (text.indexOf("+", 1) !== -1) return null;
    var digits = text.replace(/[^0-9]/g, "");
    if (digits.length < 7 || digits.length > 15) return null;
    return (text.charAt(0) === "+" ? "+" : "") + digits;
  }

  // Telegram delivers sendData ONLY for apps launched from a
  // reply-keyboard button. Inline-keyboard and menu-button launches
  // carry a query_id in initData instead — there the app must not
  // pretend to send.
  function sendDataAvailable(initDataUnsafe) {
    return !(initDataUnsafe && initDataUnsafe.query_id);
  }

  // Deep-link start params allow only [A-Za-z0-9_-]: the service id
  // is a plain number, so it rides as-is. The bot parses it in
  // webapp.parse_callback_start_arg and asks for the phone in chat.
  function buildCallbackDeepLink(botUsername, serviceId) {
    if (!botUsername || serviceId == null) return null;
    return "https://t.me/" + botUsername + "?start=callback_" + serviceId;
  }

  function buildCallbackPayload(serviceId, name, note, phone) {
    var payload = {
      type: PAYLOAD_TYPE,
      service_id: serviceId === null || serviceId === undefined ? null : serviceId,
      name: (name || "").trim().slice(0, MAX_NAME_LEN),
      note: (note || "").trim().slice(0, MAX_NOTE_LEN),
      phone: phone == null ? "" : String(phone),
    };
    return JSON.stringify(payload);
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* --- DOM -------------------------------------------------------------- */

  function init() {
    var tg = (typeof window !== "undefined" && window.Telegram && window.Telegram.WebApp) || null;
    var loader = document.getElementById("loader");
    var app = document.getElementById("app");
    var errorView = document.getElementById("app-error");

    function finishLoading() {
      if (loader) loader.classList.add("done");
    }

    if (tg) {
      try {
        tg.ready();
        tg.expand();
        var scheme = tg.colorScheme || "light";
        document.documentElement.setAttribute("data-scheme", scheme);
        if (tg.themeParams && tg.themeParams.bg_color) {
          document.querySelector('meta[name="theme-color"]')
            .setAttribute("content", tg.themeParams.bg_color);
        }
      } catch (e) { /* outside Telegram or an older client: defaults stand */ }
    } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      document.documentElement.setAttribute("data-scheme", "dark");
    }

    var snap = parseSnapshot(window.location.search);
    if (!snap) {
      if (app) app.hidden = true;
      if (errorView) errorView.hidden = false;
      finishLoading();
      return;
    }

    var selectedServiceId = null;
    // Fallback when the snapshot carries no username: this demo
    // bot's own public username, used for the deep links.
    var botUsername = snap.bot_username || "indirect_info_demo_bot";

    // Two ways sendData can be missing: the launch carries a
    // query_id (inline / menu), or the client simply has no
    // sendData function at all (menu launches on some clients carry
    // no query_id AND no sendData). Both fall back to the deep link.
    function canSendData() {
      return !!tg && typeof tg.sendData === "function" &&
        sendDataAvailable(tg.initDataUnsafe);
    }

    /* Hero */
    document.getElementById("tagline").textContent = snap.business.tagline;
    var status = isOpenNow(snap.hours, new Date());
    var pill = document.getElementById("open-pill");
    document.getElementById("open-text").textContent = status.label;
    if (!status.open) pill.classList.add("closed");

    /* Services */
    var list = document.getElementById("service-list");
    snap.services.forEach(function (service) {
      var li = document.createElement("li");
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "price-row";
      btn.setAttribute("aria-pressed", "false");
      btn.dataset.serviceId = String(service.id);
      btn.innerHTML =
        '<span class="price-line">' +
          '<span class="price-name">' + escapeHtml(service.name) + "</span>" +
          '<span class="price-dots" aria-hidden="true"></span>' +
          '<span class="price-amount">' + escapeHtml(formatPrice(service.price)) + "</span>" +
        "</span>" +
        '<span class="price-desc">' + escapeHtml(service.desc) + "</span>" +
        '<span class="price-pick">On your ticket</span>';
      btn.addEventListener("click", function () { selectService(service.id); });
      li.appendChild(btn);
      list.appendChild(li);
    });

    /* FAQ */
    var faqList = document.getElementById("faq-list");
    var faqEmpty = document.getElementById("faq-empty");
    var searchInput = document.getElementById("faq-search");

    function renderFaq(entries) {
      faqList.innerHTML = "";
      faqEmpty.hidden = entries.length !== 0;
      entries.forEach(function (entry) {
        var item = document.createElement("div");
        item.className = "faq-item";
        var q = document.createElement("button");
        q.type = "button";
        q.className = "faq-q";
        q.setAttribute("aria-expanded", "false");
        q.innerHTML = "<span>" + escapeHtml(entry.q) + '</span><span class="faq-mark" aria-hidden="true">+</span>';
        var a = document.createElement("p");
        a.className = "faq-a";
        a.textContent = entry.a;
        q.addEventListener("click", function () {
          var open = item.classList.toggle("open");
          q.setAttribute("aria-expanded", String(open));
        });
        item.appendChild(q);
        item.appendChild(a);
        faqList.appendChild(item);
      });
    }
    renderFaq(snap.faq);
    searchInput.addEventListener("input", function () {
      renderFaq(searchFaq(snap.faq, searchInput.value));
    });

    /* Hours */
    var hoursList = document.getElementById("hours-list");
    var todayName = DAY_NAMES[new Date().getDay()];
    snap.hours.forEach(function (row) {
      var li = document.createElement("li");
      li.className = "hours-row" + (/closed/i.test(row.hours) ? " closed" : "");
      var isToday = row.day === todayName;
      li.innerHTML =
        '<span class="hours-day">' + escapeHtml(row.day) +
        (isToday ? '<span class="hours-today">Today</span>' : "") + "</span>" +
        '<span class="hours-time">' + escapeHtml(row.hours) + "</span>";
      hoursList.appendChild(li);
    });

    /* Visit */
    document.getElementById("visit-address").textContent = snap.business.address;
    var maps = document.getElementById("visit-maps");
    maps.href = snap.business.maps_url;
    var phone = document.getElementById("visit-phone");
    phone.href = "tel:" + snap.business.phone.replace(/[^+\d]/g, "");
    phone.textContent = "Call " + snap.business.phone;
    var email = document.getElementById("visit-email");
    email.href = "mailto:" + snap.business.email;
    email.textContent = "Email " + snap.business.email;

    /* Ticket + send */
    var ticketSection = document.getElementById("ticket");
    var nameInput = document.getElementById("field-name");
    var noteInput = document.getElementById("field-note");
    var phoneInput = document.getElementById("field-phone");
    var sendBtn = document.getElementById("send-btn");
    var hint = document.getElementById("ticket-hint");
    var alreadySent = false;

    // Live deep link for the callback request: rendered whenever a
    // service is picked and sendData cannot deliver, so the user
    // sees a tappable way to request the callback before sending.
    function renderCallbackLink() {
      var wrap = document.getElementById("ticket-deeplink");
      var link = document.getElementById("ticket-deeplink-anchor");
      if (!wrap || !link) return;
      if (selectedServiceId === null || canSendData()) {
        wrap.hidden = true;
        return;
      }
      var url = buildCallbackDeepLink(botUsername, selectedServiceId);
      if (!url) {
        wrap.hidden = true;
        return;
      }
      var service = snap.services[selectedServiceId];
      link.href = url;
      link.textContent = "Request a " + service.name + " callback in chat →";
      wrap.hidden = false;
    }

    function updateMainButton() {
      if (!tg || !tg.MainButton) return;
      if (selectedServiceId === null) {
        tg.MainButton.hide();
        return;
      }
      if (!canSendData()) {
        // Menu / inline launch: the MainButton's sendData would
        // throw. Don't show a button that silently does nothing —
        // the live deep link in the ticket is the way to request.
        tg.MainButton.hide();
        renderCallbackLink();
        return;
      }
      var service = snap.services[selectedServiceId];
      tg.MainButton.setText("Request callback · " + service.name + " " + formatPrice(service.price));
      tg.MainButton.show();
    }

    function selectService(id) {
      selectedServiceId = id;
      var service = snap.services[id];
      list.querySelectorAll(".price-row").forEach(function (row) {
        row.setAttribute("aria-pressed", String(Number(row.dataset.serviceId) === id));
      });
      document.getElementById("ticket-service-name").textContent = service.name;
      document.getElementById("ticket-service-price").textContent = formatPrice(service.price);
      document.getElementById("ticket-service-desc").textContent = service.desc;
      ticketSection.hidden = false;
      if (tg && tg.HapticFeedback) tg.HapticFeedback.selectionChanged();
      if (typeof ticketSection.scrollIntoView === "function") {
        ticketSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      renderCallbackLink();
      updateMainButton();
    }

    function send() {
      // Double-submit guard: sendData closes the WebApp, but a fast
      // double tap (or a second MainButton press) must never send
      // the same request twice.
      if (alreadySent) return;
      var phone = validatePhone(phoneInput.value);
      if (phone === null) {
        hint.textContent = "That phone number doesn't look right — 7–15 digits, e.g. +1 555 123 4567.";
        return;
      }
      if (!canSendData()) {
        if (tg) {
          // Menu / inline launch: sendData cannot deliver this
          // request. Never claim it was sent — show the deep link
          // that requests the same callback in chat (the bot asks
          // for the phone number there) and stay open.
          renderCallbackLink();
          hint.textContent = "This view can't send to the bot — tap the link to request the callback in chat.";
        } else {
          alreadySent = true;
          sendBtn.disabled = true;
          sendBtn.textContent = "Request sent";
          hint.textContent = "Open this page from the Demo Cuts bot in Telegram to send the request.";
        }
        return;
      }
      alreadySent = true;
      sendBtn.disabled = true;
      sendBtn.textContent = "Request sent";
      if (tg && tg.MainButton) tg.MainButton.hide();
      var payload = buildCallbackPayload(selectedServiceId, nameInput.value, noteInput.value, phone);
      tg.sendData(payload);
    }
    sendBtn.addEventListener("click", send);
    if (tg && tg.MainButton) tg.MainButton.onClick(send);

    app.hidden = false;
    /* Stagger the sections in, then drop the loader. */
    app.querySelectorAll(".section, .hero, .jumpnav").forEach(function (el, i) {
      el.classList.add("rise");
      el.style.animationDelay = Math.min(i * 60, 300) + "ms";
    });
    window.setTimeout(finishLoading, 350);
  }

  if (typeof window !== "undefined" && typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      b64urlEncode: b64urlEncode,
      b64urlDecode: b64urlDecode,
      parseSnapshot: parseSnapshot,
      validateSnapshot: validateSnapshot,
      searchFaq: searchFaq,
      parseHoursRange: parseHoursRange,
      isOpenNow: isOpenNow,
      formatPrice: formatPrice,
      buildCallbackPayload: buildCallbackPayload,
      validatePhone: validatePhone,
      sendDataAvailable: sendDataAvailable,
      buildCallbackDeepLink: buildCallbackDeepLink,
      escapeHtml: escapeHtml,
    };
  }
})();
