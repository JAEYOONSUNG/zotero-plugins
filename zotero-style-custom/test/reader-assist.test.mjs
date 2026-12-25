import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {parseHTML} from 'linkedom';
import I18N from '../src/i18n.js';
import Strings from '../src/strings.js';
import Assist from '../src/assist.js';
import RA from '../src/read-aloud.js';
import PC from '../src/paper-chat.js';
import TR from '../src/paper-translate.js';
import ReaderAssist from '../src/reader-assist.js';
import SelfCheck from '../src/selfcheck.js';
const require=createRequire(import.meta.url);
const PT=require('../src/paper-text.js');
I18N.load(Strings.en);I18N.use('en-US');

const realSetTimeout=globalThis.setTimeout.bind(globalThis),realClearTimeout=globalThis.clearTimeout.bind(globalThis);
const settle=async(n=8)=>{for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));};
const inputOf=f=>f.panel().querySelector('.sc-ra-input');
/* Typing fires input, as a reader's typing does: Send is disabled while the box is empty, so a test that only
   assigned textContent would be pressing a dead button. */
const typeText=(f,text)=>{const n=inputOf(f);n.textContent=text;n.dispatchEvent(new f.win.Event('input',{bubbles:true}));};
const sent=(text,page,y=100)=>({text,page,rects:[[72,y,300,12]]});
const para=(page,...texts)=>({sentences:texts.map((t,i)=>sent(t,page,100+i*16))});
/* A small paper in the extraction module's shape: pages from 0, rectangles [x, y, w, h]. */
const paper=()=>({title:'Thermostable polymerase evolution',abstract:'We evolved a polymerase that tolerates 95 C.',
 sections:[
  {heading:'Introduction',level:1,page:0,kind:'body',paragraphs:[para(0,'DNA polymerases drive PCR.','Thermal stability limits cycling speed.')]},
  {heading:'Methods',level:1,page:2,kind:'body',paragraphs:[para(2,'Libraries were screened by compartmentalised self-replication.','Kinetics were measured at 72 C.')]},
  {heading:'Results',level:1,page:3,kind:'body',paragraphs:[para(3,'Variant M7 retained 80 percent activity after 30 minutes at 95 C.')]},
  {heading:'References',level:'back',page:9,kind:'back',paragraphs:[para(9,'Smith 2020 A paper.')]}],
 captions:[{kind:'figure',label:'Figure 1',text:'Figure 1. Residual activity after heat challenge.',page:2}],references:[{text:'Smith J. 2020. A paper.',page:9}],footnotes:[],skipped:{headers:[],footers:[],pageNumbers:[],equations:[],tables:[],other:[]},stats:{pages:10}});
const sizes=()=>Array.from({length:10},()=>({width:612,height:792,transform:[1,0,0,-1,0,792],rotation:0}));

function memoryIO(){
 const files=new Map();
 return {files,
  exists:async p=>files.has(p)||p==='/usr/bin/say'&&false,stat:async p=>files.has(p)?{size:files.get(p).length,lastModified:1}:{size:1000,lastModified:5},
  readUTF8:async p=>files.get(p),writeUTF8:async(p,text)=>{files.set(p,text);},makeDirectory:async()=>{},remove:async p=>{files.delete(p);}};
}
function fixture({prefs={},settings={},structured=paper(),withSpeech=true,voices=null,structCache=true,io=null,runtimeState=null,pdft=null,t4zPrefs={},bridge=false,holdTimers=false}={}){
 const {document:doc,window:win}=parseHTML('<html><head></head><body><div id="split-view"></div></body></html>');
 const define=(name,value)=>Object.defineProperty(win,name,{value,configurable:true,writable:true});
 const held=new Map();let heldID=0;
 define('setTimeout',(fn,ms)=>{if(holdTimers&&ms>=500){held.set(++heldID,fn);return -heldID;}return realSetTimeout(fn,ms);});
 define('clearTimeout',id=>{if(id<0){held.delete(-id);return;}realClearTimeout(id);});define('navigator',{platform:'MacIntel'});
 define('getComputedStyle',()=>({fontSize:'13px',color:'rgb(30,30,30)',backgroundColor:'rgb(255,255,255)',display:'block',visibility:'visible',overflowX:'visible',colorScheme:''}));
 const viewWin=parseHTML('<html><body></body></html>').window,viewDoc=viewWin.document;
 Object.defineProperty(viewWin,'innerHeight',{value:800,configurable:true});
 viewWin.Element.prototype.getBoundingClientRect=function(){return this.hasAttribute&&this.hasAttribute('data-sc-ra-hl')?{top:100,bottom:112,left:0,right:10,width:10,height:12}:{top:0,bottom:0,left:0,right:0,width:0,height:0};};
 for(let i=1;i<=10;i++){const page=viewDoc.createElement('div');page.setAttribute('class','page');page.setAttribute('data-page-number',String(i));viewDoc.body.appendChild(page);}
 const synth={voices:voices||[{voiceURI:'v-en',name:'Samantha',lang:'en-US',localService:true,default:true},{voiceURI:'v-ko',name:'Yuna',lang:'ko-KR',localService:true}],queue:[],log:[],cur:null,
  getVoices(){return this.voices;},speak(u){this.queue.push(u);this.log.push(['speak',u.text]);},cancel(){this.queue.length=0;this.log.push(['cancel']);},pause(){this.log.push(['pause']);},resume(){this.log.push(['resume']);},
  begin(){const u=this.queue.shift();this.cur=u;u&&u.onstart&&u.onstart();return u;},finish(){const u=this.cur;this.cur=null;u&&u.onend&&u.onend();},step(){this.begin();this.finish();}};
 class Utt{constructor(text){this.text=text;}}
 const navs=[];
 const core={_state:{primaryViewStats:{pageIndex:2,pagesCount:10}},_primaryView:{_iframeWindow:{document:viewDoc}}};
 if(bridge){define('Blob',class{constructor(parts,opts){this.parts=parts;this.type=opts&&opts.type;}});define('URL',{createObjectURL:()=>'blob:x',revokeObjectURL(){}});
  define('Audio',class{constructor(url){this.src=url;this.playbackRate=1;}addEventListener(){}removeAttribute(){}load(){}pause(){}play(){return Promise.resolve();}});}
 const frame={document:doc,closed:false,setTimeout:win.setTimeout,navigator:win.navigator};if(withSpeech){frame.speechSynthesis=synth;frame.SpeechSynthesisUtterance=Utt;}
 const reader={type:'pdf',itemID:11,tabID:'t1',_window:win,_iframeWindow:frame,_internalReader:core,navigate:async loc=>{navs.push(loc);}};
 if(doc.defaultView!==win)Object.defineProperty(doc,'defaultView',{configurable:true,get:()=>win});
 const fileIO=io||memoryIO();
 if(bridge)fileIO.files.set('/home/Library/Application Support/StyleCustomBridge/bridge.json',JSON.stringify({port:47823,token:'k'.repeat(40)}));
 const folder='/data/style-custom-reader/';
 if(structCache)fileIO.files.set(folder+'1-ATT.struct.json',JSON.stringify({v:2,extractor:String(globalThis.StyleCustomPaperText&&globalThis.StyleCustomPaperText.VERSION||'1')+'.2',sig:'1000:5',structured,sizes:sizes(),fallback:false}));
 const attachment={id:11,key:'ATT',libraryID:1,parentID:10,getFilePathAsync:async()=> '/lib/ATT.pdf'};
 const parent={id:10,key:'ITEM',libraryID:1,isRegularItem:()=>true,getField:k=>({title:'Thermostable polymerase evolution',abstractNote:'We evolved a polymerase that tolerates 95 C.'}[k]||''),getTags:()=>[{tag:'#topic/PCR'},{tag:'/reading'}]};
 const requests=[],aiReplies=[];
 const http={async request(method,url,options){
  requests.push({method,url,options,body:options&&options.body?JSON.parse(options.body):null});
  if(url.endsWith('reader-assist.css'))return {response:fs.readFileSync(new URL('../content/reader-assist.css',import.meta.url),'utf8'),status:200};
  if(/\/v1\/audio\/voices$/.test(url))return {status:200,response:{available:true,models:[{id:'supertonic',label:'Supertonic 3',langs:['en','ko'],default:'F3',voices:[{id:'F3',style:'clear narrator'},{id:'M5',style:'warm narrator'}]}],bake:{out:'/Users/t/Dropbox/논문 음성',busy:false}}};
  if(/\/v1\/audio\/book$/.test(url)&&method==='POST'){
   if(http.bakeRefuse)return {status:http.bakeRefuse,response:{error:{message:'Paper too long to bake in one file'}}};
   return {status:202,response:{id:'bake1',state:'speaking',title:requests.at(-1).body.title,done:0,total:9,seconds:0,file:null,error:null}};
  }
  if(/\/v1\/audio\/book\/\w+$/.test(url))return {status:200,response:{id:'bake1',state:'speaking',done:3,total:9,seconds:62.5,file:null,error:null,...(http.bakeStates||[]).shift()}};
  if(/\/v1\/audio\/book(\?|$)/.test(url)&&method==='GET')return {status:200,response:{jobs:http.bakeJobs||[],out:'/Users/t/Dropbox/논문 음성',busy:false,have:http.bakeHave||null}};
  if(/deepl\.com/.test(url)){const r=http.deepl?http.deepl(requests.at(-1)):null;if(r)return r;if(method==='GET')return {status:200,response:{character_count:100,character_limit:500000}};return {status:200,response:{translations:requests.at(-1).body.text.map(x=>({text:'KO:'+x}))}};}
  const next=aiReplies.shift();
  if(typeof next==='function')return next(options);
  const content=next||'AI answer (Methods, p. 3).';
  return {status:200,response:{choices:[{message:{content}}]},responseText:JSON.stringify({choices:[{message:{content}}]}),getResponseHeader:()=> 'application/json'};
 }};
 const allPrefs={aiEndpoint:'https://example.org/v1/chat/completions',aiModel:'m1',aiKey:'secret-key',deeplApiKey:'',translateTarget:'KO',translateFormality:'default',...prefs};
 const allSettings={aiLanguage:'English',aiSummaryOnOpen:false,readAloudSpeed:100,readAloudVoice:'',readAloudVoiceKo:'',readAloudHeadings:false,readAloudCredit:true,...settings};
 const remarks=new Map(),memoCalls=[],notes=[],readings=[];
 const copied=[];
 const Z={Items:{get:id=>id===11?attachment:id===10?parent:null},HTTP:http,PDFTranslate:pdft?{api:pdft}:undefined,Prefs:{get:(k)=>k.startsWith('extensions.zotero.ZoteroPDFTranslate.')?t4zPrefs[k.slice(37)]:undefined},Utilities:{Internal:{copyTextToClipboard:t=>copied.push(t)}},DataDirectory:{dir:'/data'},logError:e=>{(Z.errors||(Z.errors=[])).push(e);},Reader:{_readers:[reader]},getMainWindow:()=>win,PDFWorker:{async getFullText(){return {text:'Abstract\n\nPlain text. Second sentence.'};}},isMac:true};
 const runtime={cache:runtimeState||{},dirty:false,rootURI:'file:///plugin/',io:fileIO,paths:{join:(...p)=>p.join('/'),homeDir:bridge?'/home':undefined},i18n:{isKorean:()=>false},t:I18N.t,
  pref:(k,d)=>allPrefs[k]??d,getSetting:k=>allSettings[k],setSetting:async(k,v)=>{allSettings[k]=v;allPrefs[k]=v;},scheduleFlush(){},
  entry:item=>({remark:remarks.get(item.id)||''}),addReading:async(item,seconds,location,shown)=>{readings.push({item:item.id,seconds,location,shown});},
  libraryService:{async setRemark(id,text,{base}){memoCalls.push({id,text,base});if(runtime.staleMemo)return {stale:true};remarks.set(id,text);return {};},async createNoteHTML(id,html){notes.push({id,html});return '1';}}};
 runtime.assist=Assist.create({Zotero:Z,runtime});
 const service=ReaderAssist.create({Zotero:Z,runtime});
 runtime.readerAssist=service;
 const container=doc.createElement('span');doc.body.appendChild(container);
 const toolbar=service.mountToolbar({reader,doc,container});
 const press=(node)=>{node.dispatchEvent(new win.Event('click',{bubbles:true}));};
 const byText=(text,root=doc)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===text||b.getAttribute('aria-label')===text||b.title===text);
 const panel=()=>doc.querySelector('[data-sc-ra]');
 const sync=async()=>{service.sync(win,[reader],'t1');await settle();};
 const sessionOf=()=>service.sessions()[0];
 const fire=async()=>{const fns=[...held.values()];held.clear();for(const fn of fns)await fn();await settle();};
 return {copied,core,win,doc,viewDoc,reader,synth,navs,fileIO,Z,runtime,service,toolbar,container,press,byText,panel,sync,requests,aiReplies,http,remarks,memoCalls,notes,readings,allSettings,allPrefs,sessionOf,folder,fire,held,
  open:async()=>{await sync();press(container.querySelector('button[data-sc-btn="panel"]'));await settle();},
  stop(){service.stop();}};
}

test('the toolbar gets nav, split, line-number, listen and panel buttons in left-to-right spatial order; opening moves the reader over and closing puts it back',async()=>{
 const f=fixture();await f.sync();
 const buttons=[...f.container.querySelectorAll('button')];
 assert.equal(buttons.length,6);
 assert.deepEqual(buttons.map(b=>b.getAttribute('data-sc-btn')),['nav','splitV','splitH','lineNums','listen','panel'],'left-opening nav is leftmost and right-opening panel is rightmost');
 for(const b of buttons){const svg=b.querySelector('svg');assert.ok(svg,'toolbar button has an SVG icon');assert.equal(svg.getAttribute('width'),'18');}
 assert.equal(buttons[0].getAttribute('data-safe'),'view','the navigator rail button is view-only');
 for(const b of buttons.slice(1,4))assert.equal(b.getAttribute('data-safe'),'view','split and line-number buttons only change the view');
 assert.equal(buttons[4].getAttribute('data-opens'),'audio','the ▶ button says it plays audio');
 assert.equal(buttons[4].getAttribute('aria-pressed'),'false','listen starts unpressed as a boolean string');
 assert.equal(buttons[5].getAttribute('data-safe'),'view','the right panel button is view-only');
 assert.equal(f.panel().hidden,true);assert.equal(f.doc.querySelector('#split-view').style.getPropertyValue('inset-inline-end'),'');
 f.press(buttons[5]);await settle();
 assert.equal(f.panel().hidden,false);assert.equal(f.doc.querySelector('#split-view').style.getPropertyValue('inset-inline-end'),'372px');
 assert.equal(buttons[5].getAttribute('aria-pressed'),'true');
 f.press(f.byText('Close panel'));await settle();
 assert.equal(f.panel().hidden,true);assert.equal(f.doc.querySelector('#split-view').style.getPropertyValue('inset-inline-end'),'');
 f.press(buttons[0]);await settle(20);
 assert.equal(f.doc.querySelector('.sc-fig').hidden,false,'toolbar navigator button opens left rail directly');
 assert.equal(buttons[0].getAttribute('aria-pressed'),'true');
 f.press(buttons[0]);await settle(20);
 assert.equal(f.doc.querySelector('.sc-fig').hidden,true);
 // Hide preprint line numbers: a remembered view toggle that swaps to the slashed icon when active.
 const ln=buttons[3];
 assert.equal(ln.getAttribute('aria-pressed'),'false');
 const pathsBefore=ln.querySelectorAll('svg path').length;
 f.press(ln);await settle(10);
 assert.equal(ln.getAttribute('aria-pressed'),'true');
 assert.equal(f.runtime.cache.readerAssist.lineNums,'hide');
 assert.equal(ln.getAttribute('aria-label'),'Show line numbers again');
 assert.equal(ln.querySelectorAll('svg path').length,pathsBefore+1,'active state draws the diagonal slash across the margin hash');
 f.press(ln);await settle(10);
 assert.equal(ln.getAttribute('aria-pressed'),'false');
 assert.equal(f.runtime.cache.readerAssist.lineNums,'show');
 assert.equal(ln.querySelectorAll('svg path').length,pathsBefore);
 f.toolbar.remove();assert.equal(f.container.querySelectorAll('button').length,0);
 f.stop();assert.equal(f.panel(),null);
});

test('the open state is remembered for the next reader, and the panel waits for a press by default',async()=>{
 const state={};
 const a=fixture({runtimeState:state});await a.open();assert.equal(state.readerAssist.open,true);a.stop();
 const b=fixture({runtimeState:state});await b.sync();await settle();assert.equal(b.panel().hidden,false,'it comes back open');b.stop();
 const c=fixture();await c.sync();await settle();assert.equal(c.panel().hidden,true,'closed until opened');c.stop();
});

test('every button in the panel says what it does, and nothing that plays, calls or writes is a view button',async()=>{
 const f=fixture();await f.open();
 for(const id of ['ask','translate','listen']){f.press(f.panel().querySelector(`[data-tab="${id}"]`));await settle();}
 assert.deepEqual(ReaderAssist.unmarkedButtons(f.panel()).map(b=>b.textContent||b.getAttribute('aria-label')),[]);
 const marks=Object.fromEntries([...f.panel().querySelectorAll('button')].map(b=>[(b.textContent.trim()||b.getAttribute('aria-label')||b.title),b.getAttribute('data-safe')?'safe':b.getAttribute('data-opens')?'opens:'+b.getAttribute('data-opens'):'writes:'+b.getAttribute('data-writes')]));
 assert.equal(marks['Make summary'],'opens:ai');assert.equal(marks['Send'],'opens:ai');assert.equal(marks['Translate all'],'opens:ai');assert.equal(marks['From this page'],'opens:ai');
 assert.equal(marks['Add to memo'],'writes:memo');assert.equal(marks['Save as note'],'writes:note');assert.equal(marks['Clear conversation'],'writes:cache');
 assert.equal(marks['Read body only'],'opens:audio');assert.equal(marks['Next sentence'],'opens:audio');assert.equal(marks['Refresh usage'],'opens:network');
 for(const b of f.panel().querySelectorAll('[data-safe="view"]'))assert.doesNotMatch(b.textContent+b.title,/Make summary|Send|Translate|Read aloud|memo|note/i,'a view button must not be one of the others');
 f.stop();
});

test('opening the panel, switching tabs and syncing for a while sends nothing and speaks nothing',async()=>{
 const f=fixture();await f.open();
 for(const id of ['translate','listen','ask']){f.press(f.panel().querySelector(`[data-tab="${id}"]`));await settle();}
 for(let i=0;i<5;i++)await f.sync();
 assert.deepEqual(f.requests.filter(r=>!r.url.endsWith('.css')),[],'no AI, no translator');
 assert.deepEqual(f.synth.log,[]);
 f.stop();
});

test('with the summary-on-open setting off, nothing is sent; with it on, one request per paper, however many times it syncs or reopens',async()=>{
 const off=fixture();await off.sync();await settle(20);assert.equal(off.requests.filter(r=>r.body).length,0);off.stop();
 const io=memoryIO();
 const on=fixture({settings:{aiSummaryOnOpen:true},io});on.aiReplies.push('## Summary\nA short summary (Results, p. 4).');
 await on.sync();await settle(20);await on.sync();await settle(20);
 assert.equal(on.requests.filter(r=>r.body).length,1);
 assert.match(on.panel().textContent,/A short summary/);
 on.stop();await settle();
 const again=fixture({settings:{aiSummaryOnOpen:true},io});await again.sync();await settle(40);
 assert.equal(again.requests.filter(r=>r.body).length,0,'the cached summary is shown, not asked for again');
 assert.match(again.panel().textContent,/A short summary/);again.stop();
});

test('the summary button sends the prepared text, shows the result with page links, and the card is cached per model and language',async()=>{
 const f=fixture();await f.open();
 assert.ok(f.byText('Make summary'),'a button, not a request');
 f.aiReplies.push('## Summary\nIt works.\n## Key findings\n- 80% activity (Results, p. 4)');
 f.press(f.byText('Make summary'));await settle(20);
 const call=f.requests.find(r=>r.body);
 assert.equal(call.url,'https://example.org/v1/chat/completions');assert.equal(call.options.headers.Authorization,'Bearer secret-key');
 assert.match(call.body.messages[0].content,/five sections|## Key findings/);assert.match(call.body.messages[0].content,/Write in English/);
 assert.match(call.body.messages[1].content,/\[Methods, p\. 3\] Libraries were screened/,'section markers use 1-based page numbers');
 assert.doesNotMatch(JSON.stringify(call.body),/secret-key/,'the key is a header, never in the body');
 const cite=f.panel().querySelector('.sc-ra-summary .sc-ra-cite');assert.ok(cite);assert.equal(cite.getAttribute('data-page'),'4');
 f.press(cite);await settle();assert.equal(f.navs.at(-1).pageIndex,3,'the link goes to page index 3 = page 4');
 f.runtime.cache.readerAssist.open=true;
 f.press(f.byText('Regenerate'));await settle(20);assert.equal(f.requests.filter(r=>r.body).length,2,'regenerate asks again');
 await new Promise(r=>setTimeout(r,900));
 const saved=JSON.parse(f.fileIO.files.get(f.folder+'1-ATT.state.json'));
 assert.equal(Object.keys(saved.summary).length,1);assert.match(Object.keys(saved.summary)[0],/^m1\|English\|[\w]+\|[\w]+$/,'model, language, server and prompt revision');
 f.stop();
});

test('a summary failure is a sentence, not a stack; the button comes back',async()=>{
 const f=fixture();await f.open();
 f.aiReplies.push(()=>({status:401,response:{}}));
 f.press(f.byText('Make summary'));await settle(20);
 assert.match(f.panel().querySelector('.sc-ra-summary .sc-ra-error').textContent,/401|AI/);
 assert.equal(f.byText('Make summary').hidden,false);
 f.stop();
});

test('without an AI server the card says how to set one up and presses nothing',async()=>{
 const f=fixture({prefs:{aiEndpoint:'',aiModel:''}});await f.open();
 assert.match(f.panel().textContent,/Enter an AI server address and model in the settings first\. To use the Claude or ChatGPT account on this Mac, install the AI bridge/);
 f.press(f.byText('Make summary'));await settle(20);
 assert.equal(f.requests.filter(r=>r.body).length,0);f.stop();
});

test('"메모에 넣기" appends the summary to the memo through the memo write path with its base, and says so when the memo changed meanwhile',async()=>{
 const f=fixture();await f.open();f.aiReplies.push('## Summary\nBody.');
 f.press(f.byText('Make summary'));await settle(20);
 f.remarks.set(10,'my earlier memo');
 f.press(f.panel().querySelector('.sc-ra-summary [data-writes="memo"]'));await settle(10);
 assert.equal(f.memoCalls.length,1);assert.equal(f.memoCalls[0].id,10);assert.equal(f.memoCalls[0].base,'my earlier memo');
 assert.match(f.memoCalls[0].text,/^my earlier memo\n\n--- AI summary · \d{4}-\d\d-\d\d ---\n## Summary\nBody\.\n$/);
 f.runtime.staleMemo=true;f.press(f.panel().querySelector('.sc-ra-summary [data-writes="memo"]'));await settle(10);
 assert.match(f.panel().querySelector('.sc-ra-status').textContent,/memo changed/);
 f.stop();
});

test('a question goes out with the excerpts, the page on screen and the summary; the streamed answer fills in and its page links work',async()=>{
 const f=fixture();await f.open();
 const input=inputOf(f);
 typeText(f,'How were libraries screened?');
 f.aiReplies.push(options=>{
  const listeners={};const xhr={readyState:3,responseText:'',getResponseHeader:()=> 'text/event-stream',addEventListener:(n,fn)=>(listeners[n]||=[]).push(fn)};
  options.requestObserver(xhr);
  xhr.responseText='data: {"choices":[{"delta":{"content":"By self-replication "}}]}\n\n';for(const fn of listeners.progress)fn();
  xhr.responseText+='data: {"choices":[{"delta":{"content":"(Methods, p. 3)."}}]}\n\ndata: [DONE]\n\n';for(const fn of listeners.progress)fn();
  return {status:200,responseText:xhr.responseText,getResponseHeader:()=> 'text/event-stream'};
 });
 f.press(f.byText('Send'));await settle(25);
 const call=f.requests.find(r=>r.body);
 assert.equal(call.body.stream,true);
 assert.match(call.body.messages[0].content,/Answer only from the excerpts/);
 assert.match(call.body.messages[0].content,/\(Methods, p\. 3\) Libraries were screened/);
 assert.match(call.body.messages[0].content,/looking at page 3 \(Methods\)/,'the section on screen is named');
 assert.equal(call.body.messages.at(-1).content,'How were libraries screened?');
 assert.equal(input.textContent,'');
 const answer=f.panel().querySelector('.sc-ra-msg-assistant');
 assert.match(answer.textContent,/By self-replication \(Methods, p\. 3\)\./);
 const cite=answer.querySelector('.sc-ra-cite');assert.equal(cite.getAttribute('data-page'),'3');
 f.press(cite);await settle();assert.equal(f.navs.at(-1).pageIndex,2);
 f.stop();
});

test('the whole conversation is kept (the AI sees only the last turns), saved per paper, restored in a new session, and can be cleared',async()=>{
 const io=memoryIO();
 const f=fixture({io});await f.open();
 for(let i=0;i<12;i++){f.aiReplies.push('Answer '+i);typeText(f,'Question '+i);f.press(f.byText('Send'));await settle(15);}
 const bubbles=f.panel().querySelectorAll('.sc-ra-msg');assert.equal(bubbles.length,24,'nothing asked earlier is deleted');
 assert.match(bubbles[0].textContent,/Question 0/);
 const last=f.requests.filter(r=>r.body).at(-1).body.messages;
 assert.equal(last.length,1+12+1,'system, six earlier turns, the new question');
 await new Promise(r=>setTimeout(r,900));
 f.stop();
 const g=fixture({io});await g.open();await settle(10);
 assert.equal(g.panel().querySelectorAll('.sc-ra-msg').length,24);
 g.press(g.byText('Clear conversation'));await settle();
 assert.equal(g.panel().querySelectorAll('.sc-ra-msg').length,0);g.stop();
});

test('a failed question puts the text back and leaves no half message',async()=>{
 const f=fixture();await f.open();
 f.aiReplies.push(()=>({status:500,response:{}}));
 typeText(f,'Will this fail?');f.press(f.byText('Send'));await settle(20);
 assert.equal(f.panel().querySelectorAll('.sc-ra-msg').length,0);
 assert.equal(f.panel().querySelector('.sc-ra-input').textContent,'Will this fail?');
 assert.match(f.panel().querySelector('.sc-ra-chat .sc-ra-note').textContent,/500|AI/);
 f.stop();
});

test('Enter sends, Shift+Enter does not, and the Enter that confirms a Korean composition does not',async()=>{
 const f=fixture();await f.open();
 const input=f.panel().querySelector('.sc-ra-input');
 const key=(props)=>{const e=new f.win.Event('keydown',{bubbles:true,cancelable:true});Object.assign(e,props);input.dispatchEvent(e);return e;};
 input.textContent='한글 입력 중';key({key:'Enter',isComposing:true,keyCode:229});await settle(10);assert.equal(f.requests.filter(r=>r.body).length,0);
 key({key:'Enter',shiftKey:true});await settle(10);assert.equal(f.requests.filter(r=>r.body).length,0);
 key({key:'Enter'});await settle(20);assert.equal(f.requests.filter(r=>r.body).length,1);
 f.stop();
});

test('a Korean composition that commits after the send does not leave its last word behind',async()=>{
 /* Gecko can deliver the Enter that confirms a composition with isComposing false and fire compositionend only
    afterwards. The send clears the box and the input method then writes the pending word straight back into it. */
 const f=fixture();await f.open();
 const input=f.panel().querySelector('.sc-ra-input');
 const fire=(type,props)=>{const e=new f.win.Event(type,{bubbles:true,cancelable:true});Object.assign(e,props||{});input.dispatchEvent(e);return e;};
 fire('compositionstart');
 input.textContent='이 논문의 핵심은 무엇인가';
 fire('keydown',{key:'Enter'});
 await settle(5);
 assert.equal(f.requests.filter(r=>r.body).length,1,'the whole question is sent');
 input.textContent='무엇인가';          // what the input method puts back
 fire('compositionend',{data:'무엇인가'});
 await settle(20);
 assert.equal(input.textContent,'','the question box is empty afterwards');
 f.stop();
});

test('a word the user starts typing after sending is kept, not swallowed',async()=>{
 const f=fixture();await f.open();
 const input=f.panel().querySelector('.sc-ra-input');
 const fire=(type,props)=>{const e=new f.win.Event(type,{bubbles:true,cancelable:true});Object.assign(e,props||{});input.dispatchEvent(e);return e;};
 fire('compositionstart');
 input.textContent='첫 질문';
 fire('keydown',{key:'Enter'});
 await settle(5);
 fire('compositionend',{data:'질문'});   // the pending word is swallowed
 await settle(5);
 assert.equal(input.textContent,'');
 fire('compositionstart');               // now the user types the next question
 input.textContent='다음';
 fire('compositionend',{data:'다음'});
 await settle(10);
 assert.equal(input.textContent,'다음','the next question survives');
 f.stop();
});

test('losing focus mid-word does not arm a clear that eats the next question',async()=>{
 const f=fixture();await f.open();
 const input=f.panel().querySelector('.sc-ra-input');
 const fire=(type,props)=>{const e=new f.win.Event(type,{bubbles:true,cancelable:true});Object.assign(e,props||{});input.dispatchEvent(e);return e;};
 fire('compositionstart');input.textContent='쓰다 말';fire('blur');
 typeText(f,'제대로 된 질문');
 f.press(f.byText('Send'));await settle(20);
 fire('compositionend',{data:'질문'});
 await settle(10);
 assert.equal(input.textContent,'','nothing is put back, and nothing stale clears later');
 f.stop();
});

test('the five quick prompts exist; the one about my research sends the memo and tags, the others do not',async()=>{
 const f=fixture();await f.open();
 const chips=[...f.panel().querySelectorAll('.sc-ra-chip')].map(b=>b.textContent.trim());
 assert.deepEqual(chips,['Central claim','Methods summary','Limitations','Explain this figure','Related to my research?']);
 f.remarks.set(10,'I engineer thermostable enzymes.');
 f.press(f.byText('Central claim'));await settle(20);
 assert.doesNotMatch(f.requests.find(r=>r.body).body.messages[0].content,/OWN NOTES/);
 f.press(f.byText('Related to my research?'));await settle(20);
 const mine=f.requests.filter(r=>r.body).at(-1).body.messages[0].content;
 assert.match(mine,/OWN NOTES[\s\S]*#topic\/PCR[\s\S]*thermostable enzymes/);
 f.press(f.byText('Explain this figure'));await settle(20);
 assert.match(f.requests.filter(r=>r.body).at(-1).body.messages[0].content,/Figure 1\. Residual activity/,'the caption on the page on screen is sent');
 f.stop();
});

test('the translation tab shows the cost before anything is sent and sends nothing until a button is pressed',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 assert.match(f.panel().textContent,/Translator: DeepL Free/);
 assert.match(f.panel().textContent,/Characters in the whole paper: about [\d,]+/);
 assert.match(f.panel().textContent,/Used this month \(characters\): 0 \/ 500,000/);
 assert.equal(f.requests.filter(r=>/deepl/.test(r.url)).length,0);
 assert.equal(f.panel().querySelectorAll('.sc-ra-row-card').length,3,'one row per body paragraph');
 assert.equal([...f.panel().querySelectorAll('.sc-ra-row-card')].some(r=>/References/.test(r.textContent)),false);
 f.stop();
});

test('"전체 번역" translates the paragraphs in reading order, one request, free endpoint for a :fx key, cached for the next time',async()=>{
 const io=memoryIO();
 const f=fixture({prefs:{deeplApiKey:'abc:fx'},io});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('Translate all'));await settle(30);
 assert.equal(f.requests.filter(r=>/deepl/.test(r.url))[0].url,'https://api-free.deepl.com/v2/usage','DeepL\'s own count first (free)');
 const calls=f.requests.filter(r=>/deepl/.test(r.url)&&r.method==='POST');
 assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api-free.deepl.com/v2/translate');
 assert.equal(calls[0].options.headers.Authorization,'DeepL-Auth-Key abc:fx');
 assert.equal(calls[0].body.target_lang,'KO');assert.equal(calls[0].body.text[0],'DNA polymerases drive PCR. Thermal stability limits cycling speed.');
 assert.doesNotMatch(calls[0].options.body,/abc:fx|secret-key/);
 assert.match(f.panel().querySelector('.sc-ra-row-card').textContent,/KO:DNA polymerases/);
 assert.match(f.panel().textContent,/Finished\. Paragraphs translated: 3/);
 await new Promise(r=>setTimeout(r,900));f.stop();
 const g=fixture({prefs:{deeplApiKey:'abc:fx'},io});await g.open();g.press(g.panel().querySelector('[data-tab="translate"]'));await settle(15);
 assert.match(g.panel().querySelector('.sc-ra-row-card').textContent,/KO:DNA polymerases/,'shown without asking');
 assert.equal(g.requests.filter(r=>/deepl/.test(r.url)).length,0);
 g.press(g.byText('Translate all'));await settle(20);assert.equal(g.requests.filter(r=>/deepl/.test(r.url)&&r.method==='POST').length,0,'all cached: nothing translated again');
 g.stop();
});

test('"현재 페이지부터" starts at the paragraph of the page on screen',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('From this page'));await settle(30);
 const call=f.requests.find(r=>/deepl/.test(r.url)&&r.method==='POST');
 assert.deepEqual(call.body.text.length,2,'the Methods and Results paragraphs, not the Introduction');
 assert.match(call.body.text[0],/Libraries were screened/);
 f.stop();
});

test('a spent free quota stops the run with a plain message, keeps what was translated, and offers the next translator',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});f.http.deepl=()=>({status:456,response:{message:'Quota exceeded'}});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('Translate all'));await settle(30);
 assert.match(f.panel().textContent,/free quota is used up/);
 assert.equal(f.byText('Continue with another translator').hidden,false);
 f.stop();
});

test('the usage button asks DeepL for its own count; it is marked as a network call',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(10);
 assert.equal(f.byText('Refresh usage').getAttribute('data-opens'),'network');
 f.press(f.byText('Refresh usage'));await settle(20);
 assert.match(f.panel().textContent,/DeepL usage \(characters\): 100 \/ 500,000/);
 f.stop();
});

test('without DeepL the AI endpoint translates in batches; without either, the tab says how to set one up',async()=>{
 const f=fixture();await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(10);
 assert.match(f.panel().textContent,/Translator: AI/);
 f.aiReplies.push(options=>{const user=JSON.parse(options.body).messages[1].content;return {status:200,response:{choices:[{message:{content:JSON.stringify(JSON.parse(user).map(p=>'AI:'+p.text))}}]}};});
 f.press(f.byText('Translate all'));await settle(30);
 assert.match(f.panel().querySelector('.sc-ra-row-card').textContent,/AI:DNA polymerases/);
 f.stop();
 const none=fixture({prefs:{aiEndpoint:'',aiModel:''}});await none.open();none.press(none.panel().querySelector('[data-tab="translate"]'));await settle(10);
 assert.match(none.panel().textContent,/No translator is set up/);assert.equal(none.byText('Translate all').disabled,true);none.stop();
});

test('"노트로 저장" writes the original and the translation as one child note, only what is translated',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(10);
 f.press(f.byText('Save as note'));await settle(10);assert.equal(f.notes.length,0,'nothing translated yet: nothing written');
 f.press(f.byText('Translate all'));await settle(30);
 f.press(f.byText('Save as note'));await settle(10);
 assert.equal(f.notes.length,1);assert.equal(f.notes[0].id,10);
 assert.match(f.notes[0].html,/<h2>Methods \(p\. 3\)<\/h2><p>Libraries were screened/);assert.match(f.notes[0].html,/<blockquote><p>KO:Libraries/);
 f.stop();
});

test('pressing a row goes to its page; "다시 번역" asks again for that paragraph only',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(10);
 f.press(f.byText('Translate all'));await settle(30);
 const rows=f.panel().querySelectorAll('.sc-ra-row-card');
 f.press(rows[1].querySelector('.sc-ra-row-meta'));await settle();
 assert.equal(f.navs.at(-1).pageIndex,2);assert.ok(f.navs.at(-1).position.rects[0].every(Number.isFinite),'the rectangle is converted to the reader\'s own coordinates');
 f.press(rows[1].querySelector('[data-opens="ai"]'));await settle(20);
 assert.equal(f.requests.filter(r=>/deepl/.test(r.url)&&r.method==='POST').length,2);
 f.stop();
});

test('listening: the toolbar ▶ speaks from the page on screen without opening the panel, follows along on the page and in the list, and credits the listening',async()=>{
 const f=fixture();await f.sync();
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);
 assert.equal(f.panel().hidden,true,'listening does not need the panel: the toolbar ▶ is play/pause');
 assert.deepEqual(f.synth.log.filter(l=>l[0]==='speak').map(l=>l[1]),['Libraries were screened by compartmentalised self-replication.'],'from the page on screen (page 3), body only');
 f.synth.begin();await settle();
 assert.match(f.panel().querySelector('.sc-ra-progress').textContent,/^Sentence \d+\/\d+ · under a minute left · Methods$/,'where, how long is left, and the section last (the part a narrow panel may cut)');
 const marks=f.viewDoc.querySelectorAll('[data-sc-ra-hl]');assert.equal(marks.length,1);
 assert.match(marks[0].parentNode.getAttribute('data-page-number'),/^3$/);
 {
  // The band covers the sentence's 72-of-612 start, with the hair of padding mergeBands() adds around the glyphs.
  const style=marks[0].getAttribute('style'),at=name=>Number((new RegExp(name+':([\\d.]+)%').exec(style)||[])[1]);
  const want=72/612*100;
  assert.ok(at('left')<=want&&at('left')>want-0.5,`the band starts just before 72/612 of the page, not at ${at('left')}%`);
  assert.match(style,/mix-blend-mode:multiply/,'the mark multiplies onto the paper, so the glyphs keep their ink');
 }
 assert.equal(f.navs.length,0,'already on that page and in view: no scrolling');
 assert.equal(f.panel().querySelector('.sc-ra-sentence[aria-current="true"]').textContent,'Libraries were screened by compartmentalised self-replication.');
 f.sessionOf().lastActivity=0;f.synth.finish();f.synth.begin();await settle();
 assert.equal(f.readings.length,1);assert.deepEqual(f.readings[0].location,{attachmentID:11,pageIndex:2,totalPages:10});assert.equal(f.readings[0].item,10);
 f.sessionOf().lastActivity=Date.now();f.synth.finish();await settle();
 assert.equal(f.readings.length,1,'someone touching the reader is already counted by the reading clock');
 f.stop();assert.equal(f.viewDoc.querySelectorAll('[data-sc-ra-hl]').length,0,'the overlay goes with the panel');
});

test('a sentence off screen is scrolled into view directly, not through reader.navigate (no Back entry, no blink); the highlight is an overlay, never an annotation',async()=>{
 const f=fixture();await f.sync();
 const scrolled=[];f.viewDoc.defaultView.Element.prototype.scrollIntoView=function(o){scrolled.push([this.parentNode.getAttribute('data-page-number'),o&&o.block]);};
 const rect=f.viewDoc.defaultView.Element.prototype.getBoundingClientRect;
 f.viewDoc.defaultView.Element.prototype.getBoundingClientRect=function(){return this.parentNode&&this.parentNode.getAttribute&&this.parentNode.getAttribute('data-page-number')==='4'?{top:2000,bottom:2012,left:0,right:10,width:10,height:12}:rect.call(this);};
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);
 f.synth.begin();f.synth.finish();f.synth.begin();f.synth.finish();f.synth.begin();await settle();     // Methods x2, then Results (page 4)
 assert.deepEqual(scrolled,[['4','nearest']]);
 assert.equal(f.navs.length,0,'navigate is kept for explicit jumps');
 assert.equal(f.Z.annotationWrites,undefined);
 f.stop();
});

test('the player bar: play/pause, skip sentence, skip section, rate, voice and the three range choices',async()=>{
 const f=fixture();await f.open();
 f.press(f.byText('Read body only'));await settle(20);f.synth.begin();await settle();
 f.press(f.byText('Next sentence'));await settle();
 assert.equal(f.synth.log.filter(l=>l[0]==='speak').at(-1)[1],'Kinetics were measured at 72 degrees Celsius.');
 f.press(f.byText('Next section'));await settle();
 assert.equal(f.synth.log.filter(l=>l[0]==='speak').at(-1)[1],'Variant M7 retained 80 percent activity after 30 minutes at 95 degrees Celsius.');
 f.press(f.byText('Previous section'));await settle();
 f.press(f.byText('Pause'));await settle();assert.ok(f.synth.log.some(l=>l[0]==='pause'));
 f.press(f.byText('Carry on reading'));await settle();assert.ok(f.synth.log.some(l=>l[0]==='resume'));
 const rate=f.panel().querySelector('input[type="range"]');rate.value='150';rate.dispatchEvent(new f.win.Event('change',{bubbles:true}));await settle();
 assert.equal(f.allSettings.readAloudSpeed,150,'the rate is remembered');
 assert.equal(f.sessionOf().player.state().rate,1.5);
 f.press(f.panel().querySelector('[data-filter="captions"]'));await settle();
 assert.ok(f.sessionOf().player.units().some(u=>u.kind==='caption'));
 f.press(f.panel().querySelector('[data-filter="references"]'));await settle();
 assert.ok(f.sessionOf().player.units().some(u=>u.kind==='reference'));
 f.press(f.panel().querySelector('[data-filter="body"]'));await settle();
 assert.ok(f.sessionOf().player.units().every(u=>u.kind==='body'));
 f.stop();
});

test('the voice menu lists voices for the paper language, remembers the choice, and uses it',async()=>{
 const f=fixture();await f.open();f.press(f.byText('Read body only'));await settle(20);
 const toggle=f.panel().querySelector('[aria-label="Choose a voice"]');f.press(toggle);await settle();
 const items=[...f.panel().querySelectorAll('.sc-ra-menu-item')];
 assert.ok(items.some(i=>/Samantha/.test(i.textContent)));assert.ok(!items.some(i=>/Yuna/.test(i.textContent)),'an English paper is offered English voices');
 f.press(items.find(i=>/Samantha/.test(i.textContent)));await settle();
 assert.equal(f.allSettings.readAloudVoice,'v-en');
 f.stop();
});

test('"왜 건너뛰었나" shows the extraction module\'s own account',async()=>{
 const f=fixture();await f.open();
 const details=f.panel().querySelector('.sc-ra-why');details.open=true;details.dispatchEvent(new f.win.Event('toggle'));await settle(10);
 assert.match(f.panel().querySelector('.sc-ra-pre').textContent,/pages|page/);
 f.stop();
});

test('the last position is remembered and offered as "이어서 듣기" in the next session; it plays from that sentence',async()=>{
 const io=memoryIO();
 const f=fixture({io});await f.open();f.press(f.byText('Read body only'));await settle(20);f.synth.begin();f.synth.finish();f.synth.begin();await settle();
 await new Promise(r=>setTimeout(r,900));f.stop();
 const g=fixture({io});await g.open();await settle(10);
 const resume=g.panel().querySelector('.sc-ra-more .sc-ra-link');assert.equal(resume.hidden,false);assert.match(resume.textContent,/Continue listening · p\. 3/);
 g.press(resume);await settle(20);
 assert.equal(g.synth.log.filter(l=>l[0]==='speak').at(-1)[1],'Kinetics were measured at 72 degrees Celsius.');
 g.stop();
});

test('Alt(Option)+double-click on the page starts reading at the sentence there, only while the panel is open; a plain double-click selects a word as usual',async()=>{
 const f=fixture();await f.sync();
 const page=f.viewDoc.querySelector('.page[data-page-number="3"]');
 page.getBoundingClientRect=()=>({left:0,top:0,width:612,height:792});
 const dbl=(y,altKey)=>{const e=new f.win.Event('dblclick',{bubbles:true});Object.assign(e,{clientX:100,clientY:y,target:page,altKey});page.dispatchEvent(e);};
 dbl(106,true);await settle(20);assert.deepEqual(f.synth.log.filter(l=>l[0]==='speak'),[],'panel closed: a double-click is only a double-click');
 await f.open();
 dbl(122,false);await settle(30);assert.deepEqual(f.synth.log.filter(l=>l[0]==='speak'),[],'a plain double-click is how a word is selected');
 assert.match(f.byText('Read body only').title,/Alt\(Option\)\+double-click/,'the gesture is in the tooltip');
 dbl(122,true);await settle(30);
 assert.equal(f.synth.log.filter(l=>l[0]==='speak').at(-1)[1],'Kinetics were measured at 72 degrees Celsius.');
 f.stop();
});

test('without any voice and without macOS say the player says why instead of staying silent',async()=>{
 const f=fixture({voices:[]});f.Z.isMac=false;await f.open();
 f.press(f.byText('Read body only'));await settle(30);
 assert.match(f.panel().querySelector('.sc-ra-status').textContent,/No voice is available/);
 f.stop();
});

test('without the extraction module the plain text index still reads, summarises and chats (no highlight)',async()=>{
 const saved=globalThis.StyleCustomPaperText;delete globalThis.StyleCustomPaperText;
 try{
  const f=fixture({structCache:false});await f.open();
  f.press(f.byText('Read body only'));await settle(30);
  assert.ok(f.synth.log.some(l=>l[0]==='speak'));
  f.synth.begin();await settle();assert.equal(f.viewDoc.querySelectorAll('[data-sc-ra-hl]').length,0,'no rectangles, no overlay');
  f.stop();
 }finally{globalThis.StyleCustomPaperText=saved;}
});

test('the extraction path reads pdf.js page by page through pageFromPdfjs and caches the structure by file size and time',async()=>{
 const f=fixture({structCache:false});
 const pdfPage=n=>({view:[0,0,612,792],rotate:0,getViewport:()=>({width:612,height:792,rotation:0,scale:1,transform:[1,0,0,-1,0,792]}),
  async getTextContent(){return {items:[{str:'Abstract',transform:[11,0,0,11,72,700],width:50,height:11,fontName:'f1'},{str:'We study polymerases. They are useful.',transform:[10,0,0,10,72,680],width:200,height:10,fontName:'f2'}],styles:{f1:{fontFamily:'sans-serif'},f2:{fontFamily:'serif'}}};},
  async getOperatorList(){return {};},commonObjs:{get:()=>{throw new Error('not loaded');}}});
 f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={pdfDocument:{numPages:2,getPage:async n=>pdfPage(n)}};
 await f.open();f.press(f.byText('Read body only'));await settle(40);
 const cached=JSON.parse(f.fileIO.files.get(f.folder+'1-ATT.struct.json'));
 assert.equal(cached.sig,'1000:5');assert.equal(cached.structured.stats.pages,2);assert.equal(cached.sizes.length,2);assert.deepEqual(cached.sizes[0].transform,[1,0,0,-1,0,792]);
 f.stop();
});

test('the self-check probe measures the panel on an open reader and presses nothing, starts no audio and calls no server',async()=>{
 const f=fixture();await f.sync();
 f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={pdfDocument:{numPages:1,getPage:async()=>({view:[0,0,612,792],rotate:0,
  async getTextContent(){return {items:[{str:'We study polymerases. They are useful.',transform:[10,0,0,10,72,680],width:200,height:10,fontName:'f2'}],styles:{f2:{fontFamily:'serif'}}};},
  async getOperatorList(){return {};},commonObjs:{has:()=>true,get:()=>({name:'Serif'})}})}};
 let clicks=0;for(const b of f.panel().querySelectorAll('button'))b.addEventListener('click',()=>clicks++);
 const out=await f.service.probe(f.reader);
 assert.deepEqual(out.problems,[]);assert.ok(out.checked>40);assert.equal(clicks,0);assert.equal(out.player,'idle');
 assert.deepEqual(f.synth.log,[]);assert.deepEqual(f.requests.filter(r=>r.body),[]);
 assert.equal(f.panel().hidden,true,'put back the way it was');
 // a button that forgot to say what it does is a problem
 const stray=f.doc.createElement('button');stray.textContent='Mystery';f.panel().appendChild(stray);
 const bad=await f.service.probe(f.reader);assert.match(bad.problems.join(' '),/Mystery/);
 // text under 11px, or low contrast, is reported
 Object.defineProperty(f.win,'getComputedStyle',{configurable:true,writable:true,value:()=>({fontSize:'10px',color:'rgb(200,200,200)',backgroundColor:'rgb(255,255,255)',display:'block',visibility:'visible',overflowX:'visible',colorScheme:''})});
 stray.remove();const small=await f.service.probe(f.reader);assert.match(small.problems.join(' '),/under 11px/);assert.match(small.problems.join(' '),/contrast/);
 f.stop();
});

test('even if the panel sat inside the workbench the sweep would press only its view buttons',async()=>{
 const f=fixture();await f.open();
 const wrap=f.doc.createElement('div');wrap.setAttribute('class','sc-body');wrap.appendChild(f.panel().cloneNode(true));f.doc.body.appendChild(wrap);
 const pressed=SelfCheck.safeButtons(wrap);
 assert.ok(pressed.length>0);
 assert.deepEqual(pressed.filter(b=>b.hasAttribute('data-opens')||b.hasAttribute('data-writes')),[]);
 f.stop();
});

test('the panel never builds markup from paper or model text, and never reads an address or a key',()=>{
 const source=fs.readFileSync(new URL('../src/reader-assist.js',import.meta.url),'utf8');
 assert.doesNotMatch(source,/innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
 assert.doesNotMatch(source,/aiKey|deeplApiKey|userEmail|openalexApiKey|citationEmail/,'the panel does not touch credentials; assist.js and paper-translate.js do, and only to send them to their own server');
 const translate=fs.readFileSync(new URL('../src/paper-translate.js',import.meta.url),'utf8');
 assert.doesNotMatch(translate,/email|mailto|userEmail/i);
 const assist=fs.readFileSync(new URL('../src/assist.js',import.meta.url),'utf8');
 assert.doesNotMatch(assist,/userEmail|citationEmail/);
});

// The fixture is a local extraction of one of the library's own PDFs (gitignored), as in paper-text.test.mjs.
const NATURE=new URL('./fixtures/paper-text/nature.json',import.meta.url);
test('a real paper runs through the whole chain: sections, reading order, chunks, a budgeted summary input, paragraphs with 1-based pages',{skip:fs.existsSync(NATURE)?false:'test/fixtures/paper-text/nature.json is absent (a local extraction, gitignored)'},()=>{
 const pages=JSON.parse(fs.readFileSync(NATURE,'utf8')).pages;
 const structured=PT.structure({pages,meta:{}});
 assert.ok(structured.sections.length>=3);
 const units=RA.composeUnits(structured,{},PT);
 assert.ok(units.length>50);assert.ok(units.every(u=>u.kind==='body'&&Number.isInteger(u.page)));
 assert.ok(!units.some(u=>structured.sections[u.sectionIndex].kind==='back'),'back matter is not read by default');
 const withRefs=RA.composeUnits(structured,{captions:true,references:true},PT);
 assert.ok(withRefs.length>units.length);
 const chunks=PC.buildChunks(structured,{pageBase:1});
 assert.ok(chunks.length>10);assert.ok(chunks.every(c=>c.page===null||c.page>=1),'1-based for people');
 const input=PC.summaryInput(structured,{pageBase:1});
 assert.ok(input.chars<=PC.SUMMARY_BUDGET);assert.match(input.text,/\[[^\]]+, p\. \d+\]/);assert.ok(!/p\. 0\b/.test(input.text));
 const top=PC.rank(chunks,'which method was used',{k:6});assert.ok(top.length>=2&&top.length<=7);
 const paragraphs=TR.paragraphsOf(structured,{pageBase:1});
 assert.ok(paragraphs.length>10);assert.ok(paragraphs.every(p=>p.page===null||p.page>=1));
 assert.ok(!paragraphs.some(p=>/^References$/i.test(p.heading)));
 const first=units[0];assert.ok(first.rects.length&&first.rects[0].length===4);
});

/* ---- the runtime defects --------------------------------------------------- */
function secondReader(f){
 const {document:doc,window:win}=parseHTML('<html><head></head><body><div id="split-view"></div></body></html>');
 Object.defineProperty(win,'setTimeout',{value:(fn,ms)=>realSetTimeout(fn,ms),configurable:true,writable:true});
 Object.defineProperty(win,'clearTimeout',{value:id=>realClearTimeout(id),configurable:true,writable:true});
 const frame={document:doc,closed:false,setTimeout:win.setTimeout,speechSynthesis:f.reader._iframeWindow.speechSynthesis,SpeechSynthesisUtterance:f.reader._iframeWindow.SpeechSynthesisUtterance};
 const reader={type:'pdf',itemID:21,tabID:'t2',_window:f.win,_iframeWindow:frame,_internalReader:{_state:{primaryViewStats:{pageIndex:0,pagesCount:10}},_primaryView:{_iframeWindow:{document:parseHTML('<html><body></body></html>').document}}},navigate:async()=>{}};
 const orig=f.Z.Items.get;f.Z.Items.get=id=>id===21?{id:21,key:'ATT2',libraryID:1,parentID:10,getFilePathAsync:async()=>'/lib/ATT2.pdf'}:orig(id);
 f.fileIO.files.set(f.folder+'1-ATT2.struct.json',f.fileIO.files.get(f.folder+'1-ATT.struct.json'));
 return reader;
}

test('extraction never hands pdf.js a chrome object: the viewport is computed from page.view, and fonts are awaited in commonObjs',async()=>{
 const f=fixture({structCache:false});
 let ready=false;
 const pdfPage=()=>({view:[0,0,612,792],rotate:0,
  getViewport(){throw new Error('Permission denied to access property "scale"');},
  async getTextContent(o){if(o!==undefined)throw new Error('a chrome options object reached pdf.js');return {items:[{str:'Abstract',transform:[11,0,0,11,72,700],width:50,height:11,fontName:'f1'},{str:'We study polymerases. They are useful.',transform:[10,0,0,10,72,680],width:200,height:10,fontName:'f2'}],styles:{f1:{fontFamily:'sans-serif'},f2:{fontFamily:'serif'}}};},
  async getOperatorList(){realSetTimeout(()=>{ready=true;},50);return {};},
  commonObjs:{has:()=>ready,get:id=>{if(!ready)throw new Error('not resolved');return {name:id==='f1'?'Helvetica-Bold':'Times',bold:id==='f1'};}}});
 const seen=[];const PTsaved=globalThis.StyleCustomPaperText;
 globalThis.StyleCustomPaperText={...PTsaved,pageFromPdfjs:(i,vp,content,opts)=>{seen.push({vp,fonts:opts.fonts});return PTsaved.pageFromPdfjs(i,vp,content,opts);}};
 try{
  f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={pdfDocument:{numPages:1,getPage:async()=>pdfPage()}};
  await f.open();f.press(f.byText('Read body only'));await settle(80);await new Promise(r=>setTimeout(r,200));
  const cached=JSON.parse(f.fileIO.files.get(f.folder+'1-ATT.struct.json'));
  assert.equal(cached.fallback,false,'pdf.js was read, not the plain-text index');
  assert.deepEqual(seen[0].vp.transform,[1,0,0,-1,0,792]);
  assert.equal(seen[0].fonts.f1.bold,true,'the font that arrived a moment later is used');
  assert.ok(f.synth.log.some(l=>l[0]==='speak'));
 }finally{globalThis.StyleCustomPaperText=PTsaved;f.stop();}
});

test('the follow-along mark is one band per line, pulled onto whole pixels, and the two columns stay apart',()=>{
 const view={width:1000,height:1000};
 const pct=(l,t,w,h)=>({left:l/10,top:t/10,width:w/10,height:h/10});   // pixels of a 1000x1000 page
 // One line in three runs (an italic word in the middle) plus a second line a pixel wider.
 const boxes=[pct(100,100,180,16),pct(282,101,60,18),pct(345,100,155,16),pct(100,124,401,17)];
 const bands=ReaderAssist.mergeBands(boxes,view).map(b=>({
  l:Math.round(b.left/100*view.width),r:Math.round((b.left+b.width)/100*view.width),
  t:Math.round(b.top/100*view.height),h:Math.round(b.height/100*view.height)}));
 assert.equal(bands.length,2,'the runs of a line become one band');
 assert.equal(bands[0].l,bands[1].l,'the left edges land on the same pixel');
 assert.ok(Math.abs(bands[0].r-bands[1].r)<=1,'and so do the right edges');
 assert.equal(bands[0].h,bands[1].h,'both bands take the line height, so the stack is even');
 assert.ok(bands[0].l<=99&&bands[0].r>=501,'the band has a little air around the glyphs');
 assert.ok(bands.every(b=>Number.isInteger(b.l)&&Number.isInteger(b.t)),'whole pixels');
 // The band sits a little below the glyph box, because a font box has more air above the capitals
 // than below the baseline and the highlight otherwise rides high on the words.
 assert.ok(bands[0].t>100&&bands[0].t<=102,`the first band starts just under the glyphs, not at ${bands[0].t}`);

 // A sentence that carries on in the next column: the gutter must not be bridged.
 const twoColumns=ReaderAssist.mergeBands([pct(60,200,240,16),pct(520,200,240,16)],view);
 assert.equal(twoColumns.length,2,'the gutter between two columns is not filled in');

 // Nothing to measure: the boxes come back as they were, never dropped.
 assert.deepEqual(ReaderAssist.mergeBands(boxes,null),boxes);
 assert.deepEqual(ReaderAssist.mergeBands([],view),[]);
});

test('the viewport matrix is pdf.js\'s own for every rotation, and the overlay boxes follow a rotated, zoomed page',()=>{
 assert.deepEqual(ReaderAssist.viewportFor([0,0,612,792],0).transform,[1,0,0,-1,0,792]);
 const r90=ReaderAssist.viewportFor([0,0,612,792],90);assert.deepEqual([r90.width,r90.height],[792,612]);assert.deepEqual(r90.transform,[0,1,1,0,0,0]);
 const r180=ReaderAssist.viewportFor([0,0,612,792],180);assert.deepEqual(r180.transform,[-1,0,0,1,612,0]);
 const size={width:612,height:792,transform:[1,0,0,-1,0,792]};
 const flat=ReaderAssist.overlayBoxes([[72,100,300,12]],size,null)[0];
 assert.ok(Math.abs(flat.left-72/612*100)<1e-9&&Math.abs(flat.top-100/792*100)<1e-9);
 const live=ReaderAssist.viewportFor([0,0,612,792],90,{scale:2});
 const turned=ReaderAssist.overlayBoxes([[72,100,300,12]],size,live)[0];
 // rotated 90°: the line runs down the page; its box is tall and narrow
 assert.ok(turned.height>turned.width,'a horizontal line becomes vertical on a page turned 90 degrees');
 assert.ok(Math.abs(turned.top-72/612*100)<1e-6);
});

test('Zotero\'s own Read Aloud playing: ours offers to stop it instead of fighting it; an interruption becomes a pause with a reason',async()=>{
 const f=fixture();await f.open();
 const core=f.reader._internalReader;let stoppedIt=0;
 core._state.readAloudState={active:true,paused:false};core.toggleReadAloudPopup=open=>{if(open===false){stoppedIt++;core._state.readAloudState={active:false,paused:false};}};
 f.press(f.byText('Read body only'));await settle(20);
 assert.equal(f.synth.log.filter(l=>l[0]==='speak').length,0,'nothing spoken over the other reader');
 const clash=f.panel().querySelector('.sc-ra-clash');assert.equal(clash.hidden,false);
 f.press(f.byText('Stop and start'));await settle(20);
 assert.equal(stoppedIt,1);assert.ok(f.synth.log.some(l=>l[0]==='speak'));
 f.synth.begin();await settle();
 f.synth.cur.onerror({error:'interrupted'});await settle();          // the other speaker cancelled us
 assert.equal(f.sessionOf().player.state().status,'paused');
 assert.match(f.panel().querySelector('.sc-ra-status').textContent,/another read-aloud started/i);
 f.stop();
});

test('only one of our players speaks at a time across readers',async()=>{
 const f=fixture();await f.sync();
 const other=secondReader(f);f.service.sync(f.win,[f.reader,other],'t1');await settle(10);
 const [a,b]=f.service.sessions();
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);f.synth.begin();await settle();
 assert.equal(a.player.state().status,'playing');
 const otherToolbar=parseHTML('<html><body><span></span></body></html>').document;const span=otherToolbar.querySelector('span');
 f.service.mountToolbar({reader:other,doc:otherToolbar,container:span});
 span.querySelector('button[data-sc-btn="listen"]').dispatchEvent(new otherToolbar.defaultView.Event('click'));await settle(20);
 b.player&&b.player.state().status==='playing'||f.synth.begin();await settle();
 assert.equal(a.player.state().status,'paused','starting the other reader paused this one');
 f.stop();
});

test('a reader closed while the text is still loading starts nothing when the text arrives',async()=>{
 const f=fixture();await f.sync();
 let release;const read=f.fileIO.readUTF8;f.fileIO.readUTF8=p=>/struct/.test(p)?new Promise(r=>{release=()=>r(read(p));}):read(p);
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(10);
 f.service.sync(f.win,[],'t1');await settle(5);          // the reader tab closes
 release();await settle(30);
 assert.deepEqual(f.synth.log.filter(l=>l[0]==='speak'),[]);
 f.stop();
});

test('closing the reader cancels a translation in flight; Stop during the first request sends nothing more',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});let cancelled=0;const pending=[];
 f.http.deepl=req=>req.method==='POST'?new Promise(r=>{pending.push(r);req.options.cancellerReceiver(()=>{cancelled++;r({status:0,response:null});});}):null;
 await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('Translate all'));await settle(15);
 assert.equal(f.requests.filter(r=>r.method==='POST'&&/deepl/.test(r.url)).length,1);
 f.service.sync(f.win,[],'t1');await settle(15);
 assert.equal(cancelled,1,'the request was aborted with the reader');
 f.stop();
});

test('the language is fixed per run, and the note carries the translations of the language it names',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});
 f.http.deepl=req=>req.method==='POST'?{status:200,response:{translations:req.body.text.map(x=>({text:req.body.target_lang+':'+x}))}}:null;
 await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('Translate all'));await settle(30);
 f.allPrefs.translateTarget='JA';f.allSettings.translateTarget='JA';
 const s=f.sessionOf();await settle();
 f.press(f.byText('Save as note'));await settle(10);
 assert.equal(f.notes.length,0,'nothing is translated into Japanese yet: no note with Korean under a (JA) title');
 f.allPrefs.translateTarget='KO';
 f.press(f.byText('Save as note'));await settle(10);
 assert.match(f.notes[0].html,/\(KO\)<\/h1>/);assert.match(f.notes[0].html,/KO:DNA polymerases/);assert.doesNotMatch(f.notes[0].html,/JA:/);
 void s;f.stop();
});

test('Stop in the chat cancels that question only; a summary running beside it finishes',async()=>{
 const f=fixture();await f.open();
 const finish={};
 f.aiReplies.push(options=>new Promise(r=>{finish.summary=()=>r({status:200,response:{choices:[{message:{content:'## Summary\nDone.'}}]}});options.cancellerReceiver(()=>{finish.summaryCancelled=true;});}));
 f.aiReplies.push(options=>new Promise(r=>{options.cancellerReceiver(()=>{finish.chatCancelled=true;r({status:0,response:null});});}));
 f.press(f.byText('Make summary'));await settle(10);
 typeText(f,'Anything?');f.press(f.byText('Send'));await settle(10);
 f.press(f.byText('Stop'));await settle(10);
 assert.equal(finish.chatCancelled,true);assert.notEqual(finish.summaryCancelled,true,'the summary was not touched');
 finish.summary();await settle(20);
 assert.match(f.panel().querySelector('.sc-ra-summary').textContent,/Done\./);
 f.stop();
});

test('a replaced PDF starts summary, chat and translations over; the same file keeps them',async()=>{
 const io=memoryIO();
 const f=fixture({io});await f.open();f.aiReplies.push('## Summary\nOld file.');f.press(f.byText('Make summary'));await settle(20);
 await new Promise(r=>setTimeout(r,900));f.stop();
 const same=fixture({io});await same.open();await settle(10);assert.match(same.panel().textContent,/Old file\./);same.stop();
 const stat=io.stat;io.stat=async p=>p==='/lib/ATT.pdf'?{size:2222,lastModified:9}:stat(p);
 const g=fixture({io});await g.open();await settle(10);
 assert.doesNotMatch(g.panel().textContent,/Old file\./,'a summary of the old file is not shown for the new one');
 g.stop();
});

test('the selection popup offers "여기서부터 듣기", which starts at the selected sentence',async()=>{
 const f=fixture();await f.sync();
 let node=null;f.service.selectionPopup({reader:f.reader,doc:f.doc,params:{annotation:{position:{pageIndex:2,rects:[[80,792-128,200,792-116]]}}},append:n=>{node=n;}});
 assert.ok(node);assert.equal(node.textContent,'Listen from here');assert.equal(node.getAttribute('data-opens'),'audio');
 node.dispatchEvent(new f.win.Event('click'));await settle(30);
 assert.equal(f.synth.log.filter(l=>l[0]==='speak').at(-1)[1],'Kinetics were measured at 72 degrees Celsius.');
 f.stop();
});

test('the probe writes nothing: no structure file, no remembered tab, no translation prepared, no summary by itself',async()=>{
 const f=fixture({structCache:false,settings:{aiSummaryOnOpen:true},runtimeState:{readerAssist:{tab:'translate'}}});
 f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={pdfDocument:{numPages:1,getPage:async()=>({view:[0,0,612,792],rotate:0,
  async getTextContent(){return {items:[{str:'We study polymerases. They are useful.',transform:[10,0,0,10,72,680],width:200,height:10,fontName:'f2'}],styles:{}};},async getOperatorList(){return {};},commonObjs:{has:()=>true,get:()=>null}})}};
 const writes=[];const w=f.fileIO.writeUTF8;f.fileIO.writeUTF8=async(p,text)=>{writes.push(p);return w(p,text);};
 const probing=f.service.probe(f.reader);
 for(let i=0;i<3;i++){f.service.sync(f.win,[f.reader],'t1');await settle(5);}
 const out=await probing;
 assert.equal(out.extraction.fallback,false);assert.ok(out.extraction.rects>0);
 assert.deepEqual(writes.filter(p=>/struct/.test(p)),[],'no .struct written');
 assert.equal(f.runtime.cache.readerAssist.tab,'translate','the remembered tab is unchanged');
 assert.deepEqual(f.requests.filter(r=>r.body),[],'no summary started during the probe');
 f.stop();
});

test('a 429 from DeepL says "in a moment", not a daily quota; the AI translator shows its token cost first',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});f.http.deepl=req=>req.method==='POST'?{status:429,response:{}}:null;
 await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 const s=f.sessionOf();s.tr.service.translateAll=async()=>({provider:'deepl',done:0,total:3,stopped:'rate',error:Object.assign(new Error('DeepL에 요청이 잠시 몰렸습니다. 잠시 후 다시 시도하세요.'),{code:'rate',status:429,own:true})});
 f.press(f.byText('Translate all'));await settle(20);
 assert.match(f.panel().querySelector('.sc-ra-tr [role="status"]').textContent,/in a moment/);
 assert.doesNotMatch(f.panel().textContent,/daily|midnight/i);
 f.stop();
 const g=fixture();await g.open();g.press(g.panel().querySelector('[data-tab="translate"]'));await settle(15);
 assert.match(g.panel().textContent,/Tokens to and from the AI server: about [\d,]+/);
 g.stop();
});

test('an unreadable text layer says so and reads, summarises and chats from Zotero\'s full-text index',async()=>{
 const f=fixture({structCache:false});
 f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={pdfDocument:{numPages:1,getPage:async()=>({view:[0,0,612,792],rotate:0,async getTextContent(){return {items:[],styles:{}};},async getOperatorList(){return {};},commonObjs:{has:()=>true,get:()=>null}})}};
 const PTsaved=globalThis.StyleCustomPaperText;globalThis.StyleCustomPaperText={...PTsaved,structure:a=>({...PTsaved.structure(a),sections:[],stats:{unreadable:true}})};
 try{
  await f.open();f.press(f.byText('Read body only'));await settle(60);
  assert.match(f.panel().textContent,/text layer is broken/);
  assert.ok(f.synth.log.some(l=>l[0]==='speak'&&/Plain text/.test(l[1])),'read from the full-text index');
 }finally{globalThis.StyleCustomPaperText=PTsaved;f.stop();}
});

test('the cache keeps extracted text for at most N papers, least recently used first, keeps each paper\'s saved work, and drops papers whose item is gone',async()=>{
 const f=fixture();await f.sync();
 const io=f.fileIO;io.getChildren=async()=>[...io.files.keys()];
 const times={};io.stat=async p=>({size:10,lastModified:times[p]||1});
 const add=(name,t)=>{for(const k of ['struct','state']){const p=f.folder+name+'.'+k+'.json';io.files.set(p,'{}');times[p]=t;}};
 add('1-AAAAAAAA',5);add('1-BBBBBBBB',9);add('1-GONEGONE',7);
 f.Z.Items.getByLibraryAndKey=(lib,key)=>key==='GONEGONE'?false:{id:1};
 await f.service.pruneCache({maxPapers:2});
 const left=[...io.files.keys()].map(p=>p.replace(f.folder,''));
 assert.ok(!left.some(p=>p.startsWith('1-GONEGONE')),'deleted item');
 assert.ok(left.some(p=>p.startsWith('1-ATT')),'the open paper stays');
 assert.ok(left.some(p=>p.startsWith('1-BBBBBBBB')));assert.ok(!left.includes('1-AAAAAAAA.struct.json'),'the least recently used extraction goes');
 assert.ok(left.includes('1-AAAAAAAA.state.json'),'its summary, conversation, translations and listening position stay');
 await f.service.pruneCache({maxPapers:2,maxStates:1});
 assert.ok(![...io.files.keys()].includes(f.folder+'1-AAAAAAAA.state.json'),'saved work has its own (much larger) bound, least recently used first');
 assert.ok([...io.files.keys()].includes(f.folder+'1-BBBBBBBB.state.json'));
 f.stop();
});

test('after the reader reloads its viewer document, the listeners follow the new one',async()=>{
 const f=fixture();await f.open();
 const fresh=parseHTML('<html><body><div class="page" data-page-number="3"></div></body></html>').document;
 f.reader._internalReader._primaryView._iframeWindow.document=fresh;
 await f.sync();
 const page=fresh.querySelector('.page');page.getBoundingClientRect=()=>({left:0,top:0,width:612,height:792});
 const e=new fresh.defaultView.Event('dblclick',{bubbles:true});Object.assign(e,{clientX:100,clientY:122,altKey:true});page.dispatchEvent(e);await settle(30);
 assert.ok(f.synth.log.some(l=>l[0]==='speak'));
 f.stop();
});

test('the panel takes its own column: the PDF view ends where it begins, folds to a rail, resizes within 280 px and half the reader, and closing restores the view',async()=>{
 const f=fixture();
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1200,configurable:true});
 const split=f.doc.querySelector('#split-view');split.style.setProperty('inset-inline-end','0px');
 let resized=0;const view=f.reader._internalReader._primaryView._iframeWindow;view.Event=f.win.Event;view.dispatchEvent=e=>{if(e.type==='resize')resized++;};
 const pv={currentScaleValue:'page-width',sets:0};view.PDFViewerApplication={pdfViewer:new Proxy(pv,{set(o,k,v){if(k==='currentScaleValue')o.sets++;o[k]=v;return true;}})};
 await f.open();await new Promise(r=>setTimeout(r,10));
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'372px');
 assert.ok(resized>=1&&pv.sets>=1,'pdf.js is told to fit the page width again');
 f.press(f.byText('Fold the panel'));await settle();
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'52px');assert.equal(f.panel().getAttribute('data-collapsed'),'true');
 assert.equal(f.runtime.cache.readerAssist.collapsed,true,'remembered');
 f.press(f.byText('Expand the panel'));await settle();
 const handle=f.panel().querySelector('.sc-ra-resizer');
 const key=k=>{const e=new f.win.Event('keydown');e.key=k;handle.dispatchEvent(e);};
 for(let i=0;i<40;i++)key('ArrowLeft');
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'600px','at most half the reader');
 for(let i=0;i<60;i++)key('ArrowRight');
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'280px','at least 280 px');
 assert.equal(f.runtime.cache.readerAssist.width,280);
 f.press(f.byText('Close panel'));await settle();
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'0px','the original value comes back');
 f.stop();
});

test('the remembered tab is drawn as soon as the panel opens, even if the toolbar button died', async()=>{
 const f=fixture({runtimeState:{readerAssist:{tab:'listen'}}});await f.sync();
 f.sessionOf().toolbarState={panel:{setAttribute(){throw new Error("can't access dead object");}}};
 f.press(f.container.querySelector('button[data-sc-btn="panel"]'));await settle();
 assert.equal(f.panel().querySelector('[data-tab="listen"]').getAttribute('aria-selected'),'true');
 assert.equal(f.panel().querySelector('[data-pane="listen"]').hidden,false);
 f.stop();
});

test('a re-render (zoom, rotation) that empties the page gets the highlight back, sized from the live viewport',async()=>{
 const f=fixture();
 const handlers={};const bus={on:(n,fn)=>{(handlers[n]||=[]).push(fn);},off:(n,fn)=>{handlers[n]=(handlers[n]||[]).filter(x=>x!==fn);}};
 let viewport={width:1224,height:1584,transform:[2,0,0,-2,0,1584]};
 f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={eventBus:bus,pdfViewer:{getPageView:()=>({viewport})}};
 await f.sync();
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);f.synth.begin();await settle();
 const page=f.viewDoc.querySelector('.page[data-page-number="3"]');
 assert.equal(page.querySelectorAll('[data-sc-ra-hl]').length,1);
 for(const m of [...page.querySelectorAll('[data-sc-ra-hl]')])m.remove();          // PDFPageView.reset
 viewport={width:1584,height:1224,transform:[0,2,2,0,0,0]};                          // turned 90 degrees
 for(const fn of handlers.pagerendered||[])fn({pageNumber:3});
 const mark=page.querySelector('[data-sc-ra-hl]');assert.ok(mark,'the mark is back');
 const h=Number(/height:([\d.]+)%/.exec(mark.getAttribute('style'))[1]),w=Number(/width:([\d.]+)%/.exec(mark.getAttribute('style'))[1]);
 assert.ok(h>w,'a line on a turned page is tall and narrow');
 assert.equal(f.navs.length,0);
 f.stop();assert.equal((handlers.pagerendered||[]).length,0,'the listener goes with the panel');
});

/* A page turn is the moment the mark is most likely to be lost: the page the voice has moved onto may
   not be built yet, and pdf.js empties a page as it renders it, taking anything drawn on it along. */
test('a sentence on a page the viewer has not built takes the reader there, and the mark survives the render',async()=>{
 const f=fixture();
 const handlers={};const bus={on:(n,fn)=>{(handlers[n]||=[]).push(fn);},off:(n,fn)=>{handlers[n]=(handlers[n]||[]).filter(x=>x!==fn);}};
 const viewport={width:1224,height:1584,transform:[2,0,0,-2,0,1584]};
 f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={eventBus:bus,pdfViewer:{getPageView:()=>({viewport})}};
 await f.sync();
 // The page the voice is about to read is not in the viewer document at all.
 const page=f.viewDoc.querySelector('.page[data-page-number="3"]');page.remove();
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);f.synth.begin();await settle();
 assert.equal(f.viewDoc.querySelectorAll('[data-sc-ra-hl]').length,0,'nothing to draw on');
 assert.equal(f.navs.at(-1)&&f.navs.at(-1).pageIndex,2,'so the reader is sent to that page to build it');
 const before=f.navs.length;
 for(const fn of handlers.pagerendered||[])fn({pageNumber:3});
 assert.equal(f.navs.length,before,'and it is not sent there over and over');

 // Built now: the render event draws the mark that could not be drawn before.
 f.viewDoc.body.appendChild(page);
 for(const fn of handlers.pagerendered||[])fn({pageNumber:3});
 assert.equal(page.querySelectorAll('[data-sc-ra-hl]').length,1,'the mark lands on the page once it exists');
 f.stop();
});

test('a render that empties the page without telling anyone still gets the mark back',async()=>{
 const f=fixture();await f.sync();
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);f.synth.begin();await settle();
 const page=f.viewDoc.querySelector('.page[data-page-number="3"]');
 assert.equal(page.querySelectorAll('[data-sc-ra-hl]').length,1);
 // PDFPageView.reset(), with no event bus to tell chrome about it.
 for(const m of [...page.querySelectorAll('[data-sc-ra-hl]')])m.remove();
 await new Promise(r=>setTimeout(r,300));
 assert.equal(page.querySelectorAll('[data-sc-ra-hl]').length,1,'the mark is put back without waiting for the next sentence');
 f.stop();
});

/* ---- 0.59.24 runtime fixes ------------------------------------------------- */
/* Zotero 9.0.6 reader.js, copied: utilities isTextBox(), and the parts of FocusManager._handleKeyDown and
   KeyboardManager._handleKeyDown that act on a plain key. Both are window listeners in the CAPTURE phase,
   registered when the reader starts, so they run before any listener of ours on the panel. */
const isTextBox=node=>['INPUT'].includes(node.nodeName)&&node.type==='text'||node.getAttribute('contenteditable')==='true';
function nativeKeydown(event,{readAloudActive=false}={}){
 const did=[];const key=event.key===' '?'Space':event.key;const target=event.target;
 if(event.key==='Tab'){did.push('tabToGroup');event.preventDefault();}
 if(!((target.closest('.outline-view')||target.closest('input[type="range"]'))&&['ArrowLeft','ArrowRight'].includes(event.key))){
  if(['ArrowRight','ArrowDown'].includes(event.key)&&!target.closest('[contenteditable], input[type="text"], .preview-popup')){did.push('tabToItem');event.preventDefault();}
  else if(['ArrowLeft','ArrowUp'].includes(event.key)&&!target.closest('[contenteditable], input[type="text"], .preview-popup')){did.push('tabToItem(back)');event.preventDefault();}
 }
 if(!isTextBox(target)){
  if(key==='r'||key==='l'){did.push('startReadAloudAtPosition');event.preventDefault();}
  else if(readAloudActive&&!target.matches('button, select')){if(key==='Space'||key.startsWith('Arrow')){did.push('readAloud '+key);event.preventDefault();}}
 }
 return did;
}
/* Window capture first, then the event at its target (where the panel's own keydown listener sits). */
function typeKey(f,node,key,props={}){
 const e=new f.win.Event('keydown',{bubbles:true,cancelable:true});Object.assign(e,{key,...props});
 Object.defineProperty(e,'target',{value:node,configurable:true});
 const native=nativeKeydown(e,props);
 node.dispatchEvent(e);
 return {native,prevented:e.defaultPrevented};
}
test('typing in the chat box is typing: r, l, arrows and Space never reach Zotero\'s shortcuts (its real isTextBox and capture order)',async()=>{
 const f=fixture();await f.open();
 const input=inputOf(f);
 assert.equal(input.getAttribute('contenteditable'),'true');assert.ok(isTextBox(input),'Zotero counts it as a text box');
 for(const node of f.panel().querySelectorAll('textarea,input:not([type]),input[type="text"],input[type="search"],[contenteditable]'))assert.ok(isTextBox(node),node.outerHTML.slice(0,60));
 for(const key of ['r','l','ArrowLeft','ArrowRight','ArrowUp','ArrowDown',' ']){
  const out=typeKey(f,input,key,{readAloudActive:true});
  assert.deepEqual(out.native,[],`"${key}" is left to the text box`);assert.equal(out.prevented,false);
 }
 typeText(f,'Why 95 C?');
 typeKey(f,input,'Enter');await settle(20);
 assert.equal(f.requests.filter(r=>r.body).length,1,'Enter still sends');
 assert.equal(input.textContent,'','and empties the box');
 f.stop();
});
test('pasting into the chat box inserts plain text only',async()=>{
 const f=fixture();await f.open();
 const input=inputOf(f);let inserted=null;f.doc.execCommand=(cmd,ui,value)=>{if(cmd==='insertText'){inserted=value;input.textContent+=value;return true;}return false;};
 const e=new f.win.Event('paste',{bubbles:true,cancelable:true});e.clipboardData={getData:type=>type==='text/plain'?'plain words':'<b>bold</b>'};
 input.dispatchEvent(e);
 assert.equal(e.defaultPrevented,true);assert.equal(inserted,'plain words');assert.equal(input.querySelector('b'),null);
 f.stop();
});
test('Tab moves through the panel with Zotero\'s FocusManager: visible groups carry data-tabstop, their items tabindex=-1',async()=>{
 const f=fixture();await f.open();
 const visible=n=>!n.closest('[hidden]');
 const check=(least=4)=>{
  const groups=[...f.panel().querySelectorAll('[data-tabstop]')];
  assert.ok(groups.length>=least,'several groups: '+groups.length);
  for(const g of groups){assert.ok(visible(g),'a hidden group is not a tab stop: '+g.className);
   assert.ok(g.hasAttribute('tabindex')||[...g.querySelectorAll('[tabindex="-1"]')].some(visible),'the group has something to focus: '+g.className);}
  for(const n of f.panel().querySelectorAll('[tabindex="-1"]'))assert.ok(visible(n),'no hidden item is reachable: '+n.className);
  return groups;
 };
 const ask=check();assert.ok(ask.some(g=>g.querySelector('.sc-ra-input')),'the composer is a group');
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(10);
 const tr=check();assert.ok(!tr.some(g=>g.querySelector('.sc-ra-input')),'the ask tab\'s groups leave with it');
 f.press(f.byText('Fold the panel'));await settle();
 const rail=check(1);assert.ok(rail.every(g=>g.closest('.sc-ra-rail')),'folded: only the rail');
 let node=null;f.service.selectionPopup({reader:f.reader,doc:f.doc,params:{annotation:{position:{pageIndex:2,rects:[[80,664,200,676]]}}},append:n=>{node=n;}});
 assert.equal(node.getAttribute('data-tabstop'),'1','the popup button is its own tab stop, like "Add to note"');
 f.stop();
});

test('Stop during the chat\'s text extraction: no AI request is sent afterwards',async()=>{
 const f=fixture();await f.sync();
 let release;const read=f.fileIO.readUTF8;f.fileIO.readUTF8=p=>/struct/.test(p)?new Promise(r=>{release=()=>r(read(p));}):read(p);
 f.press(f.container.querySelector('button[data-sc-btn="panel"]'));await settle(10);
 typeText(f,'Anything?');f.press(f.byText('Send'));await settle(5);
 assert.equal(f.byText('Stop').hidden,false,'Stop shows at once');
 f.press(f.byText('Stop'));await settle(5);
 release&&release();await settle(30);
 assert.deepEqual(f.requests.filter(r=>r.body),[],'nothing sent after Stop');
 assert.equal(inputOf(f).textContent,'Anything?','the question is put back');
 f.stop();
});
test('Stop during DeepL\'s usage lookup: the answer arrives, and no translation is sent',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});let answer;
 f.http.deepl=req=>req.method==='GET'?new Promise(r=>{answer=()=>r({status:200,response:{character_count:5,character_limit:500000}});}):null;
 await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('Translate all'));await settle(10);
 const trStop=()=>f.byText('Stop',f.panel().querySelector('.sc-ra-tr'));
 assert.equal(trStop().hidden,false,'Stop shows while the usage is asked');
 f.press(trStop());await settle(5);
 answer();await settle(30);
 assert.equal(f.requests.filter(r=>r.method==='POST'&&/deepl/.test(r.url)).length,0,'no POST after Stop');
 assert.equal(f.byText('Translate all').disabled,false,'the buttons come back');
 f.stop();
});
test('"다시 번역" is a job like the others: Stop shows while it runs and ends it',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});
 await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('Translate all'));await settle(30);
 let cancelled=0;f.http.deepl=req=>req.method==='POST'?new Promise(r=>{req.options.cancellerReceiver(()=>{cancelled++;r({status:0,response:null});});}):null;
 const row=f.panel().querySelectorAll('.sc-ra-row-card')[1];
 f.press(row.querySelector('[data-opens="ai"]'));await settle(10);
 const trStop=()=>f.byText('Stop',f.panel().querySelector('.sc-ra-tr'));
 assert.equal(trStop().hidden,false);assert.equal(f.byText('Translate all').disabled,true,'one job at a time');
 f.press(trStop());await settle(15);
 assert.equal(cancelled,1);assert.equal(trStop().hidden,true);
 assert.match(f.panel().querySelectorAll('.sc-ra-row-card')[1].textContent,/KO:Libraries/,'the earlier translation stays');
 f.stop();
});

test('"다른 번역기로 이어서" sends only the unfinished paragraphs of this language, and every paragraph names its translator',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});
 await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('From this page'));await settle(30);           // Methods and Results by DeepL
 f.http.deepl=req=>req.method==='POST'?{status:456,response:{}}:null;
 f.press(f.byText('Translate all'));await settle(30);
 assert.equal(f.byText('Continue with another translator').hidden,false);
 f.aiReplies.push(options=>{const user=JSON.parse(options.body).messages[1].content;const content=user.trim().startsWith('[')?JSON.stringify(JSON.parse(user).map(p=>'AI:'+p.text)):'AI:'+user;return {status:200,response:{choices:[{message:{content}}]}};});
 f.press(f.byText('Continue with another translator'));await settle(30);
 const ai=f.requests.filter(r=>r.body&&r.body.messages);
 assert.equal(ai.length,1);
 const body=ai[0].body.messages[1].content;
 const sent=body.trim().startsWith('[')?JSON.parse(body).map(p=>p.text):[body];
 assert.deepEqual(sent,['DNA polymerases drive PCR. Thermal stability limits cycling speed.'],'only the paragraph DeepL had not done');
 const rows=[...f.panel().querySelectorAll('.sc-ra-row-card')];
 assert.deepEqual(rows.map(r=>r.getAttribute('data-provider')),['ai','deepl','deepl']);
 assert.match(f.panel().querySelector('.sc-ra-tr').textContent,/AI · paragraphs 1, DeepL Free · paragraphs 2–3/);
 f.press(f.byText('Save as note'));await settle(10);
 assert.match(f.notes[0].html,/AI · paragraphs 1, DeepL Free · paragraphs 2–3/);assert.match(f.notes[0].html,/<em>DeepL Free<\/em>/);
 f.stop();
});

test('R19 "다른 번역기로 이어서" after "이 쪽만 번역" carries on with that page only, in the language that run was in',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});
 await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.http.deepl=req=>req.method==='POST'?{status:456,response:{}}:null;
 f.press(f.byText('This page only'));await settle(30);
 assert.equal(f.byText('Continue with another translator').hidden,false);
 f.aiReplies.push(options=>{const user=JSON.parse(options.body).messages[1].content;const content=user.trim().startsWith('[')?JSON.stringify(JSON.parse(user).map(p=>'AI:'+p.text)):'AI:'+user;return {status:200,response:{choices:[{message:{content}}]}};});
 f.press(f.byText('Continue with another translator'));await settle(30);
 const ai=f.requests.filter(r=>r.body&&r.body.messages);
 assert.equal(ai.length,1);
 const body=ai[0].body.messages[1].content;
 const sent=body.trim().startsWith('[')?JSON.parse(body).map(p=>p.text):[body];
 assert.deepEqual(sent,['Libraries were screened by compartmentalised self-replication. Kinetics were measured at 72 C.'],'the page asked for, not the rest of the paper');
 f.stop();
});

test('a summary is filed under the model, server, language and prompt it was asked with, even if the model changes before it returns',async()=>{
 const f=fixture();await f.open();let finish;
 f.aiReplies.push(()=>new Promise(r=>{finish=()=>r({status:200,response:{choices:[{message:{content:'## Summary\nMade by m1.'}}]}});}));
 f.press(f.byText('Make summary'));await settle(10);
 f.allPrefs.aiModel='m2';
 finish();await settle(20);
 const entries=Object.entries(f.sessionOf().data.summary);
 assert.equal(entries.length,1);
 const [key,entry]=entries[0];
 assert.match(key,/^m1\|English\|/,'the key is m1, frozen at the start: '+key);assert.equal(entry.model,'m1');
 assert.ok(entry.endpoint&&entry.rev,'endpoint and prompt revision are in the record');
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(5);f.press(f.panel().querySelector('[data-tab="ask"]'));await settle(5);
 assert.doesNotMatch(f.panel().querySelector('.sc-ra-summary').textContent,/Made by m1/,'under m2 there is no current summary');
 f.allPrefs.aiModel='m1';f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(5);f.press(f.panel().querySelector('[data-tab="ask"]'));await settle(5);
 assert.match(f.panel().querySelector('.sc-ra-summary').textContent,/Made by m1/);
 f.stop();
});
test('a chat answer is written to the conversation it was asked in, with the model it was asked of',async()=>{
 const f=fixture();await f.open();let finish;
 f.aiReplies.push(()=>new Promise(r=>{finish=()=>r({status:200,response:{choices:[{message:{content:'Late answer.'}}]}});}));
 typeText(f,'Question?');f.press(f.byText('Send'));await settle(10);
 f.allPrefs.aiModel='m2';f.press(f.byText('Clear conversation'));await settle(5);
 finish();await settle(20);
 assert.equal(f.sessionOf().data.chat.length,0,'the cleared conversation does not get the old answer');
 typeText(f,'Again?');f.aiReplies.push('Fresh.');f.press(f.byText('Send'));await settle(20);
 const last=f.sessionOf().data.chat.at(-1);assert.equal(last.model,'m2');
 f.stop();
});
test('after a model change, an AI translation made with the old model is not shown as current',async()=>{
 const f=fixture();await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(10);
 f.aiReplies.push(options=>{const user=JSON.parse(options.body).messages[1].content;return {status:200,response:{choices:[{message:{content:JSON.stringify(JSON.parse(user).map(p=>'AI:'+p.text))}}]}};});
 f.press(f.byText('Translate all'));await settle(30);
 assert.equal(f.panel().querySelectorAll('.sc-ra-row-card[data-state="done"]').length,3);
 f.allPrefs.aiModel='m2';
 f.press(f.panel().querySelector('[data-tab="ask"]'));await settle(5);f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(10);
 assert.equal(f.panel().querySelectorAll('.sc-ra-row-card[data-state="done"]').length,0,'none is current under m2');
 assert.doesNotMatch(f.panel().querySelector('.sc-ra-rows').textContent,/AI:DNA/);
 f.stop();
});

test('the paper is fitted to the room the view really has, not to the width pdf.js still thinks it has',async()=>{
 /* What the reader saw: the panel opens, the view's column narrows under it, and the paper does not move — the
    page keeps the size it had for the whole window and its outer edge is cut off at the panel. Zotero lays the
    view's iframe out again from its own ResizeObserver, and pdf.js's container reports the old width until it
    has; measured there alone, a page that no longer fits is found to fit and nothing is refitted. */
 const f=fixture();
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1920,configurable:true});
 const split=f.doc.querySelector('#split-view');split.style.setProperty('inset-inline-end','0px');
 const inset=()=>Number(String(split.style.getPropertyValue('inset-inline-end')).replace('px',''))||0;
 const room=()=>1920-171-inset();                                  // 171 px of reader sidebar, then the view
 split.getBoundingClientRect=()=>({left:171,right:1920-inset(),top:41,bottom:941,width:room(),height:900});
 const view=f.core._primaryView;
 view._container={get clientWidth(){return room();}};
 view._iframe={style:{width:'100%'},getBoundingClientRect:()=>({left:171,right:1920-inset(),top:41,bottom:941,width:room(),height:900})};
 let pinned=0;view._resizeIframeImmediate=()=>{pinned++;};
 // A page that fills the full view at a set zoom, in a pdf.js container that keeps reporting that full width.
 const pv={currentScaleValue:'1.63',currentScale:1.63,container:{clientWidth:1749,scrollLeft:0,
  querySelector:sel=>sel==='.page'?{getBoundingClientRect:()=>{const w=1403*(pv.currentScale/1.63);return {left:0,right:w,top:0,bottom:1000,width:w,height:1000};}}:null}};
 const win=view._iframeWindow;win.PDFViewerApplication={pdfViewer:pv};win.Event=f.win.Event;win.dispatchEvent=()=>{};
 await f.open();await new Promise(r=>setTimeout(r,200));
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'372px','the view gives up its column');
 assert.equal(pv.container.clientWidth,1749,'pdf.js still reports the full width: that is the number not to believe');
 assert.ok(pinned>=1,"the view's iframe is told to follow its container even though its own box already matched");
 const want=1.63*(room()-24)/1403;
 assert.ok(Math.abs(pv.currentScale-want)<1e-6,`zoom ${pv.currentScale} should be ${want}`);
 assert.ok(1403*(pv.currentScale/1.63)<=room(),'the page fits beside the panel');
 f.press(f.byText('Close panel'));await new Promise(r=>setTimeout(r,200));
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'0px');
 assert.equal(pv.currentScaleValue,'1.63','closing puts the zoom back');
 f.stop();
});

/* A preprint in the extraction module's shape: eight pages of text, then the figures one to a page
   after the references, which is what bioRxiv, medRxiv and arXiv all do. Pages from zero. */
const preprint=()=>({title:'Retron defence across genomes',abstract:'We mapped retrons.',
 sections:[
  {heading:'Introduction',level:1,page:0,kind:'body',paragraphs:[para(0,'Retrons defend bacteria against phage.','We mapped the operon (Fig. 1a) across 300 genomes.')]},
  {heading:'Results',level:1,page:2,kind:'body',paragraphs:[para(2,'Activity rose with temperature, as Fig. 2 shows.','The variants behaved the same way.')]},
  {heading:'Discussion',level:1,page:5,kind:'body',paragraphs:[para(5,'This leaves the mechanism open.')]},
  {heading:'References',level:'back',page:7,kind:'back',paragraphs:[para(7,'Seo H. 2019. Something, see Fig. 9 therein.')]}],
 captions:[
  {kind:'figure',label:'Figure 1',text:'Figure 1. The operon.',page:9},
  {kind:'figure',label:'Figure 2',text:'Figure 2. Activity against temperature.',page:10},
  {kind:'figure',label:'Figure 3',text:'Figure 3. Variants.',page:11}],
 references:[{text:'Seo H. 2019.',page:7}],footnotes:[],
 skipped:{headers:[],footers:[],pageNumbers:[],equations:[],tables:[],other:[]},stats:{pages:12}});

test('뷰어가 늦게 떠도 본문 링크는 살아 있다 — 밑줄만 그려지고 눌리지 않던 자리',async()=>{
 /* The adversarial review found this and the reader had already felt it: the links were DRAWN from
    pagerendered but WIRED from a single timer 1.5 s after the session was ready. A viewer that
    finishes loading after that — a background tab, a cold start, a PDF that asked for a password, a
    reload — got the blue underlines and no listener, so every one of them was dead. */
 const f=fixture();
 const view=f.core._primaryView;
 const late=view._iframeWindow;
 view._iframeWindow=null;                       // viewer.html has not loaded yet
 await f.sync();
 await new Promise(r=>setTimeout(r,1900));      // past LINKS_AFTER, with no viewer document to wire to
 assert.equal(f.sessionOf().figClick,null,'nothing to wire to yet');

 view._iframeWindow=late;                        // now it loads
 f.service.sync(f.win,[f.reader],'t1');
 await settle(20);
 assert.ok(f.sessionOf().figClick,'the viewer appearing is what wires the links');

 const page=f.viewDoc.querySelector('.page[data-page-number="1"]');
 const link=f.viewDoc.createElement('div');link.setAttribute('data-sc-ra-fig','1');page.appendChild(link);
 link.dispatchEvent(new f.viewDoc.defaultView.Event('click',{bubbles:true}));
 await settle(20);
 assert.equal(f.doc.querySelector('.sc-fig').hidden,false,'and pressing one opens the figure');
 f.stop();
});

test('그림 링크는 pointerup에서 답한다 — Zotero가 먼저 페이지를 끌고 가기 전에',async()=>{
 /* Zotero's own PDF view listens for pointerup on the viewer's WINDOW and navigates the reader to
    whatever it finds under the pointer (reader.js: PDFView._init / _handlePointerUp). A bubble
    listener on the window is the last thing a pointerup reaches, so a capture listener on the
    document is the first: answer there, stop the event, and the paper stays where the reader left
    it. A link that waited for `click` would be answered after the reader had already scrolled away. */
 const f=fixture();
 await f.sync();
 await new Promise(r=>setTimeout(r,1900));
 const page=f.viewDoc.querySelector('.page[data-page-number="1"]');
 const link=f.viewDoc.createElement('div');link.setAttribute('data-sc-ra-fig','1');page.appendChild(link);

 const up=new f.viewDoc.defaultView.Event('pointerup',{bubbles:true,cancelable:true});
 link.dispatchEvent(up);
 await settle(20);
 assert.equal(f.doc.querySelector('.sc-fig').hidden,false,'pointerup alone opened the figure');
 assert.equal(up.defaultPrevented,true,'and the event was taken, so Zotero does not navigate on it');

 // The click that follows the same press must not do the whole thing over again.
 const label=f.doc.querySelector('.sc-fig-label').textContent;
 const click=new f.viewDoc.defaultView.Event('click',{bubbles:true,cancelable:true});
 link.dispatchEvent(click);
 await settle(20);
 assert.equal(click.defaultPrevented,true,'the click of the same press is swallowed');
 assert.equal(f.doc.querySelector('.sc-fig-label').textContent,label,'and nothing was done twice');
 f.stop();
});

test('셀프체크가 누르는 방식도 진짜 손가락과 같다 — click만 보내면 안 깨지는 쪽만 본다',async()=>{
 /* The live check's own press (diagnose().pressLink) sent a bare `click`. That is the one event
    Zotero's PDF view does not act on, so the check was green on a build where the real gesture —
    pointerup, which Zotero answers first by navigating away — was broken. It presses the way a
    finger does now, and reports whether the event was taken. */
 const f=fixture();
 await f.sync();
 await new Promise(r=>setTimeout(r,1900));
 const page=f.viewDoc.querySelector('.page[data-page-number="1"]');
 const link=f.viewDoc.createElement('div');link.setAttribute('data-sc-ra-fig','1');page.appendChild(link);

 // Zotero's own listener: pointerup on the viewer's WINDOW, in the bubble phase (reader.js PDFView._init).
 let zoteroSaw=0;
 f.viewDoc.defaultView.addEventListener('pointerup',()=>{zoteroSaw++;});

 const diag=f.service.diagnose(f.reader,{fresh:false});
 const pressed=diag.pressLink(1);
 await settle(20);
 assert.ok(pressed&&pressed.pressed,'the link was found and pressed');
 assert.equal(pressed.way,'pointerup','pressed with the event Zotero acts on, not click');
 /* The options must reach the constructor as a CONTENT object: a chrome dictionary across an Xray
    shows it nothing, and the event comes out bubbling but not cancelable, so preventDefault() does
    nothing and the probe reports a leak that is its own. */
 assert.equal(pressed.cancelable,true,'the probe\u2019s own event can be cancelled, or it cannot judge a leak');
 assert.equal(pressed.taken,true,'and the press was taken, so Zotero does not navigate on it');
 /* The answer that decides whether the paper scrolls away: Zotero listens on the viewer's WINDOW in
    the bubble phase, so what matters is that the press never gets there. */
 assert.equal(pressed.reachedWindow,false,'the press was stopped before the viewer window');
 assert.equal(zoteroSaw,0,'Zotero\u2019s own window listener never saw it');
 assert.equal(f.doc.querySelector('.sc-fig').hidden,false,'the figure opened');
 assert.equal(diag.pressLink(99),false,'a figure with no link on the page says so');
 diag.release();
 f.stop();
});

test('본문의 그림 링크를 누르면 패널을 열지 않아도 그 그림이 왼쪽에 뜬다',async()=>{
 /* The reader pointed at "(Fig. 1B)" in the text and nothing happened: "본문에 링크 바로 해서 그림
    바로보이게 해야 편하지". The figure window used to be reachable only through a button inside the
    panel, so for a reader who never opens the panel the whole feature did not exist. The links are
    laid on the page itself, a moment after the paper opens, with no panel involved.

    linkedom has no Range.getClientRects, so the box a mention gets is stood in for here; where the
    box goes is arithmetic checked in reader-figures.test.mjs. What is checked here is what happens
    when one is pressed — the part that can silently do nothing. */
 const f=fixture();
 await f.sync();
 assert.equal(f.panel().hidden,true,'the panel is not open, and is not going to be');
 // The links are laid a moment after the paper, so opening it comes first.
 await new Promise(r=>setTimeout(r,1900));
 const session=f.sessionOf();
 assert.equal((session.figures||[]).length,1,'the paper’s one figure was found without the panel');
 assert.equal(session.figures[0].label,'Figure 1');

 const page=f.viewDoc.querySelector('.page[data-page-number="1"]');
 const link=f.viewDoc.createElement('div');
 link.setAttribute('data-sc-ra-fig','1');
 page.appendChild(link);
 link.dispatchEvent(new f.viewDoc.defaultView.Event('click',{bubbles:true}));
 await settle(30);

 const pane=f.doc.querySelector('.sc-fig');
 assert.equal(pane.hidden,false,'pressing a figure in the text opens the figure window');
 assert.equal(f.doc.querySelector('.sc-fig-label').textContent,'Figure 1');
 assert.equal(session.figFollow,false,'pressing one names the figure, so it stops following the page');
 // And the paper gives up a column for it rather than being covered by it.
 const split=f.doc.querySelector('#split-view');
 assert.notEqual(split.style.getPropertyValue('margin-inline-start'),'','the view made room on its left');
 f.stop();
});

test('이 논문에 없는 그림 번호는 링크가 되지 않는다',async()=>{
 /* A reference list says "see Fig. 9 therein" about someone else's paper. A link to a figure this
    paper does not have would open nothing, which is worse than not being a link. */
 const f=fixture();
 await f.sync();
 await new Promise(r=>setTimeout(r,1900));
 const session=f.sessionOf();
 const page=f.viewDoc.querySelector('.page[data-page-number="1"]');
 const link=f.viewDoc.createElement('div');
 link.setAttribute('data-sc-ra-fig','9');
 page.appendChild(link);
 link.dispatchEvent(new f.viewDoc.defaultView.Event('click',{bubbles:true}));
 await settle(20);
 assert.equal(f.doc.querySelector('.sc-fig').hidden,true,'nothing opened for a figure that is not there');
 assert.ok(!session.figOpen);
 f.stop();
});

test('프리프린트의 그림을 본문 왼쪽에 띄워 같이 본다 — 읽고 있는 쪽이 말하는 그림으로',async()=>{
 /* A journal typesets a figure beside the paragraph that mentions it. bioRxiv does not: it puts
    every figure after the references, so reading page 3 and wanting Figure 2 means scrolling eight
    pages away, looking, and finding the sentence again. The reader asked for the figure to stand on
    the LEFT of the text and be read with it.

    Two things have to be true for that to be worth anything. The figure has to be the one the page
    being read is talking about — page 3 says "as Fig. 2 shows", so Figure 2, which is physically on
    page 11, not Figure 1. And the pane has to take a column rather than lie over the text, which is
    the whole complaint this panel was fixed for at the other end. */
 const f=fixture({structured:preprint()});
 const split=f.doc.querySelector('#split-view');
 await f.open();
 assert.equal(split.style.getPropertyValue('margin-inline-start'),'','no figure column until one is asked for');
 const pane=f.doc.querySelector('.sc-fig');
 assert.ok(pane,'the pane is built with the panel');
 assert.equal(pane.hidden,true,'and starts out of the way');

 f.press(f.sessionOf().ui.figureBtn);
 await settle(20);
 assert.equal(pane.hidden,false,'the figure window is up');
 const width=Number(String(split.style.getPropertyValue('margin-inline-start')).replace('px',''));
 assert.ok(width>=260,`the view gives up a column of ${width}px at its start`);
 assert.equal(String(pane.style.getPropertyValue('--sc-fig-w')),width+'px','the pane is exactly that column');
 assert.equal(f.doc.querySelector('.sc-fig-label').textContent,'Figure 2',
  'the figure the page being read is talking about, not the first one in the paper');
 assert.match(f.doc.querySelector('.sc-fig-caption').textContent,/Activity against temperature/,
  'the legend comes with it: that is most of what a figure says');

 // Stepping by hand, and the step stops asking the text what to show.
 const head=[...f.doc.querySelectorAll('.sc-fig-head button')];
 const [prev,next]=head;
 f.press(next);await settle(10);
 assert.equal(f.doc.querySelector('.sc-fig-label').textContent,'Figure 3');
 assert.equal(f.sessionOf().figFollow,false,'stepping by hand is a choice, and it is kept');
 f.press(prev);await settle(10);
 assert.equal(f.doc.querySelector('.sc-fig-label').textContent,'Figure 2');
 f.press(prev);await settle(10);
 assert.equal(f.doc.querySelector('.sc-fig-label').textContent,'Figure 1');
 f.press(prev);await settle(10);
 assert.equal(f.doc.querySelector('.sc-fig-label').textContent,'Figure 1','the first stays the first');

 // Closed: the column goes back to the paper.
 f.press(head[head.length-1]);
 await settle(20);
 assert.equal(pane.hidden,true);
 assert.equal(split.style.getPropertyValue('margin-inline-start'),'','the paper has its column back');
 f.stop();
});

test('그림 창과 오른쪽 패널이 함께 열려도 본문에 360px는 남는다',async()=>{
 /* Two columns, one at each end. Neither may take the paper's last 360 px, and the one asked for
    second is the one that gives way — the figure window is sized against what the panel already
    has, and the panel is sized again against what the figure window took. */
 const f=fixture({structured:preprint()});
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1100,configurable:true});
 const split=f.doc.querySelector('#split-view');
 split.getBoundingClientRect=()=>({left:0,right:1100,top:41,bottom:941,width:1100,height:900});
 await f.open();
 f.press(f.sessionOf().ui.figureBtn);
 await settle(20);
 const fig=Number(String(split.style.getPropertyValue('margin-inline-start')).replace('px',''))||0;
 const panel=Number(String(split.style.getPropertyValue('inset-inline-end')).replace('px',''))||0;
 assert.ok(fig>0&&panel>0,`both columns are there (figure ${fig}, panel ${panel})`);
 assert.ok(1100-fig-panel>=360,`the paper keeps ${1100-fig-panel}px, which is at least 360`);
 f.stop();
});

test('아이프레임에 우리가 남긴 픽셀 폭은 남지 않는다 — Zotero가 다시 재 주지 못해도',async()=>{
 /* The live self-check found the view stuck at 1146px of a 1740px reader after the panel had closed
    and its inset had been put back. Zotero sets that iframe to a PIXEL width, and a pixel width
    measured for one column outlives the column.

    What this panel can promise is only this much: it never LEAVES one. The inline width is cleared
    before Zotero is asked to set it, so when Zotero sets it the number is the current one — and
    when Zotero cannot be asked at all, the iframe is left on reader.css's width:100%, which follows
    its container by itself. That second case is the one a test can hold, because the first is
    Zotero's own arithmetic and a fake of it is always right by construction. */
 const f=fixture();
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1920,configurable:true});
 const split=f.doc.querySelector('#split-view');split.style.setProperty('inset-inline-end','0px');
 const inset=()=>Number(String(split.style.getPropertyValue('inset-inline-end')).replace('px',''))||0;
 const room=()=>1920-180-inset();
 split.getBoundingClientRect=()=>({left:180,right:1920-inset(),top:41,bottom:1012,width:room(),height:971});
 const view=f.core._primaryView;
 view._container={get clientWidth(){return room();},get clientHeight(){return 971;}};
 // An iframe already pinned at a width measured for a column that no longer exists.
 const style={width:'1146px',height:'971px',removeProperty(k){delete this[k];},setProperty(k,v){this[k]=v;}};
 view._iframe={style,getBoundingClientRect:()=>({left:180,right:1920-inset(),top:41,bottom:1012,width:room(),height:971})};
 // This Zotero has no such method — an older build, or one that renamed it.
 view._resizeIframeImmediate=undefined;
 const win=view._iframeWindow;win.Event=f.win.Event;win.dispatchEvent=()=>{};

 await f.open();await new Promise(r=>setTimeout(r,1200));
 assert.equal(inset(),372,'the panel took its column');
 assert.equal(style.width,undefined,'the stale pin is gone, so the iframe is back on width:100%');
 f.press(f.byText('Close panel'));await new Promise(r=>setTimeout(r,1200));
 assert.equal(inset(),0,'the inset is back');
 assert.equal(style.width,undefined,'and nothing of ours was left pinned on it');
 f.stop();
});

test('패널이 열리면 본문이 좁아진 폭 안에서 가운데로 간다',async()=>{
 /* What the reader asked for, in their own words: the right panel slides out, the left column narrows
    by that much, "그 안에서 중간으로 가야지" — the paper goes to the middle of what is left.

    Bringing the zoom down is not centring, and it is not always available: a page wider than its column
    cannot be centred by pdf.js at all. The page carries margin:auto, which centres a page that FITS and
    does nothing for one that overflows; the reader is then shown whichever edge the horizontal scroll
    was at — the left one, with the rest of the line running off under the panel, which is what the
    reader called 가린다. At a named zoom there is no scale for this panel to bring down either, pdf.js
    owns that. So the middle of the page is put over the middle of the column by hand.

    A landscape figure page in a paper whose first page is portrait is exactly this: pdf.js fits the
    width of the page it was asked about and the wide one still runs over. */
 const f=fixture();
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1920,configurable:true});
 const split=f.doc.querySelector('#split-view');split.style.setProperty('inset-inline-end','0px');
 const inset=()=>Number(String(split.style.getPropertyValue('inset-inline-end')).replace('px',''))||0;
 const room=()=>1920-171-inset();                                  // 171 px of reader sidebar, then the view
 split.getBoundingClientRect=()=>({left:171,right:1920-inset(),top:41,bottom:941,width:room(),height:900});
 const view=f.core._primaryView;
 view._container={get clientWidth(){return room();}};
 view._iframe={style:{width:'100%'},getBoundingClientRect:()=>({left:171,right:1920-inset(),top:41,bottom:941,width:room(),height:900})};
 view._resizeIframeImmediate=()=>{};
 const WIDE=2400;   // the landscape page, which overflows the column whatever the column is here
 const pv={currentScaleValue:'page-width',currentScale:1,container:{
  get clientWidth(){return room();},
  get scrollWidth(){return Math.max(room(),WIDE);},
  scrollLeft:0,
  querySelector:sel=>sel==='.page'?{getBoundingClientRect:()=>({left:0,right:WIDE,top:0,bottom:1000,width:WIDE,height:1000})}:null}};
 const win=view._iframeWindow;win.PDFViewerApplication={pdfViewer:pv};win.Event=f.win.Event;win.dispatchEvent=()=>{};

 await f.open();await new Promise(r=>setTimeout(r,1200));
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'372px','the column gives up its 372');
 const over=pv.container.scrollWidth-pv.container.clientWidth;
 assert.ok(over>0,'this page still does not fit, which is the case centring is for');
 assert.equal(pv.container.scrollLeft,Math.round(over/2),
  `the paper sits in the middle of its column: ${pv.container.scrollLeft} of ${over}`);

 // Closing gives the column back, and the paper is put in the middle of the wider one.
 f.press(f.byText('Close panel'));await new Promise(r=>setTimeout(r,1200));
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'0px');
 const back=pv.container.scrollWidth-pv.container.clientWidth;
 assert.equal(pv.container.scrollLeft,Math.round(back/2),'and in the middle of it again once it is back');
 f.stop();
});

test('가운데로 보내는 일은 이 패널이 폭을 바꿀 때만 한다 — 읽는 사람이 옆으로 밀어 둔 자리는 그대로',async()=>{
 /* A reader who has scrolled sideways to look at the right-hand edge of a figure has put the paper
    where they want it. Centring runs off a width of OURS changing, so a panel standing still never
    moves the paper: the scroll is the reader's, and only the column is this panel's. */
 const f=fixture();
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1920,configurable:true});
 const split=f.doc.querySelector('#split-view');split.style.setProperty('inset-inline-end','0px');
 const view=f.core._primaryView;
 view._container={clientWidth:1377};
 view._iframe={style:{width:'100%'},getBoundingClientRect:()=>({left:171,right:1548,top:41,bottom:941,width:1377,height:900})};
 view._resizeIframeImmediate=()=>{};
 const pv={currentScaleValue:'page-width',currentScale:1,container:{clientWidth:1377,scrollWidth:2000,scrollLeft:0,
  querySelector:sel=>sel==='.page'?{getBoundingClientRect:()=>({left:0,right:1300,top:0,bottom:1000,width:1300,height:1000})}:null}};
 const win=view._iframeWindow;win.PDFViewerApplication={pdfViewer:pv};win.Event=f.win.Event;win.dispatchEvent=()=>{};
 await f.open();
 // Every pass of the settle this panel schedules has had its moment before the reader touches anything.
 await new Promise(r=>setTimeout(r,1400));
 pv.container.scrollLeft=640;
 await new Promise(r=>setTimeout(r,800));
 assert.equal(pv.container.scrollLeft,640,'nothing moved it: this panel changed no width');
 f.stop();
});

test('a narrow reader with the sidebar open keeps 360 px for the PDF: the panel narrows, folds to the rail, and comes back when there is room',async()=>{
 const f=fixture();const html=f.doc.documentElement,split=f.doc.querySelector('#split-view');
 let width=900;Object.defineProperty(html,'clientWidth',{get:()=>width,configurable:true});
 split.getBoundingClientRect=()=>({left:240,right:width,top:41,bottom:800,width:width-240,height:759});
 await f.open();
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'300px','900 - 240 sidebar - 360 for the PDF');
 width=500;await f.sync();
 assert.equal(f.panel().getAttribute('data-collapsed'),'true','no room: the rail');assert.equal(split.style.getPropertyValue('inset-inline-end'),'52px');
 assert.notEqual(f.runtime.cache.readerAssist.collapsed,true,'not remembered as the user\'s choice');
 width=1400;await f.sync();
 assert.equal(f.panel().getAttribute('data-collapsed'),'false','room again: open as before');assert.equal(split.style.getPropertyValue('inset-inline-end'),'372px');
 f.stop();
});

test('Zotero\'s Read Aloud playing in another reader: the clash names it and stops that reader, not this one',async()=>{
 const f=fixture();await f.sync();
 const other=secondReader(f);f.Z.Reader._readers.push(other);f.service.sync(f.win,[f.reader,other],'t1');await settle(10);
 let stoppedA=0,stoppedB=0;
 f.reader._internalReader.toggleReadAloudPopup=open=>{if(open===false)stoppedA++;};
 other._internalReader._state.readAloudState={active:true,paused:false};
 other._internalReader.toggleReadAloudPopup=open=>{if(open===false){stoppedB++;other._internalReader._state.readAloudState={active:false,paused:false};}};
 await f.open();
 f.press(f.byText('Read body only'));await settle(20);
 const clash=f.panel().querySelector('.sc-ra-clash');assert.equal(clash.hidden,false);
 assert.match(clash.textContent,/Another read-aloud is playing\. Stop it and start\?/);
 f.press(f.byText('Stop and start'));await settle(20);
 assert.equal(stoppedB,1,'the reader that was playing');assert.equal(stoppedA,0,'not ours');
 assert.ok(f.synth.log.some(l=>l[0]==='speak'));
 f.stop();
});

test('Alt+double-click on a page the reader has turned 90° reads the sentence under the pointer; the split view\'s second pane works too',async()=>{
 const f=fixture();
 const live=ReaderAssist.viewportFor([0,0,612,792],90,{scale:1});
 const primary=f.reader._internalReader._primaryView._iframeWindow;
 primary.PDFViewerApplication={pdfViewer:{getPageView:()=>({viewport:live})}};
 await f.open();
 const page=f.viewDoc.querySelector('.page[data-page-number="3"]');
 page.getBoundingClientRect=()=>({left:0,top:0,width:live.width,height:live.height});
 // 'Kinetics were measured at 72 C.' is at [72,116,300,12] in the extraction's (unturned) page space.
 const [a,b,c,d,e,g]=live.transform,ux=100,uy=792-122;
 const at={x:a*ux+c*uy+e,y:b*ux+d*uy+g};
 const dbl=(doc,node,x,y)=>{const ev=new doc.defaultView.Event('dblclick',{bubbles:true});Object.assign(ev,{clientX:x,clientY:y,altKey:true});Object.defineProperty(ev,'target',{value:node});node.dispatchEvent(ev);};
 dbl(f.viewDoc,page,at.x,at.y);await settle(30);
 assert.equal(f.synth.log.filter(l=>l[0]==='speak').at(-1)?.[1],'Kinetics were measured at 72 degrees Celsius.');
 // the second pane of a split view
 const second=parseHTML('<html><body><div class="page" data-page-number="4"></div></body></html>');
 f.reader._internalReader._secondaryView={_iframeWindow:{document:second.document,PDFViewerApplication:{pdfViewer:{getPageView:()=>({viewport:ReaderAssist.viewportFor([0,0,612,792],0)})}}}};
 await f.sync();
 const p4=second.document.querySelector('.page');p4.getBoundingClientRect=()=>({left:0,top:0,width:612,height:792});
 f.synth.log.length=0;
 dbl(second.document,p4,100,106);await settle(30);
 assert.equal(f.synth.log.filter(l=>l[0]==='speak').at(-1)?.[1],'Variant M7 retained 80 percent activity after 30 minutes at 95 degrees Celsius.');
 f.stop();
});

test('stop() cancels the cache clean-up timer, and a timer that fires anyway does nothing',async()=>{
 const f=fixture();const timers=[];const cleared=[];
 const setT=f.win.setTimeout;f.win.setTimeout=(fn,ms)=>{if(ms===60000){timers.push(fn);return 'prune';}return setT(fn,ms);};
 const clearT=f.win.clearTimeout;f.win.clearTimeout=id=>{cleared.push(id);return clearT(id);};
 let listed=0;f.fileIO.getChildren=async()=>{listed++;return [];};
 await f.sync();assert.equal(timers.length,1);
 f.stop();
 assert.ok(cleared.includes('prune'),'the timer is cleared');
 timers[0]();await settle();assert.equal(listed,0,'and its callback does nothing after stop');
});
test('a drag on the panel edge ends when the pointer capture is lost or the window blurs',async()=>{
 const f=fixture();Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1200,configurable:true});
 await f.open();
 const handle=f.panel().querySelector('.sc-ra-resizer'),split=f.doc.querySelector('#split-view');
 const fire=(node,type,props={})=>{const e=new f.win.Event(type,{bubbles:true});Object.assign(e,props);node.dispatchEvent(e);};
 fire(handle,'pointerdown',{button:0,clientX:800,pointerId:1});fire(handle,'pointermove',{clientX:780});
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'392px');
 fire(handle,'lostpointercapture',{pointerId:1});fire(handle,'pointermove',{clientX:700});
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'392px','no drag after the capture is gone');
 fire(handle,'pointerdown',{button:0,clientX:800,pointerId:2});fire(f.win,'blur');fire(handle,'pointermove',{clientX:700});
 assert.equal(split.style.getPropertyValue('inset-inline-end'),'392px','no drag after a blur');
 f.stop();
});

test('the probe and the live check never touch a cache file\'s time, and audio that was already playing is not blamed on the probe',async()=>{
 const f=fixture();const touched=[];f.fileIO.setModificationTime=async p=>{touched.push(p);};
 f.fileIO.files.set(f.folder+'1-ATT.state.json',JSON.stringify({v:1,summary:{},chat:[],tr:{}}));
 f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={pdfDocument:{numPages:1,getPage:async()=>({view:[0,0,612,792],rotate:0,
  async getTextContent(){return {items:[{str:'We study polymerases.',transform:[10,0,0,10,72,680],width:200,height:10,fontName:'f2'}],styles:{}};},async getOperatorList(){return {};},commonObjs:{has:()=>true,get:()=>null}})}};
 const out=await f.service.probe(f.reader);await settle(10);
 assert.deepEqual(touched,[],'probe on a reader without a panel');
 f.stop();
 const g=fixture();const t2=[];g.fileIO.setModificationTime=async p=>{t2.push(p);};
 const handle=g.service.diagnose(g.reader,{fresh:false});await handle.ready();await settle(10);
 assert.deepEqual(t2,[],'the live check on the user\'s reader');handle.release();g.stop();
 // already playing before the probe
 const h=fixture();await h.sync();h.press(h.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);h.synth.begin();await settle();
 assert.equal(h.sessionOf().player.state().status,'playing');
 const again=await h.service.probe(h.reader);
 assert.doesNotMatch(again.problems.join(' '),/probe started audio/);
 h.stop();void out;
});

test('wording: skipped content, the figure chip, and the plain-text banner',async()=>{
 const f=fixture();await f.open();
 assert.match(f.panel().querySelector('.sc-ra-why summary').textContent,/^Skipped content$/);
 assert.ok([...f.panel().querySelectorAll('.sc-ra-chip')].some(b=>b.textContent.trim()==='Explain this figure'));
 assert.match(f.panel().querySelector('.sc-ra-banner').textContent,/Using the plain text Zotero extracted/);
 assert.doesNotMatch(fs.readFileSync(new URL('../src/reader-assist.js',import.meta.url),'utf8'),/이라 무료|무료\)|\(free\)|so free/,'a model on this Mac is not called free');
 f.stop();
});

/* ---- 0.59.24 live check: Xray wrappers and listener options ------------------------------------
   In Zotero, reader._internalReader is a waived content object, so the viewer document reached through it is
   content: a chrome options dictionary handed to its addEventListener cannot be read there (capture comes out
   false), while what a chrome await gets back from a content promise is an Xray that hides pdf.js's methods. */
function xray(real){return {wrappedJSObject:real};}         // methods and fields visible only once waived
function contentTarget(doc){
 // a content document: an options object from chrome reads as opaque, so only a boolean capture is honoured
 const reg=new Set();const key=(t,fn,c)=>t+'|'+c+'|'+(fn.__id||(fn.__id=Math.random()));
 const add=doc.addEventListener.bind(doc),remove=doc.removeEventListener.bind(doc);
 doc.addEventListener=(t,fn,o)=>{const c=o===true;reg.add(key(t,fn,c));add(t,fn,c);};
 doc.removeEventListener=(t,fn,o)=>{const c=o===true;reg.delete(key(t,fn,c));remove(t,fn,c);};
 return reg;
}
test('pdf.js reached through Xray wrappers: pages, text and fonts are read once waived, and copied into plain objects',async()=>{
 const f=fixture({structCache:false});
 const realPage={view:[0,0,612,792],rotate:0,
  getTextContent:async()=>xray({items:[{str:'We study polymerases. They are useful.',transform:[10,0,0,10,72,680],width:200,height:10,fontName:'f2'}],styles:{f2:{fontFamily:'serif'}}}),
  getOperatorList:async()=>({}),commonObjs:xray({has:()=>true,get:()=>xray({name:'Serif-Bold',bold:true})})};
 const page={wrappedJSObject:realPage};                       // no getTextContent until waived
 f.reader._internalReader._primaryView._iframeWindow.PDFViewerApplication={pdfDocument:{numPages:1,getPage:async()=>page}};
 const handle=f.service.diagnose(f.reader,{fresh:true});
 const got=await handle.readPages([1]);
 assert.equal(got.pages.length,1);assert.equal(got.fonts.named,1,'the font was named through commonObjs');
 const out=await f.service.probe(f.reader);
 assert.equal(out.extraction.fallback,false,out.extraction.error);assert.ok(out.extraction.sentences>0);
 handle.release();f.stop();
});
test('every listener on the reader and viewer documents is removed on destroy, also where a content document ignores a chrome options object',async()=>{
 const f=fixture();
 const view=contentTarget(f.viewDoc),readerDoc=contentTarget(f.doc);
 const second=parseHTML('<html><body></body></html>').document;const sreg=contentTarget(second);
 f.reader._internalReader._secondaryView={_iframeWindow:{document:second}};
 await f.open();
 assert.ok(view.size>=5&&readerDoc.size>=6&&sreg.size>=5,`${view.size}/${readerDoc.size}/${sreg.size} registered`);
 f.stop();
 assert.deepEqual([...view],[],'viewer document');assert.deepEqual([...readerDoc],[],'reader document');assert.deepEqual([...sreg],[],'second pane');
});

/* ---- round 1 (2026-10-06): everyday convenience ------------------------------------------------- */
const keyDown=(f,target,code,props={})=>{
 const win=target.ownerDocument&&target.ownerDocument.defaultView||f.win;
 const e=new (win.Event||f.win.Event)('keydown',{bubbles:true,cancelable:true});
 Object.assign(e,{code,key:props.key||'˚',altKey:true,shiftKey:true,ctrlKey:false,metaKey:false,repeat:false,isComposing:false,...props});
 target.dispatchEvent(e);return e;
};
const spoken=f=>f.synth.log.filter(l=>l[0]==='speak').map(l=>l[1]);

test('keys: Option+Shift+K plays and pauses from the PDF with the panel closed, J and L step a sentence once playing; nothing in a text box, and no key Zotero uses',async()=>{
 const f=fixture();await f.sync();
 const page=f.viewDoc.querySelector('.page[data-page-number="3"]');
 let e=keyDown(f,page,'KeyL');await settle(10);
 assert.deepEqual(spoken(f),[],'the sentence keys wait for the player');assert.equal(e.defaultPrevented,false);
 e=keyDown(f,page,'KeyK');await settle(20);
 assert.equal(e.defaultPrevented,true,'taken, so nothing else acts on it');
 assert.deepEqual(spoken(f),['Libraries were screened by compartmentalised self-replication.'],'from the page on screen, like the toolbar ▶');
 assert.equal(f.panel().hidden,true,'the panel stays closed');
 f.synth.begin();await settle();
 keyDown(f,page,'KeyL');await settle(10);assert.equal(spoken(f).at(-1),'Kinetics were measured at 72 degrees Celsius.');
 keyDown(f,page,'KeyJ');await settle(10);assert.equal(spoken(f).at(-1),'Libraries were screened by compartmentalised self-replication.');
 f.synth.begin();await settle();
 keyDown(f,f.doc.body,'KeyK');await settle(10);
 assert.equal(f.sessionOf().player.state().status,'paused','heard on the reader document too');
 // The question box is typing, whatever the modifiers.
 await f.open();const input=f.panel().querySelector('.sc-ra-input');
 e=keyDown(f,input,'KeyK');await settle(10);assert.equal(e.defaultPrevented,false);assert.equal(f.sessionOf().player.state().status,'paused');
 // Zotero's keys stay Zotero's: R/L, H, S, digits, Space and Alt+arrows, Cmd/Ctrl chords.
 const target={nodeName:'DIV',getAttribute:()=>null};
 const of=props=>ReaderAssist.shortcutOf({target,altKey:false,shiftKey:false,ctrlKey:false,metaKey:false,...props});
 for(const props of [{code:'KeyR',key:'r'},{code:'KeyL',key:'l'},{code:'Space',key:' '},{code:'KeyK',altKey:true},{code:'KeyK',shiftKey:true},{code:'ArrowLeft',altKey:true},{code:'ArrowRight',altKey:true,shiftKey:true},{code:'KeyK',altKey:true,shiftKey:true,metaKey:true},{code:'KeyK',altKey:true,shiftKey:true,ctrlKey:true},{code:'KeyK',altKey:true,shiftKey:true,isComposing:true},{code:'KeyK',altKey:true,shiftKey:true,repeat:true}])assert.equal(of(props),null,JSON.stringify(props));
 assert.equal(of({code:'KeyK',altKey:true,shiftKey:true}),'toggle');assert.equal(of({code:'KeyJ',altKey:true,shiftKey:true}),'prev');assert.equal(of({code:'KeyL',altKey:true,shiftKey:true}),'next');
 assert.equal(ReaderAssist.shortcutOf({code:'KeyK',altKey:true,shiftKey:true,target:{nodeName:'INPUT',getAttribute:()=>null}}),null);
 // Said where people look: the buttons' tooltips and the sentence list.
 assert.match(f.byText('Next sentence').title,/\(⌥⇧L\)$/);assert.equal(f.byText('Next sentence').getAttribute('aria-keyshortcuts'),'Alt+Shift+L','the ARIA form of the same key');
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 assert.match(f.panel().querySelector('.sc-ra-listen .sc-ra-note').textContent,/Keys: ⌥⇧K play or pause, ⌥⇧J back a sentence, ⌥⇧L forward a sentence\./);
 f.stop();
 assert.equal(keyDown(f,page,'KeyK').defaultPrevented,false,'gone with the panel');
});

test('which account answered: the bridge\'s Claude or, when Claude could not, ChatGPT is named on the summary and on the answer',async()=>{
 const f=fixture();
 const real=f.runtime.assist;let provider='claude';
 f.runtime.assist={...real,available:()=>true,status:()=>({available:true,source:'bridge',provider,label:'x'})};
 await f.open();
 assert.match(f.panel().querySelector('.sc-ra-summary .sc-ra-note').textContent,/^Nothing is sent until you press it · Claude account \(this Mac\)\./);
 provider='codex';f.aiReplies.push('## Summary\nShort.');
 f.press(f.byText('Make summary'));await settle(20);
 const note=f.panel().querySelector('.sc-ra-summary .sc-ra-note').textContent;
 assert.match(note,/^ChatGPT account \(this Mac\) · /);assert.match(note,/Claude could not answer, so the ChatGPT account answered instead/);
 f.aiReplies.push('By ChatGPT.');typeText(f,'Who?');f.press(f.byText('Send'));await settle(20);
 assert.match(f.panel().querySelector('.sc-ra-msg-assistant .sc-ra-msg-by').textContent,/ChatGPT account answered instead/);
 provider='claude';f.aiReplies.push('By Claude.');typeText(f,'And now?');f.press(f.byText('Send'));await settle(20);
 const answers=f.panel().querySelectorAll('.sc-ra-msg-assistant');
 assert.equal(answers[1].querySelector('.sc-ra-msg-by'),null,'Claude answering is the ordinary case: nothing extra');
 assert.equal(f.sessionOf().data.chat[1].by,'codex','kept with the answer');
 f.stop();
});

test('long answers: an older one folds with "Show more", the newest stays open; an answer or the summary goes into a child note, escaped',async()=>{
 const f=fixture();await f.open();
 const long=n=>'## Point '+n+'\n- **'+n+'** <b>not markup</b>\n'+('word '.repeat(220));
 for(const n of [1,2]){f.aiReplies.push(long(n));typeText(f,'Question '+n);f.press(f.byText('Send'));await settle(20);}
 let answers=f.panel().querySelectorAll('.sc-ra-msg-assistant');
 assert.equal(answers[0].getAttribute('data-folded'),'true');assert.equal(answers[1].getAttribute('data-folded'),'false');
 const more=[...answers[0].querySelectorAll('button')].find(b=>b.textContent==='Show more');assert.ok(more);assert.equal(more.getAttribute('data-safe'),'view');
 f.press(more);await settle();
 assert.equal(answers[0].getAttribute('data-folded'),'false');assert.equal(more.textContent,'Show less');
 f.aiReplies.push('Short.');typeText(f,'Question 3');f.press(f.byText('Send'));await settle(20);
 answers=f.panel().querySelectorAll('.sc-ra-msg-assistant');
 assert.equal(answers[0].getAttribute('data-folded'),'false','unfolded by hand stays unfolded');assert.equal(answers[1].getAttribute('data-folded'),'true','the one that is no longer newest folds');
 assert.equal(answers[2].hasAttribute('data-folded'),false,'a short answer has nothing to fold');
 const save=answers[1].querySelector('[data-writes="note"]');assert.ok(save);assert.equal(save.getAttribute('aria-label'),'Save as a child note');
 f.press(save);await settle(10);
 assert.equal(f.notes.length,1);assert.equal(f.notes[0].id,10,'a child of the paper');
 const html=f.notes[0].html;
 assert.match(html,/^<div><h1>AI answer — Thermostable polymerase evolution<\/h1><p><strong>Q\.<\/strong> Question 2<\/p><h2>Point 2<\/h2><ul><li><strong>2<\/strong> &lt;b&gt;not markup&lt;\/b&gt;<\/li><\/ul>/);
 assert.match(html,/<p><em>m1 · \d{4}-\d\d-\d\d<\/em><\/p><\/div>$/,'the model it was asked of, and the date');
 f.aiReplies.push('## Summary\nIt works.');f.press(f.byText('Make summary'));await settle(20);
 f.press(f.panel().querySelector('.sc-ra-summary [data-writes="note"]'));await settle(10);
 assert.match(f.notes[1].html,/^<div><h1>AI summary — Thermostable polymerase evolution<\/h1><h2>Summary<\/h2><p>It works\.<\/p>/);
 assert.match(f.panel().querySelector('.sc-ra-status').textContent,/Saved as a child note/);
 f.stop();
});

test('the conversation keeps the reader\'s place: a new question comes to the top, a streaming answer does not drag the list to its end',async()=>{
 const f=fixture();await f.open();
 const list=f.panel().querySelector('.sc-ra-messages');
 Object.defineProperty(list,'scrollHeight',{get:()=>5000,configurable:true});
 Object.defineProperty(f.win.HTMLElement.prototype,'offsetTop',{get(){return Number(this.getAttribute&&this.getAttribute('data-index'))*100||0;},configurable:true});
 for(const n of [1,2]){f.aiReplies.push('Answer '+n);typeText(f,'Question '+n);f.press(f.byText('Send'));await settle(20);}
 let deltas=null;
 f.aiReplies.push(options=>new Promise(resolve=>{
  const listeners={};const xhr={readyState:3,responseText:'',getResponseHeader:()=> 'text/event-stream',addEventListener:(n,fn)=>(listeners[n]||=[]).push(fn)};
  options.requestObserver(xhr);
  deltas={push(text){xhr.responseText+='data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n';for(const fn of listeners.progress||[])fn();},
   end(){xhr.responseText+='data: [DONE]\n\n';resolve({status:200,responseText:xhr.responseText,getResponseHeader:()=> 'text/event-stream'});}};
 }));
 typeText(f,'Question 3');f.press(f.byText('Send'));await settle(10);
 assert.equal(list.scrollTop,400,'the question just sent (message 5) is at the top');
 list.scrollTop=420;                       // reading the start of the answer
 deltas.push('The first part. ');await new Promise(r=>setTimeout(r,120));
 deltas.push('More and more. ');await new Promise(r=>setTimeout(r,120));
 deltas.end();await settle(20);
 assert.match(f.panel().querySelectorAll('.sc-ra-msg-assistant')[2].textContent,/The first part\. More and more\./);
 assert.equal(list.scrollTop,420,'left where the reader is');
 f.stop();
 delete f.win.HTMLElement.prototype.offsetTop;
});

test('a question asked while an answer streams waits in sight, and goes out by itself the moment that answer ends',async()=>{
 const f=fixture();await f.open();
 let release;f.aiReplies.push(()=>new Promise(r=>{release=()=>r({status:200,response:{choices:[{message:{content:'First answer.'}}]}});}));
 f.aiReplies.push('Second answer.');
 const input=inputOf(f);
 typeText(f,'First?');f.press(f.byText('Send'));await settle(10);
 typeText(f,'A follow-up I typed meanwhile');
 const e=new f.win.Event('keydown',{bubbles:true,cancelable:true});Object.assign(e,{key:'Enter'});input.dispatchEvent(e);await settle(10);
 assert.equal(input.textContent,'','the box empties, as it does for any question');
 assert.match(f.panel().querySelector('.sc-ra-queued').textContent,/A follow-up I typed meanwhile/,'and the waiting question is on screen');
 assert.equal(f.requests.filter(r=>r.body).length,1,'nothing is sent while the first answer runs');
 release();await settle(40);
 const bodies=f.requests.filter(r=>r.body);
 assert.equal(bodies.length,2,'it went out by itself');
 assert.equal(bodies.at(-1).body.messages.at(-1).content,'A follow-up I typed meanwhile');
 assert.equal(f.panel().querySelector('.sc-ra-queued').hidden,true,'and stops waiting');
 assert.match(f.panel().textContent,/Second answer\./);
 f.stop();
});

test('the waiting question can be dropped, and it is never sent',async()=>{
 const f=fixture();await f.open();
 let release;f.aiReplies.push(()=>new Promise(r=>{release=()=>r({status:200,response:{choices:[{message:{content:'Done.'}}]}});}));
 typeText(f,'First?');f.press(f.byText('Send'));await settle(10);
 typeText(f,'Waiting one');f.press(f.byText('Send'));await settle(10);
 assert.match(f.panel().querySelector('.sc-ra-queued').textContent,/Waiting one/);
 f.press(f.byText('Cancel the waiting question'));await settle(5);
 assert.equal(f.panel().querySelector('.sc-ra-queued').hidden,true,'dropped');
 release();await settle(30);
 assert.equal(f.requests.filter(r=>r.body).length,1,'the dropped question was never sent');
 f.stop();
});

test('Stop ends the answer and the question waiting behind it, and is never where Send is',async()=>{
 const f=fixture();await f.open();
 f.aiReplies.push(options=>new Promise(r=>{options.cancellerReceiver(()=>r({status:0,response:null}));}));
 const send=f.byText('Send'),stop=f.byText('Stop');
 assert.ok(send.closest('.sc-ra-composer'),'Send is beside the box');
 assert.equal(stop.closest('.sc-ra-composer'),null,'Stop is not, so a second click cannot cancel what was just asked');
 assert.ok(stop.closest('.sc-ra-card-head'),'Stop is in the card head');
 typeText(f,'First?');f.press(send);await settle(10);
 assert.equal(f.byText('Send').hidden,false,'Send keeps its place while an answer runs');
 assert.equal(f.byText('Stop').hidden,false);
 typeText(f,'Waiting one');f.press(f.byText('Send'));await settle(10);
 assert.match(f.panel().querySelector('.sc-ra-queued').textContent,/Waiting one/);
 f.press(f.byText('Stop'));await settle(30);
 assert.equal(f.requests.filter(r=>r.body).length,1,'nothing was sent after Stop');
 assert.equal(f.panel().querySelector('.sc-ra-queued').hidden,true,'the waiting question went with it');
 f.stop();
});

test('Send is dead while the box is empty, and it looks dead',async()=>{
 const f=fixture();await f.open();
 assert.equal(f.byText('Send').disabled,true,'nothing to send');
 typeText(f,'   ');assert.equal(f.byText('Send').disabled,true,'spaces are not a question');
 typeText(f,'Why 95 C?');assert.equal(f.byText('Send').disabled,false);
 f.aiReplies.push('Because of M7.');f.press(f.byText('Send'));await settle(20);
 assert.equal(f.byText('Send').disabled,true,'empty again once it has gone');
 f.stop();
});

test('the quick questions sit under the conversation, next to the box that sends one',async()=>{
 const f=fixture();await f.open();
 const chat=f.panel().querySelector('.sc-ra-chat');
 const where=cls=>[...chat.children].findIndex(n=>n.getAttribute('class')===cls);
 assert.ok(where('sc-ra-messages')>=0&&where('sc-ra-chips')>where('sc-ra-messages'),'the chips are below the conversation');
 assert.ok(where('sc-ra-foot')>where('sc-ra-chips'),'and the box is below the chips');
 assert.ok(where('sc-ra-note')>where('sc-ra-chips')&&where('sc-ra-note')<where('sc-ra-foot'),'a notice stays above the sticky box');
 assert.match(f.panel().querySelector('.sc-ra-hint').textContent,/Enter sends/,'what Enter does is written down');
 f.stop();
});

test('"현재 페이지부터" on a page after the last body paragraph sends nothing and says why (it translated the whole paper)',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();
 f.reader._internalReader._state.primaryViewStats.pageIndex=9;
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 assert.match(f.panel().querySelector('.sc-ra-tr').textContent,/Characters from this page: about 0 ·/);
 f.press(f.byText('From this page'));await settle(30);
 assert.equal(f.requests.filter(r=>/deepl/.test(r.url)&&r.method==='POST').length,0);
 assert.match(f.sessionOf().ui.trProgress.textContent,/no body text from this page on/i);
 f.stop();
});

test('the first ▶ says what it is doing: reading the text page by page, then getting ready; a second press meanwhile is the same press',async()=>{
 const f=fixture();await f.open();
 const s=f.sessionOf(),progress=f.panel().querySelector('.sc-ra-progress');
 s.extracting={i:3,n:12};s.onProgress();
 assert.equal(progress.textContent,'Reading the text… page 3/12');
 s.extracting=null;
 const listen=f.container.querySelector('button[data-sc-btn="listen"]');
 f.press(listen);f.press(listen);await settle(20);
 assert.deepEqual(spoken(f),['Libraries were screened by compartmentalised self-replication.'],'one start');
 f.synth.begin();await settle();
 const meter=f.panel().querySelector('.sc-ra-meter');
 assert.equal(meter.hidden,false);assert.equal(meter.getAttribute('role'),'progressbar');assert.match(meter.getAttribute('aria-valuenow'),/^\d+$/);
 assert.equal(meter.querySelector('.sc-ra-meter-fill').style.width,meter.getAttribute('aria-valuenow')+'%');
 assert.equal(RA.remainingSeconds([{text:'one two three'},{text:'four five'}],0,1),Math.round(5/200*60));
 assert.equal(RA.remainingSeconds([{text:'one two three'},{text:'four five'}],1,2),Math.round(2/400*60));
 f.stop();
});

test('scrolling the sentence list stops it following for a while; pressing a sentence follows again',async()=>{
 const f=fixture();await f.open();
 const followed=[];f.win.HTMLElement.prototype.scrollIntoView=function(){if(this.classList&&this.classList.contains('sc-ra-sentence'))followed.push(this.textContent);};
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 f.press(f.byText('Read body only'));await settle(20);f.synth.begin();await settle();
 assert.ok(followed.length>=1,'it follows');
 f.synth.finish();f.synth.begin();await settle();
 assert.equal(followed.at(-1),'Kinetics were measured at 72 C.');
 const before=followed.length;
 f.panel().querySelector('.sc-ra-body').dispatchEvent(new f.win.Event('wheel',{bubbles:true}));
 f.synth.finish();f.synth.begin();await settle();
 assert.equal(followed.length,before,'the reader is looking elsewhere in the list');
 f.press(f.panel().querySelectorAll('.sc-ra-sentence')[0]);await settle(20);f.synth.begin();await settle();
 assert.ok(followed.length>before,'a press on a sentence follows again');
 f.stop();delete f.win.HTMLElement.prototype.scrollIntoView;
});

test('"이어서 듣기" brings back the range that was being heard, so a caption position resumes at that caption',async()=>{
 const io=memoryIO();
 const f=fixture({io});await f.open();
 f.press(f.panel().querySelector('[data-filter="captions"]'));await settle();
 f.press(f.panel().querySelector('.sc-ra-play'));await settle(20);f.synth.begin();await settle();
 const units=f.sessionOf().player.units(),at=units.findIndex(u=>u.kind==='caption');assert.ok(at>0);const caption=units[at].text;
 f.press(f.panel().querySelector(`.sc-ra-sentence[data-index="${at}"]`));await settle(20);f.synth.begin();await settle();
 await new Promise(r=>setTimeout(r,900));f.stop();
 const g=fixture({io});await g.open();await settle(10);
 g.press(g.panel().querySelector('.sc-ra-more .sc-ra-link'));await settle(20);
 assert.equal(spoken(g).at(-1),caption);assert.equal(g.sessionOf().player.units()[g.sessionOf().player.state().index].kind,'caption');
 assert.equal(g.panel().querySelector('[data-filter="captions"]').getAttribute('aria-pressed'),'true');
 g.stop();
});

test('translating through the local bridge counts against the Mac\'s Claude/ChatGPT allowance, not a model bill',async()=>{
 const f=fixture();
 f.runtime.assist={...f.runtime.assist,available:()=>true,status:()=>({available:true,source:'bridge',provider:'claude',label:'x'})};
 f.allPrefs.aiEndpoint='';
 await f.open();f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 const text=f.panel().querySelector('.sc-ra-tr').textContent;
 assert.doesNotMatch(text,/fees|charges|billed/i);
 assert.match(text,/Tokens through the AI bridge: about \d+ · from the allowance of Claude account \(this Mac\)/);
 f.stop();
});

/* ---- what the listener hears (round 3) ---- */
test('with headings on (the default), each section begins with its heading, said once as its own utterance',async()=>{
 const f=fixture({settings:{readAloudHeadings:true}});await f.sync();
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);
 assert.deepEqual(f.synth.log.filter(l=>l[0]==='speak').map(l=>l[1]),['Methods.','Libraries were screened by compartmentalised self-replication.'],'the heading, then the sentence');
 f.synth.begin();await settle();
 assert.equal(f.sessionOf().player.state().index,f.sessionOf().player.units().findIndex(u=>/^Libraries/.test(u.text)),'the heading highlights its first sentence');
 f.stop();
});
const koreanPaper=()=>({title:'유전자 발현 연구',abstract:'We measured gene expression.',
 sections:[{heading:'Abstract',level:1,page:0,kind:'abstract',paragraphs:[para(0,'We measured gene expression in bacteria.','The abstract is in English.')]},
  {heading:'서론',level:1,page:1,kind:'body',paragraphs:[para(1,'본 연구에서는 유전자 발현과 단백질 수준을 측정하였다.','세포를 37 °C에서 배양하였다.','결과는 유의하였다.','다음 실험을 진행하였다.')]},
  {heading:'결과',level:1,page:2,kind:'body',paragraphs:[para(2,'단백질 수준이 두 배 증가하였다.','전사량도 함께 늘었다.','이 효과는 반복 실험에서도 같았다.')]}],
 captions:[],references:[],footnotes:[],skipped:{headers:[],footers:[],pageNumbers:[]},stats:{bodyChars:400,totalChars:500,pages:3,columns:1}});
test('a Korean paper with an English abstract is read with a Korean voice, which is remembered apart from the English one',async()=>{
 const f=fixture({structured:koreanPaper(),settings:{readAloudVoice:'v-en'}});await f.open();f.press(f.byText('Read body only'));await settle(20);
 const p=f.sessionOf().player;
 assert.equal(p.state().voiceURI,'v-ko','the body decides, not the opening English abstract');
 assert.match(f.synth.log.filter(l=>l[0]==='speak').map(l=>l[1]).join(' '),/[가-힣]/);
 const toggle=f.panel().querySelector('[aria-label="Choose a voice"]');f.press(toggle);await settle();
 const items=[...f.panel().querySelectorAll('.sc-ra-menu-item')];
 assert.ok(items.some(i=>/Yuna/.test(i.textContent))&&!items.some(i=>/Samantha/.test(i.textContent)),'Korean voices are offered');
 f.press(items.find(i=>/Yuna/.test(i.textContent)));await settle();
 assert.equal(f.allSettings.readAloudVoiceKo,'v-ko','saved for Korean papers');
 assert.equal(f.allSettings.readAloudVoice,'v-en','the English papers\' voice is left alone');
 f.stop();
});
test('choosing 자동 (Automatic) gives the player the ranked voice, not the system default',async()=>{
 const voices=[{voiceURI:'v-fred',name:'Fred',lang:'en-US',localService:true,default:true},{voiceURI:'v-aman',name:'Aman',lang:'en-IN',localService:true},{voiceURI:'v-sam',name:'Samantha',lang:'en-US',localService:true}];
 const f=fixture({voices});await f.open();f.press(f.byText('Read body only'));await settle(20);
 const p=f.sessionOf().player;assert.equal(p.state().voiceURI,'v-sam','the first ▶ picks Samantha');
 const toggle=()=>f.panel().querySelector('[aria-label="Choose a voice"]');
 f.press(toggle());await settle();f.press([...f.panel().querySelectorAll('.sc-ra-menu-item')].find(i=>/Aman/.test(i.textContent)));await settle();
 assert.equal(p.state().voiceURI,'v-aman');
 f.press(toggle());await settle();f.press([...f.panel().querySelectorAll('.sc-ra-menu-item')].find(i=>/Automatic/.test(i.textContent)));await settle();
 assert.equal(p.state().voiceURI,'v-sam','Automatic is the same choice as the first ▶');assert.equal(f.allSettings.readAloudVoice,'');
 f.stop();
});

/* ---- round 5: streamed summary, the library, follow-ups, a selected passage, the answer language ---- */
const sse=(pieces,{hold=null}={})=>options=>{
 const listeners={};const xhr={readyState:3,responseText:'',getResponseHeader:()=> 'text/event-stream',addEventListener:(n,fn)=>(listeners[n]||=[]).push(fn)};
 options.requestObserver(xhr);
 const feed=text=>{xhr.responseText+=`data: ${JSON.stringify({choices:[{delta:{content:text}}]})}\n\n`;for(const fn of listeners.progress||[])fn();};
 const done=()=>{xhr.responseText+='data: [DONE]\n\n';return {status:200,responseText:xhr.responseText,getResponseHeader:()=> 'text/event-stream'};};
 feed(pieces[0]);
 if(hold){return new Promise(resolve=>{hold.release=()=>{for(const p of pieces.slice(1))feed(p);resolve(done());};});}
 for(const p of pieces.slice(1))feed(p);return done();
};
test('the summary streams into the card: the first section shows while the rest is still coming, then the whole is kept',async()=>{
 const f=fixture();await f.open();
 const hold={};f.aiReplies.push(sse(['## Summary\nThe polymerase survives heat.\n','## Key findings\n- 80% activity (Results, p. 4)'],{hold}));
 f.press(f.byText('Make summary'));await settle(40);await new Promise(r=>setTimeout(r,150));
 const call=f.requests.find(r=>r.body);assert.equal(call.body.stream,true,'asked as a stream');
 const card=f.panel().querySelector('.sc-ra-summary');
 assert.match(card.textContent,/The polymerase survives heat\./,'the first text is on screen before the end');
 assert.match(card.textContent,/Summarising/,'and it says more is coming');
 hold.release();await settle(30);
 assert.match(card.textContent,/80% activity/);assert.doesNotMatch(card.textContent,/Summarising/);
 assert.equal(card.querySelector('.sc-ra-cite').getAttribute('data-page'),'4');
 f.stop();
});

test('the summary is told about the reader\'s library: tags, memo, collections and neighbouring papers, labelled as theirs',async()=>{
 const f=fixture();
 const other={id:20,isRegularItem:()=>true,getField:k=>({title:'Directed evolution of Taq',date:'2019-02-01',dateAdded:'2024-01-01'}[k]||''),getTags:()=>[{tag:'#topic/PCR'}]};
 const parent=f.Z.Items.get(10);parent.getCollections=()=>[5];
 f.Z.Collections={get:id=>id===5?{name:'Polymerases',getChildItems:()=>[parent,other]}:null};
 f.remarks.set(10,'Compare with my KOD data.');
 await f.open();f.aiReplies.push('## Summary\nOK.');
 f.press(f.byText('Make summary'));await settle(30);
 const user=f.requests.find(r=>r.body).body.messages[1].content;
 assert.match(user,/MY LIBRARY \(the researcher's own notes and papers, not part of this paper\):/);
 assert.match(user,/Tags on this paper: #topic\/PCR, \/reading/);assert.match(user,/In collections: Polymerases/);
 assert.match(user,/Memo: Compare with my KOD data\./);assert.match(user,/L1\. Directed evolution of Taq \(2019\)/);
 assert.doesNotMatch(user,/L2\./,'the paper itself is not its own neighbour');
 f.stop();
});

test('the answer language follows the panel unless one was chosen',async()=>{
 const en=fixture({settings:{aiLanguage:'auto'}});await en.open();en.aiReplies.push('## Summary\nOK.');en.press(en.byText('Make summary'));await settle(30);
 assert.match(en.requests.find(r=>r.body).body.messages[0].content,/Write in English\./);en.stop();
 const ko=fixture({settings:{aiLanguage:'auto'}});ko.runtime.i18n={isKorean:()=>true};await ko.open();ko.aiReplies.push('## 요약\nOK.');ko.press(ko.byText('Make summary'));await settle(30);
 const sys=ko.requests.find(r=>r.body).body.messages[0].content;assert.match(sys,/Write in Korean\./);assert.match(sys,/Keep technical terms[^.]*in English/);ko.stop();
 const chosen=fixture({settings:{aiLanguage:'Korean'}});await chosen.open();chosen.aiReplies.push('## 요약\nOK.');chosen.press(chosen.byText('Make summary'));await settle(30);
 assert.match(chosen.requests.find(r=>r.body).body.messages[0].content,/Write in Korean\./);chosen.stop();
});

test('an answer\'s follow-up questions become chips under it; one press asks it; the line itself is never shown or saved',async()=>{
 const f=fixture();await f.open();
 f.aiReplies.push(sse(['Libraries were screened (Methods, p. 3).\n','FOLLOW-UPS: What controls were used? | How many rounds?']));
 typeText(f,'How were libraries screened?');f.press(f.byText('Send'));await settle(30);
 const answer=f.panel().querySelector('.sc-ra-msg-assistant');
 assert.doesNotMatch(answer.textContent.replace(/What controls were used\?|How many rounds\?/g,''),/FOLLOW/);
 const chips=[...answer.querySelectorAll('.sc-ra-followups button')];
 assert.deepEqual(chips.map(b=>b.textContent.trim()),['What controls were used?','How many rounds?']);
 assert.ok(chips.every(b=>b.getAttribute('data-opens')==='ai'),'they call the AI and say so');
 assert.equal(f.sessionOf().data.chat.at(-1).content,'Libraries were screened (Methods, p. 3).');
 f.aiReplies.push('Controls were empty vectors (Methods, p. 3).');
 f.press(chips[0]);await settle(30);
 const sent=f.requests.filter(r=>r.body).at(-1).body.messages;
 assert.equal(sent.at(-1).content,'What controls were used?');
 assert.doesNotMatch(JSON.stringify(sent.slice(1,-1)),/FOLLOW-UPS/,'the earlier answer goes back without its follow-ups');
 assert.equal(f.panel().querySelectorAll('.sc-ra-followups').length,0,'only the newest answer offers them');
 f.stop();
});

test('"AI에게 묻기" in the selection popup asks about the selected text with its page; without a selection it is not offered',async()=>{
 const f=fixture();await f.sync();
 const made=[];f.service.selectionPopup({reader:f.reader,doc:f.doc,params:{annotation:{text:'Variant M7 retained 80 percent activity',position:{pageIndex:3,rects:[[80,664,200,676]]}}},append:(...n)=>made.push(...n)});
 assert.equal(made.length,2);assert.equal(made[0].textContent,'Listen from here');
 const ask=made[1];assert.equal(ask.textContent,'Ask AI');assert.equal(ask.getAttribute('data-opens'),'ai');assert.equal(ask.getAttribute('data-tabstop'),'1');
 f.aiReplies.push('It is the main result (Results, p. 4).');
 ask.dispatchEvent(new f.win.Event('click'));await settle(40);
 assert.equal(f.panel().hidden,false,'the panel opens on the conversation');
 const body=f.requests.filter(r=>r.body).at(-1).body;
 assert.match(body.messages[0].content,/SELECTED PASSAGE \(the reader selected this on p\. 4[^)]*\):\n"Variant M7 retained 80 percent activity"/);
 assert.equal(body.messages.at(-1).content,PC.quickPrompt('passage',I18N.t).question);
 assert.match(f.panel().querySelector('.sc-ra-msg-user').textContent,/^“Variant M7 retained 80 percent activity”/,'the conversation shows what was asked about');
 const none=[];f.service.selectionPopup({reader:f.reader,doc:f.doc,params:{annotation:{position:{pageIndex:3,rects:[[80,664,200,676]]}}},append:(...n)=>none.push(...n)});
 assert.equal(none.length,1);
 f.stop();
});

test('an answer the server stopped partway is kept and marked, not passed off as whole; the same for a summary',async()=>{
 const f=fixture();await f.open();
 const cut=options=>{const listeners={};const xhr={readyState:3,responseText:'',getResponseHeader:()=> 'text/event-stream',addEventListener:(n,fn)=>(listeners[n]||=[]).push(fn)};
  options.requestObserver(xhr);xhr.responseText='data: {"choices":[{"delta":{"content":"Partly (Methods, p. 3)"}}]}\n\ndata: {"error":{"message":"The answer stopped early","type":"upstream_error"}}\n\n';for(const fn of listeners.progress)fn();
  return {status:200,responseText:xhr.responseText,getResponseHeader:()=> 'text/event-stream'};};
 f.aiReplies.push(cut);typeText(f,'How?');f.press(f.byText('Send'));await settle(30);
 const answer=f.panel().querySelector('.sc-ra-msg-assistant');
 assert.match(answer.textContent,/Partly/);assert.match(answer.querySelector('.sc-ra-error').textContent,/stopped partway/);
 assert.equal(f.sessionOf().data.chat.at(-1).incomplete,'error');
 f.aiReplies.push(cut);f.press(f.byText('Make summary'));await settle(30);
 assert.match(f.panel().querySelector('.sc-ra-summary .sc-ra-note').textContent,/summary stopped partway/);
 f.stop();
});

/* ---- round 7: Translate for Zotero as the user has it, captions, copy, following the PDF ---- */
// The task object Translate for Zotero 2.4.8's api.translate resolves with.
const t4z=(log,{fail=null}={})=>({translate:async(raw,o)=>{log.push({raw,...o});return fail?{raw,status:'fail',result:fail,service:o.service}:{raw,status:'success',result:'번역:'+raw,service:o.service,langto:o.langto};}});
const T4Z_PREFS={translateSource:'deeplfree',targetLanguage:'ko-KR'};
test('Translate for Zotero with its DeepL Free key: named, its Korean target followed, its service used, our share of the month shown',async()=>{
 const log=[];
 const f=fixture({prefs:{aiEndpoint:'',aiModel:'',translateTarget:'auto'},pdft:t4z(log),t4zPrefs:T4Z_PREFS});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 assert.match(f.panel().textContent,/Translator: Translate for Zotero \(DeepL Free\)/);
 assert.match(f.panel().textContent,/Language follows Translate for Zotero/);
 assert.equal(f.panel().querySelector('.sc-ra-tr .sc-ra-pill-text').textContent,'한국어','an English panel, but Translate for Zotero says Korean');
 f.press(f.byText('Translate all'));await settle(40);
 assert.equal(log.length,3);assert.deepEqual([log[0].langto,log[0].service,log[0].pluginID],['ko-KR','deeplfree','style-custom@sungjaeyoon.dev']);
 assert.match(f.panel().querySelector('.sc-ra-row-card').textContent,/번역:DNA polymerases/);
 assert.match(f.panel().textContent,/Sent through this panel this month \(characters\): [\d,]+ \/ 500,000/);
 assert.equal(f.requests.filter(r=>/deepl/.test(r.url)).length,0,'nothing of ours goes to DeepL directly');
 f.stop();
});
test('Translate for Zotero failing: its error is shown, nothing is filed as a translation, the AI is offered to carry on',async()=>{
 const log=[];
 const f=fixture({pdft:t4z(log,{fail:'번역 오류: DeepL Free\n\nRequest error: 456'}),t4zPrefs:T4Z_PREFS});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 f.press(f.byText('Translate all'));await settle(30);
 assert.equal(log.length,1,'stops at the first failure');
 assert.match(f.panel().textContent,/DeepL quota in Translate for Zotero is used up/);
 assert.doesNotMatch(f.panel().querySelector('.sc-ra-rows').textContent,/Request error/);
 assert.equal(f.byText('Continue with another translator').hidden,false);
 f.stop();
});
test('captions are a choice: ticking it adds the figure caption after the paragraphs of its page',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 assert.equal(f.panel().querySelectorAll('.sc-ra-row-card').length,3);
 const box=f.panel().querySelector('input[data-tr="captions"]');assert.equal(box.getAttribute('data-safe'),'view');assert.equal(box.checked,false);
 box.checked=true;box.dispatchEvent(new f.win.Event('change'));await settle(15);
 const rows=[...f.panel().querySelectorAll('.sc-ra-row-card')];
 assert.equal(rows.length,4);assert.match(rows[2].querySelector('.sc-ra-row-meta').textContent,/^Figure 1 · p\. 3/);
 assert.equal(f.runtime.cache.readerAssist.trCaptions,true,'remembered');
 f.stop();
});
test('each translated row copies its original and translation; an untranslated row has nothing to copy',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 const copyOf=row=>row.querySelector('button[data-copy]');
 assert.equal(copyOf(f.panel().querySelector('.sc-ra-row-card')).disabled,true);
 f.press(f.byText('Translate all'));await settle(30);
 const b=copyOf(f.panel().querySelector('.sc-ra-row-card'));assert.equal(b.getAttribute('data-safe'),'view');
 f.press(b);await settle();
 assert.deepEqual(f.copied,['DNA polymerases drive PCR. Thermal stability limits cycling speed.\n\nKO:DNA polymerases drive PCR. Thermal stability limits cycling speed.']);
 f.stop();
});
test('"원문 함께 보기" opens every original under its translation',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 assert.equal([...f.panel().querySelectorAll('.sc-ra-orig')].some(d=>d.open),false);
 const box=f.panel().querySelector('input[data-tr="originals"]');box.checked=true;box.dispatchEvent(new f.win.Event('change'));await settle(10);
 assert.equal([...f.panel().querySelectorAll('.sc-ra-orig')].every(d=>d.open),true);
 f.stop();
});
test('scrolling the PDF marks and brings up the paragraph of the page on screen; unticked, the list stays where it is',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 const here=()=>[...f.panel().querySelectorAll('.sc-ra-row-card[data-here="true"]')].map(r=>r.getAttribute('data-id'));
 f.core._state.primaryViewStats.pageIndex=3;
 f.viewDoc.dispatchEvent(new f.viewDoc.defaultView.Event('wheel'));await new Promise(r=>setTimeout(r,450));await settle();
 assert.deepEqual(here(),['2.0'],'the Results paragraph on page 4');
 const box=f.panel().querySelector('input[data-tr="sync"]');assert.equal(box.checked,true);
 box.checked=false;box.dispatchEvent(new f.win.Event('change'));
 f.core._state.primaryViewStats.pageIndex=0;
 f.viewDoc.dispatchEvent(new f.viewDoc.defaultView.Event('wheel'));await new Promise(r=>setTimeout(r,450));await settle();
 assert.deepEqual(here(),['2.0'],'not following');
 f.stop();
});
test('"이 쪽만 번역" sends only the paragraphs on the page on screen, and is the first action',async()=>{
 const f=fixture({prefs:{deeplApiKey:'abc:fx'}});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 const b=f.byText('This page only');assert.equal(b.getAttribute('data-opens'),'ai');assert.match(b.className,/sc-ra-primary/);
 f.press(b);await settle(30);
 const call=f.requests.find(r=>/deepl/.test(r.url)&&r.method==='POST');
 assert.equal(call.body.text.length,1,'page 3: the Methods paragraph only');assert.match(call.body.text[0],/Libraries were screened/);
 f.stop();
 const g=fixture({prefs:{deeplApiKey:'abc:fx'}});g.core._state.primaryViewStats.pageIndex=1;await g.open();
 g.press(g.panel().querySelector('[data-tab="translate"]'));await settle(15);
 g.press(g.byText('This page only'));await settle(20);
 assert.equal(g.requests.filter(r=>/deepl/.test(r.url)&&r.method==='POST').length,0);
 assert.match(g.panel().textContent,/No body text on this page/);
 g.stop();
});
test('the reader\'s language menu offers Automatic, naming what it resolves to, and picking it stores "auto"',async()=>{
 const log=[];
 const f=fixture({prefs:{translateTarget:'DE'},pdft:t4z(log),t4zPrefs:T4Z_PREFS});await f.open();
 f.press(f.panel().querySelector('[data-tab="translate"]'));await settle(15);
 const items=[...f.panel().querySelectorAll('.sc-ra-tr .sc-ra-menu-item')];
 assert.equal(items[0].textContent,'Automatic (한국어)');assert.equal(items[0].getAttribute('aria-checked'),'false');
 f.press(items[0]);await settle(10);
 assert.equal(f.allSettings.translateTarget,'auto');
 assert.equal(f.panel().querySelector('.sc-ra-tr .sc-ra-pill-text').textContent,'한국어');
 assert.equal(f.panel().querySelector('.sc-ra-tr .sc-ra-menu-item').getAttribute('aria-checked'),'true');
 f.stop();
});

/* The reading clock keeps counting for idleSeconds (60 s by default) after the
   last touch; listening credited in that window was counted twice. Only the
   part of a sentence past the clock's reach is listening credit. */
test('listening credit stops where the reading clock\'s idle window ends, so the same seconds are never counted twice',async()=>{
 const f=fixture({settings:{idleSeconds:60,recordReading:true}});await f.sync();
 f.press(f.container.querySelector('button[data-sc-btn="listen"]'));await settle(20);f.synth.begin();await settle();
 await new Promise(r=>setTimeout(r,20));f.sessionOf().lastActivity=Date.now()-10000;f.synth.finish();f.synth.begin();await settle();
 assert.equal(f.readings.length,0,'touched 10 s ago: the clock still counts these seconds');
 f.allSettings.recordReading=false;
 await new Promise(r=>setTimeout(r,20));f.sessionOf().lastActivity=Date.now()-10000;f.synth.finish();f.synth.begin();await settle();
 assert.equal(f.readings.length,1,'with the reading clock off, listening is the only record');
 // Astra round 17 #3: the clock stops the moment Zotero loses focus; listening from another app is credited.
 f.allSettings.recordReading=true;f.win.document.hasFocus=()=>false;
 await new Promise(r=>setTimeout(r,20));f.sessionOf().lastActivity=Date.now()-10000;f.synth.finish();f.synth.begin();await settle();
 assert.equal(f.readings.length,2,'Zotero in the background: the clock is not counting, the listening is');
 f.stop();
});

/* -- an audio file for the car -------------------------------------------- */

test('“운전용 오디오 만들기” sends the paper to this Mac as chapters, with the item’s own names on it',async()=>{
 const f=fixture({bridge:true,holdTimers:true});await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 const bake=f.panel().querySelector('.sc-ra-bake .sc-ra-primary');
 assert.equal(bake.getAttribute('data-writes'),'bake','baking writes a file, so the self-check never presses it');
 f.press(bake);await settle();

 const post=f.requests.filter(r=>/\/v1\/audio\/book$/.test(r.url)&&r.method==='POST');
 assert.equal(post.length,1);
 const body=post[0].body;
 assert.equal(body.title,'Thermostable polymerase evolution');
 // One chapter per section, in reading order, each holding that section's sentences.
 // The file opens by saying which paper it is -- in a car, that is all that tells one file from the next.
 assert.deepEqual(body.chapters.map(c=>c.title),['','Introduction','Methods','Results']);
 assert.equal(body.chapters[0].text,'Thermostable polymerase evolution.','no authors or journal on this item, so nothing is invented');
 assert.ok(!/\.\./.test(body.chapters[0].text),'and never two stops in a row');
 assert.match(body.chapters[1].text,/^DNA polymerases drive PCR\. Thermal stability limits/);
 assert.ok(!JSON.stringify(body.chapters.slice(1)).includes('Smith'),'참고문헌 is not included while the filter says 본문');
 assert.ok(!JSON.stringify(body.chapters).includes('Residual activity'),'nor are captions');
 assert.equal(body.lang,'en');
 assert.equal(body.speed,1);
 assert.equal(body.tags.album,'Paper audio');   // the item has no journal in this fixture
 assert.equal(body.tags.genre,'Audiobook');

 // While it is being made the button is held and the line says how far it has got.
 assert.equal(bake.disabled,true);
 const note=()=>f.panel().querySelector('.sc-ra-bake-note').textContent;
 await f.fire();
 assert.match(note(),/3\/9/);
 assert.match(note(),/1 ?m\b|63 ?s/);

 f.http.bakeStates=[{state:'done',done:9,total:9,seconds:1830,bytes:24*1048576,file:'/Users/t/Dropbox/논문 음성/Thermostable polymerase evolution.m4b'}];
 await f.fire();
 assert.equal(bake.disabled,false,'done: it can be made again');
 assert.match(note(),/31 ?m\b/);
 assert.match(note(),/24 ?MB/,'how much the sync folder has to carry');
 assert.equal(f.panel().querySelector('.sc-ra-bake-note').getAttribute('title'),'/Users/t/Dropbox/논문 음성/Thermostable polymerase evolution.m4b');
 assert.equal(f.panel().querySelector('.sc-ra-bake-note').getAttribute('data-state'),'done');
 // The folder it landed in is the card's head, shortened, with the whole path as its tooltip.
 const chip=f.panel().querySelector('.sc-ra-where');
 assert.equal(chip.textContent,'Dropbox/논문 음성');
 assert.equal(chip.getAttribute('title'),'/Users/t/Dropbox/논문 음성/Thermostable polymerase evolution.m4b');
 const meter=f.panel().querySelector('.sc-ra-bake .sc-ra-meter');
 assert.equal(meter.hidden,false);
 assert.equal(meter.getAttribute('aria-valuenow'),'100');
 assert.equal(f.panel().querySelector('.sc-ra-bake .sc-ra-link').hidden,true,'nothing left to cancel');
 const asked=f.requests.filter(r=>/audio\/book\//.test(r.url)).length;
 await f.fire();
 assert.equal(f.requests.filter(r=>/audio\/book\//.test(r.url)).length,asked,'nothing keeps polling once it is finished');
 f.stop();
});

test('the spoken opening does not stumble on an author list that already ends in a stop',async()=>{
 const f=fixture({bridge:true,holdTimers:true});
 const item=f.Z.Items.get(10);
 item.getCreators=()=>[{lastName:'Crits-Christoph'},{lastName:'Kang'},{lastName:'Lee'},{lastName:'Ostrov'}];
 item.getField=k=>({title:'MicrobeMod',publicationTitle:'Microbiology',date:'2023-11-14'}[k]||'');
 await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 f.press(f.panel().querySelector('.sc-ra-bake .sc-ra-primary'));await settle();
 const body=f.requests.find(r=>/\/v1\/audio\/book$/.test(r.url)&&r.method==='POST').body;
 assert.equal(body.chapters[0].text,'MicrobeMod. Crits-Christoph et al. Microbiology 2023.');
 assert.ok(!/\.\./.test(body.chapters[0].text));
 f.stop();
});

test('baking passes on the voice chosen in the panel when it is one of this Mac’s own models',async()=>{
 const f=fixture({bridge:true,holdTimers:true,settings:{readAloudVoice:'supertonic:en:M5',readAloudSpeed:120}});
 await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 f.press(f.panel().querySelector('.sc-ra-bake .sc-ra-primary'));await settle();
 const body=f.requests.find(r=>/\/v1\/audio\/book$/.test(r.url)&&r.method==='POST').body;
 assert.equal(body.model,'supertonic');
 assert.equal(body.voice,'M5');
 assert.equal(body.speed,1.2);
 f.stop();
});

test('with no voices on this Mac, baking says how to install them instead of failing silently',async()=>{
 const f=fixture({holdTimers:true});await f.open();          // no bridge.json
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 f.press(f.panel().querySelector('.sc-ra-bake .sc-ra-primary'));await settle();
 assert.equal(f.requests.filter(r=>/audio\/book/.test(r.url)).length,0);
 const note=f.panel().querySelector('.sc-ra-bake-note');
 assert.match(note.textContent,/bridge\/install\.sh/);
 assert.equal(note.getAttribute('data-state'),'failed');
 assert.equal(f.panel().querySelector('.sc-ra-bake .sc-ra-primary').disabled,false,'it can be tried again');
 f.stop();
});

test('a bake the bridge refuses, and one that fails while speaking, both say so',async()=>{
 const f=fixture({bridge:true,holdTimers:true});await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 f.http.bakeRefuse=413;
 f.press(f.panel().querySelector('.sc-ra-bake .sc-ra-primary'));await settle();
 const note=()=>f.panel().querySelector('.sc-ra-bake-note');
 assert.match(note().textContent,/too long|413/);
 assert.equal(note().getAttribute('data-state'),'failed');

 f.http.bakeRefuse=0;
 f.press(f.panel().querySelector('.sc-ra-bake .sc-ra-primary'));await settle();
 f.http.bakeStates=[{state:'failed',error:'the voice gave up'}];
 await f.fire();
 assert.match(note().textContent,/gave up/);
 const asked=f.requests.filter(r=>/audio\/book\//.test(r.url)).length;
 await f.fire();
 assert.equal(f.requests.filter(r=>/audio\/book\//.test(r.url)).length,asked,'a failed bake is not polled again');
 f.stop();
});

test('closing the reader stops the bake poll, so nothing asks about a paper no one is reading',async()=>{
 const f=fixture({bridge:true,holdTimers:true});await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 f.press(f.panel().querySelector('.sc-ra-bake .sc-ra-primary'));await settle();
 const before=f.requests.filter(r=>/audio\/book\//.test(r.url)).length;
 f.stop();await settle();
 await f.fire();
 assert.equal(f.requests.filter(r=>/audio\/book\//.test(r.url)).length,before,'no request after the reader closed');
});

test('the bake card says what it will cost before anything is made, and shows a meter while it is',async()=>{
 const f=fixture({bridge:true,holdTimers:true});await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 const card=f.panel().querySelector('.sc-ra-bake');
 const note=()=>card.querySelector('.sc-ra-bake-note').textContent;
 const meter=card.querySelector('.sc-ra-meter');
 // Nothing has been read yet, so it says how to find out rather than inventing a number.
 assert.match(note(),/▶|Press/);
 assert.equal(meter.hidden,true);
 // The folder comes from the bridge, before any bake: that is what decides whether it reaches the phone.
 assert.equal(card.querySelector('.sc-ra-where').textContent,'Dropbox/논문 음성');

 f.press(f.panel().querySelector('.sc-ra-play'));await settle();   // builds the player, so the paper is measured
 assert.match(note(),/MB/,'the size is given, because a sync folder has a limit');
 assert.match(note(),/\d+ ?[ms]\b/);

 f.press(card.querySelector('.sc-ra-primary'));await settle();
 f.http.bakeStates=[{state:'speaking',done:2,total:8,seconds:30}];
 await f.fire();
 assert.equal(meter.hidden,false);
 assert.equal(meter.getAttribute('aria-valuenow'),'25');
 assert.equal(card.querySelector('.sc-ra-primary').disabled,true);
 const stop=card.querySelector('.sc-ra-link');
 assert.equal(stop.hidden,false,'a bake that takes minutes can be stopped');

 f.press(stop);await settle();
 assert.equal(card.querySelector('.sc-ra-bake-note').getAttribute('data-state'),'cancelled');
 assert.ok(f.requests.some(r=>r.method==='DELETE'&&/audio\/book\/bake1$/.test(r.url)),'and the Mac is told to stop');
 assert.equal(card.querySelector('.sc-ra-primary').disabled,false);
 assert.equal(stop.hidden,true);
 f.stop();
});

test('the file is read the way the panel reads it: citations out, units and addresses in words',async()=>{
 const spoken=structuredClone(paper());
 // A sentence as a page shows it, and the citation-free `spoken` the extraction module makes beside it.
 spoken.sections[0].paragraphs[0].sentences[0]={...sent('Activity held at 95 °C (Kim et al., 2020; doi:10.1038/s41586-020-1234-5).',0,100),
  spoken:'Activity held at 95 °C.'};
 const f=fixture({bridge:true,holdTimers:true,structured:spoken});await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 f.press(f.panel().querySelector('.sc-ra-bake .sc-ra-primary'));await settle();
 const body=f.requests.find(r=>/\/v1\/audio\/book$/.test(r.url)&&r.method==='POST').body;
 const all=JSON.stringify(body.chapters);
 assert.ok(!all.includes('Kim et al.'),'the citation is not spoken');
 assert.ok(!all.includes('10.1038'),'nor is the DOI said digit by digit');
 assert.match(body.chapters[1].text,/95 degrees Celsius/,'the temperature is said in words, as the panel says it');
 f.stop();
});

test('a bake still running on the Mac is picked back up when the paper is opened again',async()=>{
 const f=fixture({bridge:true,holdTimers:true});
 f.http.bakeJobs=[{id:'bake1',state:'speaking',title:'Thermostable polymerase evolution',done:120,total:400,seconds:900}];
 await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 const note=()=>f.panel().querySelector('.sc-ra-bake-note').textContent;
 assert.match(note(),/120\/400/,'the panel joins the bake that was already going');
 assert.equal(f.panel().querySelector('.sc-ra-bake .sc-ra-primary').disabled,true);
 assert.equal(f.panel().querySelector('.sc-ra-bake .sc-ra-link').hidden,false,'and can still stop it');
 // It polls that job rather than starting a second one for the same paper.
 f.http.bakeStates=[{state:'done',done:400,total:400,seconds:1800,bytes:14*1048576,file:'/Users/t/Dropbox/논문 음성/Thermostable polymerase evolution.m4b'}];
 await f.fire();
 assert.match(note(),/14 ?MB/);
 assert.equal(f.requests.filter(r=>r.method==='POST'&&/audio\/book$/.test(r.url)).length,0,'no second bake was started');
 f.stop();
});

test('a paper already in the folder says so, with when, instead of quietly making another copy',async()=>{
 const f=fixture({bridge:true,holdTimers:true});
 f.http.bakeHave={file:'/Users/t/Dropbox/논문 음성/Thermostable polymerase evolution.m4b',name:'Thermostable polymerase evolution.m4b',bytes:9*1048576,at:Date.now()-3*86400000,copies:1};
 await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 const card=f.panel().querySelector('.sc-ra-bake');
 // The same shape as the finished line: how big, how long ago, and the path in the tooltip.
 assert.match(card.querySelector('.sc-ra-bake-note').textContent,/9 ?MB/);
 assert.match(card.querySelector('.sc-ra-bake-note').textContent,/3/,'and how long ago');
 assert.equal(card.querySelector('.sc-ra-bake-note').getAttribute('title'),'/Users/t/Dropbox/논문 음성/Thermostable polymerase evolution.m4b');
 assert.match(card.querySelector('.sc-ra-primary').textContent,/again|한 번 더/,'so a press is a decision');
 assert.equal(card.querySelector('.sc-ra-primary').disabled,false);
 f.stop();
});

test('a paper waiting behind others says how many, so the wait is not a blank',async()=>{
 const f=fixture({bridge:true,holdTimers:true});await f.open();
 f.press(f.panel().querySelector('[data-tab="listen"]'));await settle();
 f.press(f.panel().querySelector('.sc-ra-bake .sc-ra-primary'));await settle();
 f.http.bakeStates=[{state:'waiting',ahead:2,done:0,total:400}];
 await f.fire();
 assert.match(f.panel().querySelector('.sc-ra-bake-note').textContent,/2/);
 f.http.bakeStates=[{state:'waiting',ahead:0,done:0,total:400}];
 await f.fire();
 assert.match(f.panel().querySelector('.sc-ra-bake-note').textContent,/Waiting|차례/);
 f.stop();
});

/* -- the Mac's own voices stay in the menu ---------------------------------- */

test('a bridge too busy to answer does not empty the voice menu, but a bridge that has gone does',()=>{
 const list={config:{port:47823,token:'k'},models:[{id:'supertonic',voices:[{id:'F3'}]}],out:'/x'};
 const good=ReaderAssist.voiceCache(null,list,1000);
 assert.equal(good.value,list);
 assert.equal(good.good,1000);
 // Baking a paper takes every core, so the list arrives late or not at all. The menu keeps its voices:
 // falling back to a system voice mid-paper is what the reader actually noticed.
 const held=ReaderAssist.voiceCache(good,null,1000+120000);
 assert.equal(held.value,list);
 assert.equal(held.good,1000,'the ten minutes run from the last real answer, not from this failure');
 // Still kept a few minutes in, and gone once the bridge has said nothing for ten.
 assert.equal(ReaderAssist.voiceCache(held,null,1000+500000).value,list);
 assert.equal(ReaderAssist.voiceCache(held,null,1000+ReaderAssist.VOICES_KEEP+1).value,null);
 // An answer that comes back resets the clock.
 assert.equal(ReaderAssist.voiceCache(held,list,900000).good,900000);
});

test('a failed look for this Mac’s voices is tried again sooner than a good one',()=>{
 const list={config:{},models:[{id:'supertonic'}],out:''};
 const good={at:1000,good:1000,value:list},none={at:1000,good:0,value:null};
 assert.equal(ReaderAssist.voicesFresh(good,1000+30000),true,'a list a minute old is not asked for again');
 assert.equal(ReaderAssist.voicesFresh(good,1000+61000),false);
 assert.equal(ReaderAssist.voicesFresh(none,1000+5000),true,'but nothing is hammered either');
 assert.equal(ReaderAssist.voicesFresh(none,1000+11000),false,'a bridge started while Zotero runs shows up within ten seconds');
 assert.equal(ReaderAssist.voicesFresh(null,1),false);
});

/* ---- responsive resize (Zotero right pane + page-actual), Navigator Rail, Pin Drawer, Lightbox, Citation Popover ---- */
test('Zotero 자체 우측 창이나 창 크기 변경에도 본문이 반응형으로 줄고 가운데 정렬된다',async()=>{
 const f=fixture();
 let total=1920;
 Object.defineProperty(f.doc.documentElement,'clientWidth',{get:()=>total,configurable:true});
 const split=f.doc.querySelector('#split-view');
 split.getBoundingClientRect=()=>({left:180,right:total,top:41,bottom:941,width:total-180,height:900});
 const view=f.core._primaryView;
 view._container={get clientWidth(){return total-180;}};
 view._iframe={style:{width:'100%',height:'100%',removeProperty(k){delete this[k];}},getBoundingClientRect:()=>({left:180,right:total,top:41,bottom:941,width:total-180,height:900})};
 const pv={currentScaleValue:'page-actual',currentScale:1,container:{
  get clientWidth(){return total-180;},
  get scrollWidth(){return Math.max(total-180,Math.round(1300*pv.currentScale));},
  scrollLeft:0,
  querySelector:sel=>sel==='.page'?{getBoundingClientRect:()=>{const w=1300*pv.currentScale;return {left:0,right:w,top:0,bottom:1000,width:w,height:1000};}}:null}};
 const win=view._iframeWindow;win.PDFViewerApplication={pdfViewer:pv};win.Event=f.win.Event;win.dispatchEvent=()=>{};
 await f.sync();
 // Zotero's own right context pane opens, shrinking the reader iframe from 1920 -> 1300 while Paper Assistant stays closed.
 total=1300;
 f.win.dispatchEvent(new f.win.Event('resize'));
 await new Promise(r=>setTimeout(r,260));
 assert.ok(pv.currentScale<1,'page-actual scales down responsively when narrowed externally');
 assert.equal(view._iframe.style.height,'100%','height:100% on PDFView iframe is never stripped');
 // Re-widening restores scale back toward 1.0
 total=1920;
 f.win.dispatchEvent(new f.win.Event('resize'));
 await new Promise(r=>setTimeout(r,260));
 assert.equal(pv.currentScaleValue,'page-actual','restores original zoom when room comes back');
 f.stop();
});

test('왼쪽 내비게이터 레일(그림·표/참고문헌/목차), 분할 고정 드로어, 확대 모달, 인용 팝오버가 정식 논문처럼 동작한다',async()=>{
 const richPaper=()=>({
  title:'Dual ATPase-activated MANTIS',
  abstract:'We characterise MANTIS.',
  sections:[
   {heading:'Abstract',level:1,page:0,kind:'abstract',paragraphs:[para(0,'MANTIS defends bacteria.')]},
   {heading:'Introduction',level:1,page:2,kind:'body',paragraphs:[para(2,'Antiviral systems [1] are widespread (Fig. 1A, Table 1).')]},
   {heading:'Results',level:1,page:4,kind:'body',paragraphs:[para(4,'Activity depends on MtsA (Fig. 2) [1, 2].')]}
  ],
  captions:[
   {kind:'figure',label:'Figure 1',text:'Figure 1 | Protein requirements for MANTIS.',page:9},
   {kind:'figure',label:'Figure 2',text:'Figure 2 | Inverted repeats stimulate restriction.',page:10},
   {kind:'table',label:'Table 1',text:'Table 1 | Cryo-EM statistics.',page:8}
  ],
  references:[
   {page:7,text:'1. Tesson, F. et al. Systematic view of antiviral systems. Nat. Commun. 13, 2561 (2022).'},
   {page:7,text:'2. Payne, L. J. et al. PADLOC web server. Nucleic Acids Res. 49 (2021).'}
  ],
  footnotes:[],skipped:{headers:[],footers:[],pageNumbers:[],equations:[],tables:[],other:[]},stats:{pages:12}
 });
 const f=fixture({structured:richPaper()});
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1600,configurable:true});
 // Simulate Zotero's left sidebar open at 210px so left rail sits beside it instead of covering it.
 f.doc.body.classList.add('sidebar-open');
 const sidebar=f.doc.createElement('div');sidebar.id='sidebarContainer';
 sidebar.getBoundingClientRect=()=>({left:0,right:210,top:41,bottom:941,width:210,height:900});
 f.doc.body.appendChild(sidebar);
 await f.sync();

 // Open Left Navigator Rail directly from leftmost toolbar button
 const navBtn=f.container.querySelector('button[data-sc-btn="nav"]');
 f.press(navBtn);await settle(30);
 const rail=f.doc.querySelector('.sc-fig');
 assert.equal(rail.hidden,false);
 assert.equal(rail.style.getPropertyValue('--sc-sidebar-w'),'210px','left rail sits beside Zotero sidebar');
 // Grouped figures & tables rendered as thumbnail cards
 assert.equal(rail.querySelectorAll('.sc-thumb').length,3,'2 figures + 1 table card');

 // Switch to References tab and verify entries & citation count sort
 f.press(rail.querySelector('[data-fig-tab="refs"]'));await settle(10);
 assert.equal(rail.querySelectorAll('.sc-ref-card').length,2);
 // Switch to Outline tab and jump to Results
 f.press(rail.querySelector('[data-fig-tab="outline"]'));await settle(10);
 assert.ok(rail.querySelectorAll('.sc-outline-item').length>=3);

 // Switch back to Figures, pin Figure 1 in bottom split, then switch to side split
 f.press(rail.querySelector('[data-fig-tab="figures"]'));await settle(10);
 const pinBtn=rail.querySelector('.sc-fig-active-actions button[aria-pressed]');
 f.press(pinBtn);await settle(10);
 const pinDrawer=f.doc.querySelector('.sc-pin');
 const split=f.doc.querySelector('#split-view');
 assert.equal(pinDrawer.hidden,false,'pin drawer opens');
 assert.equal(pinDrawer.getAttribute('data-mode'),'bottom');
 assert.notEqual(split.style.getPropertyValue('margin-bottom'),'','bottom pin reserves bottom room');
 // Switch to side split
 f.press(pinDrawer.querySelector('.sc-pin-tools button[title*="split"], .sc-pin-tools button[title*="분할"]'));await settle(10);
 assert.equal(pinDrawer.getAttribute('data-mode'),'side');
 assert.equal(split.style.getPropertyValue('margin-bottom'),'','bottom margin restored in side mode');

 // Open Lightbox and step + close with Escape
 f.press(rail.querySelector('.sc-fig-active-actions button'));await settle(10);
 const lb=f.doc.querySelector('.sc-lb');
 assert.equal(lb.hidden,false,'lightbox opens');
 assert.match(lb.querySelector('.sc-lb-title').textContent,/Figure|Table/);
 f.doc.dispatchEvent(Object.assign(new f.win.Event('keydown',{bubbles:true}),{key:'Escape'}));await settle(10);
 assert.equal(lb.hidden,true,'Escape closes lightbox');

 // Clicking an inline reference citation opens Citation Popover and jumps to References rail tab
 const page=f.viewDoc.querySelector('.page[data-page-number="1"]');
 const refLink=f.viewDoc.createElement('div');
 refLink.setAttribute('data-sc-ra-ref','ref:1,ref:2');
 refLink.setAttribute('data-sc-ra-ref-label','[1, 2]');
 page.appendChild(refLink);
 await f.sessionOf().figuresPromise;
 // Ensure viewer link click listener is attached
 const diag=f.service.diagnose(f.reader,{fresh:false});
 await diag.drawLinks();
 page.appendChild(refLink);
 refLink.dispatchEvent(new f.viewDoc.defaultView.Event('click',{bubbles:true}));await settle(20);
 const pop=f.doc.querySelector('.sc-cite-pop');
 assert.equal(pop.hidden,false,'citation popover opens');
 assert.match(pop.textContent,/Tesson, F\. et al\./);
 // Click "Show in list" -> focuses reference in left rail and closes popover
 const showInList=[...pop.querySelectorAll('button')].find(b=>/Show in list|목록에서 보기/.test(b.textContent));
 assert.ok(showInList);
 f.press(showInList);await settle(20);
 assert.equal(pop.hidden,true);
 assert.equal(rail.querySelector('[data-fig-tab="refs"]').getAttribute('aria-selected'),'true');

 // Every button in rail, pin drawer, lightbox, popover carries data-safe/data-opens/data-writes
 for(const host of [rail,pinDrawer,lb,pop]){
  assert.deepEqual(ReaderAssist.unmarkedButtons(host),[],'all buttons marked in '+host.className);
 }

 diag.release();
 f.stop();
 assert.equal(f.doc.querySelectorAll('[data-sc-ra]').length,0,'every overlay removed on stop');
});

test('숨긴 창이나 백그라운드 탭에서는 슬라이드를 건너뛰고 page-width를 바로 다시 맞춘다',async()=>{
 /* On a hidden Gecko window (`open -gj`), CSS transitions stay frozen at 0% (leaving the panel at
    translateX(100%) off-screen) and content-window setTimeout is throttled past 1 s. Skipping the
    slide on hidden documents, scheduling layout settle on unthrottled timers, and bridging a stale
    inner container width during named-zoom refit keeps both panel position and page-width accurate. */
 const f=fixture();
 Object.defineProperty(f.doc,'hidden',{value:true,configurable:true});
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1512,configurable:true});
 const split=f.doc.querySelector('#split-view');split.style.setProperty('inset-inline-end','0px');
 const inset=()=>Number(String(split.style.getPropertyValue('inset-inline-end')).replace('px',''))||0;
 const room=()=>1512-180-inset();
 split.getBoundingClientRect=()=>({left:180,right:1512-inset(),top:41,bottom:941,width:room(),height:900});
 const view=f.core._primaryView;
 view._container={get clientWidth(){return room();}};
 view._iframe={style:{width:'100%'},getBoundingClientRect:()=>({left:180,right:1512-inset(),top:41,bottom:941,width:room(),height:900})};
 // Simulate pdf.js container whose natural clientWidth lags at 1332 unless bridged by inline style.width.
 let inlineW='';
 const containerStyle={
  get width(){return inlineW;},
  set width(v){inlineW=String(v||'');},
  getPropertyValue(k){return k==='width'?inlineW:'';},
  getPropertyPriority(){return '';},
  setProperty(k,v){if(k==='width')inlineW=String(v||'');},
  removeProperty(k){if(k==='width')inlineW='';}
 };
 let currentScale=2.0,scaleValue='page-width',pageWidth=1292;
 const pv={
  container:{
   style:containerStyle,
   get clientWidth(){return inlineW?parseFloat(inlineW):1332;},
   scrollWidth:1332,scrollLeft:0,
   querySelector:sel=>sel==='.page'?{getBoundingClientRect:()=>({left:0,right:pageWidth,top:0,bottom:1000,width:pageWidth,height:1000})}:null
  },
  get currentScale(){return currentScale;},
  set currentScale(v){currentScale=v;pageWidth=Math.round(646*v);},
  get currentScaleValue(){return scaleValue;},
  set currentScaleValue(v){
   scaleValue=String(v);
   if(scaleValue==='page-width'){
    currentScale=(pv.container.clientWidth-40)/646;
    pageWidth=Math.round(pv.container.clientWidth-40);
   }
  },
  update(){}
 };
 const win=view._iframeWindow;win.PDFViewerApplication={pdfViewer:pv};win.Event=f.win.Event;win.dispatchEvent=()=>{};
 // Wrap doc.defaultView with a throttled content-window setTimeout without mutating globalThis.setTimeout.
 let contentTimers=0;
 const contentWin=new Proxy(f.win,{
  get(target,prop){
   if(prop==='matchMedia')return ()=>({matches:false});
   if(prop==='setTimeout')return ()=>{contentTimers++;return -999;};
   if(prop==='clearTimeout')return ()=>{};
   const v=Reflect.get(target,prop,target);
   return typeof v==='function'?v.bind(target):v;
  }
 });
 Object.defineProperty(f.doc,'defaultView',{configurable:true,get:()=>contentWin});
 const diag=f.service.diagnose(f.reader,{fresh:true});
 diag.slide(true);
 diag.open();
 // Slide is skipped on hidden doc: no frozen translateX(100%) or transition.
 assert.equal(diag.panel().hidden,false);
 assert.equal(diag.panel().style.transform,'');
 await new Promise(r=>realSetTimeout(r,120));
 assert.equal(contentTimers,0,'layout timers bypassed the throttled hidden content window');
 assert.equal(scaleValue,'page-width','named zoom mode preserved');
 assert.ok(pageWidth<=room()+1,`page shrank to ${pageWidth}px inside ${room()}px room`);
 assert.equal(inlineW,'','temporary container width bridge restored cleanly');
 diag.close();
 await new Promise(r=>realSetTimeout(r,120));
 assert.equal(diag.panel().hidden,true);
 assert.equal(pageWidth,1292,'closing restores full page-width');
 diag.release();
 f.stop();
});

test('리사이저 드래그 중 iframe 포인터를 막고 전환을 끄며, 링크 재페인팅과 sync는 불필요한 흔들림을 만들지 않는다',async()=>{
 const f=fixture();
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1360,configurable:true});
 const split=f.doc.querySelector('#split-view');split.style.setProperty('inset-inline-end','0px');
 const view=f.reader._internalReader._primaryView;
 const iframeStyle={pointerEvents:'',removeProperty(k){if(k==='pointer-events')this.pointerEvents='';}};
 view._iframe={style:iframeStyle,getBoundingClientRect:()=>({left:0,right:980,top:41,bottom:900,width:980,height:859})};
 await f.open();await settle(30);
 const panel=f.panel();
 const handle=panel.querySelector('.sc-ra-resizer');
 const down=new f.win.Event('pointerdown');down.button=0;down.clientX=988;down.pointerId=1;
 handle.dispatchEvent(down);
 assert.equal(panel.getAttribute('data-dragging'),'true','dragging disables panel transitions');
 assert.equal(iframeStyle.pointerEvents,'none','iframe does not steal pointer during fast drag');
 const move=new f.win.Event('pointermove');move.clientX=920;move.pointerId=1;
 handle.dispatchEvent(move);
 const up=new f.win.Event('pointerup');up.pointerId=1;
 handle.dispatchEvent(up);
 assert.equal(panel.getAttribute('data-dragging'),null,'drag state clears on release');
 assert.equal(iframeStyle.pointerEvents,'','iframe pointer-events restored');

 // Steady-state sync() must not reset split-view styles when nothing drifted
 const beforeInset=split.style.getPropertyValue('inset-inline-end');
 let setCalls=0;
 const origSet=split.style.setProperty.bind(split.style);
 split.style.setProperty=(k,v,p)=>{setCalls++;return origSet(k,v,p);};
 await f.sync();
 assert.equal(setCalls,0,'steady 1s sync does not touch layout styles when nothing drifted');
 assert.equal(split.style.getPropertyValue('inset-inline-end'),beforeInset);
 split.style.setProperty=origSet;

 // Incremental link painting: already-stamped page links survive repeat pagerendered without flicker
 const s=f.sessionOf();
 s.figures=[{id:'main:1',kind:'figure',group:'main',label:'Figure 1',number:1,page:2,text:'Demo caption'}];
 s.figItems=s.figures;
 s.refs=[{id:'ref:1',num:1,label:'[1] Kim (2025)',text:'Kim et al. 2025.',raw:'1. Kim et al. 2025.',firstAuthor:'Kim',firstAuthorNorm:'kim',year:'2025',yearNum:'2025',page:4,citedPages:[],citeCount:0}];
 const p3=f.viewDoc.querySelector('.page[data-page-number="3"]');
 p3.getBoundingClientRect=()=>({left:0,top:0,width:600,height:800});
 const layer=f.viewDoc.createElement('div');layer.className='textLayer';
 const span=f.viewDoc.createElement('span');span.textContent='As shown in Fig. 1 and [1], it works.';
 layer.appendChild(span);p3.appendChild(layer);
 f.viewDoc.createRange=()=>({setStart(){},setEnd(){},getClientRects:()=>[{left:60,top:80,width:40,height:14}],detach(){}});
 const busHandlers={};
 view._iframeWindow.PDFViewerApplication={eventBus:{on:(n,fn)=>{(busHandlers[n]||=[]).push(fn);},off(){}}};
 await f.sync();
 for(const fn of busHandlers.pagerendered||[])fn();
 const firstLink=p3.querySelector('[data-sc-ra-fig]');
 assert.ok(firstLink,'figure link painted on first render');
 for(const fn of busHandlers.pagerendered||[])fn();
 assert.strictEqual(p3.querySelector('[data-sc-ra-fig]'),firstLink,'repeat pagerendered keeps existing link DOM node without flicker');

 // Clicking neutral white space inside the PDF viewer dismisses an open citation popover
 s.citePop.hidden=false;
 const blankDown=new f.win.Event('pointerdown',{bubbles:true});
 p3.dispatchEvent(blankDown);
 assert.equal(s.citePop.hidden,true,'outside pointerdown in viewer dismisses citation popover');
 f.stop();
});

test('20회 개선 검증: PDF iframe 안에서도 ESC 계층 닫기, Shift+클릭 직행 확대, 캡션 숨김, 흰 여백 자동 크롭, 핀 단축키·돌아가기 바가 동작한다',async()=>{
 // 1. Smart whitespace auto-crop bounds (R6)
 const makeRGBA=(w,h,rect)=>{
  const buf=new Uint8ClampedArray(w*h*4);
  buf.fill(255);
  if(rect){
   for(let y=rect.y;y<rect.y+rect.h;y++){
    for(let x=rect.x;x<rect.x+rect.w;x++){
     const i=(y*w+x)*4;
     buf[i]=30;buf[i+1]=50;buf[i+2]=80;buf[i+3]=255;
    }
   }
  }
  return buf;
 };
 // A 200x200 page with figure content centered in 50..150 x 40..140 -> trimmed tightly!
 const trimmed=ReaderAssist.findContentBounds(makeRGBA(200,200,{x:50,y:40,w:100,h:100}),200,200,{pad:10});
 assert.ok(trimmed,'trims wasted white margins around a figure');
 assert.ok(trimmed.x>=38&&trimmed.x<=42&&trimmed.width<=125&&trimmed.height<=125);
 // Full-bleed figure (almost entire page covered) -> untouched!
 assert.equal(ReaderAssist.findContentBounds(makeRGBA(200,200,{x:4,y:4,w:192,h:192}),200,200,{pad:10}),null);
 // Completely blank white page -> untouched!
 assert.equal(ReaderAssist.findContentBounds(makeRGBA(200,200,null),200,200,{pad:10}),null);

 // 2. Full layered ESC stack from inside PDF viewer iframe (vdoc) + Shift+Click Lightbox + shortcuts + return bar
 const richPaper=()=>({
  title:'MANTIS defence',
  abstract:'Summary.',
  sections:[
   {heading:'Introduction',level:1,page:2,kind:'body',paragraphs:[para(2,'As shown in Fig. 1A and Fig. 2 [1].')]},
   {heading:'Results',level:1,page:4,kind:'body',paragraphs:[para(4,'Further data in Fig. 2.')]}
  ],
  captions:[
   {kind:'figure',label:'Figure 1',text:'Figure 1 | Architecture of MANTIS.',page:9},
   {kind:'figure',label:'Figure 2',text:'Figure 2 | Cryo-EM complex.',page:10}
  ],
  references:[
   {page:7,text:'1. Tesson, F. et al. Antiviral systems. Nat. Commun. 13 (2022). doi:10.1038/s41467-022-30269-9'}
  ],
  footnotes:[],skipped:{headers:[],footers:[],pageNumbers:[],equations:[],tables:[],other:[]},stats:{pages:12}
 });
 const f=fixture({structured:richPaper()});
 const launched=[];f.Z.launchURL=url=>launched.push(url);
 Object.defineProperty(f.doc.documentElement,'clientWidth',{value:1600,configurable:true});
 await f.sync();
 const s=f.sessionOf();
 await s.figuresPromise;
 const diag=f.service.diagnose(f.reader,{fresh:false});
 await diag.drawLinks();

 // Build an in-text figure link inside vdoc (the PDF viewer iframe)
 const p1=f.viewDoc.querySelector('.page[data-page-number="1"]');
 const figLink=f.viewDoc.createElement('div');
 figLink.setAttribute('data-sc-ra-fig','1');
 figLink.setAttribute('data-sc-ra-fig-id','main:1');
 p1.appendChild(figLink);

 // Plain click in vdoc -> opens Left Figure Rail -> pressing Escape IN vdoc immediately closes the Rail!
 figLink.dispatchEvent(new f.viewDoc.defaultView.Event('click',{bubbles:true,cancelable:true}));
 await settle(20);
 assert.equal(s.figOpen,true,'clicking figure opens Left Rail');
 assert.equal(f.doc.querySelector('.sc-fig').hidden,false);
 const escInVdoc=Object.assign(new f.viewDoc.defaultView.Event('keydown',{bubbles:true,cancelable:true}),{key:'Escape'});
 f.viewDoc.dispatchEvent(escInVdoc);
 await settle(10);
 assert.equal(escInVdoc.defaultPrevented,true,'Escape inside PDF viewer iframe is captured');
 assert.equal(s.figOpen,false,'Escape right after clicking a figure closes the figure window');
 assert.equal(f.doc.querySelector('.sc-fig').hidden,true);

 // Shift+Click on in-text Fig. 1 -> opens Full-Screen Lightbox directly!
 s.figActedAt=0;
 const shiftClick=Object.assign(new f.viewDoc.defaultView.Event('click',{bubbles:true,cancelable:true}),{shiftKey:true});
 figLink.dispatchEvent(shiftClick);
 await settle(15);
 const lb=f.doc.querySelector('.sc-lb');
 assert.equal(lb.hidden,false,'Shift+Click on Fig. 1 opens Lightbox directly');
 assert.match(lb.querySelector('.sc-lb-count').textContent,/1 \/ 2/,'counter shows 1 / 2');

 // Lightbox keyboard shortcuts: 'c' toggles caption, '+' zooms in, '0' resets, ']' steps to Fig 2, 'p' pins
 const sendKey=(target,key)=>target.dispatchEvent(Object.assign(new f.win.Event('keydown',{bubbles:true,cancelable:true}),{key}));
 assert.equal(lb.querySelector('.sc-lb-cap').hidden,false);
 sendKey(f.doc,'c');
 assert.equal(lb.querySelector('.sc-lb-cap').hidden,true,'C hides caption for 100% height');
 sendKey(f.doc,'c');
 assert.equal(lb.querySelector('.sc-lb-cap').hidden,false,'C restores caption');
 sendKey(f.doc,'+');
 assert.equal(s.lbZoom,1.25,'+ zooms in');
 sendKey(f.doc,'0');
 assert.equal(s.lbZoom,1,'0 resets zoom');
 sendKey(f.doc,']');
 assert.equal(s.lbItem.label,'Figure 2','] steps to next figure');
 assert.match(lb.querySelector('.sc-lb-count').textContent,/2 \/ 2/);
 sendKey(f.doc,'p');
 assert.equal(s.pins.length,1,'P pins figure from Lightbox');
 assert.equal(f.doc.querySelector('.sc-pin').hidden,false);

 // Layered Escape stack: open Rail + search + Citation Popover + Pin + Lightbox -> each Escape peels one layer
 f.press(f.container.querySelector('button[data-sc-btn="nav"]'));await settle(15);
 s.fig.search.value='MANTIS';
 s.citePop.hidden=false;
 sendKey(f.viewDoc,'Escape');assert.equal(lb.hidden,true,'1st Esc closes Lightbox');
 sendKey(f.viewDoc,'Escape');assert.equal(s.citePop.hidden,true,'2nd Esc closes Citation Popover');
 sendKey(f.viewDoc,'Escape');assert.equal(s.fig.search.value,'','3rd Esc clears Rail search');
 sendKey(f.viewDoc,'Escape');assert.equal(s.pins.length,0,'4th Esc closes Pin Drawer');
 assert.equal(s.figOpen,true,'Rail still open until next Esc');
 sendKey(f.viewDoc,'Escape');assert.equal(s.figOpen,false,'5th Esc closes Left Rail');

 // Pin Drawer prev/next + per-pin zoom + Return-to-page bar + DOI link in Citation Popover
 f.press(f.container.querySelector('button[data-sc-btn="nav"]'));await settle(15);
 const goPageBtn=[...f.doc.querySelectorAll('.sc-fig-active-actions button')].at(-1);
 f.press(goPageBtn);await settle(10);
 assert.equal(s.fig.returnBar.hidden,false,'jumping to a figure page shows return-to-reading-page bar');
 assert.match(s.fig.returnBtn.textContent,/p\. 3|p\.3/,'remembers reading page 3');
 f.press(s.fig.returnBtn);await settle(10);
 assert.equal(s.fig.returnBar.hidden,true,'clicking return bar hides it and jumps back');
 assert.equal(f.navs.at(-1).pageIndex,2);

 // DOI button inside Citation Popover launches https://doi.org/...
 const refLink=f.viewDoc.createElement('div');
 refLink.setAttribute('data-sc-ra-ref','ref:1');
 refLink.setAttribute('data-sc-ra-ref-label','[1]');
 p1.appendChild(refLink);
 s.figActedAt=0;
 refLink.dispatchEvent(new f.viewDoc.defaultView.Event('click',{bubbles:true,cancelable:true}));
 await settle(20);
 const doiBtn=f.doc.querySelector('.sc-cite-pop button[data-opens="network"]');
 assert.ok(doiBtn,'DOI button present and marked data-opens=network');
 f.press(doiBtn);await settle(5);
 assert.deepEqual(launched,['https://doi.org/10.1038/s41467-022-30269-9']);

 // Verify zero unmarked buttons across all overlays
 for(const sel of ['.sc-ra','.sc-fig','.sc-pin','.sc-lb','.sc-cite-pop']){
  assert.deepEqual(ReaderAssist.unmarkedButtons(f.doc.querySelector(sel)),[],'all buttons marked in '+sel);
 }

 diag.release();
 f.stop();
});

test('레전드 제목과 패널 라벨((A)/(B)/a,/b,)만 안전하게 <strong>으로 볼드 처리하고 일반 본문은 볼드하지 않는다',async()=>{
 const legend='Figure 2 | The number and orientation of MANTIS sites influence efficiency. (A) Schematic with Vitamin A, Lipid A, and a = 0.05 shown in (B). (B) Plaque counts.';
 const paper={
  title:'MANTIS defence',
  abstract:'Summary.',
  sections:[{heading:'Results',level:1,page:0,kind:'body',paragraphs:[para(0,'See Fig. 2 for restriction.')]}],
  captions:[{kind:'figure',label:'Figure 2',text:legend,page:1}],
  references:[],footnotes:[],skipped:{headers:[],footers:[],pageNumbers:[],equations:[],tables:[],other:[]},stats:{pages:2}
 };
 const f=fixture({structured:paper});
 await f.sync();
 const s=f.sessionOf();
 await s.figuresPromise;
 // Open Navigator Rail
 f.press(f.container.querySelector('button[data-sc-btn="nav"]'));
 await settle(30);
 const assertCapDom=(node,where)=>{
  assert.ok(node,`${where} exists`);
  assert.equal(node.textContent,legend,`${where} keeps exact textContent`);
  const titles=[...node.querySelectorAll('strong.sc-cap-title')].map(n=>n.textContent);
  const panels=[...node.querySelectorAll('strong.sc-cap-panel')].map(n=>n.textContent);
  assert.deepEqual(titles,['Figure 2 | The number and orientation of MANTIS sites influence efficiency.'],`${where} bolds title`);
  assert.deepEqual(panels,['(A)','(B)'],`${where} bolds only real panel labels, not Vitamin A or prose cross-ref (B)`);
 };
 assertCapDom(f.doc.querySelector('.sc-fig-caption'),'active card caption');
 assertCapDom(f.doc.querySelector('.sc-thumb-cap'),'gallery thumb caption');
 // Pin to verify Pin Drawer caption
 f.press(f.doc.querySelector('.sc-fig-active-actions button:nth-child(2)'));
 await settle(15);
 assertCapDom(f.doc.querySelector('.sc-pin-cap'),'pin drawer caption');
 // Open Lightbox to verify Lightbox caption
 f.press(f.doc.querySelector('.sc-fig-active-actions button:nth-child(1)'));
 await settle(15);
 assertCapDom(f.doc.querySelector('.sc-lb-cap'),'lightbox caption');
 f.stop();
});

test('1페이지 저자 소속 위첨자(2,4 / 2,6)에는 참고문헌 점선 링크를 달지 않고 본문 인용에만 단다',async()=>{
 const paper={
  title:'MANTIS defence',
  abstract:'Summary.',
  sections:[{heading:'Introduction',level:1,page:1,kind:'body',paragraphs:[para(1,'Bacterial defence systems are diverse.')]}],
  captions:[],
  references:[
   {page:10,text:'2. Tesson F et al. Systematic identification of antiviral systems. Nature Communications 2022.'},
   {page:10,text:'4. Doron S et al. Systematic discovery of antiphage defense systems. Science 2018.'}
  ],
  footnotes:[],skipped:{headers:[],footers:[],pageNumbers:[],equations:[],tables:[],other:[]},stats:{pages:2}
 };
 const f=fixture({structured:paper});
 await f.sync();
 const p1=f.viewDoc.createElement('div');p1.className='page';p1.setAttribute('data-page-number','1');
 p1.getBoundingClientRect=()=>({left:0,top:0,right:600,bottom:800,width:600,height:800});
 const l1=f.viewDoc.createElement('div');l1.className='textLayer';
 const mkSpan=(txt,rect)=>{const sp=f.viewDoc.createElement('span');sp.textContent=txt;sp.getBoundingClientRect=()=>rect;return sp;};
 l1.appendChild(mkSpan('Anna Olina',{left:100,top:200,right:180,bottom:214,width:80,height:14}));
 l1.appendChild(mkSpan('2,4',{left:181,top:198,right:195,bottom:207,width:14,height:9}));
 l1.appendChild(mkSpan('A\u01AFilia'+'tions',{left:250,top:340,right:330,bottom:354,width:80,height:14}));
 p1.appendChild(l1);
 const p2=f.viewDoc.createElement('div');p2.className='page';p2.setAttribute('data-page-number','2');
 p2.getBoundingClientRect=()=>({left:0,top:0,right:600,bottom:800,width:600,height:800});
 const l2=f.viewDoc.createElement('div');l2.className='textLayer';
 l2.appendChild(mkSpan('Bacterial defence systems',{left:100,top:200,right:260,bottom:214,width:160,height:14}));
 l2.appendChild(mkSpan('2,4',{left:261,top:198,right:275,bottom:207,width:14,height:9}));
 p2.appendChild(l2);
 f.viewDoc.body.appendChild(p1);f.viewDoc.body.appendChild(p2);
 const diag=f.service.diagnose(f.reader,{});
 await diag.drawLinks();
 assert.equal(p1.querySelectorAll('[data-sc-ra-ref]').length,0,'page 1 author affiliation 2,4 gets no citation overlay');
 assert.equal(p2.querySelectorAll('[data-sc-ra-ref]').length,1,'page 2 body superscript 2,4 still gets citation link');
 diag.release();
 f.stop();
});

/* Page 1 as pdf.js lays it out: [text, left, top, width, height] per span, BR where a line ends. All of it is made up.
   A Range over a part of a span is as wide as its share of the letters. */
const BR=null;
const measured=()=>{let from=0,to=0,node=null;return {setStart(n,at){node=n;from=at;},setEnd(n,at){to=at;},
 getBoundingClientRect(){const box=node.parentNode.getBoundingClientRect(),one=box.width/node.data.length,left=box.left+from*one,width=(to-from)*one;return {...box,left,right:left+width,width};}};};
async function firstPage(rows,{sections=[],captions=[],filed=[],pages=1}={}){
 const f=fixture({structured:{title:'A made-up study of moss',abstract:'',sections,captions,
  references:Array.from({length:12},(_,i)=>({page:9,text:`${i+1}. Writer${i+1}, A. et al. Made-up reference number ${i+1}. J. Moss 20${10+i}.`})),
  footnotes:[],skipped:{headers:[],footers:[],pageNumbers:[],equations:[],tables:[],other:filed.map(text=>({page:0,text,reason:'front matter: authors or other front matter'}))},stats:{pages:10}}});
 await f.sync();
 f.viewDoc.createRange=measured;
 const linked=[];
 for(let n=1;n<=pages;n++){
  const page=f.viewDoc.querySelector(`.page[data-page-number="${n}"]`);
  page.getBoundingClientRect=()=>({left:0,top:0,right:600,bottom:800,width:600,height:800});
  const layer=f.viewDoc.createElement('div');layer.className='textLayer';
  for(const row of rows){
   if(row===BR){layer.appendChild(f.viewDoc.createElement('br'));continue;}
   const [text,left,top,width,height]=row;
   const span=f.viewDoc.createElement('span');span.textContent=text;
   span.getBoundingClientRect=()=>({left,top,right:left+width,bottom:top+height,width,height});
   layer.appendChild(span);
  }
  page.appendChild(layer);linked.push(page);
 }
 const diag=f.service.diagnose(f.reader,{});
 await diag.drawLinks();
 const labels=n=>[...linked[n-1].querySelectorAll('[data-sc-ra-ref]')].map(node=>node.getAttribute('data-sc-ra-ref-label'));
 return {f,diag,page:linked[0],labels,end(){diag.release();f.stop();}};
}
const prose=(...texts)=>[{heading:'',level:1,page:0,kind:'body',paragraphs:[para(0,...texts)]}];
// An author line, a text without a heading, and the addresses in small print under it, with an e-mail address.
const NAMES=[['Mira Fenwick',60,100,80,14],['1,2',141,98,14,9],[', Otto Brandel',156,100,80,14],['2',237,98,5,9],['& Ines Calloway',244,100,90,14],['3',335,98,5,9]];
const ADDRESSES=[['1',60,740,4,6],['Institute of Moss, Northtown, Norland.',65,741,150,9],['2',216,740,4,6],['School of Ferns, Southtown, Sudland.',221,741,150,9],['3',372,740,4,6],['Fern College, Westtown, Vestland. e-mail: mira@moss.example',377,741,200,9]];

test('첫 쪽에 초록 제목이 없고 이메일이 있어도 본문 위첨자 번호에는 링크가 달리고, 저자와 소속 번호에는 달리지 않는다',async()=>{
 const p=await firstPage([...NAMES,
  ['Mosses hold water for weeks',60,300,150,12],['4',211,298,5,8],['. Their leaves close at noon',217,300,150,12],['5–7',368,298,14,8],[' and open again.',383,300,80,12],
  ['Roots are missing in every species (Bryum)',60,320,220,12],['8,9',281,318,14,8],['.',296,320,3,12],
  ...ADDRESSES],
  {sections:prose('Mosses hold water for weeks.','Their leaves close at noon and open again.','Roots are missing in every species (Bryum).'),pages:2,
   filed:['Mira Fenwick, Otto Brandel & Ines Calloway','Institute of Moss, Northtown, Norland. School of Ferns, Southtown, Sudland. Fern College, Westtown, Vestland. e-mail: mira@moss.example']});
 assert.deepEqual(p.labels(1),['4','5–7','8,9'],'the numbers after the words of a sentence, and none after a name or an address');
 assert.ok(p.labels(2).length>3,'the rule is for page 1 alone: any later page is read as before');
 // A press opens the very references the number names.
 const links=p.diag.citationLinks(1);
 assert.deepEqual(links.map(link=>link.numbers),[[4],[5,6,7],[8,9]]);
 p.diag.pressLink(0,links[1].node);await settle(20);
 assert.deepEqual(p.diag.citationState(),{open:true,numbers:[5,6,7]});
 assert.match(p.f.doc.querySelector('.sc-cite-pop').textContent,/Made-up reference number 5\./);
 p.diag.closeCitation();
 assert.deepEqual(p.diag.citationState(),{open:false,numbers:[]});
 p.end();
});

test('첫 쪽 왼쪽 단 가운데에 제목이 있어도 오른쪽 단 위쪽의 본문 번호와 제목 위 본문의 번호에 링크가 달린다',async()=>{
 const p=await firstPage([...NAMES,
  ['Moss grows on stone',60,300,120,12],['1',181,298,5,8],['.',187,300,3,12],
  ['Introduction',60,500,80,14],['Stone walls are old',60,520,110,12],['2',171,518,5,8],['.',177,520,3,12],
  ['and shade keeps them wet',320,300,130,12],['3',451,298,5,8],['.',457,300,3,12],
  ...ADDRESSES],
  {sections:prose('Moss grows on stone.','Stone walls are old, and shade keeps them wet.')});
 assert.deepEqual(p.labels(1),['1','2','3'],'where a heading stands says nothing about the other column, and the addresses under it stay clean');
 p.end();
});

test('첫 쪽에서 저자 줄이 본문으로, 초록 첫 줄이 저자 쪽으로 잘못 나뉘어도 이름이 아닌 문장의 번호에만 링크가 달린다',async()=>{
 const p=await firstPage([...NAMES,
  ['Mosses have covered stone since the first rain',60,300,220,12],['4,5',281,298,14,8],[', yet few were counted.',296,300,110,12],
  ['Fig. 1 | Leaves of a moss at noon, redrawn from earlier work',60,600,280,10],['6',341,598,4,7],['.',346,600,3,10],
  ...ADDRESSES],
  {sections:prose('Mira Fenwick, Otto Brandel & Ines Calloway'),
   captions:[{kind:'figure',label:'Fig. 1',text:'Fig. 1 | Leaves of a moss at noon, redrawn from earlier work.',page:0}],
   filed:['Received: 3 May 2020 Mira Fenwick, Otto Brandel & Ines Calloway Mosses have covered stone since the first rain, yet few were counted.','Institute of Moss, Northtown, Norland. School of Ferns, Southtown, Sudland.']});
 assert.deepEqual(p.labels(1),['4,5','6'],'the words decide, not the drawer the extractor put them in');
 p.end();
});

const back=(...texts)=>[{heading:'Abbreviations',level:1,page:0,kind:'back',paragraphs:[para(0,...texts)]}];
// Lays the texts of one line side by side: a number is small and raised, everything else is of the size of the text.
const line=(top,...texts)=>{let left=60;return texts.map(text=>{const small=/^\s*\d/.test(text),width=Math.max(2,text.length*(small?4:6)),row=[text,left,small?top-2:top,width,small?8:12];left+=width;return row;});};

test('초록 뒤 약어 목록 때문에 첫 쪽 본문이 뒷부분으로 나뉘어도 본문 번호에 링크가 달린다',async()=>{
 const p=await firstPage([...NAMES,...line(300,'Mosses dry out in summer','4',' and wake with the rain','5,6','.'),...ADDRESSES],
  {sections:back('MO Moss organ.','Mosses dry out in summer and wake with the rain.')});
 assert.deepEqual(p.labels(1),['4','5,6']);
 p.end();
});

test('하이픈이 든 이름과 소문자가 낀 성 옆의 번호에는 링크가 달리지 않는다',async()=>{
 const p=await firstPage([...line(100,'Gu-rong Bax','1',', To-ping Tal','2',', Mi-young Lim','3',' & Ina della Fonte','4'),BR,
  ...line(120,'Ottoline van Bergenfeld','5'),BR,...line(160,'Bax Gu\u2010rong','1',', Tal To\u2011ping','2'),BR,...line(140,'Sol p','ark','6',', Bergthora Bj\u00a8ornsdal','8'),BR,
  ...line(300,'Mosses dry out in summer','7','.')],
  {sections:prose('Mosses dry out in summer.'),
   filed:['Gu-rong Bax, To-ping Tal, Mi-young Lim & Ina della Fonte','Received in May from Bax Gu\u2010rong, Tal To\u2011ping, the mosses were kept dry and cold for many weeks.','Sol park, Bergthora Bj\u00a8ornsdal, Mira Fenwick & Ines Calloway','Received in May from Bergthora Bj\u00a8ornsdal, the mosses were kept dry and cold for many weeks.','Received in May from Ottoline van Bergenfeld, the mosses were kept dry and cold for many weeks.']});
 assert.deepEqual(p.labels(1),['7']);
 p.end();
});

test('저자 이름이 본문 문장 안에 한 번 더 나와도 저자 줄의 번호에는 링크가 달리지 않고, 소속이 섞인 문장과 같은 말로 끝난 본문에는 달린다',async()=>{
 const p=await firstPage([...NAMES,...line(300,'Mosses dry out in summer','4','.'),...ADDRESSES],
  {sections:prose('Mosses dry out in summer.','These authors contributed equally to the work on moss: Mira Fenwick, Otto Brandel & Ines Calloway.',
    'Moss House, Stone Yard, Northtown, Norland, Fern Hall, Old Mill Road, Southtown, Sudland, Reed Barn, Westtown, Vestland where mosses dry out in summer.'),
   filed:['Mira Fenwick, Otto Brandel & Ines Calloway']});
 assert.deepEqual(p.labels(1),['4']);
 p.end();
});

test('다음 쪽으로 이어지는 문장에 소속 줄이 끼어들어도 앞에 빈칸이 있는 소속 번호에는 링크가 달리지 않는다',async()=>{
 const p=await firstPage([...line(300,'When mosses dry they fold','3',' and'),BR,
  ...line(740,'Institute of Moss, Northtown, Norland. ','2','School of Ferns, Southtown, Sudland.',' ','4 ','Fern College, Westtown.')],
  {sections:prose('When mosses dry they fold and Institute of Moss, Northtown, Norland. School of Ferns, Southtown, Sudland. Fern College, Westtown. their leaves until the rain comes back to the stone wall.')});
 assert.deepEqual(p.labels(1),['3'],'whether the space is in the text before the number or in a piece of its own');
 p.end();
});

test('빈칸 뒤의 번호는 앞이 문장의 낱말이고 뒤에 낱말이 붙지 않을 때만 인용이다',async()=>{
 const p=await firstPage([...line(300,'Moss was counted by its DNA (ref. ','7','). It grew in our earlier work',' ','8','.'),BR,
  ...line(320,'We fed it with heavy ','11','B and then'),BR,...line(340,'we asked Ines Calloway ','9','.')],
  {sections:prose('Moss was counted by its DNA (ref. 7).','It grew in our earlier work.','We fed it with heavy B and then we asked Ines Calloway.')});
 assert.deepEqual(p.labels(1),['7','8']);
 p.end();
});

test('앞뒤로 다 떨어져 있는 번호는 앞이 문장이면 인용이고, 뒤 낱말에 붙은 번호는 아니다',async()=>{
 const at=(left,text,small)=>[text,left,small?298:300,text.length*(small?4:6),small?8:12];
 const p=await firstPage([at(60,'small wet moss (SWM).'),at(192,'4,5',true),at(210,'However'),at(300,'of heavy moss water (HMW)'),at(456,'7',true),at(460,'Li')],
  {sections:prose('We grow small wet moss (SWM). However, it is not made of heavy moss water (HMW) Li.')});
 assert.deepEqual(p.labels(1),['4,5']);
 p.end();
});

test('틈 뒤의 번호 앞이 깨진 낱말이거나, 짧은 낱말 다음의 줄임말이어도 문장이면 링크가 달린다',async()=>{
 const at=(left,text,small)=>[text,left,small?298:300,text.length*(small?4:6),small?8:12];
 const p=await firstPage([at(60,'Rain has a LONG '),at(156,'\u019F'),at(162,'me'),at(180,'4',true),at(196,'and brings salts such as'),at(340,' '),at(346,'KCL'),at(370,'5',true),at(374,',')],
  {sections:prose('Rain has a LONG time and brings salts such as KCL, even here.')});
 assert.deepEqual(p.labels(1),['4','5']);
 p.end();
});

test('글꼴 탓에 깨진 글자 뒤의 번호에도 링크가 달린다: 추출기가 고친 글자를 화면 글에서도 고친다',async()=>{
 const p=await firstPage(line(300,'We studied the ac','\u019F','ons of the Sun','4','.'),{sections:prose('We studied the actions of the Sun.')});
 assert.deepEqual(p.labels(1),['4']);
 p.end();
});

test('첫 쪽 번호 앞의 글자는 열여섯 자를 견준다: 끝 몇 글자가 본문과 같거나 쪽 맨 위 짧은 이름이면 링크가 없다',async()=>{
 const p=await firstPage([...line(60,'Wu','1'),BR,...line(100,'Otto Steinwallmoss','2'),BR,...line(300,'Wuthering winds bend the old wall moss','3','.')],
  {sections:prose('Wuthering winds bend the old wall moss.')});
 assert.deepEqual(p.labels(1),['3']);
 p.end();
});

test('저자 쪽으로 나뉜 초록에서도 줄이 바뀌거나 약어로 끝난 문장의 번호에는 링크가 달리고, 소문자가 많은 주소에는 달리지 않는다',async()=>{
 const p=await firstPage([...line(300,'Every leaf kept a trace of old DNA'),BR,...line(320,'mosses','3',' and of a long life (QoL).','4',' It was counted by hand','5','.'),BR,
  ...line(740,'Institut de la Mousse, Universit\u00e9 de la For\u00eat verte','6')],
  {filed:['Institut de la Mousse, Universit\u00e9 de la For\u00eat verte. Every leaf kept a trace of old DNA mosses and of a long life (QoL). It was counted by hand.']});
 assert.deepEqual(p.labels(1),['3','4','5']);
 p.end();
});

test('독일어 문장과 기관 이름이 든 문장의 번호에도 링크가 달린다: 대문자로 시작하는 낱말이 많아도 문장이다',async()=>{
 const p=await firstPage([...line(300,'Die Moose halten das Wasser viele Wochen in ihren Bl\u00e4ttern','2',' und wachsen auf altem Stein','3','.'),BR,
  ...line(320,'Moss is a plant by the World Council of Ferns, Northern Office for Research on Moss (NORM)','4','.')],
  {sections:prose('Die Moose halten das Wasser viele Wochen in ihren Bl\u00e4ttern und wachsen auf altem Stein.','Moss is a plant by the World Council of Ferns, Northern Office for Research on Moss (NORM).')});
 assert.deepEqual(p.labels(1),['2','3','4']);
 p.end();
});

test('폭이 없는 빈칸 조각이 낱말마다 있는 논문에서도 앞 낱말에 붙은 번호에는 링크가 달리고, 틈 뒤의 소속 번호에는 달리지 않는다',async()=>{
 const empty=left=>[' ',left,300,0,12];
 const p=await firstPage([['Mosses',60,300,36,12],empty(96),['sleep.',99,300,36,12],empty(135),['4',135,298,4,8],empty(139),['Rain',142,300,24,12],empty(166),['wakes',169,300,30,12],empty(199),['them,',202,300,30,12],empty(232),['5,6',232,298,12,8],empty(244),['and',247,300,18,12],BR,
   ...line(740,'Institute of Moss, Northtown, Norland.',' 2','School of Ferns, Southtown.')],
  {sections:prose('Mosses sleep.','Rain wakes them, and Institute of Moss, Northtown, Norland. School of Ferns, Southtown. the walls turn green.')});
 assert.deepEqual(p.labels(1),['4','5,6'],'the gap that is seen decides, not a space in the text; the space can be in the piece of the number too');
 p.end();
});

test('작은 대문자로 조판해 첫 글자가 따로 떨어진 소문자 이름은 문장의 낱말이 아니다',async()=>{
 const p=await firstPage([...line(100,'m','ira ','f','enwick','1',', Otto ','b','randel','2',' and Ina ','c','alloway','3'),BR,...line(300,'Every leaf was counted by hand','4','.')],
  {filed:['mira fenwick, Otto brandel and Ina calloway of the garden and of the hall, who were all there for the moss.','Every leaf was counted by hand.']});
 assert.deepEqual(p.labels(1),['4']);
 p.end();
});

test('저자 줄이 초록 첫 문장에 이어 붙어도 저자 번호에는 링크가 달리지 않고, 그 문장의 번호에는 달린다',async()=>{
 const p=await firstPage([...line(100,'Mira Fenwick','1',', Otto Brandel','2',', Inesalda Alexandrine Calloway','3'),BR,...line(300,'Mosses hold rain for weeks','4',' in the Stone Garden','5','.')],
  {sections:prose('Mira Fenwick, Otto Brandel, Inesalda Alexandrine Calloway Mosses hold rain for weeks in the Stone Garden.')});
 assert.deepEqual(p.labels(1),['4','5']);
 p.end();
});

test('추출한 글에 없는 말이라도 소문자 낱말에 붙은 번호에는 링크가 달리고, 이름과 깨진 이름, 틈 뒤의 번호에는 달리지 않는다',async()=>{
 const p=await firstPage([...line(300,'Old Walls',' ','mos','ses.','4',' So do the ferns, ','5','F then'),BR,...line(320,'Ines D\ufffdalloway','6',', Otto Brandel','7'),BR,
   ...line(340,'WALLS HOLD us','8'),BR,...line(360,'이끼는 자란다.','9')],
  {sections:prose('Nothing of this page was read in its order.')});
 assert.deepEqual(p.labels(1),['4','9']);
 p.end();
});

test('번호 앞에 점이 길게 늘어서도 그 앞의 낱말까지 되짚는다',async()=>{
 const p=await firstPage(line(300,'Moss grows in the Stone Garden',...Array(40).fill('.'),'4',' and on walls.'),{sections:prose('Moss grows in the Stone Garden and on walls.')});
 assert.deepEqual(p.labels(1),['4']);
 p.end();
});

test('점과 번호만 수천 개 든 쪽도 첫 쪽 번호를 찾느라 처음까지 되짚지 않는다',async()=>{
 const p=await firstPage([]);
 let reads=0;const layer=p.page.querySelector('.textLayer'),pairs=600;
 for(let i=0;i<pairs*2;i++){
  const span=p.f.viewDoc.createElement('span'),small=i%2;span.textContent=small?'1':'.';
  const text=span.textContent,left=60+(i%40)*6,top=20+(i%700);
  Object.defineProperty(span,'textContent',{get(){reads++;return text;}});
  span.getBoundingClientRect=()=>({left,top:small?top-2:top,right:left+5,bottom:top+(small?6:12),width:5,height:small?8:12});
  layer.appendChild(span);
 }
 await p.diag.redrawLinks();
 assert.ok(reads>pairs,'the page was read');
 assert.ok(reads<pairs*150,`${reads} reads of ${pairs*2} pieces of text`);
 p.end();
});

test('한글 논문의 첫 쪽 본문 번호에도 링크가 달린다: 대문자가 없는 글도 문장이다',async()=>{
 const p=await firstPage([['홍이끼',60,100,40,14],['1',101,98,5,9],
  ['이끼는 물을 오래 머금는다고 알려져 있다',60,300,220,12],['2,3',281,298,14,8],['.',296,300,3,12],
  ...line(320,'고사리는 그늘진 돌담에서 천천히 자란다.','4',' 비가 오면 다시 푸르러진다.')],
  {sections:prose('이끼는 물을 오래 머금는다고 알려져 있다.'),filed:['홍이끼 고사리는 그늘진 돌담에서 천천히 자란다. 비가 오면 다시 푸르러진다.']});
 assert.deepEqual(p.labels(1),['2,3','4'],'also when the extractor put the sentence with the names');
 p.end();
});

test('한글 본문이 저자 쪽으로 나뉘어도 쉼표 뒤와 문장 가운데의 번호에 링크가 달리고, 한글 이름과 소속 번호에는 달리지 않는다',async()=>{
 const p=await firstPage([...line(100,'홍이끼나','1',', 고사리나','2',', 솔이끼나','3'),BR,...line(120,'북녘이끼대학교 자연과학대학,',' ','2','남녘고사리연구소 돌담연구실'),BR,
  ...line(300,'이끼는 오래전부터 돌담에서 자랐으며,','4',' 이 글에서 소개하는 새로운 돌담 안내서','5','는 비 오는 날을 다룬다.')],
  {filed:['홍이끼나, 고사리나, 솔이끼나','북녘이끼대학교 자연과학대학, 남녘고사리연구소 돌담연구실','이끼는 오래전부터 돌담에서 자랐으며, 이 글에서 소개하는 새로운 돌담 안내서는 비 오는 날을 다룬다.']});
 assert.deepEqual(p.labels(1),['4','5']);
 p.end();
});
