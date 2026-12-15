// Shared extraction logic (same as spine-extractor.html)
const _tc=new WeakMap();async function txt(b){if(!_tc.has(b))_tc.set(b,await b.text());return _tc.get(b)}
const extOf=n=>((n.match(/\.([^./\\?#]+)$/)||[])[1]||'').toLowerCase();
const TXT=new Set(['js','mjs','cjs','json','atlas','html','htm','txt','download']);
const IMG=new Set(['png','jpg','jpeg','webp']);
const stem=n=>n.replace(/\.[^.]+$/,'');
const base=p=>p.split(/[\\/]/).pop();
const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const QS='"\'`';
function unesc(s){return s.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g,(m,c)=>c.length>1?String.fromCharCode(parseInt(c.slice(1),16)):({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v'})[c]??c)}
function litEnd(s,i,q){while(i<s.length){const c=s[i];if(c==='\\')i+=2;else if(c===q)return i;else i++}return -1}
function balanced(s,i){let d=0,str=false;for(let k=i;k<s.length;k++){const c=s[k];if(str){if(c==='\\')k++;else if(c==='"')str=false}else if(c==='"')str=true;else if(c==='{')d++;else if(c==='}'&&--d===0)return k+1}return -1}
// Find skeleton JSON and atlas text embedded in JS/HTML source
// Safe parser for JS object/array literals (unquoted keys, .5 numbers, !0/!1) as emitted by bundlers. No eval. Returns [value,endIndex] or null.
function parseJs(s,i0){let i=i0;const ws=()=>{while(i<s.length&&(s.charCodeAt(i)<=32))i++};
 const str=()=>{const q=s[i++];let o='';while(i<s.length&&s[i]!==q){if(s[i]==='\\'){const n=s[i+1];i+=2;if(n==='u'){o+=String.fromCharCode(parseInt(s.substr(i,4),16));i+=4}else if(n==='x'){o+=String.fromCharCode(parseInt(s.substr(i,2),16));i+=2}else o+=({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v','0':'\0'})[n]??n}else o+=s[i++]}i++;return o};
 const val=()=>{ws();const c=s[i];
  if(c==='{'){i++;const o={};ws();if(s[i]==='}'){i++;return o}
   for(;;){ws();let k;if(s[i]==='"'||s[i]==="'")k=str();else{const m=/^(?:[A-Za-z_$][\w$]*|\d+)/.exec(s.slice(i,i+80));if(!m)throw 0;k=m[0];i+=k.length}
    ws();if(s[i]!==':')throw 0;i++;o[k]=val();ws();if(s[i]===','){i++;ws();if(s[i]==='}'){i++;return o}continue}if(s[i]==='}'){i++;return o}throw 0}}
  if(c==='['){i++;const a=[];ws();if(s[i]===']'){i++;return a}
   for(;;){a.push(val());ws();if(s[i]===','){i++;ws();if(s[i]===']'){i++;return a}continue}if(s[i]===']'){i++;return a}throw 0}}
  if(c==='"'||c==="'")return str();
  if(c==='!'&&(s[i+1]==='0'||s[i+1]==='1')){const v=s[i+1]==='0';i+=2;return v}
  const m=/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i,i+40));if(m){i+=m[0].length;return Number(m[0])}
  const w=/^(?:true|false|null|undefined)/.exec(s.slice(i,i+10));if(w){i+=w[0].length;return w[0]==='true'?true:w[0]==='false'?false:null}
  throw 0};
 try{const v=val();return [v,i]}catch(e){return null}}
const keyBefore=(t,idx,ext)=>{const m=new RegExp('["\']([^"\'\\n]{1,240}?\\.'+ext+')["\']\\s*:\\s*$').exec(t.slice(Math.max(0,idx-320),idx));return m?m[1]:''};
function scanJs(t,onSk,onAt,onImg,onBin,onReg){let m;
 const map=[...t.matchAll(/([\w$-]+):\{atlas:\w+\((\d+)\),json:\w+\((\d+)\)\}/g)].map(x=>({name:x[1],atlas:x[2],json:x[3]}));
 let mods=[];if(map.length)for(const x of t.matchAll(/[,{](\d+):(?:function\(|\(?\w*\)?=>)/g))mods.push([x.index,x[1]]);
 const modAt=i=>{let lo=0,hi=mods.length-1,r='';while(lo<=hi){const k=(lo+hi)>>1;if(mods[k][0]<=i){r=mods[k][1];lo=k+1}else hi=k-1}return r};
 const rp=/JSON\.parse\((['"`])/g;
 while((m=rp.exec(t))){const s=m.index+m[0].length,e=litEnd(t,s,m[1]);if(e<0)continue;const lit=unesc(t.slice(s,e));if(/^\s*\{\s*"skeleton"/.test(lit))onSk(lit,modAt(m.index));rp.lastIndex=e}
 const rr=/\{\s*["']?skeleton["']?\s*:\s*\{/g;
 while((m=rr.exec(t))){const kn=keyBefore(t,m.index,'(?:json|skel)');
  if(/^\{\s*"skeleton"/.test(t.slice(m.index,m.index+24))){const e=balanced(t,m.index);if(e>0){onSk(t.slice(m.index,e),modAt(m.index),kn);rr.lastIndex=e;continue}}
  const r=parseJs(t,m.index);if(r&&r[0]&&r[0].skeleton){onSk(JSON.stringify(r[0]),modAt(m.index),kn);rr.lastIndex=r[1]}}
 const ra=/\.(?:png|jpe?g|webp)(?:\\[rnt]|\s)+size\s*:/g,seen=new Set();
 while((m=ra.exec(t))){let j=m.index;while(j>0&&!QS.includes(t[j]))j--;if(seen.has(j))continue;seen.add(j);const e=litEnd(t,j+1,t[j]);if(e>0)onAt(unesc(t.slice(j+1,e)),modAt(j),keyBefore(t,j,'atlas'))}
 // images embedded as base64 data URIs under a file-path key: "/src/.../kv_sp.png":"data:image/png;base64,..."
 if(onImg){const ri2=/["']([^"'\s]{3,240}\.(?:png|jpe?g|webp|gif))["']\s*:\s*["']data:image\/([a-z+]+);base64,([A-Za-z0-9+\/=]+)["']/g;
  while((m=ri2.exec(t)))onImg(m[1],m[2],m[3])}
 // asset registries (page-builder engines): {src:"data:image/png;base64,...",id:"PageName",type:"image"} embeds the texture; {src:Var,id:"PageName",type:"image"} names the exact file,
 // where Var=<x>.p+"images/name.hash..png". The id is the atlas page name, so this binds a page to its texture without guessing from file names.
 if(onImg||onReg){const vars=new Map();for(const x of t.matchAll(/([A-Za-z_$][\w$]*)\s*=\s*[\w$]+\.p\s*\+\s*"([^"]+\.(?:png|jpe?g|webp|gif))"/g))vars.set(x[1],x[2]);
  const rg=/\{\s*src\s*:\s*(?:"data:image\/([a-z+]+);base64,([A-Za-z0-9+\/=]+)"|"([^"]+\.(?:png|jpe?g|webp|gif))"|([A-Za-z_$][\w$]*))\s*,\s*id\s*:\s*"([^"]+)"\s*,\s*type\s*:\s*"image"\s*\}/g;
  while((m=rg.exec(t))){const id=m[5];if(m[2]){if(onImg)onImg(id+'.'+(m[1]==='jpeg'?'jpg':m[1]),m[1],m[2])}else{const src=m[3]||vars.get(m[4]);if(src&&onReg)onReg(id,src)}}}
 // binary skeletons embedded as base64: "/x/hero.skel":"data:application/octet-stream;base64,..."
 if(onBin){const rb=/["']([^"'\s]{1,240}\.skel)["']\s*:\s*["']data:[a-z\/\-.+]*;base64,([A-Za-z0-9+\/=]+)["']/g;while((m=rb.exec(t)))onBin(m[1],m[2])}
 return map}
function parseAtlas(text){const L=text.split(/\r?\n/),pages=[];let cur=null;
 for(let i=0;i<L.length;i++){const t=L[i].trim();if(!t||t.includes(':'))continue;
  let n=i+1;while(n<L.length&&!L[n].trim())n++;
  if(n<L.length&&/^size\s*:/.test(L[n].trim())){const sz=L[n].trim().match(/(\d+)\s*,\s*(\d+)/);cur={name:t,regions:new Set(),size:sz?[+sz[1],+sz[2]]:null};pages.push(cur)}else if(cur)cur.regions.add(normRegion(t))}
 return pages}
function normRegion(s){return String(s??'').normalize('NFC')}
function skRegions(d){const out=new Set();let skins=d.skins||[];if(!Array.isArray(skins))skins=Object.entries(skins).map(([name,attachments])=>({name,attachments}));
 for(const s of skins)for(const slot of Object.values(s.attachments||{}))for(const [k,a] of Object.entries(slot)){const ty=a.type||'region';if(ty==='region'||ty==='mesh'||ty==='linkedmesh'){const p=a.path||a.name||k,q=a.sequence;
   // Spine 4.1+ sequence attachments (frame-by-frame): regions are path + index ("fire/0".."fire/59"), not the bare path
   if(q&&typeof q==='object'){const n=Math.max(1,Math.min(10000,q.count|0)),st=q.start==null?1:q.start|0,dg=q.digits|0;for(let i=0;i<n;i++)out.add(normRegion(p+String(st+i).padStart(dg,'0')))}else out.add(normRegion(p))}}
 return out}
const imgRe=p=>new RegExp('(^|[_\\-/\\\\])'+esc(stem(p))+'(\\.[0-9a-fA-F]{6,}[^/\\\\]*)?$','i');
// "leimi.6578026b..png" is the page "leimi.png"; "loading_leimi.42ff8444..png" is a different image that merely ends the same way. Exact name first, the loose suffix match last.
const coreStem=i=>stem(base(i.path)).replace(/\.[0-9a-fA-F]{6,}[^/\\]*$/,'').toLowerCase();
function findImage(p,imgs){const b=p.toLowerCase();let x=imgs.find(i=>base(i.path).toLowerCase()===b);if(x)return x;const sp=stem(p).toLowerCase();x=imgs.find(i=>coreStem(i)===sp);if(x)return x;const re=imgRe(p);return imgs.find(i=>re.test(stem(base(i.path))))}
// Spine manifests that sites embed in their config: {atlas:"…",img:[{src:"…",id:"PageName"}],json:"…",name:"…"}
const key=u=>String(u).replace(/^https?:\/\/web\.archive\.org\/web\/\d+[a-z_]*\//,'').replace(/^https?:\/\//,'').split(/[?#]/)[0].replace(/__[a-z0-9]+(\.[A-Za-z0-9]+)$/,'$1');
const same=(a,b)=>{const x=key(a),y=key(b);return x===y||x.endsWith('/'+y)||y.endsWith('/'+x)};
function bracket(s,i,o,c){let d=0,q=null;for(let k=i;k<s.length;k++){const ch=s[k];if(q){if(ch==='\\')k++;else if(ch===q)q=null}else if(ch==='"'||ch==="'")q=ch;else if(ch===o)d++;else if(ch===c&&--d===0)return k+1}return -1}
function scanHints(t,out){const ra=/["']?atlas["']?\s*:\s*"([^"]+?\.atlas[^"]*)"/g,idx=[];let m;
 while((m=ra.exec(t)))idx.push([m.index+m[0].length,m[1]]);
 for(let n=0;n<idx.length;n++){const [pos,atlas]=idx[n],seg=t.slice(pos,Math.min(n+1<idx.length?idx[n+1][0]:pos+4000,pos+4000));
  const im=/["']?img["']?\s*:\s*\[/.exec(seg);if(!im)continue;const a=im.index+im[0].length-1,b=bracket(seg,a,'[',']');if(b<0)continue;
  const imgs=[...seg.slice(a,b).matchAll(/\{[^{}]*\}/g)].map(x=>({src:(/["']?src["']?\s*:\s*"([^"]+)"/.exec(x[0])||[])[1],id:(/["']?id["']?\s*:\s*"([^"]+)"/.exec(x[0])||[])[1]})).filter(x=>x.src&&x.id);
  const js=/["']?json["']?\s*:\s*"([^"]+)"/.exec(seg),nm=/["']?name["']?\s*:\s*"([^"]+)"/.exec(seg.slice(b,b+800));
  if(imgs.length)out.push({atlas,json:js&&js[1],imgs,name:nm&&nm[1]})}}
async function expand(list){const out=[];for(const f of list){if(extOf(f.path)==='zip'){const z=await JSZip.loadAsync(f.blob);for(const [p,e] of Object.entries(z.files)){if(!e.dir)out.push({path:f.path+'/'+p,blob:await e.async('blob')})}}else out.push(f)}return out}
async function analyze(files,log=()=>{}){
 files=await expand(files);const rd=new Set(),ri=new Set(),hints=[],embSeen=new Set(),regHints=[];const sk=[],at=[],bins=[],imgs=[],sS=new Set(),sA=new Set();
 const maps=[],sheets=[];const addSk=(t,src,mod='',kname='')=>{const k=src+'|'+mod+'|'+t;if(sS.has(k))return;sS.add(k);let d;try{d=JSON.parse(t)}catch{return}if(d&&d.skeleton&&(d.bones||d.animations))sk.push({text:t,data:d,src,mod,kname});else if(d&&Array.isArray(d.frames)&&d.frames.length>1&&d.frames[0]&&'x' in d.frames[0]&&'width' in d.frames[0]&&d.w&&d.h&&!sheets.some(s=>s.text===t))sheets.push({text:t,src,w:d.w,h:d.h,file:d.file||'',frames:d.frames.length})};
 const addAt=(t,src,mod='',kname='')=>{const k=src+'|'+mod+'|'+t;if(sA.has(k))return;sA.add(k);const pages=parseAtlas(t);if(pages.length)at.push({text:t,pages,src,mod,kname})};
 for(const f of files){const e=extOf(f.path);
  if(IMG.has(e)){imgs.push(f);continue}
  if(e==='skel'){bins.push(f);continue}
  if(!TXT.has(e)||f.blob.size>200e6)continue;
  const t=await txt(f.blob);
  if(e!=='atlas')scanHints(t,hints);
  if(e!=='atlas'&&e!=='json'){for(const m of t.matchAll(/https?:\/\/[^"'\s\\)<>]+?\.(?:json|atlas|skel)(?=[?"'\s\\)<>]|$)/g))rd.add(m[0]);for(const m of t.matchAll(/https?:\/\/[^"'\s\\)<>]+?\.(?:png|jpe?g|webp)(?=[?"'\s\\)<>]|$)/g))ri.add(m[0])}
  if(e==='atlas'||/^\s*[^\n:]+\.(png|jpe?g|webp)\s*\r?\n\s*size\s*:/.test(t)){addAt(t,f.path);continue}
  if(e==='json'){const n=sk.length+sheets.length;addSk(t,f.path);if(sk.length+sheets.length>n)continue}
  const b64=s=>{const bin=atob(s),u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u};
  const mp=scanJs(t,(x,m,k)=>addSk(x,f.path,m,k),(x,m,k)=>addAt(x,f.path,m,k),(k,ty,d)=>{const ek=k+'|'+d.length;if(embSeen.has(ek))return;embSeen.add(ek);try{imgs.push({path:k,blob:new Blob([b64(d)],{type:'image/'+ty})})}catch{}},(k,d)=>{const ek='b|'+k+'|'+d.length;if(embSeen.has(ek))return;embSeen.add(ek);try{bins.push({path:k,blob:new Blob([b64(d)])})}catch{}},(id,src)=>regHints.push({id,src,file:f.path}));if(mp.length)maps.push({src:f.path,map:mp})}
 log(`Found ${sk.length} skeleton(s), ${at.length} atlas(es), ${bins.length} binary .skel, ${imgs.length} image(s)`);
 const rigs=[],names=new Set(),used=new Set();
 const uniq=n=>{let u=n,i=2;while(names.has(u))u=n+'_'+i++;names.add(u);return u};
 for(const s of sk){const want=skRegions(s.data);let best=null,sc=0,mn=null,hk=false;
  const ent=s.mod&&(maps.find(x=>x.src===s.src)||{map:[]}).map.find(e=>e.json===s.mod);
  const hm=!ent&&s.src?hints.find(x=>x.json&&same(x.json,s.src)):null;
  if(ent){mn=ent.name;best=at.find(a=>a.src===s.src&&a.mod===ent.atlas)||null}else if(hm){best=at.find(a=>same(a.src,hm.atlas))||null;mn=hm.name||null}else if(s.kname){const sn=stem(base(s.kname));best=at.find(a=>a.src===s.src&&a.kname&&stem(base(a.kname))===sn)||null;if(best){mn=sn;hk=true}}
  if(!best&&!ent&&!hm&&!hk)for(const a of at){const all=new Set(a.pages.flatMap(p=>[...p.regions]));let h=0;for(const r of want)if(all.has(normRegion(r)))h++;const v=want.size?h/want.size:0;if(v>sc||(v===sc&&v>0&&best&&used.has(best)&&!used.has(a))){sc=v;best=a}}
  if(!ent&&!hm&&!hk&&sc<1)best=null;if(best)used.add(best);
  const matched=best?(ent?'manifest-module':hm?'manifest-hint':hk?'filename-key':`strict-region-match ${Math.round(sc*100)}%`):'NO SAFE ATLAS MATCH';
  log(`[rig] ${stem(base(s.src||'skeleton'))} | spine ${s.data.skeleton.spine||'?'} | regions ${want.size} | ${matched} | atlas ${best?base(best.src)+' / '+best.pages.map(p=>p.name).join(', '):'unmatched'}`);
  const nm=uniq(mn||(best?stem(best.pages[0].name).replace(/_\d+$/,''):stem(base(s.src||'skeleton'))));
  rigs.push({name:nm,ext:'json',main:s.text,atlas:best&&best.text,asrc:best&&best.src,pages:best?best.pages.map(p=>({name:p.name,size:p.size})):[],spine:s.data.skeleton.spine||'?',anims:Object.keys(s.data.animations||{}),association:matched,regionCount:want.size,regionMatch:best&&!ent&&!hm&&!hk?sc:null})}
 for(const b of bins){const st=stem(base(b.path));const a=at.find(x=>stem(x.pages[0].name)===st)||null;if(a)used.add(a);
  rigs.push({name:uniq(st),ext:'skel',main:b.blob,atlas:a&&a.text,asrc:a&&a.src,pages:a?a.pages.map(p=>({name:p.name,size:p.size})):[],spine:'binary',anims:[]})}
 for(const a of at)if(!used.has(a)&&![...used].some(u=>u.text===a.text))rigs.push({name:uniq(stem(a.pages[0].name)),ext:null,main:null,atlas:a.text,asrc:a.src,pages:a.pages.map(p=>({name:p.name,size:p.size})),spine:'—',anims:[],orphan:true});
 for(const r of rigs){const hm=r.asrc&&hints.find(x=>same(x.atlas,r.asrc));if(hm)for(const p of r.pages){const it=hm.imgs.find(x=>x.id===stem(p.name)),f=it&&imgs.find(i=>same(i.path,it.src));if(f)p.blob=f.blob}}
 for(const r of rigs)for(const p of r.pages)if(!p.blob){const rh=regHints.find(x=>x.id===stem(p.name)&&(!r.asrc||x.file===r.asrc)),rf=rh&&imgs.find(i=>same(i.path,rh.src));if(rf)p.blob=rf.blob}
 for(const r of rigs)for(const p of r.pages)if(!p.blob){const m=findImage(p.name,imgs);if(m)p.blob=m.blob}
 const sig=new Map(),uniqRigs=[];
 for(const r of rigs){if(typeof r.main==='string'&&r.atlas&&r.pages.every(p=>p.blob)){const k=r.main+'\u0001'+r.atlas+'\u0001'+r.pages.map(p=>p.blob?p.blob.size:0).join(',');if(sig.has(k)){const o=sig.get(k);o.copies=(o.copies||0)+1;continue}sig.set(k,r)}uniqRigs.push(r)}
 rigs.length=0;rigs.push(...uniqRigs);
 const have=new Set(files.map(f=>base(f.path))),dir=u=>u.slice(0,u.lastIndexOf('/'));
 const data=[...rd].filter(u=>!have.has(base(u))),dirs=new Set([...rd,...files.filter(f=>/^https?:/.test(f.path)&&/\.(json|atlas|skel)$/i.test(f.path.split('?')[0])).map(f=>f.path)].map(dir));
 return {rigs,imgs,sheets,remote:{data,imgs:[...ri].filter(u=>dirs.has(dir(u))&&!have.has(base(u))),all:[...ri].filter(u=>!have.has(base(u)))}}}
