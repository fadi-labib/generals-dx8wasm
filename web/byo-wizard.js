// SPDX-License-Identifier: GPL-3.0-only
// The first-run wizard: a step machine plus its chrome. Step CONTENT lives in the step objects
// (see byo-wizard-steps.js); this file only knows how to show one of them at a time, gate Next,
// and resolve run()'s promise when the flow ends.
//
// Why a wizard rather than one screen: the import is irreversible, multi-minute and multi-GB,
// and the capability dead-ends (no picker, no secure context, not enough storage) are cheapest
// to hit before any effort is invested. One decision per screen, with a review before the only
// action that cannot be undone.
(function () {
  'use strict';

  var steps = [], idx = 0, ctx = null, host = null, root = null, resolve = null;

  function el(tag, css, html) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (html != null) e.innerHTML = html;
    return e;
  }

  function build() {
    root = el('div', 'position:fixed;inset:0;z-index:60;background:#0b0f17;color:#dfe6f2;' +
      'font:15px/1.6 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;padding:24px');
    root.id = 'gxw-root';

    var card = el('div', 'width:min(680px,100%);max-height:100%;overflow:auto;' +
      'background:#111827;border:1px solid #1f2937;border-radius:12px;padding:28px');
    var title = el('h1', 'margin:0 0 4px;font:600 22px/1.3 system-ui,sans-serif');
    title.id = 'gxw-title';
    var crumb = el('div', 'opacity:.55;font-size:13px;margin-bottom:18px');
    crumb.id = 'gxw-crumb';

    host = el('div', 'min-height:180px');
    host.id = 'gxw-host';

    var nav = el('div', 'display:flex;gap:10px;justify-content:flex-end;margin-top:24px');
    var back = el('button', 'padding:10px 16px;border-radius:8px;border:1px solid #374151;' +
      'background:transparent;color:#dfe6f2;cursor:pointer', 'Back');
    back.id = 'gxw-back';
    var next = el('button', 'padding:10px 20px;border-radius:8px;border:0;' +
      'background:#22c55e;color:#052e16;font-weight:600;cursor:pointer', 'Next');
    next.id = 'gxw-next';

    back.onclick = function () { if (idx > 0) { idx--; enter(); } };
    next.onclick = function () {
      var step = steps[idx];
      if (step.onNext) { step.onNext(ctx); return; }
      if (idx < steps.length - 1) { idx++; enter(); }
    };

    nav.appendChild(back); nav.appendChild(next);
    card.appendChild(title); card.appendChild(crumb); card.appendChild(host); card.appendChild(nav);
    root.appendChild(card);
    document.body.appendChild(root);
  }

  function refresh() {
    var step = steps[idx];
    document.getElementById('gxw-title').textContent = step.title;
    document.getElementById('gxw-crumb').textContent = 'Step ' + (idx + 1) + ' of ' + steps.length;
    document.getElementById('gxw-back').hidden = idx === 0 || !!step.hideBack;
    var next = document.getElementById('gxw-next');
    next.textContent = step.nextLabel || 'Next';
    next.disabled = !step.canAdvance(ctx);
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
    ctx = {
      mode: (options && options.mode) || 'first-run',
      verdict: options && options.verdict,
      manifest: options && options.manifest,
      caps: null, scan: null, dirHandle: null,
      selection: { music: true, speech: true, cinematics: false },
      preset: 'full', skirmishOnly: false,
      goTo: goTo, refresh: refresh, finish: finish
    };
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
