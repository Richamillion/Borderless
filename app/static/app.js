// Borderless - Copyright (C) 2026 Richamillion (https://github.com/Richamillion)
// Licensed under the GNU General Public License v3.0. Keep this notice when you share or change this file.
'use strict';
{
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>n==null||isNaN(n)?'':'$'+Number(n).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const BASE=[['name','Name','text'],['set','Set code','text'],['num','Collector number','text'],['fin','Finish','fin'],['qty','Quantity','int'],['loc','Location','text'],['sell','Selling (listed on TCGplayer)','int'],['tp','TCGplayer list price','num'],['tc','TCGplayer condition','text'],['tl','TCGplayer listing','text'],['type','Type','text'],['rar','Rarity','text'],['col','Colors','text'],['cmc','Mana value','num'],['sid','Scryfall ID','text']];
const LABEL=Object.fromEntries(BASE.map(b=>[b[0],b[1]]));

let all=[],fieldsList=[],meta={},loaded=false,savedLocs=[],queue=[];const sel=new Set();
let st={q:'',loc:'',set:'',fin:'',sell:'',rar:'',sort:'name',limit:100,tab:'cards',lq:'',lType:''};
try{Object.assign(st,JSON.parse(localStorage.getItem('tcg-view')||'{}'),{limit:100})}catch(e){}
const remember=()=>{try{const {limit,...k}=st;localStorage.setItem('tcg-view',JSON.stringify(k))}catch(e){}};
let pendingRender=false,saving=0,saveErr=false;

const toast=(m,ms=3500)=>{const t=$('#toast');t.textContent=m;t.classList.add('on');clearTimeout(toast.h);toast.h=setTimeout(()=>t.classList.remove('on'),ms)};
const setSave=()=>{$('#saveSt').textContent=saveErr?'Some changes could not be saved':saving?'Saving…':loaded?'All changes saved':''};
async function api(method,url,body,raw){
 const o={method,headers:{}};
 if(body!==undefined){if(raw){o.body=body;o.headers['Content-Type']=raw}else{o.body=JSON.stringify(body);o.headers['Content-Type']='application/json'}}
 const r=await fetch(url,o);let j=null;try{j=await r.json()}catch(e){}
 if(!r.ok)throw new Error((j&&j.error)||('Server said '+r.status));
 return j;
}

/* ---------- prices and images ---------- */
function priceOf(r){const u=r.u,f=r.f,e=r.e;
 if(r.fin==='foil')return f??u??null; if(r.fin==='etched')return e??f??u??null; return u??f??null}
const scryUrl=r=>/^[a-z0-9]{2,8}$/i.test(r.set||'')&&r.num?'https://scryfall.com/card/'+encodeURIComponent(r.set.toLowerCase())+'/'+encodeURIComponent(r.num):(r.name?'https://scryfall.com/search?q='+encodeURIComponent('!"'+r.name+'"'):'');
const imgSrc=(r,big)=>/^[0-9a-f-]{36}$/.test(r.sid||'')?'/img/'+r.sid+(big?'?s=normal':''):'';

/* ---------- data shaping ---------- */
function facets(){
 const keep=(sel,vals,label,cur)=>{sel.innerHTML='<option value="">'+label+'</option>'+vals.map(v=>'<option'+(v===cur?' selected':'')+' value="'+esc(v)+'">'+esc(v)+'</option>').join('')};
 const locs=allLocs();
 $('#allLocs').innerHTML=locs.map(l=>'<option value="'+esc(l)+'">').join('');
 const sets=[...new Set(all.map(r=>(r.set||'').toUpperCase()))].filter(Boolean).sort();
 keep($('#fLoc'),locs,'Any location',st.loc);keep($('#fSet'),sets,'Any set',st.set);
}
const allLocs=()=>[...new Set([...all.map(r=>r.loc||''),...savedLocs])].filter(Boolean).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
const queuedFor=id=>queue.filter(q=>q.card===id).reduce((a,q)=>a+q.qty,0);
const freeFor=r=>Math.max(0,(r.qty||0)-Math.min(r.sell||0,r.qty||0)-queuedFor(r.id));
function view(){
 const q=st.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
 let v=all.filter(r=>{
  if(st.loc&&r.loc!==st.loc)return false;
  if(st.set&&(r.set||'').toUpperCase()!==st.set)return false;
  if(st.fin&&r.fin!==st.fin)return false;
  if(st.sell==='y'&&!(r.sell>0))return false;
  if(st.sell==='n'&&r.sell>0)return false;
  if(st.rar&&r.rar!==st.rar)return false;
  if(q.length){const h=[r.name,r.type,r.set,r.loc,r.num,...Object.values(r.x||{})].join(' ').toLowerCase();if(!q.every(w=>h.includes(w)))return false}
  return true});
 const nm=(a,b)=>(a.name||'').localeCompare(b.name||'');
 const s={name:nm,set:(a,b)=>(a.set||'').localeCompare(b.set||'')||(parseInt(a.num)||0)-(parseInt(b.num)||0),loc:(a,b)=>(a.loc||'').localeCompare(b.loc||'',undefined,{numeric:true})||nm(a,b),
  val:(a,b)=>((priceOf(b)||0)*(b.qty||0))-((priceOf(a)||0)*(a.qty||0))||nm(a,b),price:(a,b)=>(priceOf(b)||0)-(priceOf(a)||0)||nm(a,b),qty:(a,b)=>(b.qty||0)-(a.qty||0)||nm(a,b),sell:(a,b)=>(b.sell||0)-(a.sell||0)||nm(a,b)}[st.sort]||nm;
 return v.sort(s);
}

/* ---------- render ---------- */
function stats(){
 let cards=0,sell=0,listings=0,val=0,priced=0;
 for(const r of all){cards+=r.qty||0;if(r.sell>0){sell+=r.sell;listings++}const p=priceOf(r);if(p!=null){val+=p*(r.qty||0);priced++}}
 const locs=allLocs().length;
 const pAt=meta.prices_updated?new Date(meta.prices_updated*1000).toLocaleDateString():'';
 $('#stats').innerHTML=[
  [cards.toLocaleString(),'cards in '+all.length.toLocaleString()+' rows'],
  [sell.toLocaleString(),'copies selling, '+listings+' listings','hot'],
  [priced?money(Math.round(val)).replace('.00',''):(meta.prices_running?'Updating…':'Not loaded'),priced?'market value, Scryfall '+esc(pAt):'market prices'],
  [locs.toLocaleString(),'locations']
 ].map(s=>'<div class="stat '+(s[2]||'')+'"><b>'+s[0]+'</b><span>'+s[1]+'</span></div>').join('');
 $('#sub').textContent=all.length?(meta.synced_at?'Last import or sync '+new Date(meta.synced_at*1000).toLocaleString():'Your Magic: The Gathering inventory'):'Your Magic: The Gathering inventory';
}
function render(){
 const ae=document.activeElement;
 if(ae&&ae.closest&&ae.closest('#cardsBody')&&ae.tagName==='INPUT'){pendingRender=true;return}
 pendingRender=false;
 stats();
 for(const id of ['bAdd','bField','bExport','bPrices'])$('#'+id).hidden=!loaded||!all.length;
 selBar();$('#tQueue').textContent=queue.length?'To list ('+queue.reduce((a,q)=>a+q.qty,0)+')':'To list';
 $('#bSync').hidden=!loaded||!all.length;
 $('#bPrices').textContent=meta.prices_running?'Updating prices…':'Update prices';
 if(!loaded){$('#cardsBody').innerHTML='<div class="empty"><p id="ld">Loading your collection…</p></div>';return}
 if(!all.length){$('#cardsBody').innerHTML='<div class="empty"><h2>Bring in your collection</h2><p>Pick a collection CSV or a JSON export from this site. You will see what it contains before anything is saved.</p><button class="pri" id="bImport">Choose a file</button></div>';return}
 const v=view();
 $('#count').textContent=v.length.toLocaleString()+' of '+all.length.toLocaleString()+' rows';
 const cf=fieldsList;
 const allSel=v.length>0&&v.every(r=>sel.has(r.id));
 const head='<tr><th class="ck"><input type="checkbox" id="selAll" aria-label="Select all '+v.length+' matching rows"'+(allSel?' checked':'')+'></th><th></th><th class="name">Card</th><th>Location</th><th>Finish</th><th class="num">Qty</th><th class="num">Selling</th><th class="num">Price</th><th class="num">Value</th>'+cf.map(f=>'<th>'+esc(f.label)+'</th>').join('')+'<th></th></tr>';
 const rows=v.slice(0,st.limit).map(r=>{const p=priceOf(r);const im=imgSrc(r);
  const qd=queuedFor(r.id);
  return '<tr class="r" data-id="'+r.id+'"><td class="ck"><input type="checkbox" data-sel="1" aria-label="Select '+esc(r.name)+'"'+(sel.has(r.id)?' checked':'')+'></td><td>'+(im?'<img class="thumb" loading="lazy" alt="" src="'+esc(im)+'" onerror="this.style.visibility=\'hidden\'">':'<span class="thumb"></span>')+'</td>'+
  '<td class="name"><button class="nm" data-open="1">'+esc(r.name)+'</button><span class="sub">'+esc((r.set||'').toUpperCase())+' #'+esc(r.num)+(r.rar?' · '+esc(r.rar):'')+'</span></td>'+
  '<td><input class="loc" list="allLocs" data-f="loc" value="'+esc(r.loc)+'" aria-label="Location"></td>'+
  '<td>'+(r.fin&&r.fin!=='normal'?'<span class="pill foil">'+esc(r.fin)+'</span>':'<span class="pill">normal</span>')+'</td>'+
  '<td class="num"><input class="q" type="number" min="0" inputmode="numeric" data-f="qty" value="'+esc(r.qty)+'" aria-label="Quantity"></td>'+
  '<td class="num"><input class="q" type="number" min="0" max="'+esc(r.qty||0)+'" inputmode="numeric" data-f="sell" value="'+esc(r.sell||0)+'" aria-label="Selling"></td>'+
  '<td class="num">'+money(p)+'</td><td class="num">'+(p!=null?money(p*(r.qty||0)):'')+'</td>'+
  cf.map(f=>'<td>'+cell(f,r)+'</td>').join('')+
  '<td class="acts2"><button class="sm" data-sold="1"'+(r.qty>0?'':' disabled')+' title="One copy sold: lowers quantity and selling by one">Sold</button> '+
  '<button class="sm" data-list="1"'+(freeFor(r)>0?'':' disabled')+' title="Add copies to the TCGplayer listing queue">List</button>'+(qd?' <span class="pill sell">'+qd+' queued</span>':'')+'</td></tr>'}).join('');
 $('#cardsBody').innerHTML='<div class="scroll"><table><thead>'+head+'</thead><tbody>'+rows+'</tbody></table></div>'+
  (v.length>st.limit?'<div class="more"><button id="bMore">Show 100 more ('+(v.length-st.limit).toLocaleString()+' left)</button></div>':'')+
  (v.length?'':'<div class="empty"><p>No cards match these filters.</p></div>');
}
function cell(f,r){const val=(r.x||{})[f.key];
 if(f.type==='bool')return '<input type="checkbox" data-x="'+esc(f.key)+'"'+(val?' checked':'')+' aria-label="'+esc(f.label)+'" style="min-height:24px;width:24px">';
 return '<input data-x="'+esc(f.key)+'"'+(f.type==='num'?' type="number" step="any" class="q"':'')+' value="'+esc(val??'')+'" aria-label="'+esc(f.label)+'">'}

/* ---------- change log ---------- */
const fieldLabel=k=>!k?'':k.startsWith('x:')?k.slice(2):(LABEL[k]||k);
async function renderLog(){
 const t=st.lType;let url='/api/log?limit=500&q='+encodeURIComponent(st.lq.trim());
 if(['sell','loc','qty'].includes(t))url+='&kind=field&field='+t;
 else if(t==='field')url+='&kind=field&limit=2000';
 else if(t)url+='&kind='+t;
 let res;try{res=await api('GET',url)}catch(e){$('#logBody').innerHTML='<div class="empty"><p>'+esc(e.message)+'</p></div>';return}
 let rows=res.rows;if(t==='field')rows=rows.filter(e=>!['sell','loc','qty'].includes(e.field));
 $('#lcount').textContent=(t==='field'?rows.length:res.total).toLocaleString()+' changes';
 if(!rows.length){$('#logBody').innerHTML='<div class="empty"><p>No changes here yet. Every edit, added or removed card, selling change and import shows up in this log.</p></div>';return}
 $('#logBody').innerHTML='<div class="scroll"><table class="log stack"><thead><tr><th>When</th><th>Card</th><th>Change</th></tr></thead><tbody>'+rows.slice(0,500).map(e=>{
  let what;
  if(e.kind==='add')what='Added'+(e.new?' ('+esc(e.new)+')':'');
  else if(e.kind==='del')what='Removed'+(e.old?' ('+esc(e.old)+')':'');
  else if(e.kind==='sync'||e.kind==='bulk'||e.kind==='queue')what=esc(e.msg||'');
  else if(e.kind==='sale')what='<span class="chg">'+esc(e.msg||'Sold')+': quantity <b>'+esc(e.old??'')+'</b> to <b>'+esc(e.new??'')+'</b></span>';
  else what='<span class="chg">'+esc(fieldLabel(e.field))+': <b>'+esc(e.old??'')+'</b> to <b>'+esc(e.new??'')+'</b></span>';
  return '<tr><td>'+esc(new Date(e.t*1000).toLocaleString())+'</td><td>'+esc(e.card_name||'')+(e.loc?'<span class="sub note">'+esc(e.loc)+'</span>':'')+'</td><td>'+what+(e.source&&e.source!=='page'?' <span class="pill">'+esc(e.source)+'</span>':'')+'</td></tr>'}).join('')+'</tbody></table></div>'+
  ((t==='field'?rows.length:res.total)>500?'<p class="note">Showing the newest 500. Export the change log to see all of it.</p>':'');
}

/* ---------- saving ---------- */
const byId=id=>all.find(r=>String(r.id)===String(id));
async function patch(r,body){
 saving++;setSave();
 try{const n=await api('PATCH','/api/cards/'+r.id,body);Object.assign(r,n);saveErr=false}
 catch(e){saveErr=true;toast('A change could not be saved: '+e.message)}
 saving--;setSave();
}

/* ---------- import ---------- */
let pendingFile=null;
async function handleFile(file){
 pendingFile=file;
 openDlg('<h2>Import '+esc(file.name)+'</h2><p id="sy">Reading the file…</p>');
 let text;try{text=await file.text()}catch(e){$('#sy').textContent='The file could not be read.';return}
 const isJson=/\.json$/i.test(file.name)||text.trim().startsWith('{');
 const ctype=isJson?'application/json':'text/csv';
 let pv;try{pv=await api('POST','/api/import',text,ctype)}catch(e){$('#sy').textContent=e.message;return}
 const list=a=>a&&a.length?': '+a.map(esc).join(', '):'';
 let h;
 if(pv.json)h='<p>This JSON export holds <b>'+pv.rows.toLocaleString()+'</b> cards and '+pv.fields+' custom fields.</p><p style="color:var(--bad)">Restoring it replaces every card and field on this site. The change log is kept.</p>';
 else if(pv.first_import)h='<p>This file has <b>'+pv.rows_in_file.toLocaleString()+'</b> rows. They will all be added.</p>';
 else h='<p>'+pv.changed+' rows changed in the file'+list(pv.changed_sample)+(pv.changed>8?' and more':'')+'.</p><p>'+pv.new+' new rows'+list(pv.new_sample)+(pv.new>8?' and more':'')+'.</p><p>'+pv.gone+' rows from the earlier file are not in this one'+list(pv.gone_sample)+(pv.gone>8?' and more':'')+'.</p>'+
  (pv.gone?'<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="rmGone" style="min-height:24px;width:24px"> Remove those '+pv.gone+' rows here too</label>':'')+
  '<p class="note">Quantity, selling and TCGplayer details take the file\'s values. Custom fields and cards you added on this site stay. Every change goes in the change log.</p>';
 $('#dlg').innerHTML='<h2>Import '+esc(file.name)+'</h2>'+h+'<div class="row"><button data-close="1">Cancel</button><button class="pri" id="bApply"'+(pv.json||pv.first_import||pv.changed||pv.new||pv.gone?'':' disabled')+'>'+(pv.json?'Replace everything':'Import')+'</button></div>';
 $('#bApply').onclick=async()=>{const b=$('#bApply');b.disabled=true;b.textContent='Saving…';
  try{const res=await api('POST','/api/import?apply=1'+($('#rmGone')&&$('#rmGone').checked?'&remove_gone=1':''),text,ctype);closeDlg();await load();toast('Import done');
   if(pv.first_import&&!meta.prices_updated)api('POST','/api/prices/refresh').then(pollPrices).catch(()=>{})}
  catch(e){b.disabled=false;b.textContent='Try again';toast(e.message,8000)}};
}

/* ---------- prices ---------- */
let pollT=null;
async function pollPrices(){clearTimeout(pollT);
 try{const s=await api('GET','/api/prices/status');meta={...meta,...s,prices_running:s.running};
  if(s.running){$('#bPrices').textContent='Prices '+s.done.toLocaleString()+' of '+s.total.toLocaleString()+'…';stats();pollT=setTimeout(pollPrices,2000)}
  else{if(s.error)toast('Price update failed: '+s.error,8000);else if(s.finished)toast('Prices updated'+(s.not_found?' ('+s.not_found+' cards not found on Scryfall)':''));await load()}}catch(e){}}

/* ---------- dialogs ---------- */
function openDlg(h){$('#dlg').innerHTML=h;$('#ov').classList.add('on');const f=$('#dlg').querySelector('input,select,button');f&&f.focus()}
function closeDlg(){$('#ov').classList.remove('on');$('#dlg').innerHTML='';if(pendingRender)render()}
function fieldInput(key,label,type,val){
 if(type==='fin')return '<label>'+esc(label)+'<select data-k="'+key+'">'+['normal','foil','etched'].map(o=>'<option'+(o===val?' selected':'')+'>'+o+'</option>').join('')+'</select></label>';
 if(type==='bool')return '<label>'+esc(label)+'<select data-k="'+esc(key)+'"><option value="">No</option><option value="1"'+(val?' selected':'')+'>Yes</option></select></label>';
 return '<label>'+esc(label)+'<input data-k="'+esc(key)+'" '+(type==='int'||type==='num'?'type="number" step="any"':'')+' value="'+esc(val??'')+'"></label>'}
function collect(){const body={x:{}};for(const el of $('#dlg').querySelectorAll('[data-k]')){const k=el.dataset.k;
 if(k.startsWith('x:'))body.x[k.slice(2)]=el.value;else body[k]=el.value}return body}
function openCard(r){
 const im=imgSrc(r,true);const p=priceOf(r);const url=scryUrl(r);
 openDlg('<h2>'+esc(r.name)+'</h2><div class="detail"><div>'+(im?'<img alt="'+esc(r.name)+'" src="'+esc(im)+'" onerror="this.replaceWith(Object.assign(document.createElement(\'div\'),{className:\'ph\',textContent:\'No picture yet\'}))">':'<div class="ph">'+esc(r.name)+'<br>'+esc((r.set||'').toUpperCase())+' #'+esc(r.num)+'</div>')+
  (p!=null?'<p><b>'+money(p)+'</b> each<br><span class="note">Scryfall market price</span></p>':'')+
  (url?'<p><a href="'+esc(url)+'" target="_blank" rel="noopener">Open on Scryfall</a></p>':'')+
  '<p><button class="ghost" id="bHist">Show history</button></p></div>'+
  '<div class="form">'+BASE.map(b=>fieldInput(b[0],b[1],b[2],r[b[0]])).join('')+fieldsList.map(f=>fieldInput('x:'+f.key,f.label,f.type,(r.x||{})[f.key])).join('')+'</div></div><div id="hist"></div>'+
  '<div class="row"><button class="ghost" id="bDel" style="margin-right:auto;color:var(--bad)">Remove card</button><button data-close="1">Cancel</button><button class="pri" id="bSave">Save</button></div>');
 $('#bSave').onclick=async()=>{$('#bSave').disabled=true;await patch(r,collect());closeDlg();facets();render()};
 $('#bHist').onclick=async()=>{const res=await api('GET','/api/log?card='+r.id+'&limit=100');
  $('#hist').innerHTML=res.rows.length?'<h3 style="margin:14px 0 6px">History</h3>'+res.rows.map(e=>'<div class="note">'+esc(new Date(e.t*1000).toLocaleString())+': '+(e.kind==='add'?'added':e.kind==='del'?'removed':e.kind==='queue'||e.kind==='bulk'?esc(e.msg||''):e.kind==='sale'?esc(e.msg||'sold')+', quantity '+esc(e.old??'')+' to '+esc(e.new??''):esc(fieldLabel(e.field))+' '+esc(e.old??'')+' to '+esc(e.new??'')+(e.msg?' ('+esc(e.msg)+')':''))+'</div>').join(''):'<p class="note">No changes recorded for this card yet.</p>'};
 $('#bDel').onclick=()=>{$('#bDel').outerHTML='<span style="margin-right:auto;display:flex;gap:8px;align-items:center">Remove this row for good? <button id="bDel2" style="color:var(--bad)">Yes, remove</button></span>';
  $('#bDel2').onclick=async()=>{try{await api('DELETE','/api/cards/'+r.id);all=all.filter(x=>x!==r);closeDlg();facets();render();toast(r.name+' removed')}catch(e){toast(e.message)}}};
}
function openFields(){
 const fl=()=>fieldsList.map(f=>'<div><span>'+esc(f.label)+' <span class="note">('+({text:'text',num:'number',bool:'yes or no'}[f.type])+')</span></span><button class="ghost" data-rmf="'+esc(f.key)+'">Remove</button></div>').join('')||'<p class="note">No custom fields yet.</p>';
 openDlg('<h2>Fields</h2><p class="note">Custom fields show as columns and in each card\'s details. Examples: Grade, Purchase price, Deck, Notes.</p><div class="fl" id="fl">'+fl()+'</div>'+
  '<div class="form"><label>New field name<input id="nfL" maxlength="60"></label><label>Kind<select id="nfT"><option value="text">Text</option><option value="num">Number</option><option value="bool">Yes or no</option></select></label></div>'+
  '<div class="row"><button data-close="1">Done</button><button class="pri" id="bAddF">Add field</button></div>');
 $('#bAddF').onclick=async()=>{const label=$('#nfL').value.trim();if(!label)return;
  try{const r=await api('POST','/api/fields',{label,type:$('#nfT').value});fieldsList=r.fields;$('#nfL').value='';$('#fl').innerHTML=fl();render()}catch(e){toast(e.message)}};
 $('#fl').onclick=async e=>{const k=e.target.dataset&&e.target.dataset.rmf;if(!k)return;
  if(e.target.dataset.sure){try{const r=await api('DELETE','/api/fields/'+k);fieldsList=r.fields;$('#fl').innerHTML=fl();render()}catch(err){toast(err.message)}}
  else{e.target.dataset.sure='1';e.target.textContent='Click again to remove';e.target.style.color='var(--bad)'}};
}
function openExport(){
 openDlg('<h2>Export and backup</h2><p>Download a copy of everything.</p><div class="fl">'+
  '<div><span>Cards as CSV <span class="note">(opens in Excel, re-imports here)</span></span><a href="/api/export/cards.csv">Download</a></div>'+
  '<div><span>Cards and fields as JSON <span class="note">(full restore)</span></span><a href="/api/export/cards.json">Download</a></div>'+
  '<div><span>Change log as CSV</span><a href="/api/export/log.csv">Download</a></div>'+
  '<div><span>Whole database <span class="note">(SQLite file)</span></span><a href="/api/backup">Download</a></div></div>'+
  '<div class="row"><button data-close="1">Close</button></div>');
}

/* ---------- selection and bulk move ---------- */
function selBar(){
 const b=$('#selBar');if(!sel.size){b.hidden=true;b.innerHTML='';return}
 const copies=all.filter(r=>sel.has(r.id)).reduce((a,r)=>a+(r.qty||0),0);
 if(b.hidden||!$('#mvTo')){b.innerHTML='<b id="selN"></b><input id="mvTo" list="allLocs" maxlength="120" placeholder="Move to location (new or existing)" aria-label="Move to location"><button class="pri" id="bMv">Move</button><button id="bSelQ">Queue to list</button><button id="bSelClr">Clear selection</button>';
  $('#bSelQ').onclick=()=>openBulkList({cards:[...sel]},'The '+sel.size+' selected rows');
  $('#bSelClr').onclick=()=>{sel.clear();render()};
  $('#mvTo').onkeydown=e=>{if(e.key==='Enter')$('#bMv').click()};
  $('#bMv').onclick=async()=>{const to=$('#mvTo').value.trim();if(!to){toast('Type or pick a location to move to.');$('#mvTo').focus();return}
   const btn=$('#bMv');btn.disabled=true;
   try{const res=await api('POST','/api/move',{to,moves:[...sel].map(id=>({id})),source:'bulk move'});sel.clear();await load();toast('Moved '+res.copies+' cards ('+res.rows+' rows) to '+to)}
   catch(e){toast(e.message,8000)}finally{btn.disabled=false}}}
 b.hidden=false;$('#selN').textContent=sel.size+' rows selected ('+copies+' cards)';
}

/* ---------- locations ---------- */
let locData=[];
async function renderLocs(){
 try{locData=(await api('GET','/api/locations')).locations}catch(e){$('#locsBody').innerHTML='<div class="empty"><p>'+esc(e.message)+'</p></div>';return}
 const q=($('#locq').value||'').trim().toLowerCase();
 const v=locData.filter(l=>!q||l.name.toLowerCase().includes(q));
 if(!locData.length){$('#locsBody').innerHTML='<div class="empty"><p>No locations yet. Add one above, or type one in any card\'s Location box.</p></div>';return}
 $('#locsBody').innerHTML='<div class="scroll"><table><thead><tr><th>Location</th><th class="num">Rows</th><th class="num">Cards</th><th class="num">Selling</th><th class="num">Value</th><th></th></tr></thead><tbody>'+
  v.map(l=>'<tr data-loc="'+esc(l.name)+'"><td><button class="nm" data-show="1" style="font-weight:600;background:none;border:0;padding:0;min-height:0;text-decoration:underline;text-underline-offset:3px">'+(l.name?esc(l.name):'<i>No location</i>')+'</button>'+(l.copies?'':' <span class="pill">empty</span>')+'</td><td class="num">'+l.rows+'</td><td class="num">'+l.copies+'</td><td class="num">'+l.selling+'</td><td class="num">'+money(l.value)+'</td><td class="acts2">'+
   (l.name?(l.copies>l.selling?'<button class="sm" data-bq="1">Queue to list</button> ':'')+'<button class="sm" data-ren="1">Rename or merge</button>'+(l.copies||l.rows?'':' <button class="sm" data-rm="1">Remove</button>'):'')+'</td></tr>').join('')+'</tbody></table></div>'+
  '<p class="note">Rename a location to the name of another one to merge them. Every card that moves shows up in the change log.</p>';
}
$('#locq').addEventListener('input',()=>renderLocs());
$('#bNewLoc').onclick=async()=>{const n=$('#newLoc').value.trim();if(!n)return $('#newLoc').focus();
 const ci=allLocs().find(l=>l.toLowerCase()===n.toLowerCase()&&l!==n);
 try{await api('POST','/api/locations',{name:n});$('#newLoc').value='';savedLocs.push(n);facets();renderLocs();toast('Added '+n+(ci?'. Note: "'+ci+'" also exists with different capitals.':''),ci?8000:3500)}catch(e){toast(e.message)}};
$('#newLoc').onkeydown=e=>{if(e.key==='Enter')$('#bNewLoc').click()};
$('#bDeck').onclick=()=>openDeck();
$('#locsBody').addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;const tr=b.closest('tr');const name=tr.dataset.loc;
 if(b.dataset.bq)return openBulkList({loc:name},'Everything in '+name);
 if(b.dataset.show){st.loc=name;st.limit=100;remember();facets();$('#fLoc').value=name;return tab('cards')}
 if(b.dataset.rm){try{await api('POST','/api/locations/delete',{name});savedLocs=savedLocs.filter(l=>l!==name);facets();renderLocs()}catch(err){toast(err.message)}return}
 if(b.dataset.ren){const td=b.parentNode;
  td.innerHTML='<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end"><input class="rn" list="allLocs" value="'+esc(name)+'" aria-label="New name for '+esc(name)+'" style="min-height:34px;padding:4px 8px"><button class="sm pri" data-go="1">Rename</button><button class="sm" data-cancel="1">Cancel</button></div><div class="note hint" style="text-align:right"></div>';
  const inp=td.querySelector('.rn'),go=td.querySelector('[data-go]'),hint=td.querySelector('.hint');inp.focus();inp.select();
  const upd=()=>{const n=inp.value.trim();const ex=allLocs().find(l=>l===n&&l!==name);const ci=!ex&&allLocs().find(l=>l.toLowerCase()===n.toLowerCase()&&l!==name);
   go.textContent=ex?'Merge into '+n:'Rename';hint.textContent=ex?'Cards in '+name+' join '+n+'.':ci?'"'+ci+'" already exists. Type it exactly to merge into it.':''};
  inp.oninput=upd;inp.onkeydown=ev=>{if(ev.key==='Enter')go.click();if(ev.key==='Escape')renderLocs()};
  td.querySelector('[data-cancel]').onclick=()=>renderLocs();
  go.onclick=async()=>{const to=inp.value.trim();if(!to||to===name)return renderLocs();go.disabled=true;
   try{const res=await api('POST','/api/locations/rename',{from:name,to});if(st.loc===name){st.loc=to;remember()}await load();
    toast((res.merged?'Merged '+name+' into '+to:'Renamed '+name+' to '+to)+' ('+res.rows+' rows)')}catch(err){go.disabled=false;toast(err.message)}}}
});

/* ---------- decklist move ---------- */
let dk=null;
function openDeck(to){
 openDlg('<h2>Move cards from a decklist</h2><p class="note">Paste a list from Moxfield, Archidekt, MTG Arena or plain text ("1 Sol Ring", "1x Sol Ring (C21) 263 *F*"). Section headers are skipped, and so are Maybeboard, Considering and Tokens. Nothing moves until you check the preview.</p>'+
  '<div class="form"><label style="grid-column:1/-1">Decklist<textarea id="dkText" spellcheck="false"></textarea></label><label style="grid-column:1/-1">Move into location (new or existing)<input id="dkTo" list="allLocs" maxlength="120" value="'+esc(to||'')+'" placeholder="e.g. Deck: My Commander"></label></div>'+
  '<div class="row"><button data-close="1">Cancel</button><button class="pri" id="bDkPv">Preview</button></div>');
 $('#dkText').focus();
 $('#bDkPv').onclick=async()=>{const text=$('#dkText').value,to=$('#dkTo').value.trim();
  if(!text.trim())return toast('Paste a decklist first.');if(!to)return toast('Pick the location to move the cards into.');
  $('#bDkPv').disabled=true;
  try{dk=await api('POST','/api/decklist/preview',{text,to});dk.text=text;showDeck()}catch(e){toast(e.message,8000);$('#bDkPv').disabled=false}};
}
function deckTotals(){
 const per={};let move=0;
 for(const l of dk.lines)for(const c of l.cands){per[c.id]=(per[c.id]||0)+(c.take||0);move+=c.take||0}
 return {per,move};
}
function deckPill(l){const got=l.already+l.cands.reduce((a,c)=>a+(c.take||0),0),short=l.qty-got;
 return !l.cands.length&&!l.already?'<span class="pill bad">Not in your collection</span>':short>0?'<span class="pill warn">Short by '+short+'</span>':'<span class="pill ok">'+(l.already>=l.qty?'Already there':'Ready')+'</span>'}
function showDeck(){
 const L=dk.lines,cards=L.filter(l=>l.status!=='skipped');
 const line=(l,i)=>{
  if(l.status==='skipped')return '';
  const pill='<span data-p="'+i+'">'+deckPill(l)+'</span>';
  const pr=(l.set?' <span class="note">'+esc(l.set.toUpperCase())+(l.num?' #'+esc(l.num):'')+'</span>':'')+(l.fin?' <span class="pill foil">'+esc(l.fin)+'</span>':'');
  const cand=c=>'<div class="cand"><span>'+esc(c.loc||'No location')+' · '+esc((c.set||'').toUpperCase())+' #'+esc(c.num)+' · '+esc(c.fin)+' · has '+c.qty+(c.sell?' ('+c.sell+' selling)':'')+'</span><label class="note" style="display:flex;gap:6px;align-items:center">Take<input type="number" min="0" max="'+c.qty+'" value="'+(c.take||0)+'" data-l="'+i+'" data-c="'+c.id+'" aria-label="Copies to take from '+esc(c.loc)+'"></label></div><div class="warn" data-w="'+c.id+'"></div>';
  const top=l.cands.filter((c,j)=>c.take||j<2),rest=l.cands.filter((c,j)=>!(c.take||j<2));
  return '<div class="ln"><div class="lh"><span><b>'+l.qty+' '+esc(l.name)+'</b>'+pr+'</span>'+pill+'</div>'+
   (l.already?'<div class="note">'+l.already+' already in '+esc(dk.to)+'</div>':'')+top.map(cand).join('')+
   (rest.length?'<details><summary class="note">'+rest.length+' more place'+(rest.length>1?'s':'')+' with this card</summary>'+rest.map(cand).join('')+'</details>':'')+'</div>'};
 const missing=cards.filter(l=>!l.cands.length&&!l.already),skipped=L.filter(l=>l.status==='skipped');
 $('#dlg').innerHTML='<h2>Move to '+esc(dk.to)+'</h2><p id="dkSum"></p>'+(dk.to_exists?'':'<p class="note">'+esc(dk.to)+' is a new location. It gets made when the cards move.</p>')+
  '<div class="dl">'+L.map(line).join('')+'</div>'+
  (missing.length?'<p class="note">Not in your collection: '+missing.map(l=>esc(l.qty+' '+l.name)).join(', ')+' <button class="sm ghost" id="bCopyMiss">Copy missing list</button></p>':'')+
  (skipped.length?'<p class="note">Skipped '+skipped.length+' lines from Maybeboard, Considering or Tokens.</p>':'')+
  '<div class="row"><button id="bDkBack">Back</button><button data-close="1">Cancel</button><button class="pri" id="bDkGo"></button></div>';
 const upd=()=>{const {per,move}=deckTotals();let over=false;
  const rows={};for(const l of L)for(const c of l.cands)rows[c.id]=c;
  for(const [id,t] of Object.entries(per)){const c=rows[id];const w=$('#dlg').querySelectorAll('[data-w="'+id+'"]');let msg='';
   if(t>c.qty){msg='Only '+c.qty+' here, and '+t+' are picked across lines.';over=true}
   else if(t>c.qty-c.sell)msg=(t-(c.qty-c.sell))+' of these are listed on TCGplayer. Their Selling count moves with them.';
   w.forEach(x=>x.textContent=msg)}
  let short=0;for(const l of cards){const got=l.already+l.cands.reduce((a,c)=>a+(c.take||0),0);if(got<l.qty)short+=l.qty-got}
  const already=cards.reduce((a,l)=>a+l.already,0);
  L.forEach((l,i)=>{const el=$('#dlg').querySelector('[data-p="'+i+'"]');if(el)el.innerHTML=deckPill(l)});
  $('#dkSum').textContent=move+' cards to move'+(already?', '+already+' already there':'')+(short?', '+short+' short':'')+'.';
  const g=$('#bDkGo');g.textContent=move?'Move '+move+' cards to '+dk.to:'Nothing to move';g.disabled=over||!move};
 upd();
 $('#dlg').querySelector('.dl').addEventListener('input',e=>{const el=e.target;if(!el.dataset.c)return;const l=L[+el.dataset.l];const c=l.cands.find(x=>String(x.id)===el.dataset.c);
  c.take=Math.max(0,Math.min(c.qty,parseInt(el.value)||0));upd()});
 $('#bDkBack').onclick=()=>{const t=dk.text,to=dk.to;openDeck(to);$('#dkText').value=t};
 if($('#bCopyMiss'))$('#bCopyMiss').onclick=()=>copyText(missing.map(l=>l.qty+' '+l.name).join('\n'),'Missing cards copied');
 $('#bDkGo').onclick=async()=>{const {per}=deckTotals();const moves=Object.entries(per).filter(([,n])=>n>0).map(([id,qty])=>({id:+id,qty}));
  const g=$('#bDkGo');g.disabled=true;g.textContent='Moving…';
  try{const res=await api('POST','/api/move',{to:dk.to,moves,source:'decklist',note:'from a decklist'});closeDlg();await load();if(st.tab==='locs')renderLocs();
   toast('Moved '+res.copies+' cards to '+res.to+(res.selling_moved?' ('+res.selling_moved+' were listed on TCGplayer)':''),6000)}
  catch(e){toast(e.message,8000);g.disabled=false;g.textContent='Try again'}};
}
async function copyText(t,msg){try{await navigator.clipboard.writeText(t);toast(msg)}catch(e){openDlg('<h2>Copy this</h2><textarea readonly>'+esc(t)+'</textarea><div class="row"><button data-close="1">Close</button></div>')}}

/* ---------- listing queue ---------- */
const CONDS=['Near Mint','Lightly Played','Moderately Played','Heavily Played','Damaged'];
const condSel=(v,attrs)=>'<select '+attrs+'><option value="">Condition</option>'+CONDS.map(c=>'<option'+(c===v?' selected':'')+'>'+c+'</option>').join('')+'</select>';
function openList(r){
 const free=freeFor(r),p=priceOf(r);
 if(!free)return toast('Every copy of this card is already listed or queued.');
 openDlg('<h2>Queue '+esc(r.name)+' to list</h2><p class="note">'+esc(r.loc||'No location')+' · '+esc((r.set||'').toUpperCase())+' #'+esc(r.num)+' · '+esc(r.fin)+'. '+free+' cop'+(free>1?'ies':'y')+' not listed or queued yet'+(p!=null?'. Market price '+money(p):'')+'.</p>'+
  '<div class="form"><label>Copies<input id="lqN" type="number" min="1" max="'+free+'" value="1"></label><label>Price<input id="lqP" type="number" step="0.01" min="0" value="'+esc(r.tp??(p!=null?p.toFixed(2):''))+'"></label><label>Condition'+condSel(r.tc||'Near Mint','id="lqC"')+'</label><label style="grid-column:1/-1">Note<input id="lqNote" maxlength="200"></label></div>'+
  '<div class="row"><button data-close="1">Cancel</button><button class="pri" id="bLq">Add to the list queue</button></div>');
 $('#bLq').onclick=async()=>{try{const q=await api('POST','/api/queue',{card:r.id,qty:+$('#lqN').value,price:$('#lqP').value,cond:$('#lqC').value,note:$('#lqNote').value});
  queue.push(q);closeDlg();render();toast(q.qty+' '+r.name+' queued to list')}catch(e){toast(e.message,6000)}};
}
function openBulkList(target,label){
 const rows=target.loc!=null?all.filter(r=>(r.loc||'')===target.loc):all.filter(r=>target.cards.includes(r.id));
 const count=one=>{let n=0,c=0;for(const r of rows){const f=freeFor(r);if(f>0){n++;c+=one?1:f}}return [n,c]};
 openDlg('<h2>Queue to list on TCGplayer</h2><p class="note">'+esc(label)+(target.loc!=null?' ('+rows.length+' rows)':'')+'. Copies already listed or queued are left out. Nothing posts to TCGplayer; these go on the To list tab.</p>'+
  '<div class="form"><label>Copies<select id="bqN"><option value="all">All unlisted copies</option><option value="1">1 of each card</option></select></label>'+
  '<label>Price<select id="bqP"><option value="market">Scryfall market price</option><option value="none">Leave blank</option></select></label>'+
  '<label>Condition'+condSel('Near Mint','id="bqC"')+'</label></div><p id="bqSum"></p>'+
  '<div class="row"><button data-close="1">Cancel</button><button class="pri" id="bBq"></button></div>');
 const upd=()=>{const [n,c]=count($('#bqN').value==='1');$('#bqSum').textContent=n?c+' cards from '+n+' rows will be queued.':'Every copy here is already listed or queued.';
  $('#bBq').textContent=n?'Queue '+c+' cards':'Nothing to queue';$('#bBq').disabled=!n};
 $('#bqN').onchange=upd;upd();
 $('#bBq').onclick=async()=>{const b=$('#bBq');b.disabled=true;b.textContent='Queuing…';
  try{const res=await api('POST','/api/queue/bulk',{...target,qty:$('#bqN').value,price:$('#bqP').value,cond:$('#bqC').value});
   closeDlg();sel.clear();queue=(await api('GET','/api/queue')).queue;render();if(st.tab==='locs')renderLocs();
   toast('Queued '+res.copies+' cards from '+res.rows+' rows to list'+(res.skipped?' ('+res.skipped+' rows had nothing left to list)':''),6000)}
  catch(e){b.disabled=false;b.textContent='Try again';toast(e.message,8000)}};
}
const twoStep=(b,label,fn)=>{if(!b.dataset.sure){b.dataset.sure='1';const t=b.textContent;b.textContent=label;setTimeout(()=>{if(b.isConnected){delete b.dataset.sure;b.textContent=t}},4000);return}delete b.dataset.sure;fn()};
$('#bAllListed').onclick=e=>{if(!queue.length)return toast('The queue is empty.');const n=queue.reduce((a,q)=>a+q.qty,0);
 twoStep(e.target,'Mark all '+n+' listed?',async()=>{try{const res=await api('POST','/api/queue/listed-all',{});await load();renderQueue();toast(res.done+' listings marked listed. Selling counts went up.')}catch(err){toast(err.message)}})};
$('#bClearQ').onclick=e=>{if(!queue.length)return toast('The queue is empty.');
 twoStep(e.target,'Clear all '+queue.length+'?',async()=>{try{const res=await api('POST','/api/queue/clear',{});queue=[];renderQueue();render();toast(res.done+' entries taken off the queue')}catch(err){toast(err.message)}})};
function renderQueue(){
 $('#tQueue').textContent=queue.length?'To list ('+queue.reduce((a,q)=>a+q.qty,0)+')':'To list';
 if(!queue.length){$('#queueBody').innerHTML='<div class="empty"><p>Nothing waiting to be listed. Use <b>List</b> on any card to queue copies for TCGplayer.</p></div>';return}
 $('#queueBody').innerHTML='<div class="scroll"><table><thead><tr><th></th><th class="name">Card</th><th>Location</th><th class="num">Copies</th><th class="num">Price</th><th>Condition</th><th>Note</th><th class="num">Market</th><th></th></tr></thead><tbody>'+
  queue.map(q=>{const im=imgSrc(q),p=priceOf(q);
   return '<tr data-q="'+q.id+'"><td>'+(im?'<img class="thumb" loading="lazy" alt="" src="'+esc(im)+'" onerror="this.style.visibility=\'hidden\'">':'<span class="thumb"></span>')+'</td><td class="name"><b>'+esc(q.name)+'</b><span class="sub">'+esc((q.set||'').toUpperCase())+' #'+esc(q.num)+' · '+esc(q.fin)+'</span></td><td>'+esc(q.loc)+'</td>'+
   '<td class="num"><input class="q" type="number" min="1" data-qf="qty" value="'+q.qty+'" aria-label="Copies"></td><td class="num"><input class="q" type="number" step="0.01" min="0" data-qf="price" value="'+esc(q.price??'')+'" aria-label="Price" style="width:90px"></td>'+
   '<td>'+condSel(q.cond,'data-qf="cond" aria-label="Condition" style="min-height:36px;padding:4px 6px"')+'</td><td><input data-qf="note" value="'+esc(q.note)+'" aria-label="Note"></td><td class="num">'+money(p)+'</td>'+
   '<td class="acts2"><button class="sm pri" data-ql="1">Mark listed</button> <button class="sm" data-qr="1">Remove</button></td></tr>'}).join('')+'</tbody></table></div>';
}
$('#queueBody').addEventListener('change',async e=>{const el=e.target;if(!el.dataset.qf)return;const id=+el.closest('tr').dataset.q;
 try{const n=await api('PATCH','/api/queue/'+id,{[el.dataset.qf]:el.value});Object.assign(queue.find(q=>q.id===id),n)}catch(err){toast(err.message,6000);renderQueue()}});
$('#queueBody').addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;const id=+b.closest('tr').dataset.q;const q=queue.find(x=>x.id===id);
 try{if(b.dataset.ql){const res=await api('POST','/api/queue/'+id+'/listed');const r=byId(res.card.id);r&&Object.assign(r,res.card);toast(q.qty+' '+q.name+' marked listed. Selling is now '+res.card.sell+'.')}
  else if(b.dataset.qr){await api('DELETE','/api/queue/'+id);toast(q.name+' taken off the queue')}else return;
  queue=queue.filter(x=>x.id!==id);renderQueue();stats()}catch(err){toast(err.message)}});
$('#bCopyQ').onclick=()=>{if(!queue.length)return toast('The queue is empty.');
 copyText(queue.map(q=>q.qty+'x '+q.name+' ('+(q.set||'').toUpperCase()+') '+q.num+(q.fin!=='normal'?' '+q.fin:'')+(q.cond?' · '+q.cond:'')+(q.price!=null?' · $'+Number(q.price).toFixed(2):'')+' · '+(q.loc||'no location')+(q.note?' · '+q.note:'')).join('\n'),'Queue copied')};

/* ---------- add card with name suggestions ---------- */
function openAdd(){
 openDlg('<h2>Add a card</h2><div class="form">'+BASE.filter(b=>!['tl','cmc','col'].includes(b[0])).map(b=>fieldInput(b[0],b[1],b[2],b[0]==='fin'?'normal':b[0]==='qty'?1:b[0]==='loc'?st.loc:'')).join('')+
  '<label style="grid-column:1/-1" id="prL" hidden>Printing<select id="prSel"></select></label><div class="pv" id="prPv" style="grid-column:1/-1"></div>'+
  '<input type="hidden" data-k="col"><input type="hidden" data-k="cmc">'+fieldsList.map(f=>fieldInput('x:'+f.key,f.label,f.type,'')).join('')+'</div>'+
  '<datalist id="nameSug"></datalist><p class="note">Start typing a name to pick from suggestions, then pick the printing to fill in the rest.</p><div class="row"><button data-close="1">Cancel</button><button class="pri" id="bSave">Add card</button></div>');
 const nm=$('#dlg [data-k="name"]'),loc=$('#dlg [data-k="loc"]');
 nm.setAttribute('list','nameSug');nm.setAttribute('autocomplete','off');loc.setAttribute('list','allLocs');
 let t=null,sug=[],prints=[],lastName='';
 const fillPrint=p=>{const set=(k,v)=>{const el=$('#dlg [data-k="'+k+'"]');if(el)el.value=v??''};
  set('set',p.set);set('num',p.num);set('rar',p.rar);set('type',p.type);set('sid',p.sid);set('col',p.col);set('cmc',p.cmc);
  const fin=$('#dlg [data-k="fin"]'),opts=p.finishes.map(f=>f==='nonfoil'?'normal':f).filter(f=>['normal','foil','etched'].includes(f));
  const cur=fin.value;fin.innerHTML=(opts.length?opts:['normal','foil','etched']).map(o=>'<option'+(o===cur?' selected':'')+'>'+o+'</option>').join('');
  $('#prPv').innerHTML=p.img&&p.sid?'<img alt="" src="/img/'+esc(p.sid)+'" onerror="this.remove()"><span class="note">'+esc(p.set_name)+' ('+esc(p.set.toUpperCase())+') #'+esc(p.num)+'</span>':''};
 const loadPrints=async name=>{if(!name||name===lastName)return;lastName=name;
  try{prints=(await api('GET','/api/scry/prints?name='+encodeURIComponent(name))).prints}catch(e){prints=[];toast(e.message)}
  if(!$('#prSel'))return;
  if(!prints.length){$('#prL').hidden=true;return}
  $('#prSel').innerHTML=prints.map((p,i)=>'<option value="'+i+'">'+esc(p.set_name)+' ('+esc(p.set.toUpperCase())+') #'+esc(p.num)+(p.released?' · '+esc(p.released.slice(0,4)):'')+' · '+esc(p.finishes.map(f=>f==='nonfoil'?'normal':f).join('/'))+'</option>').join('');
  $('#prL').hidden=false;fillPrint(prints[0])};
 $('#prSel').onchange=e=>fillPrint(prints[+e.target.value]);
 nm.addEventListener('input',e=>{const v=nm.value.trim();clearTimeout(t);
  if(sug.includes(v)&&e.inputType!=='insertText'&&e.inputType!=='deleteContentBackward')return loadPrints(v);
  if(v.length<2)return;
  t=setTimeout(async()=>{try{sug=(await api('GET','/api/scry/autocomplete?q='+encodeURIComponent(v))).names;$('#nameSug').innerHTML=sug.map(n=>'<option value="'+esc(n)+'">').join('')}catch(e){}},250)});
 nm.addEventListener('change',()=>{const v=nm.value.trim();const hit=sug.find(n=>n.toLowerCase()===v.toLowerCase());if(hit){nm.value=hit;loadPrints(hit)}});
 $('#bSave').onclick=async()=>{const body=collect();if(!String(body.name||'').trim()){toast('Give the card a name first.');return}
  try{const r=await api('POST','/api/cards',body);all.push(r);closeDlg();facets();render();toast(r.name+' added')}catch(e){toast(e.message)}};
}

/* ---------- events ---------- */
$('#ov').addEventListener('click',e=>{if(e.target.id==='ov'||e.target.dataset.close)closeDlg()});
addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#ov').classList.contains('on'))closeDlg()});
let lt=null;
const bind=(id,k)=>$(id).addEventListener('input',e=>{st[k]=e.target.value;st.limit=100;remember();if(k==='lq'||k==='lType'){clearTimeout(lt);lt=setTimeout(renderLog,250)}else render()});
bind('#q','q');bind('#fLoc','loc');bind('#fSet','set');bind('#fFin','fin');bind('#fSell','sell');bind('#fRar','rar');bind('#sort','sort');bind('#lq','lq');bind('#lType','lType');
$('#cardsBody').addEventListener('click',e=>{
 if(e.target.id==='bImport')return $('#fileIn').click();
 if(e.target.id==='bMore'){st.limit+=100;return render()}
 if(e.target.dataset.open){const r=byId(e.target.closest('tr').dataset.id);r&&openCard(r)}
 const b=e.target.closest('button');if(!b)return;const tr=b.closest('tr');const r=tr&&byId(tr.dataset.id);if(!r)return;
 if(b.dataset.list)return openList(r);
 if(b.dataset.sold){
  if(!b.dataset.sure){b.dataset.sure='1';b.textContent='Sold 1?';b.style.color='var(--acc)';setTimeout(()=>{if(b.isConnected){delete b.dataset.sure;b.textContent='Sold';b.style.color=''}},4000);return}
  b.disabled=true;api('POST','/api/cards/'+r.id+'/sold',{qty:1}).then(async n=>{Object.assign(r,n);toast('Sold 1 '+r.name+'. '+r.qty+' left, '+(r.sell||0)+' selling.');queue=(await api('GET','/api/queue')).queue;stats();render()}).catch(err=>{b.disabled=false;toast(err.message)})}});
$('#cardsBody').addEventListener('change',e=>{const el=e.target;
 if(el.id==='selAll'){for(const r of view())el.checked?sel.add(r.id):sel.delete(r.id);for(const c of $('#cardsBody').querySelectorAll('[data-sel]'))c.checked=el.checked;return selBar()}
 const tr=el.closest('tr');if(!tr)return;const r=byId(tr.dataset.id);if(!r)return;
 if(el.dataset.sel){el.checked?sel.add(r.id):sel.delete(r.id);return selBar()}
 if(el.dataset.f){const f=el.dataset.f;let v=f==='loc'?el.value.trim():Math.max(0,parseInt(el.value)||0);
  if(f==='sell'&&v>(r.qty||0)){v=r.qty||0;el.value=v;toast('Selling can\'t be more than the '+v+' you have.')}
  if(String(r[f]??'')===String(v))return;patch(r,{[f]:v}).then(async()=>{if(f==='loc')facets();if(f!=='loc')queue=(await api('GET','/api/queue')).queue;stats();render()})}
 else if(el.dataset.x){const f=fieldsList.find(x=>x.key===el.dataset.x);if(f)patch(r,{x:{[f.key]:f.type==='bool'?el.checked:el.value}})}});
$('#cardsBody').addEventListener('focusout',()=>setTimeout(()=>{if(pendingRender)render()},0));
$('#fileIn').addEventListener('change',e=>{const f=e.target.files[0];e.target.value='';if(f)handleFile(f)});
$('#bAdd').onclick=openAdd;$('#bField').onclick=openFields;$('#bSync').onclick=()=>$('#fileIn').click();$('#bExport').onclick=openExport;
$('#bPrices').onclick=async()=>{try{await api('POST','/api/prices/refresh');meta.prices_running=true;render();pollPrices()}catch(e){toast(e.message)}};
const TABS={cards:['#tCards','#vCards'],locs:['#tLocs','#vLocs'],queue:['#tQueue','#vQueue'],log:['#tLog','#vLog']};
const tab=t=>{if(!TABS[t])t='cards';st.tab=t;remember();for(const [k,[b,v]] of Object.entries(TABS)){$(b).setAttribute('aria-selected',k===t);$(v).hidden=k!==t}
 if(t==='log')renderLog();else if(t==='locs')renderLocs();else if(t==='queue')renderQueue();else render()};
for(const k of Object.keys(TABS))$(TABS[k][0]).onclick=()=>tab(k);

/* ---------- boot ---------- */
async function load(){
 try{const d=await api('GET','/api/cards');all=d.rows;fieldsList=d.fields;savedLocs=d.locations||[];queue=d.queue||[];meta={...meta,...d};loaded=true;
  const ids=new Set(all.map(r=>r.id));for(const id of [...sel])if(!ids.has(id))sel.delete(id);
  setSave();facets();render();if(st.tab==='log')renderLog();else if(st.tab==='locs')renderLocs();else if(st.tab==='queue')renderQueue();
  if(d.prices_running)pollPrices()}
 catch(e){$('#cardsBody').innerHTML='<div class="empty"><p>The collection could not be loaded: '+esc(e.message)+'</p></div>'}
}
for(const [id,k] of [['#q','q'],['#fFin','fin'],['#fSell','sell'],['#fRar','rar'],['#sort','sort'],['#lq','lq'],['#lType','lType']])if(st[k])$(id).value=st[k];
render();tab(st.tab||'cards');load();
}
