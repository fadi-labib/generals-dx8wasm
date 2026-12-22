// SPDX-License-Identifier: GPL-3.0-or-later
// The first-run wizard: a step machine plus its chrome. Step CONTENT lives in the step objects
// (see byo-wizard-steps.js); this file only knows how to show one of them at a time, gate Next,
// and resolve run()'s promise when the flow ends.
//
// Why a wizard rather than one screen: the import is irreversible, multi-minute and multi-GB,
// and the capability dead-ends (no picker, no secure context, not enough storage) are cheapest
// to hit before any effort is invested. One decision per screen, with a review before the only
// action that cannot be undone.
//
// LOAD-BEARING, do not "tidy" away:
//   * #gxw-crumb's textContent must be exactly "Step N of M" -- byo-manage-test asserts the
//     string equals 'Step 1 of 1' to prove Manage has no unreachable tail. The segmented rail
//     beside it is therefore a SIBLING element, never a child of the crumb.
//   * #gxw-next's label is compared exactly ('Install' on the review step), so that button stays
//     text-only. An icon inside it would survive textContent, but setting .textContent wipes it,
//     and the resulting empty-icon button is a worse bug than the one it prevents.
(function () {
  'use strict';

  var steps = [], idx = 0, ctx = null, host = null, root = null, resolve = null;

  function el(tag, css, html) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (html != null) e.innerHTML = html;
    return e;
  }

  // Hover, focus and disabled states cannot be expressed inline, and a wizard whose buttons do
  // not react to the mouse reads as broken rather than minimal. Injected once, every selector
  // prefixed so nothing here can leak into the game's own DOM.
  function injectStyle() {
    if (document.getElementById('gxw-style')) return;
    var s = document.createElement('style');
    s.id = 'gxw-style';
    s.textContent = [
      '#gxw-root{',
      '  --gx-bg:#090b0f; --gx-panel:#141923; --gx-panel-2:#1a2029; --gx-line:#2a3341;',
      '  --gx-text:#e7e2d6; --gx-dim:#9aa4b2;',
      // Zero Hour's own accent: the logo, the loading bars and the shell highlights are all this
      // range of orange. It carries the primary action; olive marks "found/ok"; red is damage.
      '  --gx-amber:#f0a23c; --gx-amber-hi:#ffb857; --gx-amber-dk:#3a2a12;',
      '  --gx-olive:#8fb15f; --gx-red:#c94b3f; --gx-red-dk:#3a1714; --gx-sand:#cbbb93;',
      '}',
      '#gxw-root *{box-sizing:border-box}',
      '#gxw-root button{font:inherit;transition:background .15s,border-color .15s,color .15s,transform .06s}',
      '#gxw-root button:not(:disabled):hover{border-color:var(--gx-amber)}',
      '#gxw-root button:not(:disabled):active{transform:translateY(1px)}',
      '#gxw-root button:focus-visible{outline:2px solid var(--gx-amber-hi);outline-offset:2px}',
      // The primary button's colours live HERE, not inline on the element. An inline background
      // beats any stylesheet rule short of !important, so with it inline the :disabled state
      // below silently never rendered -- a greyed-out button that still looked clickable, which
      // is exactly the state the wizard uses to say "you cannot go on yet".
      '#gxw-next{background:var(--gx-amber);color:#241703}',
      '#gxw-next:not(:disabled):hover{background:var(--gx-amber-hi)}',
      '#gxw-next:disabled{background:#252d38;color:#6d7785;cursor:not-allowed}',
      '#gxw-root .gxw-card{animation:gxw-in .18s ease-out}',
      '@keyframes gxw-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}',
      // The fill is striped so a stalled copy still looks alive; honest, because the stripes only
      // move while the width is changing.
      '#gxw-fill{background-image:linear-gradient(90deg,var(--gx-amber),var(--gx-amber-hi))}',
      '@media (prefers-reduced-motion:reduce){#gxw-root *{animation:none!important;transition:none!important}}'
    ].join('\n');
    document.head.appendChild(s);
  }

  // A segmented rail: one block per step, filled up to the current one. Cheaper to read at a
  // glance than "Step 4 of 8", and it sits BESIDE the crumb rather than inside it (see header).
  function rail() {
    var wrap = document.getElementById('gxw-rail');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (steps.length < 2) return;              // a one-screen flow has no progress to show
    for (var i = 0; i < steps.length; i++) {
      wrap.appendChild(el('span', 'display:block;height:3px;flex:1;border-radius:2px;background:' +
        (i < idx ? 'var(--gx-amber)' : i === idx ? 'var(--gx-amber-hi)' : 'var(--gx-line)') +
        (i === idx ? ';box-shadow:0 0 8px rgba(240,162,60,.5)' : '')));
    }
  }

  function build() {
    injectStyle();
    root = el('div', 'position:fixed;inset:0;z-index:60;background:' +
      'radial-gradient(120% 90% at 50% 0%,#141a24 0%,#090b0f 70%);color:#e7e2d6;' +
      'font:15px/1.65 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;' +
      'align-items:center;justify-content:center;padding:24px');
    root.id = 'gxw-root';

    var card = el('div', 'width:min(680px,100%);max-height:100%;overflow:auto;position:relative;' +
      'background:#141923;border:1px solid #2a3341;border-radius:14px;padding:28px 30px 26px;' +
      'box-shadow:0 24px 60px rgba(0,0,0,.55)');
    card.className = 'gxw-card';
    // Thin amber bar across the top of the card -- the shell menu's own accent, and it gives the
    // panel a top edge instead of floating.
    card.appendChild(el('div', 'position:absolute;left:0;right:0;top:0;height:3px;' +
      'border-radius:14px 14px 0 0;background:linear-gradient(90deg,#f0a23c,#c9741d 60%,transparent)'));

    var title = el('h1', 'margin:0 0 6px;font:600 22px/1.3 system-ui,sans-serif;color:#f4efe3;' +
      'letter-spacing:.2px');
    title.id = 'gxw-title';

    // Crumb + rail share a row. The crumb element itself holds ONLY "Step N of M" (see header).
    var meta = el('div', 'display:flex;align-items:center;gap:14px;margin-bottom:20px');
    var crumb = el('div', 'font-size:12px;letter-spacing:.08em;text-transform:uppercase;' +
      'color:#9aa4b2;white-space:nowrap');
    crumb.id = 'gxw-crumb';
    var railWrap = el('div', 'display:flex;gap:4px;flex:1');
    railWrap.id = 'gxw-rail';
    meta.appendChild(crumb); meta.appendChild(railWrap);

    host = el('div', 'min-height:180px');
    host.id = 'gxw-host';

    var nav = el('div', 'display:flex;gap:10px;justify-content:flex-end;margin-top:26px;' +
      'padding-top:20px;border-top:1px solid #222b36');
    nav.id = 'gxw-nav';
    var back = el('button', 'padding:10px 16px;border-radius:8px;border:1px solid #2a3341;' +
      'background:transparent;color:#cbbb93;cursor:pointer', 'Back');
    back.id = 'gxw-back';
    var next = el('button', 'padding:10px 22px;border-radius:8px;border:0;font-weight:700;' +
      'cursor:pointer', 'Next');
    next.id = 'gxw-next';

    back.onclick = function () { if (idx > 0) { idx--; enter(); } };
    next.onclick = function () {
      var step = steps[idx];
      if (step.onNext) { step.onNext(ctx); return; }
      if (idx < steps.length - 1) { idx++; enter(); }
    };

    nav.appendChild(back); nav.appendChild(next);
    card.appendChild(title); card.appendChild(meta); card.appendChild(host); card.appendChild(nav);
    root.appendChild(card);
    document.body.appendChild(root);
  }

  function refresh() {
    var step = steps[idx];
    document.getElementById('gxw-title').textContent = step.title;
    document.getElementById('gxw-crumb').textContent = 'Step ' + (idx + 1) + ' of ' + steps.length;
    rail();
    // ctx.scanning: a folder scan or package import is running. Walking away from it would let its
    // result yank the player off whatever screen they had moved to.
    document.getElementById('gxw-back').hidden = idx === 0 || !!step.hideBack || !!ctx.scanning;
    var next = document.getElementById('gxw-next');
    next.textContent = step.nextLabel || 'Next';
    next.disabled = !step.canAdvance(ctx);
    // Steps whose every action is a button in the body (repair, install) set hideNext. Leaving a
    // permanently-disabled "Repair" in the footer next to a live "Repair 2 files" in the body was
    // two buttons with the same word where only one did anything.
    next.hidden = !!step.hideNext;
    // With both buttons gone the footer is a rule and 20px of padding under nothing.
    document.getElementById('gxw-nav').hidden =
      document.getElementById('gxw-back').hidden && next.hidden;
    host.innerHTML = '';
    step.render(host, ctx);
  }

  function enter() {
    var step = steps[idx];
    if (step.onEnter) step.onEnter(ctx);
    refresh();
  }

  function goTo(id) {
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].id === id) { idx = i; enter(); return true; }
    }
    return false;
  }

  function finish(result) {
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
    if (resolve) { resolve(result); resolve = null; }
  }

  function run(options) {
    // Re-entry guard. A second run() while one is live is always a misuse -- every legitimate
    // flow change (Manage -> "Change what is installed", "Start over" after a failed repair) goes
    // through setFlow + goTo INSIDE the running machine and never calls run() again. The one way
    // to hit it is openManage() from the console while the first-run wizard is up, which is also
    // the ONLY way to reach Manage today since there is no in-game entry point yet.
    //
    // Unguarded, build() appended a SECOND #gxw-root and the machine's two halves then disagreed
    // about which one they drove: refresh() writes title, crumb, Back and Next through
    // document.getElementById, which resolves to the FIRST root, while `host` is this closure's
    // variable and pointed at the SECOND. Observed: overlay one reading "Game data / Step 1 of 1"
    // above the welcome body it never re-rendered, overlay two stacked on top.
    //
    // Refuse rather than tear the live one down. finish()ing it looks tidier but is worse: the
    // first-run caller in byo-assets.js (decideAndPrepare) reloads on any result that is not a
    // verified, completed install, so "open Manage" would silently become "reload the page" -- a
    // navigation nobody asked for, and the wizard's state gone. Returning a defined result keeps
    // the caller's contract.
    if (root) {
      console.warn('[byo] a wizard is already open — ignoring this run(). Finish or reload first.');
      return Promise.resolve({ action: 'cancelled' });
    }
    ctx = {
      mode: (options && options.mode) || 'first-run',
      verdict: options && options.verdict,
      manifest: options && options.manifest,
      caps: null, scan: null, dirHandle: null,
      selection: { music: true, speech: true },
      preset: 'full', skirmishOnly: false
    };
    // Steps call these from promises that can settle long after the wizard is gone (#57: a second
    // package import finished after Play and refresh() wrote to a title that no longer existed).
    // Each run() therefore gets its own set, and they do nothing once that run is over -- also when
    // a NEWER wizard is open, which a leftover callback must not drive.
    var mine = ctx;
    function live() { return !!root && ctx === mine; }
    mine.goTo = function (id) { return live() ? goTo(id) : false; };
    mine.refresh = function () { if (live()) refresh(); };
    mine.finish = function (result) { if (live()) finish(result); };
    idx = 0;
    if (!steps.length) setFlow(ctx.mode);
    build();
    enter();
    return new Promise(function (r) { resolve = r; });
  }

  // Public: choose which flow's screens to show. Production code calls THIS, never __setSteps --
  // reaching into a test seam to switch flows is how a seam quietly becomes load-bearing API.
  function setFlow(name) {
    var s = window.GXByoSteps;
    if (!s) return false;
    var list = name === 'repair' ? s.REPAIR : (name === 'manage' ? s.MANAGE : s.FIRST_RUN);
    if (!list) return false;
    steps = list;
    return true;
  }

  window.GXByoWizard = {
    run: run,
    setFlow: setFlow,
    // Test seams. __setSteps injects an arbitrary step list so navigation can be exercised
    // without any OPFS or picker involvement; the rest let a test drive the machine directly.
    // None of these may be called from production code.
    __setSteps: function (s) { steps = s; },
    __ctx: function () { return ctx; },
    __refresh: refresh,
    __finish: finish
  };
})();
