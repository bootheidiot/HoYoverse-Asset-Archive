const $ = s => document.querySelector(s), H = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const TABS = { video: 'Videos', image: 'Images', audio: 'Audio', spine: 'Spine animations' }, PAGE = 60;
let items = [], tab = 'video', shown = PAGE;
const picked = new Set();   // asset ids; kept while you switch tabs, search or refresh
let list = [], at = 0;      // what the current tab is showing, and the preview's place in it
const size = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB';
const urlOf = i => i.obj || (i.obj = URL.createObjectURL(i.blob));
function render() {
  $('#tabs').innerHTML = Object.entries(TABS).map(([k, v]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${v}${k === 'spine' ? '' : ` (${items.filter(i => i.kind === k).length})`}</button>`).join(' ');
  const q = $('#q').value.toLowerCase(); list = items.filter(i => i.kind === tab && (i.name + i.url).toLowerCase().includes(q));
  $('#all').disabled = !items.length; syncPicked();
  if (tab === 'spine') { $('#grid').innerHTML = ''; $('#more').hidden = true; $('#msg').innerHTML = 'Spine animations are viewed and exported in Spine Studio. <a class="btn" href="studio.html" target="_blank">Open Spine Studio</a>'; return; }
  $('#msg').textContent = list.length ? '' : items.length ? 'Nothing here.' : 'No assets yet. Record a site in the sidebar, then press “View All Site Assets”.';
  $('#grid').innerHTML = list.slice(0, shown).map((i, n) => {
    const u = urlOf(i), on = picked.has(i.id), media = i.kind === 'image' ? `<img src="${u}" loading="lazy" alt="${H(i.name)}">` : i.kind === 'video' ? `<video src="${u}#t=0.1" muted preload="metadata"></video>` : `<div class="note">♪</div><audio src="${u}" controls preload="none"></audio>`;
    return `<div class="card${on ? ' sel' : ''}" data-n="${n}" tabindex="0"><input type="checkbox" ${on ? 'checked' : ''} aria-label="Select ${H(i.name)}">${media}<div class="name" title="${H(i.url)}">${H(i.name)}</div><div class="meta"><a class="dl" href="${u}" download="${H(i.name)}">⬇ Download</a><span>${i.kind === 'video' ? '▶ ' : ''}${size(i.blob.size)}</span></div></div>`;
  }).join('');
  $('#more').hidden = list.length <= shown;
}
// identical files served under several addresses are listed once
async function load() {
  const data = await SS.get('assets'), seen = new Set(), out = [];
  for (const i of (data && data.items) || []) {
    const h = i.blob.size + ':' + new Uint8Array(await crypto.subtle.digest('SHA-1', await i.blob.arrayBuffer())).join('.');
    if (!seen.has(h)) { seen.add(h); i.id = h; out.push(i); }
  }
  items.forEach(i => i.obj && URL.revokeObjectURL(i.obj)); items = out; for (const id of picked) if (!seen.has(id)) picked.delete(id); $('#fresh').hidden = true; render();
}
$('#tabs').onclick = e => { if (e.target.dataset.t) { tab = e.target.dataset.t; shown = PAGE; render(); } };
$('#q').oninput = () => { shown = PAGE; render(); };
$('#more').onclick = () => { shown += PAGE; render(); };
function syncPicked() { $('#some').hidden = $('#none').hidden = !picked.size; if (!$('#some').disabled) $('#some').textContent = `Download selected (${picked.size})`; }
function pick(i, on) {
  if (on) picked.add(i.id); else picked.delete(i.id);
  const card = $(`.card[data-n="${list.indexOf(i)}"]`); if (card) { card.classList.toggle('sel', on); card.querySelector('input').checked = on; }
  syncPicked();
}
$('#none').onclick = () => { picked.clear(); render(); };
// ---- enlarged preview
function show(n) {
  if (n < 0 || n >= list.length) return; at = n; const i = list[n], u = urlOf(i);
  $('#lbMedia').innerHTML = i.kind === 'image' ? `<img src="${u}" alt="${H(i.name)}">` : `<${i.kind} src="${u}" controls autoplay></${i.kind}>`;
  $('#lbName').textContent = i.name; $('#lbCount').textContent = `${n + 1} / ${list.length} · ${size(i.blob.size)}`;
  $('#lbPrev').disabled = n === 0; $('#lbNext').disabled = n === list.length - 1;
  $('#lbSel').checked = picked.has(i.id); $('#lbDl').href = u; $('#lbDl').download = i.name;
}
const open = card => { show(+card.dataset.n); $('#big').showModal(); };
$('#grid').onclick = e => { const c = e.target.closest('.card'); if (!c) return; if (e.target.tagName === 'INPUT') pick(list[+c.dataset.n], e.target.checked); else if (!e.target.closest('a, audio')) open(c); };
$('#grid').onkeydown = e => { if (e.key === 'Enter' && e.target.classList.contains('card')) { e.preventDefault(); open(e.target); } };
$('#lbPrev').onclick = () => show(at - 1);
$('#lbNext').onclick = () => show(at + 1);
$('#lbSel').onchange = e => pick(list[at], e.target.checked);
$('#lbClose').onclick = () => $('#big').close();
$('#lbMedia').onclick = e => { if (e.target.id === 'lbMedia') $('#big').close(); };
$('#big').addEventListener('close', () => { $('#lbMedia').innerHTML = ''; });   // stops playback
addEventListener('keydown', e => {   // capture phase: arrows browse files even while a player has focus
  const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
  if (!d || !$('#big').open || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault(); e.stopPropagation(); show(at + d);
}, true);
$('#fresh').onclick = load;
new BroadcastChannel('spine-assets').onmessage = () => { if (items.length) $('#fresh').hidden = false; else load(); };
async function download(b, chosen, filename) {
  const label = b.textContent, z = new JSZip(), used = new Set(), sources = []; b.disabled = true;
  try {
    for (const i of chosen) {
      const dir = TABS[i.kind] + '/'; let path = dir + i.name, n = 1;
      while (used.has(path.toLowerCase())) path = dir + i.name.replace(/(\.[^.]*)?$/, `_${++n}$1`);
      used.add(path.toLowerCase()); z.file(path, i.blob); sources.push({ file: path, url: i.url, bytes: i.blob.size });
    }
    z.file('_sources.json', JSON.stringify(sources, null, 1));
    const blob = await z.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true }, m => { b.textContent = `Zipping… ${Math.round(m.percent)}%`; });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  } catch (e) { $('#msg').textContent = 'Could not build the zip: ' + e.message; }
  b.disabled = false; b.textContent = label; syncPicked();
}
$('#all').onclick = () => download($('#all'), items, 'site_assets.zip');
$('#some').onclick = () => download($('#some'), items.filter(i => picked.has(i.id)), 'site_assets_selected.zip');
load().catch(e => { $('#msg').textContent = 'Could not load assets: ' + e.message; });
