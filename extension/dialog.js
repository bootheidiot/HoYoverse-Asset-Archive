// In-page replacements for confirm(), prompt() and alert(). The browser's own dialogs are headed with where the page lives ("127.0.0.1:47619 says", "The extension ... says") and
// that can't be changed; these show only the message.
//   if (await ask('Delete this?', { ok: 'Delete', danger: true })) ...      -> true / false
//   const name = await ask('Name:', { input: 'default' })                    -> the text, or null when cancelled
//   await tell('Something went wrong.')                                      -> one OK button
// Dialogs queue, so two in a row never stack. Enter = OK, Esc or a click outside = Cancel. Uses the page's own colour variables (--p, --tx, --bd, --ac, --bad) when it has them.
// (../desktop/manager/index.html carries a copy of this file: keep them the same.)
(() => {
  if (window.ask) return;
  const css = document.createElement('style');
  css.textContent = `
.dlg-back{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(8,4,18,.62);backdrop-filter:blur(2px)}
.dlg{box-sizing:border-box;width:min(440px,100%);max-height:calc(100vh - 32px);overflow:auto;padding:18px 20px 16px;border-radius:12px;border:1px solid var(--bd,rgba(255,255,255,.18));background:var(--bg2,#241838);color:var(--tx,#fff);font:14px/1.45 'Calibri','Calibri Regular',system-ui,sans-serif;box-shadow:0 18px 60px rgba(0,0,0,.6)}
.dlg-msg{margin:0 0 14px;white-space:pre-wrap;overflow-wrap:anywhere}
.dlg-in{box-sizing:border-box;width:100%;margin:0 0 14px;padding:8px 10px;border-radius:8px;border:1px solid var(--bd,rgba(255,255,255,.2));background:rgba(0,0,0,.28);color:inherit;font:inherit;outline:none}
.dlg-in:focus{border-color:var(--ac,#9966CC);box-shadow:0 0 0 2px rgba(153,102,204,.35)}
.dlg-btns{display:flex;justify-content:flex-end;gap:8px}
.dlg-btn{min-width:78px;padding:7px 16px;border-radius:8px;border:1px solid var(--bd,rgba(255,255,255,.2));background:var(--p2,rgba(255,255,255,.08));color:inherit;font:inherit;cursor:pointer}
.dlg-btn:hover{background:var(--p3,rgba(255,255,255,.18))}
.dlg-btn:focus-visible{outline:2px solid var(--ac,#9966CC);outline-offset:2px}
.dlg-ok{background:var(--ac,#9966CC);border-color:transparent;color:#fff}
.dlg-ok:hover{background:var(--ac,#9966CC);filter:brightness(1.12)}
.dlg-ok.dlg-danger{background:var(--bad,#ff7b72);color:#1a0f2e}
`;
  document.head.appendChild(css);

  let chain = Promise.resolve();
  function open(message, o) {
    return new Promise(resolve => {
      const before = document.activeElement, el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
      const back = el('div', 'dlg-back'), box = el('div', 'dlg'), msg = el('p', 'dlg-msg', String(message));
      box.setAttribute('role', o.cancel === false && o.input === undefined ? 'alertdialog' : 'dialog'); box.setAttribute('aria-modal', 'true'); msg.id = 'dlg-msg-' + Math.random().toString(36).slice(2); box.setAttribute('aria-labelledby', msg.id);
      box.appendChild(msg);
      const asks = o.input !== undefined, input = asks ? el('input', 'dlg-in') : null;
      if (input) { input.type = 'text'; input.value = o.input == null ? '' : String(o.input); input.spellcheck = false; input.setAttribute('aria-labelledby', msg.id); box.appendChild(input); }
      const btns = el('div', 'dlg-btns'), okB = el('button', 'dlg-btn dlg-ok' + (o.danger ? ' dlg-danger' : ''), o.ok || 'OK'), noB = o.cancel === false ? null : el('button', 'dlg-btn', o.cancelText || 'Cancel');
      okB.type = 'button'; if (noB) { noB.type = 'button'; btns.appendChild(noB); } btns.appendChild(okB); box.appendChild(btns); back.appendChild(box);
      let done = false;
      const close = value => { if (done) return; done = true; document.removeEventListener('keydown', key, true); back.remove(); try { if (before && before.focus && document.contains(before)) before.focus(); } catch {} resolve(value); };
      const accept = () => close(asks ? input.value : true), cancel = () => close(asks ? null : (noB ? false : undefined));
      function key(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
        else if (e.key === 'Enter' && !(e.target && e.target.tagName === 'BUTTON')) { e.preventDefault(); e.stopPropagation(); accept(); }
        else if (e.key === 'Tab') { const f = [...box.querySelectorAll('input,button')], i = f.indexOf(document.activeElement); e.preventDefault(); f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus(); }
      }
      okB.onclick = accept; if (noB) noB.onclick = cancel;
      back.addEventListener('mousedown', e => { if (e.target === back && noB) cancel(); });
      document.addEventListener('keydown', key, true);
      document.body.appendChild(back);
      if (input) { input.focus(); input.select(); } else okB.focus();
    });
  }
  window.ask = (message, o = {}) => { const run = () => open(message, o), p = chain.then(run, run); chain = p.then(() => {}, () => {}); return p; };
  window.tell = (message, o = {}) => window.ask(message, { ...o, cancel: false });
})();
