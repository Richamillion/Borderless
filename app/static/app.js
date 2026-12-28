'use strict';
{
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>n==null||isNaN(n)?'':'$'+Number(n).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const BASE=[['name','Name','text'],['set','Set code','text'],['num','Collector number','text'],['fin','Finish','fin'],['qty','Quantity','int'],['loc','Location','text'],['sell','Selling (listed on TCGplayer)','int'],['tp','TCGplayer list price','num'],['tc','TCGplayer condition','text'],['tl','TCGplayer listing','text'],['type','Type','text'],['rar','Rarity','text'],['col','Colors','text'],['cmc','Mana value','num'],['sid','Scryfall ID','text']];
const LABEL=Object.fromEntries(BASE.map(b=>[b[0],b[1]]));

let all=[],fieldsList=[],meta={},loaded=false;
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
 const locs=[...new Set(all.map(r=>r.loc||''))].filter(Boolean).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
 const sets=[...new Set(all.map(r=>(r.set||'').toUpperCase()))].filter(Boolean).sort();
 keep($('#fLoc'),locs,'Any location',st.loc);keep($('#fSet'),sets,'Any set',st.set);
}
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
 const locs=new Set(all.map(r=>r.loc).filter(Boolean)).size;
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
 $('#bSync').hidden=!loaded||!all.length;
 $('#bPrices').textContent=meta.prices_running?'Updating prices…':'Update prices';
 if(!loaded){$('#cardsBody').innerHTML='<div class="empty"><p id="ld">Loading your collection…</p></div>';return}
 if(!all.length){$('#cardsBody').innerHTML='<div class="empty"><h2>Bring in your collection</h2><p>Pick a collection CSV or a JSON export from this site. You will see what it contains before anything is saved.</p><button class="pri" id="bImport">Choose a file</button></div>';return}
 const v=view();
 $('#count').textContent=v.length.toLocaleString()+' of '+all.length.toLocaleString()+' rows';
 const cf=fieldsList;
 const head='<tr><th></th><th class="name">Card</th><th>Location</th><th>Finish</th><th class="num">Qty</th><th class="num">Selling</th><th class="num">Price</th><th class="num">Value</th>'+cf.map(f=>'<th>'+esc(f.label)+'</th>').join('')+'</tr>';
 const rows=v.slice(0,st.limit).map(r=>{const p=priceOf(r);const im=imgSrc(r);
  return '<tr class="r" data-id="'+r.id+'"><td>'+(im?'<img class="thumb" loading="lazy" alt="" src="'+esc(im)+'" onerror="this.style.visibility=\'hidden\'">':'<span class="thumb"></span>')+'</td>'+
  '<td class="name"><button class="nm" data-open="1">'+esc(r.name)+'</button><span class="sub">'+esc((r.set||'').toUpperCase())+' #'+esc(r.num)+(r.rar?' · '+esc(r.rar):'')+'</span></td>'+
  '<td><input class="loc" list="locList" data-f="loc" value="'+esc(r.loc)+'" aria-label="Location"></td>'+
  '<td>'+(r.fin&&r.fin!=='normal'?'<span class="pill foil">'+esc(r.fin)+'</span>':'<span class="pill">normal</span>')+'</td>'+
  '<td class="num"><input class="q" type="number" min="0" inputmode="numeric" data-f="qty" value="'+esc(r.qty)+'" aria-label="Quantity"></td>'+
  '<td class="num"><input class="q" type="number" min="0" inputmode="numeric" data-f="sell" value="'+esc(r.sell||0)+'" aria-label="Selling"></td>'+
  '<td class="num">'+money(p)+'</td><td class="num">'+(p!=null?money(p*(r.qty||0)):'')+'</td>'+
  cf.map(f=>'<td>'+cell(f,r)+'</td>').join('')+'</tr>'}).join('');
 const locs=[...new Set(all.map(r=>r.loc))].filter(Boolean);
 $('#cardsBody').innerHTML='<datalist id="locList">'+locs.map(l=>'<option value="'+esc(l)+'">').join('')+'</datalist><div class="scroll"><table><thead>'+head+'</thead><tbody>'+rows+'</tbody></table></div>'+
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
  else if(e.kind==='sync')what=esc(e.msg||'Import');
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
  $('#hist').innerHTML=res.rows.length?'<h3 style="margin:14px 0 6px">History</h3>'+res.rows.map(e=>'<div class="note">'+esc(new Date(e.t*1000).toLocaleString())+': '+(e.kind==='add'?'added':e.kind==='del'?'removed':esc(fieldLabel(e.field))+' '+esc(e.old??'')+' to '+esc(e.new??''))+'</div>').join(''):'<p class="note">No changes recorded for this card yet.</p>'};
 $('#bDel').onclick=()=>{$('#bDel').outerHTML='<span style="margin-right:auto;display:flex;gap:8px;align-items:center">Remove this row for good? <button id="bDel2" style="color:var(--bad)">Yes, remove</button></span>';
  $('#bDel2').onclick=async()=>{try{await api('DELETE','/api/cards/'+r.id);all=all.filter(x=>x!==r);closeDlg();facets();render();toast(r.name+' removed')}catch(e){toast(e.message)}}};
}
function openAdd(){
 openDlg('<h2>Add a card</h2><div class="form">'+BASE.filter(b=>!['tl','cmc','col'].includes(b[0])).map(b=>fieldInput(b[0],b[1],b[2],b[0]==='fin'?'normal':b[0]==='qty'?1:b[0]==='loc'?st.loc:'')).join('')+fieldsList.map(f=>fieldInput('x:'+f.key,f.label,f.type,'')).join('')+'</div>'+
  '<p class="note">With the set code and collector number (or the Scryfall ID), the next price update finds the picture and price.</p><div class="row"><button data-close="1">Cancel</button><button class="pri" id="bSave">Add card</button></div>');
 $('#bSave').onclick=async()=>{const body=collect();if(!String(body.name||'').trim()){toast('Give the card a name first.');return}
  try{const r=await api('POST','/api/cards',body);all.push(r);closeDlg();facets();render();toast(r.name+' added')}catch(e){toast(e.message)}};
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

/* ---------- events ---------- */
$('#ov').addEventListener('click',e=>{if(e.target.id==='ov'||e.target.dataset.close)closeDlg()});
addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#ov').classList.contains('on'))closeDlg()});
let lt=null;
const bind=(id,k)=>$(id).addEventListener('input',e=>{st[k]=e.target.value;st.limit=100;remember();if(k==='lq'||k==='lType'){clearTimeout(lt);lt=setTimeout(renderLog,250)}else render()});
bind('#q','q');bind('#fLoc','loc');bind('#fSet','set');bind('#fFin','fin');bind('#fSell','sell');bind('#fRar','rar');bind('#sort','sort');bind('#lq','lq');bind('#lType','lType');
$('#cardsBody').addEventListener('click',e=>{
 if(e.target.id==='bImport')return $('#fileIn').click();
 if(e.target.id==='bMore'){st.limit+=100;return render()}
 if(e.target.dataset.open){const r=byId(e.target.closest('tr').dataset.id);r&&openCard(r)}});
$('#cardsBody').addEventListener('change',e=>{const el=e.target,tr=el.closest('tr');if(!tr)return;const r=byId(tr.dataset.id);if(!r)return;
 if(el.dataset.f){const f=el.dataset.f;const v=f==='loc'?el.value.trim():Math.max(0,parseInt(el.value)||0);if(String(r[f]??'')===String(v))return;patch(r,{[f]:v}).then(()=>{if(f==='loc')facets();stats()})}
 else if(el.dataset.x){const f=fieldsList.find(x=>x.key===el.dataset.x);if(f)patch(r,{x:{[f.key]:f.type==='bool'?el.checked:el.value}})}});
$('#cardsBody').addEventListener('focusout',()=>setTimeout(()=>{if(pendingRender)render()},0));
$('#fileIn').addEventListener('change',e=>{const f=e.target.files[0];e.target.value='';if(f)handleFile(f)});
$('#bAdd').onclick=openAdd;$('#bField').onclick=openFields;$('#bSync').onclick=()=>$('#fileIn').click();$('#bExport').onclick=openExport;
$('#bPrices').onclick=async()=>{try{await api('POST','/api/prices/refresh');meta.prices_running=true;render();pollPrices()}catch(e){toast(e.message)}};
const tab=t=>{st.tab=t;remember();$('#tCards').setAttribute('aria-selected',t==='cards');$('#tLog').setAttribute('aria-selected',t==='log');$('#vCards').hidden=t!=='cards';$('#vLog').hidden=t!=='log';if(t==='log')renderLog();else render()};
$('#tCards').onclick=()=>tab('cards');$('#tLog').onclick=()=>tab('log');

/* ---------- boot ---------- */
async function load(){
 try{const d=await api('GET','/api/cards');all=d.rows;fieldsList=d.fields;meta={...meta,...d};loaded=true;setSave();facets();render();if(st.tab==='log')renderLog();
  if(d.prices_running)pollPrices()}
 catch(e){$('#cardsBody').innerHTML='<div class="empty"><p>The collection could not be loaded: '+esc(e.message)+'</p></div>'}
}
for(const [id,k] of [['#q','q'],['#fFin','fin'],['#fSell','sell'],['#fRar','rar'],['#sort','sort'],['#lq','lq'],['#lType','lType']])if(st[k])$(id).value=st[k];
render();tab(st.tab||'cards');load();
}
