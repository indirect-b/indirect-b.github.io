/* Demo Cafe Mini App — storefront logic.
 *
 * Catalog matches seed.py exactly: same 8 products, same USD prices, same
 * order. Product IDs are the database IDs seed_if_empty() creates
 * (categories and products inserted in this order).
 * The bot re-checks every product ID and price server-side, so the client
 * can never change what an order costs.
 */

"use strict";

/* ---------- Catalog (mirrors seed.py) ---------- */

var CATALOG = [
  {
    id: 1, categoryId: 1, category: "Hot Drinks",
    name: "Single Espresso", price: 4,
    desc: "Freshly brewed single-shot espresso", icon: "espresso",
    photo: "images/espresso.webp",
  },
  {
    id: 2, categoryId: 1, category: "Hot Drinks",
    name: "Cappuccino", price: 6,
    desc: "Espresso with steamed milk and soft foam", icon: "cappuccino",
    photo: "images/cappuccino.webp",
  },
  {
    id: 3, categoryId: 1, category: "Hot Drinks",
    name: "Latte", price: 6,
    desc: "Espresso with warm milk and a thin layer of foam", icon: "latte",
    photo: "images/latte.webp",
  },
  {
    id: 4, categoryId: 2, category: "Cold Drinks",
    name: "Iced Americano", price: 5,
    desc: "Chilled espresso with ice and water", icon: "americano",
    photo: "images/americano.webp",
  },
  {
    id: 5, categoryId: 2, category: "Cold Drinks",
    name: "Chocolate Shake", price: 8,
    desc: "Chocolate shake with vanilla ice cream", icon: "shake",
    photo: "images/shake.webp",
  },
  {
    id: 6, categoryId: 2, category: "Cold Drinks",
    name: "Fresh Orange Juice", price: 6,
    desc: "Freshly squeezed orange juice, no added sugar", icon: "juice",
    photo: "images/juice.webp",
  },
  {
    id: 7, categoryId: 3, category: "Snacks & Desserts",
    name: "Chocolate Cake", price: 7,
    desc: "A slice of homemade chocolate cake", icon: "cake",
    photo: "images/cake.webp",
  },
  {
    id: 8, categoryId: 3, category: "Snacks & Desserts",
    name: "Butter Croissant", price: 5,
    desc: "Fresh croissant with butter", icon: "croissant",
    photo: "images/croissant.webp",
  },
];

var CATEGORIES = [
  { id: 0, name: "All" },
  { id: 1, name: "Hot Drinks" },
  { id: 2, name: "Cold Drinks" },
  { id: 3, name: "Snacks & Desserts" },
];

var PAYMENT_METHODS = ["usdt", "ton", "card"];

/* ---------- Product visuals: one inline SVG set, one stroke ---------- */

var ICONS = {
  espresso:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M14 20h16v8a8 8 0 0 1-16 0v-8z"/><path d="M30 22h3a4 4 0 0 1 0 8h-3"/>' +
    '<path d="M12 36h24"/><path d="M19 12c0-2 2-2 2-4M25 12c0-2 2-2 2-4"/></svg>',
  cappuccino:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 22h20v6a10 10 0 0 1-20 0v-6z"/><path d="M32 24h2a4 4 0 0 1 0 8h-2"/>' +
    '<path d="M14 22a8 5 0 0 1 16 0"/><path d="M10 38h28"/></svg>',
  latte:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M15 10h18l-2 28a2 2 0 0 1-2 2H19a2 2 0 0 1-2-2L15 10z"/>' +
    '<path d="M16 20h16M17 28h14"/><path d="M30 6l4-2"/></svg>',
  americano:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M14 12h20l-2 26a2 2 0 0 1-2 2H18a2 2 0 0 1-2-2L14 12z"/>' +
    '<rect x="19" y="20" width="7" height="7" rx="1"/><rect x="26" y="26" width="7" height="7" rx="1"/>' +
    '<path d="M30 12l3-6"/></svg>',
  shake:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M15 14h18l-2 24a2 2 0 0 1-2 2H19a2 2 0 0 1-2-2L15 14z"/>' +
    '<path d="M15 14c2-4 6-4 9-2s7 0 9-2"/><path d="M29 14l4-8"/></svg>',
  juice:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M14 14h20l-2 24a2 2 0 0 1-2 2H18a2 2 0 0 1-2-2L14 14z"/>' +
    '<circle cx="34" cy="12" r="6"/><path d="M34 6v12M28 12h12"/></svg>',
  cake:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M10 34l24-14v14a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2z"/>' +
    '<path d="M10 28l24-12"/><path d="M8 40h32"/>' +
    '<path d="M30 12v4"/></svg>',
  croissant:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M10 30c2-8 8-14 14-14s12 6 14 14c-4 3-8 4-14 4s-10-1-14-4z"/>' +
    '<path d="M18 18c1 4 1 8 0 12M24 16v16M30 18c-1 4-1 8 0 12"/></svg>',
};

/* ---------- Pure logic (also tested in Node — see tests/test_webapp.js) ---------- */

function money(n) {
  return "$" + Number(n).toLocaleString("en-US");
}

function productById(id) {
  for (var i = 0; i < CATALOG.length; i++) {
    if (CATALOG[i].id === id) return CATALOG[i];
  }
  return null;
}

function cartCount(cart) {
  var n = 0;
  for (var id in cart) n += cart[id];
  return n;
}

function cartTotal(cart) {
  var total = 0;
  for (var id in cart) {
    var p = productById(Number(id));
    if (p) total += p.price * cart[id];
  }
  return total;
}

function cartLines(cart) {
  var lines = [];
  for (var id in cart) {
    var p = productById(Number(id));
    if (p) lines.push({ product_id: p.id, name: p.name, price: p.price, qty: cart[id] });
  }
  lines.sort(function (a, b) { return a.product_id - b.product_id; });
  return lines;
}

/* Build the order payload the bot expects. Prices are NOT sent — the bot
 * looks them up in its own database. */
function buildOrderPayload(cart, details) {
  return {
    version: 1,
    items: cartLines(cart).map(function (it) {
      return { product_id: it.product_id, qty: it.qty };
    }),
    name: (details.name || "").trim(),
    phone: (details.phone || "").trim(),
    address: (details.address || "").trim(),
    payment_method: details.payment_method || "usdt",
  };
}

function validateDetails(details) {
  var errors = {};
  if (!details.name || details.name.trim().length < 2) errors.name = true;
  var phone = (details.phone || "").replace(/[\s\-()]/g, "");
  if (phone.replace(/^\+/, "").length < 7) errors.phone = true;
  if (!details.address || details.address.trim().length < 5) errors.address = true;
  if (PAYMENT_METHODS.indexOf(details.payment_method) === -1) errors.payment_method = true;
  return errors;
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
  screen: "shop", // shop | cart | checkout | done
  category: 0,
  cart: {}, // productId -> qty
  paymentMethod: "usdt",
  lastPayload: null,
};

function saveCart() {
  try {
    localStorage.setItem("demo-cafe-cart", JSON.stringify(state.cart));
  } catch (e) { /* private mode etc. — cart just won't persist */ }
}

function loadCart() {
  try {
    var raw = localStorage.getItem("demo-cafe-cart");
    if (!raw) return;
    var parsed = JSON.parse(raw);
    var clean = {};
    for (var id in parsed) {
      var qty = Math.floor(Number(parsed[id]));
      if (productById(Number(id)) && qty > 0 && qty <= 99) clean[Number(id)] = qty;
    }
    state.cart = clean;
  } catch (e) { state.cart = {}; }
}

/* ---------- Rendering (browser only) ---------- */

function el(id) { return document.getElementById(id); }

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

function renderChips() {
  var wrap = el("chips");
  wrap.innerHTML = "";
  CATEGORIES.forEach(function (c) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (state.category === c.id ? " on" : "");
    b.textContent = c.name;
    b.setAttribute("aria-pressed", state.category === c.id ? "true" : "false");
    b.addEventListener("click", function () {
      state.category = c.id;
      haptic("select");
      renderChips();
      renderGrid();
    });
    wrap.appendChild(b);
  });
}

function stepperHTML(productId, qty) {
  return '<div class="stepper">' +
    '<button type="button" data-dec="' + productId + '" aria-label="One less">−</button>' +
    '<span class="qty">' + qty + "</span>" +
    '<button type="button" data-inc="' + productId + '" aria-label="One more">+</button>' +
    "</div>";
}

function renderGrid() {
  var grid = el("grid");
  grid.innerHTML = "";
  var list = CATALOG.filter(function (p) {
    return state.category === 0 || p.categoryId === state.category;
  });
  list.forEach(function (p, i) {
    var qty = state.cart[p.id] || 0;
    var card = document.createElement("article");
    card.className = "card";
    card.dataset.card = p.id;
    card.style.setProperty("--i", i);
    card.innerHTML =
      '<div class="visual"><img src="' + p.photo + '" alt="' + escapeHtml(p.name) +
      '" loading="' + (i < 2 ? "eager" : "lazy") + '" decoding="async"' +
      ' onerror="this.parentNode.classList.add(\'photo-failed\')">' +
      '<span class="icon-fallback" aria-hidden="true">' + ICONS[p.icon] + "</span></div>" +
      "<h3>" + escapeHtml(p.name) + "</h3>" +
      '<p class="desc">' + escapeHtml(p.desc) + "</p>" +
      '<div class="buy"><span class="price">' + money(p.price) + "</span>" +
      (qty > 0
        ? stepperHTML(p.id, qty)
        : '<button type="button" class="add-btn" data-add="' + p.id + '">Add</button>') +
      "</div>";
    grid.appendChild(card);
  });
  grid.querySelectorAll("[data-add]").forEach(function (b) {
    b.addEventListener("click", function () { changeQty(Number(b.dataset.add), 1); });
  });
  grid.querySelectorAll("[data-inc]").forEach(function (b) {
    b.addEventListener("click", function () { changeQty(Number(b.dataset.inc), 1); });
  });
  grid.querySelectorAll("[data-dec]").forEach(function (b) {
    b.addEventListener("click", function () { changeQty(Number(b.dataset.dec), -1); });
  });
}

function renderCartLine() {
  var line = el("cart-line");
  var count = cartCount(state.cart);
  if (count === 0) { line.hidden = true; return; }
  line.hidden = false;
  el("cart-line-total").textContent = money(cartTotal(state.cart));
  el("cart-line-count").textContent =
    count + (count === 1 ? " item" : " items") + " in your cart";
}

function renderCartScreen() {
  var box = el("cart-items");
  box.innerHTML = "";
  var lines = cartLines(state.cart);
  if (lines.length === 0) {
    box.innerHTML = '<div class="empty"><div class="big">Your cart is empty.</div>' +
      "Add something from the menu to continue.</div>";
    el("cart-total").textContent = money(0);
    el("to-checkout").disabled = true;
    return;
  }
  el("to-checkout").disabled = false;
  lines.forEach(function (it) {
    var p = productById(it.product_id);
    var row = document.createElement("div");
    row.className = "line-item";
    row.innerHTML =
      '<div class="thumb"><img src="' + p.photo + '" alt="' + escapeHtml(it.name) +
      '" loading="lazy" decoding="async"' +
      ' onerror="this.parentNode.classList.add(\'photo-failed\')">' +
      '<span class="icon-fallback" aria-hidden="true">' + ICONS[p.icon] + "</span></div>" +
      '<div class="info"><div class="name">' + escapeHtml(it.name) + "</div>" +
      '<div class="each">' + money(it.price) + " each</div></div>" +
      stepperHTML(it.product_id, it.qty) +
      '<span class="line-total">' + money(it.price * it.qty) + "</span>";
    row.querySelector("[data-inc]").addEventListener("click", function () {
      changeQty(it.product_id, 1);
    });
    row.querySelector("[data-dec]").addEventListener("click", function () {
      changeQty(it.product_id, -1);
    });
    box.appendChild(row);
  });
  el("cart-total").textContent = money(cartTotal(state.cart));
}

function renderSummary(targetId) {
  var box = el(targetId);
  var lines = cartLines(state.cart);
  var html = lines.map(function (it) {
    return '<div class="row"><span>' + escapeHtml(it.name) + " × " + it.qty +
      '</span><span>' + money(it.price * it.qty) + "</span></div>";
  }).join("");
  html += '<div class="row total"><span>Total</span><span>' +
    money(cartTotal(state.cart)) + "</span></div>";
  box.innerHTML = html;
}

function setScreen(name) {
  state.screen = name;
  ["shop", "cart", "checkout", "done"].forEach(function (s) {
    el("screen-" + s).hidden = s !== name;
  });
  var steps = el("steps");
  steps.hidden = name === "done";
  var stepNum = name === "shop" ? 1 : name === "cart" ? 1 : name === "checkout" ? 2 : 3;
  steps.querySelectorAll(".dot").forEach(function (d, i) {
    d.classList.toggle("on", i < stepNum);
  });
  if (name === "cart") renderCartScreen();
  if (name === "checkout") renderSummary("order-summary");
  updateMainButton();
  window.scrollTo(0, 0);
}

function updateMainButton() {
  if (!tg) return; // outside Telegram the in-page buttons take over
  var total = cartTotal(state.cart);
  var btn = tg.MainButton;
  if (state.screen === "shop") {
    if (cartCount(state.cart) === 0) { btn.hide(); return; }
    btn.setText("Review cart · " + money(total));
    btn.show();
  } else if (state.screen === "cart") {
    if (cartCount(state.cart) === 0) { btn.hide(); return; }
    btn.setText("Continue to details · " + money(total));
    btn.show();
  } else if (state.screen === "checkout") {
    btn.setText("Place order · " + money(total));
    btn.show();
  } else {
    btn.hide();
  }
}

function changeQty(productId, delta) {
  var next = (state.cart[productId] || 0) + delta;
  if (next <= 0) delete state.cart[productId];
  else if (next <= 99) state.cart[productId] = next;
  saveCart();
  haptic("select");
  renderGrid();
  renderCartLine();
  if (state.screen === "cart") renderCartScreen();
  updateMainButton();
  // Motion feedback: the product photo pops, the cart line bumps.
  var visual = document.querySelector('[data-card="' + productId + '"] .visual');
  if (visual) { visual.classList.remove("pop"); void visual.offsetWidth; visual.classList.add("pop"); }
  var line = el("cart-line");
  if (line && !line.hidden) { line.classList.remove("bump"); void line.offsetWidth; line.classList.add("bump"); }
}

/* Branded loading reveal: time-of-day greeting + warm photo, never blocks.
   Dismissed on load or after 1.2s max; reduced-motion users skip it. */
function dismissReveal() {
  var r = el("reveal");
  if (!r || r.dataset.done) return;
  r.dataset.done = "1";
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    r.hidden = true;
    return;
  }
  r.classList.add("reveal-out");
  setTimeout(function () { r.hidden = true; }, 650);
}

function timeOfDayGreeting() {
  var h = new Date().getHours();
  if (h < 12) return "Good morning.";
  if (h < 18) return "Good afternoon.";
  return "Good evening.";
}

function readDetails() {
  return {
    name: el("input-name").value,
    phone: el("input-phone").value,
    address: el("input-address").value,
    payment_method: state.paymentMethod,
  };
}

function markErrors(errors) {
  ["name", "phone", "address"].forEach(function (f) {
    el("field-" + f).classList.toggle("invalid", !!errors[f]);
  });
  return Object.keys(errors).length === 0;
}

function placeOrder() {
  if (cartCount(state.cart) === 0) return;
  var details = readDetails();
  var errors = validateDetails(details);
  if (!markErrors(errors)) {
    haptic("error");
    return;
  }
  var payload = buildOrderPayload(state.cart, details);
  state.lastPayload = payload;
  if (tg) {
    try {
      tg.sendData(JSON.stringify(payload));
    } catch (e) { /* fall through to the confirmation screen */ }
  }
  haptic("success");
  renderSummary("done-summary"); // before the cart is cleared
  state.cart = {};
  saveCart();
  if (!tg) {
    var dbg = el("debug-json");
    dbg.hidden = false;
    dbg.textContent = "Preview mode — no order was sent.\n\n" +
      JSON.stringify(payload, null, 2);
  }
  setScreen("done");
  if (tg) {
    setTimeout(function () { try { tg.close(); } catch (e) {} }, 1400);
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function init() {
  if (typeof document === "undefined") return;
  loadCart();
  // Branded reveal: set the time-of-day greeting, dismiss on load or 1.2s max.
  var greet = el("reveal-greet");
  if (greet) greet.textContent = timeOfDayGreeting() + " Coffee's on.";
  if (document.readyState === "complete") dismissReveal();
  else window.addEventListener("load", dismissReveal);
  setTimeout(dismissReveal, 1200);
  if (!tg) el("outside-note").hidden = false;
  else {
    tg.ready();
    tg.expand();
    applyTheme();
    tg.onEvent("themeChanged", applyTheme);
  }
  renderChips();
  renderGrid();
  renderCartLine();

  el("review-cart").addEventListener("click", function () { setScreen("cart"); });
  el("to-checkout").addEventListener("click", function () { setScreen("checkout"); });
  el("back-to-shop").addEventListener("click", function () { setScreen("shop"); });
  el("back-to-cart").addEventListener("click", function () { setScreen("cart"); });
  el("place-order").addEventListener("click", placeOrder);

  document.querySelectorAll(".pay-option").forEach(function (opt) {
    opt.addEventListener("click", function () {
      state.paymentMethod = opt.dataset.method;
      document.querySelectorAll(".pay-option").forEach(function (o) {
        o.classList.toggle("on", o === opt);
      });
      haptic("select");
    });
  });

  ["input-name", "input-phone", "input-address"].forEach(function (id) {
    el(id).addEventListener("input", function () {
      el("field-" + id.replace("input-", "")).classList.remove("invalid");
    });
  });

  if (tg) {
    tg.MainButton.onClick(function () {
      if (state.screen === "shop") setScreen("cart");
      else if (state.screen === "cart") setScreen("checkout");
      else if (state.screen === "checkout") placeOrder();
    });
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
    CATALOG: CATALOG,
    CATEGORIES: CATEGORIES,
    PAYMENT_METHODS: PAYMENT_METHODS,
    money: money,
    productById: productById,
    cartCount: cartCount,
    cartTotal: cartTotal,
    cartLines: cartLines,
    buildOrderPayload: buildOrderPayload,
    validateDetails: validateDetails,
  };
}
