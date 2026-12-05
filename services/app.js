/* Services page — scroll reveals (IntersectionObserver) + simulated group-chat demo. */
(function () {
  'use strict';

  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Scroll reveals ---------- */
  var revealEls = document.querySelectorAll('.reveal');
  if (reduced || !('IntersectionObserver' in window)) {
    revealEls.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
    revealEls.forEach(function (el) { io.observe(el); });
  }

  /* ---------- Simulated group chat ---------- */
  var body = document.getElementById('simBody');
  var replayBtn = document.getElementById('simReplay');
  var sim = document.getElementById('sim');
  if (!body || !replayBtn || !sim) return;

  // Steps: [kind, who, text]. kind: sys | in | out | deleted.
  // Values are illustrative; the footnote under the demo says so.
  var steps = [
    ['sys', '', 'Alex joined the group'],
    ['in', 'Community Bot', 'Welcome, Alex. Tap “I’m human” below to post.'],
    ['out', 'Alex', 'I’m human'],
    ['sys', '', 'Alex is verified and can post'],
    ['in', 'CryptoKing', 'DOUBLE YOUR SOL — send 1 SOL, get 2 back: sol-double-prize.net'],
    ['deleted', 'CryptoKing', ''],
    ['in', 'Community Bot', 'Deleted a scam link from CryptoKing. Warning 1 of 3.'],
    ['out', 'Mina', '/price'],
    ['in', 'Community Bot', 'SOL $142.38 · +2.1% (24h) — Dexscreener'],
    ['sys', '', 'Raid mode off · 3 warnings today · 0 spam links live']
  ];

  var timers = [];
  var started = false;

  function clearTimers() {
    timers.forEach(clearTimeout);
    timers = [];
  }

  function addMsg(kind, who, text) {
    var div = document.createElement('div');
    div.className = 'sim-msg ' + kind;
    if (who) div.setAttribute('data-sender', who);
    if (who) {
      var w = document.createElement('span');
      w.className = 'who';
      w.textContent = who;
      div.appendChild(w);
    }
    div.appendChild(document.createTextNode(text));
    body.appendChild(div);
    body.scrollTop = body.scrollHeight;
  }

  // A 'deleted' step strikes through that sender's last message, like a real deletion.
  function strikeLast(who) {
    var msgs = body.querySelectorAll('.sim-msg[data-sender="' + who + '"]');
    var last = msgs[msgs.length - 1];
    if (last) last.classList.add('deleted');
  }

  function addTyping() {
    var t = document.createElement('div');
    t.className = 'sim-typing';
    t.innerHTML = '<span>●</span> <span>●</span> <span>●</span>';
    body.appendChild(t);
    body.scrollTop = body.scrollHeight;
    return t;
  }

  function play() {
    clearTimers();
    body.innerHTML = '';
    var delay = reduced ? 0 : 500;
    steps.forEach(function (step, i) {
      timers.push(setTimeout(function () {
        if (step[0] === 'deleted') {
          strikeLast(step[1]);
        } else if (step[0] === 'in') {
          var typing = addTyping();
          timers.push(setTimeout(function () {
            typing.remove();
            addMsg(step[0], step[1], step[2]);
          }, reduced ? 0 : 700));
        } else {
          addMsg(step[0], step[1], step[2]);
        }
      }, delay));
      delay += reduced ? 60 : (step[0] === 'in' ? 1500 : 1100);
    });
  }

  replayBtn.addEventListener('click', play);

  // Autoplay once when the demo scrolls into view.
  if (reduced || !('IntersectionObserver' in window)) {
    play();
  } else {
    var simIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting && !started) {
          started = true;
          play();
          simIO.disconnect();
        }
      });
    }, { threshold: 0.35 });
    simIO.observe(sim);
  }
})();
