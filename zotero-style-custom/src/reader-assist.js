/* The reader panel: listen to the paper, a summary when it opens, a chat about
   it, and a paragraph-by-paragraph translation, all inside the Zotero reader.

   Where things live
   - The panel is an <aside> fixed to the right of the reader's own document
     (the same document the toolbar hook receives). Opening it moves #split-view
     over by the panel width; closing puts that back.
   - Text comes from pdf.js inside the reader (primary view's PDFViewerApplication)
     through StyleCustomPaperText, once per attachment, cached in the plugin's
     own folder keyed by file size and modification time. Without the extraction
     module, or when pdf.js cannot be reached, Zotero.PDFWorker.getFullText and the
     plain-text fallback in read-aloud.js stand in (no rectangles, so no highlight
     on the page; everything else works).
   - Nothing runs by itself except the opt-in summary (aiSummaryOnOpen). Every
     button that plays audio, calls an AI or a translator, or writes (memo, note,
     cache) says so with data-opens / data-writes; a button that only changes the
     view says data-safe="view". The self-check probe only measures: it presses
     nothing. unmarkedButtons() is the test of that contract. */
(function(root,factory){const api=factory(root);if(typeof module==='object'&&module.exports)module.exports=api;root.CustomStyleReaderAssist=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
 'use strict';
 const HTML='http://www.w3.org/1999/xhtml',SVG='http://www.w3.org/2000/svg';
 const WIDTH=372,MIN_WIDTH=280,RAIL_WIDTH=52,TOP=41,MAX_CHAT=200,CHAT_LIMIT=4000;
 // The PDF keeps at least this much of the reader's split area; below it the panel narrows, then folds to the rail.
 const MIN_PDF=360;
 // The panel's text buttons are pills; the button added to the reader's selection popup has the same corners.
 const BUTTON_RADIUS='999px';
 // The cached structure's own version: v2 is the extraction that reads the viewport itself (v1 often fell back to plain text).
 const STRUCT_VERSION=2,CACHE_PAPERS=200,CACHE_BYTES=100*1024*1024,STATE_PAPERS=5000,STATE_BYTES=300*1024*1024;
 const need=(name,file)=>root[name]||(typeof require==='function'?require(file):null);
 const clean=text=>String(text==null?'':text).replace(/\s+/g,' ').trim();
 // The extraction module (and the plain-text fallback) number pages from 0 and give rectangles as [x, y, w, h] from the top left of the page at scale 1.
 const PAGES_ARE_INDEXES=true;
 const PAGE_BASE=PAGES_ARE_INDEXES?1:0;
 const pageNumberOf=unit=>{const n=Number(unit&&unit.page);return Number.isFinite(n)?n+PAGE_BASE:null;};

 /* ---- talking to pdf.js in the reader's content compartment --------------
    pdf.js runs as content code; an object made here (chrome) cannot be read by it,
    so pdf.js destructuring {scale} from a chrome literal threw and every paper fell
    back to plain text. Nothing made here is handed to pdf.js any more except
    through toContent() (Cu.cloneInto, as Zotero's own reader code does), and the
    viewport is computed here from page.view and page.rotate instead of asking. */
 function toContent(value,win){
  const C=root.Components||globalThis.Components;
  try{if(C&&C.utils&&typeof C.utils.cloneInto==='function'&&win)return C.utils.cloneInto(value,win,{cloneFunctions:true});}catch(_){}
  return value;
 }
 /* What chrome code gets back from pdf.js is an Xray: a promise from content resolves, on the chrome side, to an
    Xray wrapper that shows none of pdf.js's own methods or fields (page.getTextContent was "not a function" in
    Zotero 9.0.6). Zotero's own reader code reaches content with .wrappedJSObject; Cu.waiveXrays does the same for
    any value. Everything read through a waived object is copied into plain chrome values before it is used. */
 function waive(value){
  if(value===null||value===undefined||(typeof value!=='object'&&typeof value!=='function'))return value;
  const C=root.Components||globalThis.Components;
  try{if(C&&C.utils&&typeof C.utils.waiveXrays==='function')return C.utils.waiveXrays(value);}catch(_){}
  try{return value.wrappedJSObject||value;}catch(_){return value;}
 }
 function contentFunction(fn,win){
  const C=root.Components||globalThis.Components;
  try{if(C&&C.utils&&typeof C.utils.exportFunction==='function'&&win)return C.utils.exportFunction(fn,win);}catch(_){}
  return fn;
 }
 /* pdf.js PageViewport at a scale, as numbers: the same matrix pdf.js builds (see PageViewport in pdf.mjs). */
 function viewportFor(view,rotate=0,{scale=1,userUnit=1}={}){
  const box=Array.from(view||[0,0,612,792]).map(Number),k=scale*(Number(userUnit)||1);
  const cx=(box[2]+box[0])/2,cy=(box[3]+box[1])/2;
  let r=((Number(rotate)||0)%360+360)%360;
  const [a,b,c,d]=r===90?[0,1,1,0]:r===180?[-1,0,0,1]:r===270?[0,-1,-1,0]:[1,0,0,-1];
  let ox,oy,width,height;
  if(a===0){ox=Math.abs(cy-box[1])*k;oy=Math.abs(cx-box[0])*k;width=(box[3]-box[1])*k;height=(box[2]-box[0])*k;}
  else{ox=Math.abs(cx-box[0])*k;oy=Math.abs(cy-box[1])*k;width=(box[2]-box[0])*k;height=(box[3]-box[1])*k;}
  return {width,height,rotation:r,scale,transform:[a*k,b*k,c*k,d*k,ox-a*k*cx-c*k*cy,oy-b*k*cx-d*k*cy]};
 }
 /* Rectangles from the extraction ([x, y, w, h], top left, scale 1, the page's own rotation) as boxes in percent
    of a live viewport (any zoom, any rotation the reader applies): back to PDF user space, then forward. */
 function overlayBoxes(rects,size,viewport){
  if(!size||!Array.isArray(size.transform)||!Array.isArray(rects))return [];
  const [a,b,c,d,e,f]=size.transform,det=a*d-b*c;if(!det)return [];
  const back=(vx,vy)=>[(d*(vx-e)-c*(vy-f))/det,(-b*(vx-e)+a*(vy-f))/det];
  const v=viewport&&Array.isArray(viewport.transform)&&viewport.width>0&&viewport.height>0?viewport:{transform:size.transform,width:size.width,height:size.height};
  const [A,B,C,D,E,F]=v.transform;
  const fwd=([x,y])=>[A*x+C*y+E,B*x+D*y+F];
  return rects.filter(r=>Array.isArray(r)&&r.length>=4).map(([x,y,w,h])=>{
   const pts=[[x,y],[x+w,y],[x,y+h],[x+w,y+h]].map(([px,py])=>fwd(back(px,py)));
   const xs=pts.map(p=>p[0]),ys=pts.map(p=>p[1]);
   const L=Math.min(...xs),T=Math.min(...ys),R=Math.max(...xs),Bm=Math.max(...ys);
   return {left:L/v.width*100,top:T/v.height*100,width:(R-L)/v.width*100,height:(Bm-T)/v.height*100};
  });
 }

 /* One band per line of the sentence.

    Drawn straight from the extraction, a sentence is a stack of rectangles that each hug their own run of
    glyphs: they start and end a pixel apart, their heights differ where a superscript or an italic sits, and
    the eye reads that as a ragged block (the reader, 2026-10-11: "미세하게 안맞잖아 블럭이"). Here the boxes of
    one line are merged into a single band, the bands are given the line's own height, edges that are within a
    hair of each other are pulled onto the same pixel, and everything is snapped to whole pixels of the page as
    it is shown. Boxes far apart on the same line -- the two columns of a paper -- are left as separate bands.

    `view` is the viewport the boxes are drawn in ({width, height} in pixels); the boxes are in percent of it. */
 function mergeBands(boxes,view){
  const W=Number(view&&view.width)||0,H=Number(view&&view.height)||0;
  if(!Array.isArray(boxes)||boxes.length<1||!(W>0)||!(H>0))return Array.isArray(boxes)?boxes:[];
  const px=boxes.map(b=>({l:b.left/100*W,t:b.top/100*H,r:(b.left+b.width)/100*W,b:(b.top+b.height)/100*H}))
   .filter(b=>b.r>b.l&&b.b>b.t)
   .sort((x,y)=>x.t-y.t||x.l-y.l);
  if(!px.length)return [];
  // Same line: the two boxes overlap vertically by more than half of the shorter one.
  const lines=[];
  for(const box of px){
   const line=lines[lines.length-1];
   if(line){
    const over=Math.min(line.b,box.b)-Math.max(line.t,box.t);
    if(over>0.5*Math.min(line.b-line.t,box.b-box.t)){line.t=Math.min(line.t,box.t);line.b=Math.max(line.b,box.b);line.parts.push(box);continue;}
   }
   lines.push({t:box.t,b:box.b,parts:[box]});
  }
  const out=[];
  for(const line of lines){
   const height=line.b-line.t;
   line.parts.sort((x,y)=>x.l-y.l);
   // A word space joins; the gutter between two columns does not.
   const gapMax=height*0.9;
   const runs=[];
   for(const part of line.parts){
    const last=runs[runs.length-1];
    if(last&&part.l-last.r<=gapMax){last.r=Math.max(last.r,part.r);continue;}
    runs.push({l:part.l,r:part.r});
   }
   for(const run of runs)out.push({l:run.l,r:run.r,t:line.t,b:line.b});
  }
  // Every band gets the sentence's usual line height, so one with a superscript is not taller than its neighbours.
  const heights=out.map(b=>b.b-b.t).sort((x,y)=>x-y);
  const median=heights[Math.floor(heights.length/2)];
  for(const band of out){
   const h=band.b-band.t;
   if(median>0&&Math.abs(h-median)<=median*0.35){const mid=(band.t+band.b)/2;band.t=mid-median/2;band.b=mid+median/2;}
  }
  /* A glyph's rectangle is its font box, and a font box has more air over the capitals than under the
     baseline, so a band drawn straight on it sits high on the words (the reader, 2026-10-13: "형광위치
     살짝 아래로 내려야될거같은데"). The whole band is moved down a fourteenth of a line, which puts the
     text in the middle of its own highlight without changing how tall the band is. */
  const DROP=0.07;
  for(const band of out){const h=band.b-band.t;band.t+=h*DROP;band.b+=h*DROP;}
  // Edges a hair apart become the same edge, and the band is given a little air around the glyphs.
  const SNAP=2.5,PAD=1.5;
  for(const side of ['l','r']){
   const values=out.map(b=>b[side]).sort((x,y)=>x-y);
   const groups=[];
   for(const value of values){
    const last=groups[groups.length-1];
    if(last&&value-last[last.length-1]<=SNAP)last.push(value);else groups.push([value]);
   }
   for(const group of groups){
    const to=side==='l'?Math.min(...group):Math.max(...group);
    for(const band of out)if(group.includes(band[side]))band[side]=to;
   }
  }
  return out.map(band=>{
   const l=Math.round(band.l-PAD),r=Math.round(band.r+PAD),t=Math.round(band.t),b=Math.round(band.b);
   return {left:l/W*100,top:t/H*100,width:Math.max(1,r-l)/W*100,height:Math.max(1,b-t)/H*100};
  });
 }

 /* A point on the page element (fractions of its box) in the extraction's page space: the page element shows the
    live viewport (the reader's zoom and its own rotation), so the point goes back through that viewport to PDF user
    space and forward through the extraction's viewport. Without a live viewport the page is taken as unturned. */
 function pointToPage(fx,fy,live,size){
  if(!size||!(size.width>0))return null;
  const ok=v=>v&&Array.isArray(v.transform)&&v.transform.length>=6&&v.width>0&&v.height>0;
  if(!ok(live)||!Array.isArray(size.transform))return [fx*size.width,fy*size.height];
  const [a,b,c,d,e,f]=live.transform.map(Number),det=a*d-b*c;if(!det)return [fx*size.width,fy*size.height];
  const vx=fx*live.width,vy=fy*live.height;
  const ux=(d*(vx-e)-c*(vy-f))/det,uy=(-b*(vx-e)+a*(vy-f))/det;
  const [A,B,C,D,E,F]=size.transform.map(Number);
  return [A*ux+C*uy+E,B*ux+D*uy+F];
 }

 /* Find tight non-white content bounds of an RGBA pixel buffer (stride 2-3px for speed).
    Returns {x, y, width, height} only when cropping removes >= minShrink (12%) of wasted PDF
    page margins while keeping at least 22% width and 18% height — so full-bleed figures,
    dark slides, or sparse pages are never over-cropped. */
 function findContentBounds(data,w,h,{pad=14,threshold=246,minShrink=0.12}={}){
  if(!data||!(w>32)||!(h>32)||data.length<w*h*4)return null;
  const step=w*h>1.6e6?3:2;
  let minX=w,minY=h,maxX=-1,maxY=-1;
  for(let y=0;y<h;y+=step){
   const row=y*w*4;
   for(let x=0;x<w;x+=step){
    const i=row+x*4;
    if(data[i+3]<20)continue;
    if(data[i]<threshold||data[i+1]<threshold||data[i+2]<threshold){
     if(x<minX)minX=x;if(x>maxX)maxX=x;
     if(y<minY)minY=y;if(y>maxY)maxY=y;
    }
   }
  }
  if(maxX<=minX||maxY<=minY)return null;
  const x0=Math.max(0,minX-pad),y0=Math.max(0,minY-pad);
  const x1=Math.min(w,maxX+pad+step),y1=Math.min(h,maxY+pad+step);
  const cw=x1-x0,ch=y1-y0;
  if(cw<w*0.22||ch<h*0.18)return null;
  if(cw*ch>=w*h*(1-minShrink))return null;
  return {x:x0,y:y0,width:cw,height:ch};
 }
 function trimCanvasWhitespace(canvas,doc,opts={}){
  if(!canvas||!(canvas.width>32)||!(canvas.height>32))return false;
  try{
   const ctx=canvas.getContext&&canvas.getContext('2d');
   if(!ctx||typeof ctx.getImageData!=='function')return false;
   const img=ctx.getImageData(0,0,canvas.width,canvas.height);
   const b=findContentBounds(img&&img.data,canvas.width,canvas.height,opts);
   if(!b)return false;
   const owner=doc||canvas.ownerDocument;
   if(!owner||typeof owner.createElementNS!=='function')return false;
   const tmp=owner.createElementNS(HTML,'canvas');
   tmp.width=b.width;tmp.height=b.height;
   const tctx=tmp.getContext&&tmp.getContext('2d');
   if(!tctx)return false;
   tctx.drawImage(canvas,b.x,b.y,b.width,b.height,0,0,b.width,b.height);
   canvas.width=b.width;canvas.height=b.height;
   ctx.clearRect(0,0,b.width,b.height);
   ctx.drawImage(tmp,0,0);
   try{tmp.width=tmp.height=0;}catch(_){}
   return true;
  }catch(_){return false;}
 }
 function isEditableTarget(target){
  if(!target)return false;
  try{
   const tag=String(target.nodeName||'').toUpperCase();
   if(/^(INPUT|TEXTAREA|SELECT)$/.test(tag))return true;
   if(typeof target.getAttribute==='function'&&target.getAttribute('contenteditable')==='true')return true;
   if(typeof target.closest==='function'&&target.closest('[contenteditable="true"]'))return true;
  }catch(_){}
  return false;
 }

 /* ---- small DOM helpers ------------------------------------------------- */
 const ICONS={
  play:[{t:'path',d:'M7.75 6.4c0-1.15 1.25-1.85 2.25-1.25l8.85 5.6c.9.57.9 1.93 0 2.5L10 18.85c-1 .6-2.25-.1-2.25-1.25V6.4Z',fill:'currentColor','fill-opacity':'0.14'}],
  pause:[{t:'rect',x:'6.5',y:'5',width:'3.75',height:'14',rx:'1.6',fill:'currentColor','fill-opacity':'0.16'},{t:'rect',x:'13.75',y:'5',width:'3.75',height:'14',rx:'1.6',fill:'currentColor','fill-opacity':'0.16'}],
  prev:['M15 6l-6 6 6 6'],next:['M9 6l6 6-6 6'],
  sectionPrev:['M12 6l-6 6 6 6','M19 6l-6 6 6 6'],sectionNext:['M5 6l6 6-6 6','M12 6l6 6-6 6'],
  close:['M6 6l12 12','M18 6L6 18'],copy:['M9 9h11v11H9z','M5 15V5h10'],note:['M6 4h9l3 3v13H6z','M9 12h6','M9 16h6'],
  refresh:['M20 12a8 8 0 1 1-2.3-5.6','M20 4v5h-5'],send:['M4 12l16-8-6 16-3-7z'],stop:['M7 7h10v10H7z'],trash:['M5 7h14','M10 7V5h4v2','M7 7l1 12h8l1-12'],
  headphones:['M4 14v-2a8 8 0 0 1 16 0v2','M4 14h3v5H5a1 1 0 0 1-1-1z','M20 14h-3v5h2a1 1 0 0 0 1-1z'],
  translate:['M4 6h9','M8.5 4v2','M6 6c0 4 3 7 6 8','M12 6c-1 4-4 7-7 8','M13 20l4-9 4 9','M14.5 17h5'],
  message:['M5 5h14v10H10l-4 4v-4H5z'],list:['M5 7h14','M5 12h14','M5 17h9'],caret:['M7 10l5 5 5-5'],
  panel:[
   {t:'path',d:'M13.75 4.75H18.25A2.25 2.25 0 0 1 20.5 7V17A2.25 2.25 0 0 1 18.25 19.25H13.75V4.75Z',fill:'currentColor','fill-opacity':'0.15',stroke:'none'},
   {t:'rect',x:'2.75',y:'4',width:'18.5',height:'16',rx:'3'},
   'M13.75 4v16',
   {t:'path',d:'M17.5 8.8c.22 1.85.85 2.8 2.5 3.2-1.65.4-2.28 1.35-2.5 3.2-.22-1.85-.85-2.8-2.5-3.2 1.65-.4 2.28-1.35 2.5-3.2Z',fill:'currentColor',stroke:'none'}
  ],
  collapse:['M13 6l6 6-6 6','M6 6l6 6-6 6'],expand:['M11 6l-6 6 6 6','M18 6l-6 6 6 6'],
  noteAdd:['M6 3h8l4 4v14H6z','M14 3v4h4','M12 11v6','M9 14h6'],
  figure:['M4 5h16v14H4z','M8.6 11.1a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2','M4 17l5-4.2 3.2 2.4L15.6 12 20 15.6'],
  nav:[
   {t:'path',d:'M5.75 4.75H10.25V19.25H5.75A2.25 2.25 0 0 1 3.5 17V7A2.25 2.25 0 0 1 5.75 4.75Z',fill:'currentColor','fill-opacity':'0.15',stroke:'none'},
   {t:'rect',x:'2.75',y:'4',width:'18.5',height:'16',rx:'3'},
   'M10.25 4v16','M5.4 8.5h2.2','M5.4 12h2.2','M5.4 15.5h2.2'
  ],
  expand2:['M15 3h6v6','M9 21H3v-6','M21 3l-7 7','M3 21l7-7'],
  pin:['M12 17v5','M9 4h6l-1 6 3 3v2H7v-2l3-3z'],
  splitH:[
   {t:'rect',x:'2.75',y:'4',width:'18.5',height:'6.7',rx:'2.1',fill:'currentColor','fill-opacity':'0.09'},
   {t:'rect',x:'2.75',y:'13.3',width:'18.5',height:'6.7',rx:'2.1',fill:'currentColor','fill-opacity':'0.09'}
  ],
  splitV:[
   {t:'rect',x:'2.75',y:'4',width:'7.9',height:'16',rx:'2.2',fill:'currentColor','fill-opacity':'0.09'},
   {t:'rect',x:'13.35',y:'4',width:'7.9',height:'16',rx:'2.2',fill:'currentColor','fill-opacity':'0.09'}
  ],
  lineNums:[
   {t:'path',d:'M4.75 8.5L3.85 15.5','stroke-width':'1.45'},
   {t:'path',d:'M7.65 8.5L6.75 15.5','stroke-width':'1.45'},
   {t:'path',d:'M3.1 10.6h5.4','stroke-width':'1.45'},
   {t:'path',d:'M2.7 13.4h5.4','stroke-width':'1.45'},
   'M11 7.5h10','M11 12h10','M11 16.5h7.5'
  ],
  lineNumsOff:[
   {t:'path',d:'M4.75 8.5L3.85 15.5','stroke-width':'1.4','stroke-opacity':'0.28'},
   {t:'path',d:'M7.65 8.5L6.75 15.5','stroke-width':'1.4','stroke-opacity':'0.28'},
   {t:'path',d:'M3.1 10.6h5.4','stroke-width':'1.4','stroke-opacity':'0.28'},
   {t:'path',d:'M2.7 13.4h5.4','stroke-width':'1.4','stroke-opacity':'0.28'},
   'M2.75 18L8.5 6','M11 7.5h10','M11 12h10','M11 16.5h7.5'
  ],
  zoomIn:['M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z','M20 20l-4.2-4.2','M11 8v6','M8 11h6'],
  zoomOut:['M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z','M20 20l-4.2-4.2','M8 11h6']
 };
 function icon(doc,name,size=16){
  const svg=doc.createElementNS(SVG,'svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width',String(size));svg.setAttribute('height',String(size));
  svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width',size>=18?'1.65':'1.75');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');
  for(const item of ICONS[name]||[]){
   if(typeof item==='string'){const p=doc.createElementNS(SVG,'path');p.setAttribute('d',item);svg.appendChild(p);}
   else{const n=doc.createElementNS(SVG,item.t);for(const[k,v]of Object.entries(item))if(k!=='t')n.setAttribute(k,String(v));svg.appendChild(n);}
  }
  return svg;
 }
 function el(doc,tag,props={},parent=null){
  const n=doc.createElementNS(HTML,tag);
  for(const[k,v]of Object.entries(props)){
   if(v===undefined||v===null||v===false)continue;
   if(k==='class')n.setAttribute('class',v);else if(k==='text')n.textContent=v;else n.setAttribute(k,v===true?'':String(v));
  }
  if(parent)parent.appendChild(n);return n;
 }
 /* Every button says what pressing it does to the world. */
 const MARKS=['data-safe','data-opens','data-writes'];
 const unmarkedButtons=container=>[...container.querySelectorAll('button')].filter(b=>!MARKS.some(m=>b.hasAttribute(m)));
 const pressable=container=>[...container.querySelectorAll('button')].filter(b=>b.hasAttribute('data-opens')||b.hasAttribute('data-writes'));

 /* Keys for our player: Option(Alt)+Shift with K (play/pause; Space too), J (previous sentence) and L (next), the
    layout video players use. Zotero has no binding there (reader.js KeyboardManager takes R/L, H, S, digits, and
    Space and Alt(+Shift)+←/→ while its own Read Aloud runs; zoteroPane.js takes Cmd/Ctrl chords and Cmd+Option+←/→;
    its configurable keys are Cmd/Ctrl+Shift+letter). Matched by event.code, since Option changes event.key on a Mac.
    Never in a text box or a form control, and never while an input method is composing. */
 function shortcutOf(event){
  if(!event||event.repeat||event.isComposing||!event.altKey||!event.shiftKey||event.ctrlKey||event.metaKey)return null;
  const target=event.target;let tag='',editable=false;
  try{tag=String(target&&target.nodeName||'').toUpperCase();editable=!!(target&&typeof target.getAttribute==='function'&&target.getAttribute('contenteditable')==='true');}catch(_){}
  if(editable||/^(INPUT|TEXTAREA|SELECT)$/.test(tag))return null;
  return {KeyK:'toggle',Space:'toggle',KeyJ:'prev',KeyL:'next'}[String(event.code||'')]||null;
 }
 const KEY_HINTS={mac:{toggle:'⌥⇧K',prev:'⌥⇧J',next:'⌥⇧L'},other:{toggle:'Alt+Shift+K',prev:'Alt+Shift+J',next:'Alt+Shift+L'}};

 /* ---- what the voice menu remembers of this Mac's own voices ----
    A list once given stands for ten minutes, so a bridge too busy to answer -- baking a paper, every
    core taken -- does not empty the voice menu; a bridge really gone loses its voices once the ten
    minutes are up. A failed look is tried again sooner than a good one. */
 const VOICES_FRESH=60000,VOICES_RETRY=10000,VOICES_KEEP=600000;
 const voicesFresh=(last,at)=>!!last&&at-last.at<(last.value?VOICES_FRESH:VOICES_RETRY);
 function voiceCache(last,value,at){
  if(value)return {at,good:at,value};
  if(last&&last.value&&at-last.good<VOICES_KEEP)return {at,good:last.good,value:last.value};
  return {at,good:0,value:null};
 }

 /* A short Markdown (headings, bullets, **bold**) as DOM nodes, never as HTML. A
    "(Results, p. 4)" becomes a button that calls onPage(4). */
 function renderMarkdown(doc,parent,text,{pages=0,onPage=null}={}){
  const PC=need('CustomStylePaperChat','./paper-chat.js');
  parent.replaceChildren();
  const inline=(host,source)=>{
   const parts=String(source).split(/(\*\*[^*]+\*\*)/);
   for(const part of parts){
    const bold=/^\*\*([^*]+)\*\*$/.exec(part),body=bold?bold[1]:part;if(!body)continue;
    const holder=bold?el(doc,'strong',{},host):host;
    for(const seg of PC.linkCitations(body,{pages})){
     if(seg.type==='cite'&&onPage){const b=el(doc,'button',{type:'button','class':'sc-ra-cite','data-safe':'view','data-page':seg.page,text:seg.text,title:'p. '+seg.page},holder);b.addEventListener('click',()=>onPage(seg.page));}
     else holder.appendChild(doc.createTextNode(seg.text));
    }
   }
  };
  let list=null;
  for(const raw of String(text==null?'':text).split(/\r?\n/)){
   const line=raw.trimEnd();if(!line.trim()){list=null;continue;}
   let m;
   if((m=/^\s{0,3}#{1,4}\s+(.*)$/.exec(line))){list=null;inline(el(doc,'h4',{'class':'sc-ra-h'},parent),m[1].replace(/\*+/g,''));}
   else if((m=/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line))){if(!list)list=el(doc,'ul',{'class':'sc-ra-list'},parent);inline(el(doc,'li',{},list),m[1]);}
   else{list=null;inline(el(doc,'p',{},parent),line.trim());}
  }
  return parent;
 }

 function create({Zotero:Z,runtime}){
  const RA=need('CustomStyleReadAloud','./read-aloud.js'),PC=need('CustomStylePaperChat','./paper-chat.js'),TR=need('CustomStylePaperTranslate','./paper-translate.js');
  const FIG=need('CustomStyleReaderFigures','./reader-figures.js');
  /* Render a figure/table legend with bold title and panel labels using pure DOM nodes (no HTML parsing).
     Preserves node.textContent character-for-character for search, copy, and tests. */
  function renderCaption(doc,node,text,label=''){
   if(!node)return;
   const s=String(text||'');
   if(!s){node.textContent='';return;}
   const runs=FIG&&typeof FIG.parseCaptionRuns==='function'?FIG.parseCaptionRuns(s,{label}):null;
   if(!runs||!runs.length||runs.every(r=>r.kind==='text')){node.textContent=s;return;}
   const frag=doc.createDocumentFragment();
   for(const r of runs){
    if(!r||!r.text)continue;
    if(r.kind==='title'||r.kind==='panel'){
     const strong=doc.createElementNS(HTML,'strong');
     strong.setAttribute('class',r.kind==='title'?'sc-cap-title':'sc-cap-panel');
     strong.textContent=r.text;
     frag.appendChild(strong);
    }else{
     frag.appendChild(doc.createTextNode(r.text));
    }
   }
   if(typeof node.replaceChildren==='function')node.replaceChildren(frag);
   else{node.textContent='';node.appendChild(frag);}
  }
  const t=value=>typeof runtime.t==='function'?runtime.t(value):value;
  const T=(key,...values)=>t(key).replace(/\{(\d+)\}/g,(m,i)=>values[Number(i)]);
  const log=error=>{try{Z.logError?.(error);}catch(_){}};
  // A message this plugin wrote for its reader is shown as written; only transport errors go through the generic wording (whose 429 means a daily quota).
  const describe=error=>{if(error&&error.own)return t(String(error.message));const fail=root.CustomStyleFailures;return t(fail?fail.describe(error):String(error&&error.message||error));};
  const paperText=()=>root.StyleCustomPaperText||RA.fallbackPaperText;
  const sessions=new Map();let stopped=false,cssPromise=null,sequence=0,probing=0,guard=null;
  // Readers a live self-check opened for itself: sync() leaves them alone, so no ordinary session (one that may save) is made.
  const reserved=new WeakSet();
  const setting=(key,fallback)=>{try{const v=runtime.getSetting(key);return v===undefined||v===null?fallback:v;}catch(_){return fallback;}};
  /* The answer language: "auto" (the default) follows the panel's own language, so an English panel gets English
     summaries; a person who chose Korean or English keeps it. */
  const language=()=>{const v=setting('aiLanguage','auto');if(v&&v!=='auto')return v;try{return runtime.i18n&&typeof runtime.i18n.isKorean==='function'&&runtime.i18n.isKorean()?'Korean':'English';}catch(_){return 'English';}};
  /* A wait that the job's Stop ends at once. The work behind it (the paper's text, which other features share)
     goes on; only this job stops waiting for it. */
  const cancelledError=()=>Object.assign(new Error('중지했습니다.'),{code:'cancelled',own:true});
  const untilCancelled=(promise,tok)=>new Promise((resolve,reject)=>{
   if(tok&&tok.cancelled){reject(cancelledError());return;}
   const off=tok?tok.onCancel(()=>reject(cancelledError())):()=>{};
   Promise.resolve(promise).then(v=>{off();resolve(v);},e=>{off();reject(e);});
  });
  const isCancel=(error,tok)=>!!(tok&&tok.cancelled)||!!(error&&error.code==='cancelled');
  /* What an AI result was made with: model, language, server and prompt revision. Taken in the same tick as the
     request starts (assist.js resolves its own config synchronously then), and filed under it on completion. */
  const endpointTag=()=>{const e=String(runtime.pref('aiEndpoint','')||'').trim();return e?TR.hash(e).slice(0,8):'bridge';};
  const aiSettings=()=>({model:String(runtime.pref('aiModel','')).trim(),language:language(),endpoint:endpointTag(),rev:String(PC.PROMPT_REVISION||'1')});
  const summaryKeyOf=a=>[a.model,a.language,a.endpoint,a.rev].join('|');
  /* Which account of the local bridge answered (it says so in a header, assist.js keeps it): 'claude', 'codex' when
     Claude could not (its limit, or an error) and ChatGPT stood in, or null for an address in the settings. */
  const answeredBy=()=>{try{const s=runtime.assist&&typeof runtime.assist.status==='function'?runtime.assist.status():null;return s&&s.source==='bridge'&&(s.provider==='claude'||s.provider==='codex')?s.provider:null;}catch(_){return null;}};
  const BRIDGE_LABEL=(need('CustomStyleAssist','./assist.js')||{}).BRIDGE_LABEL||{claude:'Claude 계정 (이 Mac)',codex:'ChatGPT 계정 (이 Mac)'};
  const byLabel=by=>by&&BRIDGE_LABEL[by]?t(BRIDGE_LABEL[by]):'';
  const FALLBACK_NOTE='Claude가 답하지 못해 ChatGPT 계정이 대신 답했습니다';
  const owner=(runtime.id||'style-custom')+'/reader-assist-'+Math.random().toString(36).slice(2);

  /* ---- the plugin's own cache folder ------------------------------------ */
  const io=()=>runtime.io||(typeof IOUtils!=='undefined'?IOUtils:null);
  const paths=()=>runtime.paths||(typeof PathUtils!=='undefined'?PathUtils:null);
  const folder=()=>paths().join(Z.DataDirectory.dir,'style-custom-reader');
  const safeName=name=>/^[\w.-]{1,80}$/.test(name)?name:null;
  const store={
   async read(name,{touch=true}={}){
    try{
     const file=safeName(name)&&paths().join(folder(),name+'.json');if(!file||!await io().exists(file))return null;
     if((await io().stat(file)).size>16*1024*1024)return null;
     const value=JSON.parse(await io().readUTF8(file));
     // A read is a use: the cache drops the least recently used papers. A self-check's read is not a use and writes nothing.
     // A live check counts every write anyone makes, including the touch of a reader the user left open.
     if(touch&&!guard)try{if(io().setModificationTime)await io().setModificationTime(file);}catch(_){}
     return value;
    }catch(error){log(error);return null;}
   },
   async write(name,value){
    try{
     const file=safeName(name)&&paths().join(folder(),name+'.json');if(!file)return false;
     const text=JSON.stringify(value);if(text.length>14*1024*1024)return false;
     await io().makeDirectory?.(folder(),{ignoreExisting:true,createAncestors:true});
     await io().writeUTF8(file,text,{tmpPath:file+'.tmp'});return true;
    }catch(error){log(error);return false;}
   },
   async remove(name){try{const file=safeName(name)&&paths().join(folder(),name+'.json');if(file&&await io().exists(file))await io().remove(file);}catch(error){log(error);}}
  };
  const uiState=()=>runtime.cache.readerAssist||(runtime.cache.readerAssist={});
  const persistUI=()=>{runtime.dirty=true;try{runtime.scheduleFlush?.(3000);}catch(_){}};

  /* ---- what the reader is showing --------------------------------------- */
  const coreOf=reader=>reader&&reader._internalReader;
  const stats=reader=>coreOf(reader)?._state?.primaryViewStats||{};
  const currentPage=reader=>{const p=stats(reader).pageIndex;return Number.isInteger(p)&&p>=0?p+1:null;};
  const pageCount=reader=>{const n=stats(reader).pagesCount;return Number.isInteger(n)&&n>0?n:0;};
  // The reader's views: the primary one, and the second pane of a split view.
  const viewOf=(reader,which='primary')=>coreOf(reader)?.[which==='secondary'?'_secondaryView':'_primaryView'];
  const viewerWindow=(reader,which='primary')=>{const w=viewOf(reader,which)?._iframeWindow;return w?waive(w):null;};
  const viewerDoc=(reader,which='primary')=>{try{return viewOf(reader,which)?._iframeWindow?.document||null;}catch(_){return null;}};
  const attachmentOf=reader=>Z.Items.get(reader.itemID);
  const itemOf=reader=>{const a=attachmentOf(reader);return a&&a.parentID?Z.Items.get(a.parentID):a;};
  const fieldOf=(item,name)=>{try{return clean(item&&item.getField(name));}catch(_){return '';}};

  /* A rectangle in the extraction module's page space (top left, scale 1) as the reader wants it: PDF user space, bottom left. */
  function toPdfRects(session,pageIndex,rects){
   const size=session.pageSizes&&session.pageSizes[pageIndex];
   if(!size||!Array.isArray(size.transform)||!Array.isArray(rects))return null;
   const [a,b,c,d,e,f]=size.transform,det=a*d-b*c;if(!det)return null;
   const back=(vx,vy)=>[(d*(vx-e)-c*(vy-f))/det,(-b*(vx-e)+a*(vy-f))/det];
   return rects.filter(r=>Array.isArray(r)&&r.length>=4).slice(0,1).map(([x,y,w,h])=>{const p=back(x,y),q=back(x+w,y+h);return [Math.min(p[0],q[0]),Math.min(p[1],q[1]),Math.max(p[0],q[0]),Math.max(p[1],q[1])];});
  }
  function goToPage(session,page,rects){
   const pageIndex=Math.max(0,Number(page)-1);if(!Number.isFinite(pageIndex))return;
   const location={pageIndex},pdf=toPdfRects(session,pageIndex,rects);
   if(pdf&&pdf.length)location.position={pageIndex,rects:pdf};
   try{Promise.resolve(session.reader.navigate(location)).catch(log);}catch(error){log(error);}
  }

  /* ---- the paper's text, once per attachment ------------------------------ */
  const sleepIn=(win,ms)=>new Promise(resolve=>(win&&win.setTimeout?win:globalThis).setTimeout(resolve,ms));
  const plainContent=content=>({items:Array.from(content.items||[]).map(raw=>{const i=waive(raw);return {str:String(i.str||''),dir:i.dir==null?undefined:String(i.dir),transform:Array.from(i.transform||[]).map(Number),width:Number(i.width)||0,height:Number(i.height)||0,fontName:i.fontName==null?undefined:String(i.fontName),hasEOL:!!i.hasEOL};}),styles:JSON.parse(JSON.stringify(waive(content.styles)||{}))});
  /* A font reaches commonObjs only once pdf.js has bound it, a moment after the operator list: wait a little, then go without its name. */
  async function fontsOf(page,content,win,{waitMs=400}={}){
   const fonts={},ids=Object.keys(content.styles||{});
   const has=id=>{try{const objs=waive(page.commonObjs);return typeof objs.has==='function'?!!objs.has(id):true;}catch(_){return false;}};
   for(let waited=0;ids.some(id=>!has(id))&&waited<waitMs;waited+=25)await sleepIn(win,25);
   for(const id of ids){if(!has(id))continue;try{const font=waive(waive(page.commonObjs).get(id));if(font)fonts[id]={name:String(font.name||''),bold:!!font.bold||!!font.black,italic:!!font.italic};}catch(_){}}
   return fonts;
  }
  async function pdfDocumentOf(session,{tries=60}={}){
   const win=session.doc.defaultView;
   for(let i=0;i<tries;i++){if(session.destroyed)return null;const app=waive(viewerWindow(session.reader)?.PDFViewerApplication);if(app&&app.pdfDocument)return waive(app.pdfDocument);await sleepIn(win,250);}
   return null;
  }
  /* One page through pdf.js into the extraction module's page shape, and its size. Nothing chrome-made is passed to pdf.js. */
  async function readPage(session,pdf,number,{fonts=true,stats=null}={}){
   const win=session.doc.defaultView;
   const page=waive(await waive(pdf).getPage(number));
   const viewport=viewportFor(Array.from(page.view||[0,0,612,792]).map(Number),Number(page.rotate)||0,{userUnit:Number(page.userUnit)||1});
   const content=waive(await page.getTextContent());
   // Bold and italic come from the fonts pdf.js has loaded for the page; without them the extractor infers headings from glyph widths.
   let fontMap={};
   if(fonts)try{await page.getOperatorList();fontMap=await fontsOf(page,content,win);}catch(_){}
   // The live self-check counts how many of the page's fonts pdf.js resolved to a name.
   if(stats){const ids=Object.keys(content.styles||{});stats.fonts+=ids.length;stats.named+=ids.filter(id=>fontMap[id]&&fontMap[id].name).length;stats.pages++;}
   return {page:paperText().pageFromPdfjs(number-1,viewport,plainContent(content),{fonts:fontMap}),size:{width:viewport.width,height:viewport.height,transform:viewport.transform,rotation:viewport.rotation}};
  }
  async function extractWithPdfjs(session,progress){
   const win=session.doc.defaultView;
   const pdf=await pdfDocumentOf(session);if(!pdf)return null;
   const pages=[],sizes=[];
   for(let i=1;i<=pdf.numPages;i++){
    if(session.destroyed)return null;
    const got=await readPage(session,pdf,i,{fonts:pdf.numPages<=60});
    pages.push(got.page);sizes.push(got.size);
    progress&&progress(i,pdf.numPages);
    if(i%3===0)await sleepIn(win,0);
   }
   return {pages,sizes};
  }
  /* The fingerprint of the file the derived data was made from: size and time, and the extractor that read it. */
  const extractorVersion=()=>String(paperText().VERSION||'1')+'.'+STRUCT_VERSION;
  function fileSignature(session){
   if(!session.sigPromise)session.sigPromise=(async()=>{
    try{const attachment=attachmentOf(session.reader);const path=await attachment.getFilePathAsync();if(path){const st=await io().stat(path);return st.size+':'+(st.lastModified||st.lastModifiedMs||0);}}catch(_){}
    return '';
   })();
   return session.sigPromise;
  }
  const fingerprintOf=sig=>sig?sig+'|'+extractorVersion():'';
  async function loadStructure(session){
   const attachment=attachmentOf(session.reader),item=itemOf(session.reader);
   const meta={title:fieldOf(item,'title'),abstract:fieldOf(item,'abstractNote')};
   const sig=await fileSignature(session);
   const name=session.name+'.struct';
   const saved=await store.read(name,{touch:!session.probing});
   // A structure made from plain text is not kept once the real extractor is there to do better.
   if(saved&&sig&&saved.sig===sig&&saved.structured&&saved.v===STRUCT_VERSION&&saved.extractor===extractorVersion()&&(!saved.fallback||saved.unreadable||!root.StyleCustomPaperText)){session.pageSizes=saved.sizes||[];session.unreadable=!!saved.unreadable;return {structured:saved.structured,fallback:!!saved.fallback,unreadable:!!saved.unreadable,fromCache:true};}
   let structured=null,fallback=false,sizes=[],unreadable=false;
   const setProgress=(i,n)=>{session.extracting={i,n};session.onProgress&&session.onProgress();};
   try{
    if(root.StyleCustomPaperText){
     const got=await extractWithPdfjs(session,setProgress);
     if(got&&got.pages.length){structured=root.StyleCustomPaperText.structure({pages:got.pages,meta});sizes=got.sizes;}
     // A broken text layer (a font without a usable map): the extractor says so and leaves the sections empty.
     if(structured&&structured.stats&&structured.stats.unreadable){unreadable=true;structured=null;}
    }
   }catch(error){log(error);}
   if(session.destroyed)throw new Error('The reader was closed');
   session.extracting=null;
   if(!structured){
    // Zotero's own text index: no positions, so no highlight on the page, but the rest works.
    let text='';
    try{const full=await Z.PDFWorker.getFullText(attachment.id);text=full&&full.text||'';}catch(error){log(error);}
    if(!text)throw new Error('이 PDF에서 본문을 읽지 못했습니다. 스캔한 이미지일 수 있습니다.');
    structured=RA.fallbackPaperText.structure({text,meta});fallback=true;
    if(!structured.title)structured.title=meta.title;if(!structured.abstract)structured.abstract=meta.abstract;
   }
   session.pageSizes=unreadable?[]:sizes;session.unreadable=unreadable;
   if(sig&&!session.probing)store.write(name,{v:STRUCT_VERSION,extractor:extractorVersion(),sig,structured,sizes:session.pageSizes,fallback,unreadable,at:Date.now()});
   return {structured,fallback,unreadable,fromCache:false};
  }
  const structure=session=>session.structurePromise||(session.structurePromise=loadStructure(session).then(result=>{session.structured=result.structured;session.fallback=result.fallback;session.unreadable=!!result.unreadable;session.chunks=null;if(result.unreadable)noteUnreadable(session);return result;},error=>{session.structureError=error;session.structurePromise=null;throw error;}));
  /* "본문 읽는 중… 12/30쪽" while the first extraction runs (once per paper; later it comes from the cache). */
  const readingText=session=>{const x=session.extracting;return x&&x.n?T('본문 읽는 중… {0}/{1}쪽',x.i,x.n):'';};
  function showReading(session){
   const ui=session.ui;if(session.destroyed||!ui)return;
   const text=readingText(session);
   if(!session.player&&ui.progress&&(text||session.preparing))ui.progress.textContent=text||t('준비하는 중…');
   if(ui.trEstimate&&session.tr&&!session.tr.paragraphs.length&&text)ui.trEstimate.textContent=text;
   const loading=ui.summaryBody&&session.summaryState==='loading'&&ui.summaryBody.querySelector('.sc-ra-muted');
   if(loading)loading.textContent=t('요약하는 중…')+(text?' '+text:'');
  }
  function noteUnreadable(session){
   if(session.destroyed||!session.ui)return;
   say(session,t('이 PDF는 글자층이 깨져 본문을 구분할 수 없습니다'),true);
   if(session.ui.unreadable)session.ui.unreadable.hidden=false;
  }
  const tools=session=>session.fallback?RA.fallbackPaperText:paperText();

  /* ---- per-paper saved state -------------------------------------------- */
  /* Summary, chat and translations belong to the file they were made from: a replaced PDF starts them over (the listening position stays; it finds its sentence by text). */
  async function loadData(session){
   const [saved,sig]=await Promise.all([store.read(session.name+'.state',{touch:!session.probing}),fileSignature(session)]);
   const fp=fingerprintOf(sig);
   if(saved&&saved.v===1){
    const stale=fp&&saved.fp&&saved.fp!==fp;
    Object.assign(session.data,saved);
    if(stale){session.data.summary={};session.data.chat=[];session.data.tr={};session.data.autoSummary=false;}
   }
   if(fp)session.data.fp=fp;
   if(!session.data.summary||typeof session.data.summary!=='object')session.data.summary={};
   if(!Array.isArray(session.data.chat))session.data.chat=[];
   if(!session.data.tr||typeof session.data.tr!=='object')session.data.tr={};
   return session.data;
  }
  function saveSoon(session){
   if(session.saveTimer||session.destroyed)return;
   const win=session.doc.defaultView;
   if(session.probing)return;
   session.saveTimer=win.setTimeout(()=>{session.saveTimer=null;store.write(session.name+'.state',session.data);},800);
  }
  async function saveNow(session){
   if(session.saveTimer){try{session.doc.defaultView.clearTimeout(session.saveTimer);}catch(_){}session.saveTimer=null;}
   if(session.data)await store.write(session.name+'.state',session.data);
  }

  /* ---- styles ------------------------------------------------------------ */
  function stylesheet(){
   if(!cssPromise)cssPromise=Promise.resolve().then(async()=>{
    try{return String(await Z.File.getResourceAsync(runtime.rootURI+'content/reader-assist.css'));}
    catch(error){log(error);return '';}
   });
   return cssPromise;
  }

  /* ---- the panel ------------------------------------------------------------ */
  function button(session,parent,{label,title,iconName,cls='',mark,onClick,disabled=false,keys=''}){
   const doc=session.doc;
   const b=el(doc,'button',{type:'button','class':'sc-ra-btn '+cls,title:title?t(title)+(keys?' ('+keys+')':''):(label?t(label):undefined),'aria-label':t(title||label||''),'aria-keyshortcuts':keys?keys.replace('⌥⇧','Alt+Shift+'):undefined},parent);
   // The mark is one of: view | audio | ai | network | memo | note | cache
   if(['view'].includes(mark))b.setAttribute('data-safe','view');
   else if(['memo','note','cache','bake'].includes(mark))b.setAttribute('data-writes',mark);
   else b.setAttribute('data-opens',mark);
   if(iconName)b.appendChild(icon(doc,iconName));
   if(label){const s=el(doc,'span',{'class':'sc-ra-btn-text'},b);s.textContent=t(label);}
   if(disabled)b.disabled=true;
   if(onClick)b.addEventListener('click',event=>{event.stopPropagation();if(b.disabled)return;Promise.resolve().then(()=>onClick(event)).catch(error=>{log(error);session.say&&session.say(describe(error),true);});});
   return b;
  }
  /* A menu drawn inside the panel with an opaque background: a native <select> popup is
     unreliable over some surfaces (see the XHTML window notes), and this is drivable and testable. */
  function menu(session,parent,{label,items,current,onPick,mark='view',ariaLabel}){
   const doc=session.doc,wrap=el(doc,'span',{'class':'sc-ra-menu-wrap'},parent);
   const toggle=el(doc,'button',{type:'button','class':'sc-ra-pill','data-safe':'view','aria-haspopup':'menu','aria-expanded':'false','aria-label':t(ariaLabel||label)},wrap);
   const text=el(doc,'span',{'class':'sc-ra-pill-text'},toggle);toggle.appendChild(icon(doc,'caret',12));
   const list=el(doc,'div',{'class':'sc-ra-menu',role:'menu',hidden:true},wrap);
   const handle={toggle,list,text,close(){list.hidden=true;toggle.setAttribute('aria-expanded','false');},
    set(next){
     handle.items=next.items||handle.items;handle.current=next.current!==undefined?next.current:handle.current;
     text.textContent=next.label!==undefined?next.label:(handle.items.find(i=>i.value===handle.current)||{}).label||t(label);
     list.replaceChildren();
     for(const item of handle.items){
      const b=el(doc,'button',{type:'button',role:'menuitemradio','aria-checked':String(item.value===handle.current),'class':'sc-ra-menu-item'},list);
      mark==='view'?b.setAttribute('data-safe','view'):b.setAttribute('data-opens',mark);
      b.textContent=item.label;
      b.addEventListener('click',event=>{event.stopPropagation();handle.close();Promise.resolve().then(()=>onPick(item.value,item)).catch(log);});
     }
    }};
   handle.items=items||[];handle.set({items,current});
   toggle.addEventListener('click',event=>{
    event.stopPropagation();const open=list.hidden;for(const other of session.menus)other.close();
    list.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
   });
   session.menus.add(handle);return handle;
  }

  /* Keyboard: the reader's FocusManager owns Tab (it calls preventDefault and moves between [data-tabstop] groups,
     then focuses the group's first [tabindex="-1"] item) and moves inside a group with the arrow keys. So the
     panel is built the same way: each visible block is a group, its controls are tabindex=-1, and nothing hidden
     is a stop (the FocusManager only skips `.hidden`, not [hidden]). Marked here, kept current by tabstops(). */
  const group=node=>{node.setAttribute('data-sc-ra-group','1');return node;};
  const ITEMS='button,input,summary,[contenteditable="true"]';
  function tabstops(session){
   const ui=session.ui,root_=ui&&ui.root;if(!root_)return;
   const folded=isFolded(session);
   const shown=node=>{
    if(!session.open||node.closest('[hidden]'))return false;
    return node.closest('.sc-ra-rail')?folded:!folded;          // the rail when folded; the panel and its edge otherwise
   };
   for(const g of root_.querySelectorAll('[data-sc-ra-group]')){
    if(shown(g)&&(g.hasAttribute('tabindex')||g.querySelector(ITEMS)))g.setAttribute('data-tabstop','1');else g.removeAttribute('data-tabstop');
   }
   for(const n of root_.querySelectorAll(ITEMS)){if(n===ui.resizer)continue;if(shown(n))n.setAttribute('tabindex','-1');else n.removeAttribute('tabindex');}
  }

  const TABS=[['ask','AI','message','요약과 논문에 대한 대화'],['translate','번역','translate','문단별 번역'],['listen','문장','list','읽을 문장 목록']];
  const validTab=id=>TABS.some(x=>x[0]===id)?id:'ask';
  function buildPanel(session){
   const doc=session.doc,ui=session.ui={};
   const rootEl=el(doc,'aside',{'class':'sc-ra','data-sc-ra':'1','aria-label':t('논문 도우미'),role:'complementary',hidden:true,'data-collapsed':'false'});
   ui.root=rootEl;
   // The left edge is a drag handle for the width (and arrow keys when it has focus).
   ui.resizer=group(el(doc,'div',{'class':'sc-ra-resizer',role:'separator','aria-orientation':'vertical','aria-label':t('패널 너비 조절'),title:t('끌어서 패널 너비 조절'),tabindex:'-1'},rootEl));
   wireResizer(session);
   // The slim rail when collapsed: the player and the two tabs stay one click away while the paper has the room.
   ui.rail=group(el(doc,'nav',{'class':'sc-ra-rail','aria-label':t('논문 도우미 접힘')},rootEl));
   ui.railExpand=button(session,ui.rail,{title:'패널 펼치기',iconName:'expand',cls:'sc-ra-icon',mark:'view',onClick:()=>setCollapsed(session,false)});
   ui.railPlay=button(session,ui.rail,{title:'본문만 읽기',iconName:'play',cls:'sc-ra-icon sc-ra-rail-play',mark:'audio',onClick:()=>togglePlay(session)});
   button(session,ui.rail,{title:'AI 요약·대화',iconName:'message',cls:'sc-ra-icon',mark:'view',onClick:()=>{setCollapsed(session,false);showTab(session,'ask');}});
   button(session,ui.rail,{title:'번역',iconName:'translate',cls:'sc-ra-icon',mark:'view',onClick:()=>{setCollapsed(session,false);showTab(session,'translate');}});
   const main=ui.main=el(doc,'div',{'class':'sc-ra-main'},rootEl);
   const head=group(el(doc,'header',{'class':'sc-ra-head'},main));
   el(doc,'strong',{'class':'sc-ra-title',text:t('논문 도우미')},head);
   ui.status=el(doc,'span',{'class':'sc-ra-status',role:'status','aria-live':'polite'},head);
   /* A preprint keeps its figures at the end; this puts one on the left of the text and keeps it
      there while the text is read. Offered on every paper — a journal article's figures are already
      beside the paragraph, but a reader who wants one held still is entitled to ask. */
   ui.figureBtn=button(session,head,{title:'그림을 본문 왼쪽에 함께 띄우기',iconName:'figure',cls:'sc-ra-icon',mark:'view',onClick:()=>setFigureOpen(session,!session.figOpen)});
   button(session,head,{title:'패널 접기',iconName:'collapse',cls:'sc-ra-icon',mark:'view',onClick:()=>setCollapsed(session,true)});
   button(session,head,{title:'패널 닫기',iconName:'close',cls:'sc-ra-icon',mark:'view',onClick:()=>setOpen(session,false)});
   ui.unreadable=el(doc,'p',{'class':'sc-ra-banner',hidden:true,text:t('이 PDF는 글자층이 깨져 본문을 구분할 수 없습니다')+' '+t('Zotero가 추출한 일반 텍스트를 사용합니다')},main);
   buildClash(session,main);
   buildPlayer(session,main);
   const tabs=group(el(doc,'nav',{'class':'sc-ra-tabs',role:'tablist','aria-label':t('도우미 메뉴')},main));ui.tabs={};
   for(const[id,label,ic,title]of TABS){
    const b=el(doc,'button',{type:'button',role:'tab','class':'sc-ra-tab','data-safe':'view','data-tab':id,'aria-selected':'false',title:t(title)},tabs);
    b.appendChild(icon(doc,ic,14));el(doc,'span',{'class':'sc-ra-tab-text',text:t(label)},b);ui.tabs[id]={button:b,badge:el(doc,'span',{'class':'sc-ra-badge',hidden:true},b)};
    b.addEventListener('click',event=>{event.stopPropagation();showTab(session,id);});
   }
   const body=el(doc,'div',{'class':'sc-ra-body'},main);ui.body=body;ui.panes={};
   // Someone scrolling the panel is reading something: the sentence list does not pull them back for a while.
   for(const name of ['wheel','touchmove'])body.addEventListener(name,()=>{session.scrolledAt=Date.now();});
   for(const[id]of TABS)ui.panes[id]=el(doc,'div',{'class':'sc-ra-pane',role:'tabpanel','data-pane':id,hidden:true},body);
   buildAsk(session,ui.panes.ask);buildTranslate(session,ui.panes.translate);buildListen(session,ui.panes.listen);
   // The remembered tab is drawn from the start, so an open panel is never an empty grey column.
   paintTab(session,validTab(session.tab));
   // A click anywhere else closes an open menu or citation popover.
   session.onDocClick=event=>{
    for(const m of session.menus)m.close();
    if(session.citePop&&!session.citePop.hidden&&!(event&&event.target&&event.target.closest&&event.target.closest('.sc-cite-pop')))closeCitationPopover(session);
   };
   on(session,doc,'click',session.onDocClick);
   /* Layered keyboard ergonomics across reader chrome AND PDF viewer iframes (vdoc/vdoc2):
      - Escape dismisses one topmost layer at a time: dropdown menu -> Lightbox -> Citation Popover ->
        non-empty Rail search -> Pin Drawer -> Left Figure Rail (so clicking Fig. 1A then pressing Esc
        closes the figure window right back!).
      - Inside Lightbox: ArrowLeft/ArrowRight/[ / ] step figures, +/- zoom, 0 fit, P pin, G jump, C caption.
      - With Figure Rail open: [ / ] step figures; inside Rail: 1/2/3 switch tabs, / focuses search. */
   session.onKey=event=>{
    if(session.destroyed||stopped||!event||event.isComposing)return;
    const key=event.key;
    if(key==='Escape'){
     let closedMenu=false;
     for(const m of session.menus){if(m.list&&!m.list.hidden){m.close();closedMenu=true;}}
     if(closedMenu){stopIt(event);return;}
     if(session.lb&&!session.lb.root.hidden){stopIt(event);closeLightbox(session);return;}
     if(session.citePop&&!session.citePop.hidden){stopIt(event);closeCitationPopover(session);return;}
     if(session.figOpen&&session.fig&&session.fig.search&&session.fig.search.value){
      stopIt(event);session.fig.search.value='';syncFigureSearchClear(session);renderNavigatorTab(session);return;
     }
     if(isEditableTarget(event.target)&&event.target.closest&&event.target.closest('.sc-ra')){
      try{event.target.blur&&event.target.blur();}catch(_){}
      return;
     }
     if(hasPins(session)){stopIt(event);clearPins(session);return;}
     if(session.figOpen){stopIt(event);setFigureOpen(session,false);return;}
     return;
    }
    if(event.metaKey||event.ctrlKey||event.altKey)return;
    if(session.lb&&!session.lb.root.hidden){
     if(key==='ArrowLeft'||key==='['){stopIt(event);stepLightbox(session,-1);return;}
     if(key==='ArrowRight'||key===']'){stopIt(event);stepLightbox(session,1);return;}
     if(key==='+'||key==='='){stopIt(event);setLightboxZoom(session,(session.lbZoom||1)+0.25);return;}
     if(key==='-'||key==='_'){stopIt(event);setLightboxZoom(session,(session.lbZoom||1)-0.25);return;}
     if(key==='0'){stopIt(event);resetLightboxTransform(session);return;}
     if(key==='p'||key==='P'){stopIt(event);if(session.lbItem){togglePin(session,session.lbItem);paintLightboxMeta(session);}return;}
     if(key==='g'||key==='G'){stopIt(event);if(session.lbItem){const p=session.lbItem.page;closeLightbox(session);jumpWithReturn(session,p);}return;}
     if(key==='c'||key==='C'){stopIt(event);toggleLightboxCaption(session);return;}
     return;
    }
    if(session.figOpen&&!isEditableTarget(event.target)){
     if(key==='['){stopIt(event);stepFigureBy(session,-1);return;}
     if(key===']'){stopIt(event);stepFigureBy(session,1);return;}
     const inRail=!!(event.target&&event.target.closest&&event.target.closest('.sc-fig'));
     if(inRail){
      if(key==='1'||key==='2'||key==='3'){
       const tabId=key==='1'?'figures':key==='2'?'refs':'outline';
       stopIt(event);session.figTab=tabId;paintFigureTab(session);renderNavigatorTab(session,{scrollActive:tabId==='outline'});return;
      }
      if(key==='/'&&session.fig&&session.fig.search){
       stopIt(event);try{session.fig.search.focus();}catch(_){}return;
      }
     }
    }
   };
   on(session,doc,'keydown',session.onKey,true);
   return rootEl;
  }
  /* Zotero 9's own Read Aloud shares the speech queue: offer to stop it rather than fight it. The reader where it
     plays is kept with the pending start, so the one that is stopped is that reader, not this one. */
  function buildClash(session,parent){
   const doc=session.doc,ui=session.ui;
   ui.clash=group(el(doc,'section',{'class':'sc-ra-card sc-ra-clash',hidden:true,role:'alert'},parent));
   el(doc,'p',{'class':'sc-ra-note',text:t('다른 읽어주기가 재생 중입니다. 중지하고 시작할까요?')},ui.clash);
   const row=el(doc,'div',{'class':'sc-ra-row sc-ra-wrap'},ui.clash);
   button(session,row,{label:'중지하고 시작',cls:'sc-ra-primary',mark:'audio',onClick:()=>{const pending=session.pendingPlay;session.pendingPlay=null;ui.clash.hidden=true;tabstops(session);if(!pending)return;stopBuiltIn(pending.reader);return pending.go();}});
   button(session,row,{label:'취소',cls:'sc-ra-secondary',mark:'view',onClick:()=>{session.pendingPlay=null;ui.clash.hidden=true;tabstops(session);}});
  }

  /* -- the player bar -- */
  /* Where the chosen voice is kept: Korean papers have their own. */
  const voiceKey=lang=>String(lang||'').toLowerCase().startsWith('ko')?'readAloudVoiceKo':'readAloudVoice';
  /* A breath at a paragraph end and a longer one before a section (ms at 1×), as a person reading aloud does. */
  const SPEECH_PAUSES={paragraph:450,section:900};
  const PLAY_TIP='본문만 읽어 줍니다. 그림·표 캡션, 참고문헌, 머리말·꼬리말·쪽 번호는 건너뜁니다(Zotero의 읽어주기는 페이지의 글을 모두 읽습니다). PDF에서 Alt(Option)+더블클릭하거나 글을 선택해 ‘여기서부터 듣기’를 누르면 그 문장부터 읽습니다.';
  function buildPlayer(session,parent){
   const doc=session.doc,ui=session.ui;
   const bar=group(el(doc,'section',{'class':'sc-ra-card sc-ra-player','aria-label':t('읽어주기')},parent));
   const row=el(doc,'div',{'class':'sc-ra-row sc-ra-transport'},bar);
   const keys=keyHints();
   ui.sectionPrev=button(session,row,{title:'이전 섹션',iconName:'sectionPrev',cls:'sc-ra-icon',mark:'audio',onClick:()=>withPlayer(session,p=>p.prevSection())});
   ui.prev=button(session,row,{title:'이전 문장',keys:keys.prev,iconName:'prev',cls:'sc-ra-icon',mark:'audio',onClick:()=>withPlayer(session,p=>p.prev())});
   ui.play=button(session,row,{label:'본문만 읽기',title:PLAY_TIP,keys:keys.toggle,iconName:'play',cls:'sc-ra-play',mark:'audio',onClick:()=>togglePlay(session)});
   ui.next=button(session,row,{title:'다음 문장',keys:keys.next,iconName:'next',cls:'sc-ra-icon',mark:'audio',onClick:()=>withPlayer(session,p=>p.next())});
   ui.sectionNext=button(session,row,{title:'다음 섹션',iconName:'sectionNext',cls:'sc-ra-icon',mark:'audio',onClick:()=>withPlayer(session,p=>p.nextSection())});
   ui.progress=el(doc,'p',{'class':'sc-ra-progress',text:''},bar);
   // How far into the paper the listening is: a plain track and fill, inside the card (no edge bar).
   ui.meter=el(doc,'div',{'class':'sc-ra-meter',role:'progressbar','aria-label':t('들은 분량'),'aria-valuemin':'0','aria-valuemax':'100','aria-valuenow':'0',hidden:true},bar);
   ui.meterFill=el(doc,'span',{'class':'sc-ra-meter-fill'},ui.meter);
   const opts=el(doc,'div',{'class':'sc-ra-row sc-ra-opts'},bar);
   const rateWrap=el(doc,'label',{'class':'sc-ra-rate'},opts);el(doc,'span',{text:t('속도')},rateWrap);
   ui.rate=el(doc,'input',{type:'range',min:'80',max:'180',step:'10',value:String(setting('readAloudSpeed',100)),'aria-label':t('읽는 속도'),'data-opens':'audio'},rateWrap);
   ui.rateText=el(doc,'span',{'class':'sc-ra-rate-text'},rateWrap);
   ui.rate.addEventListener('input',()=>{const pct=Number(ui.rate.value);ui.rateText.textContent=(pct/100).toFixed(1)+'×';});
   ui.rate.addEventListener('change',()=>setRate(session,Number(ui.rate.value)/100));
   ui.rateText.textContent=(Number(ui.rate.value)/100).toFixed(1)+'×';
   ui.voice=menu(session,opts,{label:'목소리',ariaLabel:'목소리 고르기',items:[{value:'',label:t('자동')}],current:'',mark:'audio',onPick:value=>setVoice(session,value)});
   // Short labels so the three fit side by side at any panel width; the full meaning is the tooltip.
   const filters=el(doc,'div',{'class':'sc-ra-seg',role:'group','aria-label':t('읽을 범위')},bar);ui.filters={};
   for(const[id,label,title]of [['body','본문','본문만 읽습니다'],['captions','+ 캡션','본문과 그림·표 캡션을 읽습니다'],['references','+ 참고문헌','본문, 캡션, 참고문헌까지 읽습니다']]){
    const b=el(doc,'button',{type:'button','class':'sc-ra-seg-btn','data-opens':'audio','data-filter':id,'aria-pressed':String(id==='body'),title:t(title)},filters);b.textContent=t(label);ui.filters[id]=b;
    b.addEventListener('click',event=>{event.stopPropagation();setFilter(session,id);});
   }
   ui.more=el(doc,'div',{'class':'sc-ra-row sc-ra-more',hidden:true},bar);
   ui.resume=button(session,ui.more,{label:'이어서 듣기',iconName:'play',cls:'sc-ra-link',mark:'audio',onClick:()=>resumeListening(session)});
   const why=el(doc,'details',{'class':'sc-ra-why'},bar);
   const sum=el(doc,'summary',{text:t('건너뛴 내용')},why);void sum;
   ui.why=el(doc,'pre',{'class':'sc-ra-pre'},why);
   why.addEventListener('toggle',()=>{if(why.open)fillWhy(session);});
  }
  async function fillWhy(session){
   try{
    const {structured}=await structure(session);
    session.ui.why.textContent=String(tools(session).debug?tools(session).debug(structured):'')||t('건너뛴 부분이 없습니다.');
   }catch(error){session.ui.why.textContent=describe(error);}
  }

  /* -- summary and chat -- */
  function buildAsk(session,pane){
   const doc=session.doc,ui=session.ui;
   const card=group(el(doc,'section',{'class':'sc-ra-card sc-ra-summary','aria-label':t('AI 요약')},pane));
   const head=el(doc,'div',{'class':'sc-ra-card-head'},card);el(doc,'h3',{'class':'sc-ra-h3',text:t('AI 요약')},head);
   ui.summaryActions=el(doc,'div',{'class':'sc-ra-actions'},head);
   ui.summaryCopy=button(session,ui.summaryActions,{title:'요약 복사',iconName:'copy',cls:'sc-ra-icon',mark:'view',onClick:()=>copyText(session,summaryEntry(session)?.text||'')});
   ui.summaryMemo=button(session,ui.summaryActions,{title:'메모에 넣기',iconName:'note',cls:'sc-ra-icon',mark:'memo',onClick:()=>toMemo(session,summaryEntry(session)?.text||'',t('AI 요약'))});
   ui.summaryNoteSave=button(session,ui.summaryActions,{title:'하위 노트로 저장',iconName:'noteAdd',cls:'sc-ra-icon',mark:'note',onClick:()=>{const e=summaryEntry(session);return toNote(session,{heading:t('AI 요약'),text:e?.text||'',by:e?.by,model:e?.model});}});
   ui.summaryAgain=button(session,ui.summaryActions,{title:'다시 만들기',iconName:'refresh',cls:'sc-ra-icon',mark:'ai',onClick:()=>runSummary(session,{force:true})});
   // The language the summary is written in, switchable here; each language keeps its own summary.
   const langs=el(doc,'div',{'class':'sc-ra-seg sc-ra-lang',role:'group','aria-label':t('출력 언어')},card);ui.summaryLang={};
   for(const[id,label]of [['English','English'],['Korean','한국어']]){
    const b=el(doc,'button',{type:'button','class':'sc-ra-seg-btn','data-writes':'cache','data-lang':id,'aria-pressed':'false',title:t('AI 요약·대화를 이 언어로 씁니다')},langs);b.textContent=label;ui.summaryLang[id]=b;
    b.addEventListener('click',event=>{event.stopPropagation();setSummaryLanguage(session,id);});
   }
   ui.summaryBody=el(doc,'div',{'class':'sc-ra-md'},card);
   ui.summaryStart=button(session,card,{label:'요약 만들기',cls:'sc-ra-primary',mark:'ai',onClick:()=>runSummary(session,{})});
   ui.summaryNote=el(doc,'p',{'class':'sc-ra-note'},card);
   const chat=el(doc,'section',{'class':'sc-ra-card sc-ra-chat','aria-label':t('논문과 대화')},pane);
   const chead=el(doc,'div',{'class':'sc-ra-card-head'},chat);el(doc,'h3',{'class':'sc-ra-h3',text:t('논문과 대화')},chead);
   const cactions=group(el(doc,'div',{'class':'sc-ra-actions'},chead));
   /* Stop is no longer where Send is. The two used to swap in the same round slot beside the box, so a habitual
      second click cancelled the answer just asked for, with nothing to undo it. It sits in the card head, named,
      and only while an answer is running. First in the group, so the clear button keeps its place at the edge. */
   ui.stop=button(session,cactions,{title:'중지',label:'중지',cls:'sc-ra-link',mark:'view',onClick:()=>stopAnswer(session)});ui.stop.hidden=true;
   ui.chatClear=button(session,cactions,{title:'대화 지우기',iconName:'trash',cls:'sc-ra-icon',mark:'cache',onClick:()=>clearChat(session)});
   ui.chatList=group(el(doc,'div',{'class':'sc-ra-messages',role:'log','aria-live':'polite'},chat));
   /* The quick questions belong next to the box that sends one. Above the message list they were pushed past its
      340px the moment a conversation started, and the empty list's own words ("아래 버튼") point down at them. */
   const chips=group(el(doc,'div',{'class':'sc-ra-chips'},chat));
   for(const id of Object.keys(PC.QUICK)){
    const q=PC.QUICK[id];button(session,chips,{label:q.label,cls:'sc-ra-chip',mark:'ai',onClick:()=>sendQuick(session,id)});
   }
   // Above the foot, not below it: a notice about the answer would otherwise sit outside the sticky part, unread.
   ui.chatNote=el(doc,'p',{'class':'sc-ra-note'},chat);
   const foot=group(el(doc,'div',{'class':'sc-ra-foot'},chat));
   // The question waiting for the running answer, with the button that drops it: queued is never a surprise.
   ui.queued=el(doc,'div',{'class':'sc-ra-queued',hidden:true},foot);
   ui.queuedText=el(doc,'span',{'class':'sc-ra-queued-text'},ui.queued);
   button(session,ui.queued,{title:'대기 중인 질문 취소',iconName:'close',cls:'sc-ra-icon',mark:'view',onClick:()=>{session.queued=null;renderChat(session);}});
   const composer=el(doc,'div',{'class':'sc-ra-composer'},foot);
   /* The question box is an editable <div>, not a <textarea>: the reader's KeyboardManager treats a key as a
      shortcut unless isTextBox(target) — <input type="text"> or contenteditable="true" — so in a textarea "r" or
      "l" started Zotero's Read Aloud and the arrows moved focus. Its window listeners run in the capture phase
      before anything on this panel, so the box has to be one Zotero recognises. */
   ui.input=el(doc,'div',{'class':'sc-ra-input',contenteditable:'true',role:'textbox','aria-multiline':'true',spellcheck:'false','data-placeholder':t('이 논문에 대해 물어보세요'),'aria-label':t('질문 입력')},composer);
   // Only plain text goes in: a paste or a drop of formatted text would otherwise bring its markup along.
   const plain=(event,data)=>{
    const text=data&&typeof data.getData==='function'?String(data.getData('text/plain')||''):'';
    event.preventDefault();if(!text)return;
    let done=false;try{done=!!doc.execCommand('insertText',false,text);}catch(_){}
    if(!done)ui.input.appendChild(doc.createTextNode(text));
   };
   ui.input.addEventListener('paste',event=>plain(event,event.clipboardData));
   ui.input.addEventListener('drop',event=>plain(event,event.dataTransfer));
   /* Only the composition that was already open when we sent is swallowed; one the user starts afterwards is
      theirs to keep. A composition that never ends (focus taken away mid-word) must not arm the next clear. */
   ui.composing=false;ui.clearOnCommit=false;
   ui.input.addEventListener('compositionstart',()=>{ui.composing=true;ui.clearOnCommit=false;});
   ui.input.addEventListener('compositionend',()=>{ui.composing=false;if(ui.clearOnCommit){ui.clearOnCommit=false;setInputText(session,'');}syncSend(session);});
   ui.input.addEventListener('blur',()=>{ui.composing=false;ui.clearOnCommit=false;});
   // Send is dead on an empty box, so it looks dead: a click that does nothing and says nothing is a bug.
   ui.input.addEventListener('input',()=>syncSend(session));
   ui.send=button(session,composer,{title:'보내기',iconName:'send',cls:'sc-ra-send',mark:'ai',onClick:()=>sendTyped(session)});
   ui.input.addEventListener('keydown',event=>{
    // Enter sends; Shift+Enter is a new line; Enter that confirms a Korean/Japanese composition does not send.
    if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();sendTyped(session);}
   });
   el(doc,'p',{'class':'sc-ra-hint',text:t('Enter 전송 · Shift+Enter 줄바꿈')},foot);
   syncSend(session);
  }
  /* Stop ends the exchange: the running answer and anything queued behind it. Leaving the queue armed would send
     a question the reader has just stopped waiting for. */
  function stopAnswer(session){
   session.queued=null;
   try{session.chatToken&&session.chatToken.cancel();}catch(_){}
   renderChat(session);
  }
  /* The summary for the current settings: model, language, server and prompt revision. A summary saved before
     0.59.24 (keyed "model|language" only) is still shown for the same model and language. */
  function summaryEntry(session){
   const all=session.data&&session.data.summary;if(!all)return null;
   const a=aiSettings(),legacy=all[a.model+'|'+a.language];
   return all[summaryKeyOf(a)]||(legacy&&!legacy.rev?legacy:null)||null;
  }
  /* What the reader already has around this paper (paper-chat.libraryBlock): its tags and memo, the collections it
     is in and up to 15 other papers there, those sharing the most tags first. Titles only; '' when there is none. */
  function libraryContext(item){
   try{
    if(!item)return '';
    const tags=(item.getTags?.()||[]).map(x=>String(x.tag||x)).filter(Boolean);
    const memo=String(runtime.entry?.(item)?.remark||'');
    const collections=[],seen=new Set([item.id]),pool=[];
    for(const id of (item.getCollections?.()||[]).slice(0,6)){
     const c=Z.Collections&&Z.Collections.get?Z.Collections.get(id):null;if(!c)continue;
     collections.push(String(c.name||''));
     for(const other of (c.getChildItems?.(false)||[]).slice(0,400)){
      if(!other||seen.has(other.id)||(other.isRegularItem&&!other.isRegularItem()))continue;seen.add(other.id);
      const theirs=new Set((other.getTags?.()||[]).map(x=>String(x.tag||x)));
      pool.push({other,shared:tags.filter(x=>theirs.has(x)).length,added:String(fieldOf(other,'dateAdded')||other.dateAdded||'')});
     }
    }
    pool.sort((a,b)=>b.shared-a.shared||(b.added>a.added?1:b.added<a.added?-1:0));
    const neighbours=pool.slice(0,15).map(({other})=>({title:fieldOf(other,'title'),year:(/\d{4}/.exec(fieldOf(other,'date'))||[''])[0]}));
    return PC.libraryBlock({memo,tags,collections,neighbours});
   }catch(error){log(error);return '';}
  }
  const NO_AI='설정에서 AI 서버 주소와 모델을 먼저 입력하세요. 이 Mac의 Claude·ChatGPT 계정을 쓰려면 bridge/install.sh로 AI 브리지를 설치하세요.';
  /* Where a press sends the paper: the bridge's account, or the server's host. */
  const aiPlace=()=>{try{const s=runtime.assist&&typeof runtime.assist.status==='function'?runtime.assist.status():null;if(!s||!s.available)return '';return s.source==='bridge'?byLabel(s.provider||'claude'):String(s.label||'');}catch(_){return '';}};
  function setSummaryLanguage(session,lang){
   if(session.summaryState==='loading'||language()===lang)return;
   Promise.resolve(runtime.setSetting('aiLanguage',lang,{apply:false})).then(()=>{if(!session.destroyed)renderSummary(session);}).catch(log);
  }
  function renderSummary(session){
   const ui=session.ui,entry=summaryEntry(session),state=session.summaryState||'idle';
   for(const[id,b]of Object.entries(ui.summaryLang||{})){b.setAttribute('aria-pressed',String(language()===id));b.disabled=state==='loading';}
   {const first=Object.values(ui.summaryLang||{})[0];if(first)slideIndicator(first.parentNode);}
   const configured=!!runtime.assist?.available?.();
   ui.summaryBody.replaceChildren();ui.summaryNote.textContent='';
   const has=!!entry&&state!=='loading';
   for(const b of [ui.summaryCopy,ui.summaryMemo,ui.summaryNoteSave,ui.summaryAgain])b.hidden=!has;
   ui.summaryStart.hidden=has||state==='loading';
   if(state==='loading'){
    // The summary as it streams in: what has arrived, then the line saying more is coming.
    const draft=String(session.summaryDraft||'');
    if(draft){const box=el(session.doc,'div',{},ui.summaryBody);renderMarkdown(session.doc,box,draft,{pages:pageCount(session.reader),onPage:page=>goToPage(session,page)});}
    el(session.doc,'p',{'class':'sc-ra-muted',text:t('요약하는 중…')},ui.summaryBody);
   }
   else if(entry){
    renderMarkdown(session.doc,ui.summaryBody,entry.text,{pages:pageCount(session.reader),onPage:page=>goToPage(session,page)});
    ui.summaryNote.textContent=T('{0} · {1}',byLabel(entry.by)||entry.model||t('모델 미표기'),new Date(entry.at).toLocaleDateString())+(entry.by==='codex'?' · '+t(FALLBACK_NOTE):'')+(entry.truncated?' · '+t('긴 논문이라 일부만 읽혔습니다'):'')+(entry.incomplete?' · '+t('요약이 중간에 끊겼습니다. 다시 만들어 보세요.'):'');
   }else if(state==='error'){el(session.doc,'p',{'class':'sc-ra-error',text:session.summaryError||''},ui.summaryBody);}
   else ui.summaryNote.textContent=configured?(aiPlace()?T('눌러야 보냅니다 · {0}. 본문 일부, 제목·초록, 이 논문의 태그·메모와 같은 컬렉션 논문 제목을 보냅니다.',aiPlace()):t('눌러야 AI 서버로 보냅니다. 본문 일부, 제목·초록, 이 논문의 태그·메모와 같은 컬렉션 논문 제목을 보냅니다.')):t(NO_AI);
  }
  async function runSummary(session,{force=false,auto=false}={}){
   if(session.summaryState==='loading')return;
   if(!force&&summaryEntry(session)){renderSummary(session);return;}
   // The job starts at the click: closing the reader cancels it through the extraction too.
   const token=session.summaryToken=TR.token();
   session.summaryState='loading';session.summaryError='';renderSummary(session);
   try{
    let structured=null;try{structured=(await untilCancelled(structure(session),token)).structured;}catch(error){if(isCancel(error,token))throw error;log(error);}
    const item=itemOf(session.reader),meta={title:fieldOf(item,'title'),abstract:fieldOf(item,'abstractNote')};
    const input=PC.summaryInput(structured||{},{meta,pageBase:PAGE_BASE});
    if(session.destroyed||token.cancelled)return;
    // Frozen as the request starts, and the key it is filed under when it returns, whatever the settings are by then.
    const frozen=aiSettings(),key=summaryKeyOf(frozen);
    session.summaryDraft='';let timer=null;
    const refresh=()=>{timer=null;if(!session.destroyed&&session.summaryState==='loading'&&session.summaryToken===token)renderSummary(session);};
    const onDelta=(piece,all)=>{if(token.cancelled)return;session.summaryDraft=all;if(timer===null&&!session.destroyed&&session.doc.defaultView)timer=session.doc.defaultView.setTimeout(refresh,90);};
    let text,incomplete=null;
    try{text=await runtime.assist.paperSummary({title:input.title,abstract:input.abstract,text:input.text,library:libraryContext(item)},{language:frozen.language,signal:token,onDelta,onFinish:f=>{incomplete=f&&f.incomplete||null;}});}
    finally{session.summaryDraft='';if(timer!==null){try{session.doc.defaultView.clearTimeout(timer);}catch(_){}}}
    if(session.destroyed)return;
    session.data.summary[key]={text,at:Date.now(),model:frozen.model,language:frozen.language,endpoint:frozen.endpoint,rev:frozen.rev,truncated:input.truncated,incomplete:incomplete||undefined,by:answeredBy()||undefined};
    const keys=Object.keys(session.data.summary);if(keys.length>6)delete session.data.summary[keys[0]];
    session.summaryState='done';saveSoon(session);
   }catch(error){session.summaryState='error';session.summaryError=describe(error);}
   if(!session.destroyed)renderSummary(session);
  }

  /* -- chat -- */
  const MESSAGE_ROLE={user:'user',assistant:'assistant'},LONG_ANSWER=900;
  /* scroll: 'keep' (the default) leaves the list where the reader put it, also while an answer streams in, so a long
     answer is read from its start; 'question' brings a question just sent to the top; 'bottom' is for a conversation
     shown again. An answer longer than LONG_ANSWER is folded unless it is the newest, with a button to unfold it. */
  function renderChat(session,{scroll='keep'}={}){
   const ui=session.ui,doc=session.doc,list=ui.chatList;
   let kept=0;try{kept=Number(list.scrollTop)||0;}catch(_){}
   list.replaceChildren();
   const messages=session.data.chat;
   if(!messages.length){el(doc,'p',{'class':'sc-ra-muted',text:t('아직 대화가 없습니다. 아래 버튼을 누르거나 질문을 입력하세요.')},list);}
   let newest=-1;messages.forEach((m,i)=>{if(m.role==='assistant')newest=i;});
   const open=session.unfolded||(session.unfolded=new Set());
   messages.forEach((m,index)=>{
    const bubble=el(doc,'article',{'class':'sc-ra-msg sc-ra-msg-'+(MESSAGE_ROLE[m.role]||'assistant'),'data-index':index},list);
    const long=m.role==='assistant'&&!m.streaming&&String(m.content||'').length>LONG_ANSWER;
    if(long)bubble.setAttribute('data-folded',String(index!==newest&&!open.has(m.at)));
    const body=el(doc,'div',{'class':'sc-ra-md'},bubble);
    if(m.role==='assistant')renderMarkdown(doc,body,(m.streaming?PC.splitFollowUps(m.content).body:m.content)||(m.streaming?'…':''),{pages:pageCount(session.reader),onPage:page=>goToPage(session,page)});
    else body.textContent=m.content;
    if(m.error)el(doc,'p',{'class':'sc-ra-error',text:m.error},bubble);
    else if(m.role==='assistant'&&m.incomplete&&!m.streaming)el(doc,'p',{'class':'sc-ra-error',text:t('답변이 중간에 끊겼습니다. 다시 물어보세요.')},bubble);
    if(m.role==='assistant'&&m.by==='codex'&&!m.streaming)el(doc,'p',{'class':'sc-ra-msg-by',text:t(FALLBACK_NOTE)},bubble);
    if(m.role==='assistant'&&!m.streaming&&m.content){
     const actions=el(doc,'div',{'class':'sc-ra-actions sc-ra-msg-actions'},bubble);
     if(long){
      const folded=()=>bubble.getAttribute('data-folded')==='true';
      const fold=button(session,actions,{label:folded()?'더 보기':'줄여 보기',cls:'sc-ra-link sc-ra-fold',mark:'view',onClick:()=>{
       const next=!folded();bubble.setAttribute('data-folded',String(next));if(next)open.delete(m.at);else open.add(m.at);
       const text=fold.querySelector('.sc-ra-btn-text');if(text)text.textContent=t(next?'더 보기':'줄여 보기');fold.setAttribute('aria-label',t(next?'더 보기':'줄여 보기'));
       fold.setAttribute('aria-expanded',String(!next));
      }});
      fold.setAttribute('aria-expanded',String(!folded()));
     }
     // Follow-up questions under the newest answer: one press asks it.
     if(index===newest&&Array.isArray(m.followUps)&&m.followUps.length){
      const next=group(el(doc,'div',{'class':'sc-ra-chips sc-ra-followups','aria-label':t('이어서 물어보기')},bubble));
      bubble.insertBefore(next,actions);
      for(const q of m.followUps)button(session,next,{label:q,cls:'sc-ra-chip',mark:'ai',onClick:()=>ask(session,q,{})});
     }
     button(session,actions,{title:'답변 복사',iconName:'copy',cls:'sc-ra-icon',mark:'view',onClick:()=>copyText(session,m.content)});
     button(session,actions,{title:'메모에 넣기',iconName:'note',cls:'sc-ra-icon',mark:'memo',onClick:()=>toMemo(session,m.content,t('AI 답변'))});
     const asked=messages.slice(0,index).reverse().find(x=>x.role==='user');
     button(session,actions,{title:'하위 노트로 저장',iconName:'noteAdd',cls:'sc-ra-icon',mark:'note',onClick:()=>toNote(session,{heading:t('AI 답변'),question:asked?asked.content:'',text:m.content,by:m.by,model:m.model})});
    }
   });
   const busy=!!session.chatBusy;
   ui.stop.hidden=!busy;syncSend(session);
   const waiting=session.queued;
   if(ui.queued){ui.queued.hidden=!waiting;ui.queuedText.textContent=waiting?t('다음 질문')+': '+waiting.shown:'';}
   setBadge(session,'ask',messages.length);tabstops(session);
   try{
    if(scroll==='bottom')list.scrollTop=list.scrollHeight;
    else if(scroll==='question'){const q=[...list.querySelectorAll('.sc-ra-msg-user')].at(-1);list.scrollTop=q?Math.max(0,Number(q.offsetTop)||0):list.scrollHeight;}
    else list.scrollTop=kept;
   }catch(_){}
  }
  function trimChat(session){
   const clean_=session.data.chat.filter(m=>!m.streaming);
   session.data.chat=clean_.slice(-MAX_CHAT).map(m=>({role:m.role,content:String(m.content||'').slice(0,CHAT_LIMIT*3),at:m.at,error:m.error||undefined,model:m.model||undefined,by:m.by||undefined,incomplete:m.incomplete||undefined,picked:Array.isArray(m.picked)?m.picked.slice(0,12):undefined,followUps:Array.isArray(m.followUps)&&m.followUps.length?m.followUps.slice(0,3).map(q=>String(q).slice(0,200)):undefined}));
  }
  /* The question box is an editable <div> (see buildAsk): its text, line breaks included. */
  const inputText=session=>{const n=session.ui.input;const v=typeof n.innerText==='string'?n.innerText:n.textContent;return String(v||'');};
  const setInputText=(session,text)=>{session.ui.input.textContent=text||'';syncSend(session);};
  /* An empty box cannot be sent, so the button says so rather than swallowing the click. Kept current by every
     path that writes the box: typing, a composition committing, a clear, and a question put back after a failure. */
  const syncSend=session=>{const b=session.ui&&session.ui.send;if(b)b.disabled=!clean(inputText(session));};
  /* Emptying the box is not enough while a Korean or Japanese composition is still open. Gecko can deliver the
     Enter that confirms one with isComposing false, and fire compositionend only afterwards: the send cleared the
     box and the input method then wrote the pending word straight back into it, so every question left its last
     word behind. The question itself is whole — the composing text is already in the DOM when we read it — so we
     send as before and swallow what the commit puts back (buildAsk's compositionend). */
  const clearInput=session=>{setInputText(session,'');if(session.ui.composing)session.ui.clearOnCommit=true;};
  /* One question may wait behind the answer being streamed: the box empties, the question is shown above it, and
     it goes out the moment the answer ends. Before this a question thought of while reading an answer could not be
     sent at all — Send was replaced by Stop, and the only button on screen cancelled the answer. One deep: a second
     question replaces the first, which is what pressing Send again means. */
  const queueAsk=(session,question,opts)=>{
   session.queued={question,opts:opts||{},shown:clean((opts&&opts.shown)||question)};
   say(session,t('답변이 끝나면 바로 보냅니다.'));renderChat(session);
  };
  const ask=(session,question,opts={})=>session.chatBusy?queueAsk(session,question,opts):sendQuestion(session,question,opts);
  const sendTyped=session=>{const q=clean(inputText(session));if(!q)return;clearInput(session);return ask(session,q,{});};
  const sendQuick=(session,id)=>{const q=PC.quickPrompt(id,t);return ask(session,q.question,{forcePage:q.forcePage,mine:q.mine,intent:q.intent});};
  /* A passage selected in the PDF, asked about from the selection popup: the question names it, the model is given
     it whole with its page. While another answer is still coming, it waits rather than being lost. */
  function askPassage(session,text,page){
   const passage={text:clean(text).slice(0,2500),page};if(!passage.text)return;
   setOpen(session,true);showTab(session,'ask');
   const q=PC.quickPrompt('passage',t);
   return ask(session,q.question,{passage,shown:'“'+passage.text.slice(0,240)+(passage.text.length>240?'…':'')+'”\n'+q.question});
  }
  async function sendQuestion(session,question,{forcePage=false,mine=false,intent=null,passage=null,shown=''}={}){
   if(session.chatBusy)return;
   // The conversation the question belongs to: the answer is written there, even if the panel's conversation is
   // cleared or replaced meanwhile.
   const thread=session.data.chat;
   const history=thread.filter(m=>!m.error).slice();
   // What the conversation shows and sends back later: the question, with the passage it was about.
   const user={role:'user',content:(shown||question).slice(0,CHAT_LIMIT),at:Date.now()},answer={role:'assistant',content:'',streaming:true,at:Date.now()};
   // The job and the busy state start at the click, so Stop works while the paper's text is still being read:
   // Stop cancels this question only, not a summary or a translation beside it.
   const chatToken=session.chatToken=TR.token();
   thread.push(user,answer);session.chatBusy=true;renderChat(session,{scroll:'question'});
   let timer=null;const refresh=()=>{timer=null;if(!session.destroyed)renderChat(session);};
   try{
    if(!runtime.assist?.available?.())throw Object.assign(new Error(NO_AI),{own:true});
    let structured=null,notice='';
    try{structured=(await untilCancelled(structure(session),chatToken)).structured;}catch(error){if(isCancel(error,chatToken))throw error;log(error);notice=t('본문을 읽지 못해 초록만 참고했습니다.');}
    if(chatToken.cancelled)throw cancelledError();
    const item=itemOf(session.reader);
    const doc=structured||{title:fieldOf(item,'title'),abstract:fieldOf(item,'abstractNote'),sections:[]};
    session.chunks=session.chunks||PC.buildChunks(doc,{pageBase:PAGE_BASE});
    const page=currentPage(session.reader),sectionIndex=structured?PC.sectionAtPage(structured,page||1,{pageBase:PAGE_BASE}):-1;
    const viewing={page,sectionIndex,section:sectionIndex>=0?clean(structured.sections[sectionIndex].heading):''};
    const own=mine?{memo:String(runtime.entry?.(item)?.remark||''),tags:(item?.getTags?.()||[]).map(x=>String(x.tag||x))}:null;
    const entry=summaryEntry(session);
    // Frozen as the request starts: the answer records the model and server it was asked of.
    const frozen=aiSettings();answer.model=frozen.model;
    const library=mine?libraryContext(item):'';
    const {messages,picked}=PC.chatMessages({question,history,chunks:session.chunks,summary:entry?entry.text:'',language:frozen.language,viewing,mine:own,forcePage,intent,passage,library});
    answer.picked=picked.map(c=>c.id);
    session.ui.chatNote.textContent=notice;
    if(session.destroyed||chatToken.cancelled)throw cancelledError();
    const text=await runtime.assist.chat(messages,{signal:chatToken,onFinish:f=>{if(f&&f.incomplete)answer.incomplete=f.incomplete;},onDelta:(piece,all)=>{answer.content=all;if(timer===null&&!session.destroyed&&session.doc.defaultView)timer=session.doc.defaultView.setTimeout(refresh,90);}});
    // The suggested follow-ups are kept apart from the answer: copied, saved and sent back without them.
    const split=PC.splitFollowUps(text);answer.content=split.body||text;if(split.followUps.length)answer.followUps=split.followUps;
    answer.by=answeredBy()||undefined;
   }catch(error){answer.error=describe(error);}
   answer.streaming=false;if(session.chatToken===chatToken){session.chatBusy=false;session.chatToken=null;}if(timer!==null){try{session.doc.defaultView.clearTimeout(timer);}catch(_){}}
   if(!answer.content&&answer.error){
    for(const m of [answer,user]){const i=thread.indexOf(m);if(i>=0)thread.splice(i,1);}
    session.ui.chatNote.textContent=answer.error;
    if(thread===session.data.chat&&!clean(inputText(session)))setInputText(session,question);
   }
   if(thread===session.data.chat)trimChat(session);
   saveSoon(session);if(!session.destroyed)renderChat(session);
   // What waited behind this answer goes out now. Cleared first, so a failure cannot send it twice.
   if(!session.destroyed&&session.queued&&!session.chatBusy){
    const next=session.queued;session.queued=null;renderChat(session);
    return sendQuestion(session,next.question,next.opts);
   }
  }
  function clearChat(session){
   // A question still running stays with the conversation it was asked in, which is the one being cleared.
   try{session.chatToken&&session.chatToken.cancel();}catch(_){}
   session.data.chat=[];session.chatBusy=false;session.chatToken=null;session.queued=null;saveSoon(session);renderChat(session);
  }

  /* -- the memo and the clipboard -- */
  async function toMemo(session,text,heading){
   const item=itemOf(session.reader);if(!item||!clean(text))return;
   const library=runtime.libraryService;if(!library?.setRemark)throw new Error('Remark storage is unavailable');
   const base=String(runtime.entry?.(item)?.remark||'');
   const stamp=new Date().toISOString().slice(0,10);
   const next=(base?base.replace(/\s+$/,'')+'\n\n':'')+'--- '+heading+' · '+stamp+' ---\n'+String(text).trim()+'\n';
   const result=await library.setRemark(item.id,next,{base});
   if(result&&result.stale){say(session,t('메모가 그 사이 바뀌었습니다. 연구 작업 패널에서 확인한 뒤 다시 눌러 주세요.'),true);return;}
   say(session,t('메모에 넣었습니다.'));
  }
  /* A summary or an answer as a child note of the paper (the memo is the other place, see toMemo). */
  async function toNote(session,{heading,text,question='',by=null,model=''}){
   const item=itemOf(session.reader),library=runtime.libraryService;if(!item||!clean(text))return;
   if(!library?.createNoteHTML)throw new Error('Note creation is unavailable');
   const html=PC.noteHTML({heading,title:fieldOf(item,'title'),question,text,source:byLabel(by)||model||'',date:new Date().toISOString().slice(0,10)});
   await library.createNoteHTML(item.id,html);
   say(session,t('하위 노트로 저장했습니다.'));
  }
  async function copyText(session,text){
   if(!text)return;
   try{
    const helper=Z.Utilities?.Internal?.copyTextToClipboard;
    if(typeof helper==='function')helper.call(Z.Utilities.Internal,text);
    else await session.doc.defaultView.navigator.clipboard.writeText(text);
    say(session,t('복사했습니다.'));
   }catch(error){log(error);say(session,t('복사하지 못했습니다.'),true);}
  }
  function say(session,message,isError=false){
   const s=session.ui&&session.ui.status;if(!s)return;
   s.textContent=message||'';s.dataset.error=isError?'true':'false';
   if(session.sayTimer)session.doc.defaultView.clearTimeout(session.sayTimer);
   if(message)session.sayTimer=session.doc.defaultView.setTimeout(()=>{s.textContent='';},isError?9000:3500);
  }

  /* -- translation -- */
  function buildTranslate(session,pane){
   const doc=session.doc,ui=session.ui;
   const card=group(el(doc,'section',{'class':'sc-ra-card sc-ra-tr','aria-label':t('번역')},pane));
   const head=el(doc,'div',{'class':'sc-ra-card-head'},card);el(doc,'h3',{'class':'sc-ra-h3',text:t('문단별 번역')},head);
   const bar=el(doc,'div',{'class':'sc-ra-actions'},head);
   ui.trTarget=menu(session,bar,{label:'번역 언어',ariaLabel:'번역할 언어 고르기',items:[],current:'',mark:'view',onPick:value=>setTarget(session,value)});
   ui.trProvider=el(doc,'p',{'class':'sc-ra-note'},card);
   ui.trSources=el(doc,'p',{'class':'sc-ra-note',hidden:true},card);
   ui.trEstimate=el(doc,'p',{'class':'sc-ra-note'},card);
   const row=el(doc,'div',{'class':'sc-ra-row sc-ra-wrap'},card);
   ui.trHere=button(session,row,{label:'이 쪽만 번역',cls:'sc-ra-primary',mark:'ai',onClick:()=>runTranslate(session,'here')});
   ui.trPage=button(session,row,{label:'현재 페이지부터',cls:'sc-ra-secondary',mark:'ai',onClick:()=>runTranslate(session,'page')});
   ui.trAll=button(session,row,{label:'전체 번역',cls:'sc-ra-secondary',mark:'ai',onClick:()=>runTranslate(session,'all')});
   ui.trStop=button(session,row,{label:'중지',cls:'sc-ra-secondary',mark:'view',onClick:()=>{if(session.trJob)session.trJob.cancel();if(session.tr)session.tr.service.cancel();}});ui.trStop.hidden=true;
   ui.trNext=button(session,row,{label:'다른 번역기로 이어서',cls:'sc-ra-secondary',mark:'ai',onClick:()=>runTranslate(session,'resume',{next:true})});ui.trNext.hidden=true;
   const row2=el(doc,'div',{'class':'sc-ra-row sc-ra-wrap'},card);
   ui.trUsage=button(session,row2,{label:'사용량 새로고침',iconName:'refresh',cls:'sc-ra-link',mark:'network',onClick:()=>refreshUsage(session)});
   ui.trNote=button(session,row2,{label:'노트로 저장',iconName:'note',cls:'sc-ra-link',mark:'note',onClick:()=>saveTranslationNote(session)});
   // View choices, remembered: captions as rows, the originals open under each translation, the list following the PDF.
   const opts=el(doc,'div',{'class':'sc-ra-row sc-ra-wrap'},card);
   const check=(name,label,initial,onChange)=>{
    const wrap=el(doc,'label',{'class':'sc-ra-check'},opts);
    const box=el(doc,'input',{type:'checkbox','data-safe':'view','data-tr':name,'aria-label':t(label)},wrap);box.checked=initial;
    el(doc,'span',{text:t(label)},wrap);
    box.addEventListener('change',()=>{onChange(box.checked);persistUI();});
    return box;
   };
   ui.trCaptions=check('captions','그림·표 설명도 번역',uiState().trCaptions===true,on=>{uiState().trCaptions=on;if(session.tr)session.tr.paragraphs=[];prepareTranslate(session);});
   ui.trOriginals=check('originals','원문 함께 보기',uiState().trOriginals===true,on=>{uiState().trOriginals=on;for(const d of ui.trRows.querySelectorAll('.sc-ra-orig'))d.open=on;});
   ui.trSync=check('sync','PDF와 함께 스크롤',uiState().trSync!==false,on=>{uiState().trSync=on;if(on){session.trHere=null;followPage(session);}});
   ui.trProgress=el(doc,'p',{'class':'sc-ra-note',role:'status'},card);
   ui.trRows=group(el(doc,'div',{'class':'sc-ra-rows'},pane));
  }
  /* The list follows the PDF: after the reader scrolls (a wheel, a key, a drag in the page), the paragraph of the
     page on screen is marked and brought into the panel's view. Only while the translation tab is showing. */
  function followPage(session){
   if(session.destroyed||!session.open||session.tab!=='translate'||uiState().trSync===false||!session.tr)return;
   const page=currentPage(session.reader);if(!page||page===session.trHere)return;
   const rows=[...session.ui.trRows.querySelectorAll('.sc-ra-row-card')];
   const index=fromPage(session,session.tr.paragraphs);if(index<0)return;
   const id=session.tr.paragraphs[index].id;
   session.trHere=page;
   for(const row of rows){if(row.getAttribute('data-id')===id)row.setAttribute('data-here','true');else row.removeAttribute('data-here');}
   const row=rows.find(r=>r.getAttribute('data-id')===id);
   if(row&&row.scrollIntoView)try{row.scrollIntoView({block:'nearest'});}catch(_){}
  }
  function scheduleFollow(session){
   if(session.followTimer||session.tab!=='translate'||uiState().trSync===false)return;
   const win=session.doc.defaultView;
   session.followTimer=win.setTimeout(()=>{session.followTimer=null;followPage(session);},250);
  }
  function translator(session){
   if(session.tr)return session.tr;
   const data=session.data;
   const cache={get:k=>data.tr[k],set:(k,v)=>{data.tr[k]=v;const keys=Object.keys(data.tr);if(keys.length>4000)delete data.tr[keys[0]];},save:async()=>{saveSoon(session);}};
   // The job's cancel token aborts the request in flight (Zotero.HTTP's canceller).
   const http=async(method,url,{headers,body,signal=null})=>{
    let off=()=>{};
    try{
     if(signal&&signal.cancelled)return {status:0,json:null};
     const r=await Z.HTTP.request(method,url,{headers,body,responseType:'json',timeout:60000,successCodes:false,errorDelayMax:0,
      cancellerReceiver:cancel=>{if(!signal)return;off();off=signal.onCancel(()=>{try{cancel();}catch(_){}});}});
     return {status:r.status,json:r.response,retryAfter:Number(r.getResponseHeader&&r.getResponseHeader('Retry-After'))||0};
    }catch(_){return {status:0,json:null};}
    finally{off();}
   };
   const service=TR.create({http,now:()=>new Date(),pref:key=>runtime.pref(key,''),cache,
    usageStore:{get:()=>runtime.cache.deeplUsage,set:v=>{runtime.cache.deeplUsage=v;persistUI();}},
    pdfTranslate:()=>Z.PDFTranslate&&Z.PDFTranslate.api,
    // Translate for Zotero's own settings, read only: which service it is set to, and its target language.
    pdfTranslatePref:key=>{try{return Z.Prefs&&Z.Prefs.get('extensions.zotero.ZoteroPDFTranslate.'+key,true);}catch(_){return '';}},
    pdftUsageStore:{get:()=>runtime.cache.pdftUsage,set:v=>{runtime.cache.pdftUsage=v;persistUI();}},
    ai:{available:()=>!!runtime.assist?.available?.(),translate:(texts,o)=>runtime.assist.translateParagraphs(texts,o)},
    uiKorean:()=>runtime.i18n?.isKorean?.()!==false});
   // What is shown comes from the cache under the current settings (service.resolved): switching the language, the
   // formality or the AI model shows that setting's translations, never another's.
   return session.tr={service,paragraphs:[]};
  }
  async function prepareTranslate(session){
   if(session.probing)return;
   const tr=translator(session);
   try{
    const {structured}=await structure(session);
    tr.paragraphs=TR.paragraphsOf(structured,{pageBase:PAGE_BASE,captions:uiState().trCaptions===true});session.trHere=null;
   }catch(error){tr.paragraphs=[];session.ui.trProgress.textContent=describe(error);}
   renderTranslate(session);
  }
  /* "DeepL Free · 문단 1–12, Translate for Zotero · 문단 13–40": who translated which paragraphs. */
  function sourcesText(service,paragraphs,found){
   return TR.providerSpans(paragraphs,found).map(x=>T('{0} · 문단 {1}',service.providerLabel(x.provider),TR.rangeText(x.ranges))).join(', ');
  }
  /* The first paragraph on or after the page on screen; -1 past the last one (the references, the back pages). */
  const fromPage=(session,paragraphs)=>TR.firstOnOrAfter(paragraphs,currentPage(session.reader)||1);
  const trBusy=session=>!!session.trJob||!!(session.tr&&session.tr.service.busy);
  function renderTranslate(session){
   const ui=session.ui,tr=translator(session),doc=session.doc,service=tr.service;
   const providers=service.providers(),current=service.pickProvider(),target=service.target(),busy=trBusy(session);
   // "Automatic" first, naming what it resolves to now; the pill shows the language itself.
   const chosen=String(runtime.pref('translateTarget','auto')||'auto').toUpperCase(),explicit=TR.TARGETS.some(x=>x.code===chosen);
   ui.trTarget.set({items:[{value:'auto',label:T('자동 ({0})',service.autoTarget().label)},...TR.TARGETS.map(x=>({value:x.code,label:x.label}))],current:explicit?target.code:'auto',label:target.label});
   ui.trProvider.textContent=current?T('번역기: {0}',service.providerLabel(current))+(providers.length>1?' · '+T('대체: {0}',providers.slice(providers.indexOf(current)+1).map(service.providerLabel).join(', ')||'—'):'')
    +(service.targetOrigin()==='pdftranslate'?' · '+t('번역 언어는 Translate for Zotero 설정을 따릅니다'):''):t('번역기가 없습니다. 설정 → 번역·AI에서 DeepL 키를 넣거나 Translate for Zotero를 설치하세요. DeepL 무료 키는 한 달 50만 자까지 쓸 수 있습니다.');
   const usage=service.usage();
   const start=fromPage(session,tr.paragraphs);
   const est=service.estimate(tr.paragraphs,current);
   const pageEst=service.estimate(start<0?[]:tr.paragraphs.slice(start),current);
   const limitText=usage.limit===null?t('한도 미확인'):usage.limit.toLocaleString();
   ui.trEstimate.textContent=!tr.paragraphs.length?(readingText(session)||t('번역할 본문을 아직 읽지 못했습니다.')):
    T('전체 약 {0}자 · 이미 번역한 {1}문단은 제외',est.chars.toLocaleString(),est.cached)+' · '+T('현재 페이지부터 약 {0}자',pageEst.chars.toLocaleString())
    +(current==='deepl'?' · '+T('이번 달 {0} / {1}자 사용',usage.chars.toLocaleString(),limitText)+(usage.free?'':' · '+t('유료 키')):'')
    +(current==='pdftranslate'?' · '+pdftLine(service.pdftUsage()):'')
    +(current==='ai'&&est.chars?' · '+(isLocalAI()?T('AI 서버로 약 {0}토큰 (이 Mac에서 실행)',est.tokens.toLocaleString()):viaBridge()?T('AI 브리지로 약 {0}토큰 · {1}의 사용 한도에서 씁니다',est.tokens.toLocaleString(),aiPlace()):T('AI 서버로 약 {0}토큰을 보내고 받습니다. 모델 요금이 붙습니다.',est.tokens.toLocaleString())):'')
    +(current==='deepl'&&!est.fits?' · '+t('전체는 남은 한도를 넘습니다. 한도에 닿으면 거기서 멈추고 번역한 부분은 남습니다.'):'');
   for(const b of [ui.trHere,ui.trPage,ui.trAll])b.disabled=!current||!tr.paragraphs.length||busy;
   ui.trStop.hidden=!busy;ui.trUsage.hidden=!service.providers().includes('deepl');ui.trNote.disabled=!tr.paragraphs.length;
   if(busy)ui.trNext.hidden=true;
   // rows: each paragraph's current translation and the translator that made it
   const found=service.resolved(tr.paragraphs,target.code);
   const sources=sourcesText(service,tr.paragraphs,found);
   ui.trSources.textContent=sources?T('번역: {0}',sources):'';ui.trSources.hidden=!sources;
   ui.trRows.replaceChildren();let done=0;
   tr.paragraphs.forEach(p=>{
    const hit=found.get(p.id),text=hit?hit.text:'';
    if(text)done++;
    const row=el(doc,'article',{'class':'sc-ra-row-card','data-id':p.id,'data-state':text?'done':'todo','data-provider':hit?hit.provider:undefined},ui.trRows);
    const meta=el(doc,'button',{type:'button','class':'sc-ra-row-meta','data-safe':'view',title:(p.heading?p.heading+' — ':'')+t('이 문단으로 이동')},row);
    meta.textContent=(p.heading||'—')+(p.page?' · p. '+p.page:'');
    meta.addEventListener('click',()=>goToPage(session,p.page,p.rects));
    const body=el(doc,'p',{'class':'sc-ra-tr-text'},row);body.textContent=text||'—';
    const orig=el(doc,'details',{'class':'sc-ra-orig'},row);if(uiState().trOriginals===true)orig.open=true;el(doc,'summary',{text:hit?t('원문')+' · '+service.providerLabel(hit.provider):t('원문')},orig);el(doc,'p',{'class':'sc-ra-orig-text'},orig).textContent=p.text;
    const tools=el(doc,'div',{'class':'sc-ra-row sc-ra-row-tools'},row);
    const again=button(session,tools,{label:'다시 번역',cls:'sc-ra-link',mark:'ai',onClick:()=>retranslate(session,p)});
    again.disabled=busy||!current;
    const copy=button(session,tools,{title:'원문과 번역 복사',iconName:'copy',cls:'sc-ra-icon',mark:'view',onClick:()=>{const now=found.get(p.id)||translator(session).service.resolved([p],target.code).get(p.id);if(now)copyText(session,p.text+'\n\n'+now.text);}});
    copy.setAttribute('data-copy','paragraph');copy.disabled=!text;
   });
   setBadge(session,'translate',tr.paragraphs.length?done+'/'+tr.paragraphs.length:0);
   tabstops(session);
  }
  function paintParagraph(session,p,text,code,provider){
   const tr=translator(session);
   if(code!==tr.service.target().code)return;      // a run for another language: stored in the cache, not shown here
   const row=session.ui.trRows.querySelector('[data-id="'+p.id+'"]');
   if(row){row.setAttribute('data-state','done');if(provider)row.setAttribute('data-provider',provider);const body=row.querySelector('.sc-ra-tr-text');if(body)body.textContent=text;const copy=row.querySelector('[data-copy]');if(copy)copy.disabled=false;}
  }
  // The local bridge uses the Mac's own Claude/ChatGPT accounts: their allowance, not a per-token bill.
  const viaBridge=()=>{try{const st=runtime.assist&&typeof runtime.assist.status==='function'?runtime.assist.status():null;return !!(st&&st.available&&st.source==='bridge');}catch(_){return false;}};
  const isLocalAI=()=>/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(String(runtime.pref('aiEndpoint','')||'').trim());
  const usageLine=u=>T('이번 달 {0} / {1}자 사용',u.chars.toLocaleString(),u.limit===null?t('한도 미확인'):u.limit.toLocaleString());
  /* Through Translate for Zotero the key is its own: what this panel sent, against DeepL Free's monthly 500,000. */
  const pdftLine=u=>u.limit?T('이번 달 이 패널에서 보낸 양: {0} / {1}자 (Translate for Zotero의 다른 번역은 빠짐)',u.chars.toLocaleString(),u.limit.toLocaleString()):T('이번 달 이 패널에서 보낸 양: {0}자',u.chars.toLocaleString());
  /* One translation job at a time, whole paragraphs or one paragraph again. The job's token and the busy state are
     made at the click, so Stop works from the first moment: while the paper's text is read, while DeepL's usage is
     asked, and between every batch; each await is followed by a look at the token. */
  async function runTranslate(session,mode,{next=false}={}){
   const tr=translator(session),service=tr.service,ui=session.ui;
   if(trBusy(session))return;
   const job=session.trJob=TR.token();
   renderTranslate(session);
   let summary=null,provider=null;
   try{
    if(!tr.paragraphs.length)await untilCancelled(prepareTranslate(session),job);
    if(session.destroyed)return;
    if(job.cancelled)throw cancelledError();
    provider=service.pickProvider();
    if(next)provider=service.nextProvider(session.trProvider||provider)||provider;
    if(!provider){ui.trProgress.textContent=t('번역기가 없습니다. 설정 → 번역·AI에서 DeepL 키를 넣으세요.');return;}
    session.trProvider=provider;ui.trNext.hidden=true;
    // Fixed for this run: the language the menu shows now (a carry-on keeps the language of the run it continues).
    const code=next&&session.trCode?session.trCode:service.target().code,found=service.resolved(tr.paragraphs,code);
    let list;
    if(next){
     // Another translator carries on where the last one stopped: only what no translator has finished in this
     // language, within what that run was asked to do ('이 쪽만 번역' stays on its page). Nothing already
     // translated is sent (or paid for) twice.
     const scopeIDs=session.trScope?new Set(session.trScope):null;
     list=TR.unfinished(scopeIDs?tr.paragraphs.filter(p=>scopeIDs.has(p.id)):tr.paragraphs.slice(session.trStart||0),found);
    }else{
     const start=mode==='page'?fromPage(session,tr.paragraphs):mode==='here'?tr.paragraphs.indexOf(TR.onPage(tr.paragraphs,currentPage(session.reader)||1)[0]):0;
     if(start<0){ui.trProgress.textContent=mode==='here'?t('이 쪽에는 번역할 본문이 없습니다. 본문이 있는 쪽으로 가거나 ‘전체 번역’을 누르세요.'):t('이 쪽부터는 번역할 본문이 없습니다. 본문이 있는 쪽으로 가거나 ‘전체 번역’을 누르세요.');return;}
     session.trStart=start;
     const scope=mode==='here'?TR.onPage(tr.paragraphs,currentPage(session.reader)||1):tr.paragraphs.slice(start);
     session.trScope=scope.map(p=>p.id);session.trCode=code;
     // A paragraph another translator already finished is left as it is ("다시 번역" redoes one on purpose).
     list=scope.filter(p=>{const hit=found.get(p.id);return !hit||hit.provider===provider;});
    }
    // DeepL's own count (free to ask) before spending it; a failure here only means the local count is used.
    if(provider==='deepl'){try{await service.refreshUsage({signal:job});}catch(error){if(!job.cancelled)log(error);}}
    if(session.destroyed)return;
    if(job.cancelled)throw cancelledError();
    summary=await service.translateAll(list,{provider,target:code,signal:job,
     onParagraph:(p,text)=>{if(!session.destroyed)paintParagraph(session,p,text,code,provider);},
     onProgress:p=>{if(session.destroyed)return;ui.trProgress.textContent=T('번역 {0}/{1}문단 · {2}',p.done,p.total,service.providerLabel(provider))+(provider==='deepl'?' · '+usageLine(service.usage()):provider==='pdftranslate'?' · '+pdftLine(service.pdftUsage()):'');}}).catch(error=>({provider,done:0,total:0,stopped:error.code||'failed',error}));
   }catch(error){
    if(!isCancel(error,job))throw error;
    summary={provider,done:0,total:0,stopped:'cancelled'};
   }finally{
    if(session.trJob===job)session.trJob=null;
    if(!summary&&!session.destroyed)renderTranslate(session);
   }
   if(session.destroyed||!summary)return;
   ui.trProgress.textContent=summary.stopped==='cancelled'?T('중지했습니다. {0}문단 번역됨',summary.done):summary.stopped?describe(summary.error)+(summary.error&&summary.error.detail?' ('+summary.error.detail+')':'')+' · '+T('{0}문단 번역됨',summary.done):T('{0}문단 번역을 마쳤습니다.',summary.done);
   renderTranslate(session);
   if(summary.stopped&&['quota','key','rate','server','failed','shape','pdft','empty'].includes(summary.stopped)&&service.nextProvider(provider))ui.trNext.hidden=false;
   tabstops(session);
  }
  async function retranslate(session,paragraph){
   const tr=translator(session);
   if(trBusy(session))return;
   const job=session.trJob=TR.token(),code=tr.service.target().code;
   renderTranslate(session);
   try{
    const result=await tr.service.translateOne(paragraph,{provider:tr.service.pickProvider(),force:true,target:code,signal:job});
    if(session.destroyed)return;
    session.ui.trProgress.textContent=T('다시 번역했습니다 · {0}',tr.service.providerLabel(result.provider));
   }catch(error){
    if(session.destroyed)return;
    if(!isCancel(error,job))throw error;
    session.ui.trProgress.textContent=t('중지했습니다.');
   }finally{
    if(session.trJob===job)session.trJob=null;
    if(!session.destroyed)renderTranslate(session);
   }
  }
  async function refreshUsage(session){
   const tr=translator(session);const u=await tr.service.refreshUsage();
   if(session.destroyed)return;
   session.ui.trProgress.textContent=T('DeepL 사용량 {0} / {1}자',u.chars.toLocaleString(),u.limit===null?t('한도 미확인'):u.limit.toLocaleString());renderTranslate(session);
  }
  async function setTarget(session,code){
   try{await runtime.setSetting('translateTarget',code,{apply:false});}catch(error){log(error);}
   if(!session.destroyed)renderTranslate(session);
  }
  /* The note is the language the menu shows, with that language's current translations only, and says which
     translator made which paragraphs. */
  async function saveTranslationNote(session){
   const tr=translator(session),item=itemOf(session.reader),library=runtime.libraryService,service=tr.service;
   if(!item||!library?.createNoteHTML)throw new Error('Note creation is unavailable');
   const code=service.target().code,found=service.resolved(tr.paragraphs,code);
   const translations=new Map([...found].map(([id,v])=>[id,v.text])),sources=new Map([...found].map(([id,v])=>[id,service.providerLabel(v.provider)]));
   const made=TR.noteHTML({title:fieldOf(item,'title'),target:code,provider:sourcesText(service,tr.paragraphs,found)||service.providerLabel(service.pickProvider()||''),date:new Date().toISOString().slice(0,10),paragraphs:tr.paragraphs,translations,sources});
   if(!made.count){say(session,t('저장할 번역이 아직 없습니다.'),true);return;}
   await library.createNoteHTML(item.id,made.html);
   say(session,T('원문·번역 {0}문단을 노트로 저장했습니다.',made.count));
  }

  /* -- listen -- */
  function buildListen(session,pane){
   const doc=session.doc,ui=session.ui;
   const card=group(el(doc,'section',{'class':'sc-ra-card sc-ra-listen','aria-label':t('듣기 목록')},pane));
   const head=el(doc,'div',{'class':'sc-ra-card-head'},card);el(doc,'h3',{'class':'sc-ra-h3',text:t('듣기 목록')},head);
   const follow=el(doc,'label',{'class':'sc-ra-check'},head);
   ui.follow=el(doc,'input',{type:'checkbox','data-safe':'view','aria-label':t('PDF에서 따라가기')},follow);ui.follow.checked=uiState().follow!==false;
   el(doc,'span',{text:t('PDF에서 따라가기')},follow);
   ui.follow.addEventListener('change',()=>{uiState().follow=ui.follow.checked;persistUI();if(!ui.follow.checked)clearHighlight(session);});
   ui.listenNote=el(doc,'p',{'class':'sc-ra-note'},card);
   buildBake(session,pane);
   ui.transcript=group(el(doc,'div',{'class':'sc-ra-transcript'},pane));
  }

  /* -- an audio file for the car --
     The panel reads a sentence at a time, which is what a reader wants. A drive wants the whole paper
     finished: iOS stops a web page's voice when the screen locks, but it does not stop an audio file.
     So this Mac speaks the paper ahead of time (measured at about twice real time on a working M-series
     Mac: a real paper, long sentences, the reader using the machine) and leaves one
     m4b audiobook in a sync folder, named and chaptered, with the position remembered by the phone. */
  const BAKE_POLL=2000;
  const BAKE_TIP='이 Mac이 논문 전체를 미리 읽어 오디오북 파일 하나로 만듭니다. 동기화 폴더에 떨어지므로 폰에서 화면을 끄고도, 차에서도 들을 수 있습니다.';
  function buildBake(session,parent){
   const doc=session.doc,ui=session.ui;
   const card=group(el(doc,'section',{'class':'sc-ra-card sc-ra-bake','aria-label':t('운전용 오디오')},parent));
   const head=el(doc,'div',{'class':'sc-ra-card-head'},card);
   el(doc,'h3',{'class':'sc-ra-h3',text:t('운전용 오디오')},head);
   ui.bakeWhere=el(doc,'span',{'class':'sc-ra-where'},head);
   el(doc,'p',{'class':'sc-ra-note',text:t('논문 전체를 미리 읽어 파일 하나로 만듭니다. 폰 화면을 꺼도, 차에서도 들립니다.')},card);
   ui.bakeMeter=el(doc,'div',{'class':'sc-ra-meter',role:'progressbar','aria-label':t('만든 분량'),'aria-valuemin':'0','aria-valuemax':'100','aria-valuenow':'0',hidden:true},card);
   ui.bakeFill=el(doc,'span',{'class':'sc-ra-meter-fill'},ui.bakeMeter);
   ui.bakeNote=el(doc,'p',{'class':'sc-ra-bake-note',role:'status','aria-live':'polite'},card);
   const row=el(doc,'div',{'class':'sc-ra-row sc-ra-bake-row'},card);
   ui.bake=button(session,row,{label:'만들기',title:BAKE_TIP,cls:'sc-ra-primary',mark:'bake',onClick:()=>startBake(session)});
   ui.bakeStop=button(session,row,{label:'취소',cls:'sc-ra-link',mark:'view',onClick:()=>stopBake(session)});
   paintBake(session);
   bridgeVoices().then(bridge=>{if(!bridge||session.destroyed)return;if(bridge.out)session.bakeOut=bridge.out;paintBake(session);return catchUpBake(session,bridge);}).catch(()=>{});
  }
  /* How long the file will be, and how big, before anything is made: the panel already measures the
     paper for "약 N분 남음". A bake was measured at about twice real time on a real paper (an early
     figure of four came from a toy of two short chapters). 64 kbps mono is 8 KB a second. */
  function bakeSize(session){
   const player=session.player;if(!player)return null;
   const units=player.units(),rate=player.state().rate||1,key=units.length+':'+rate;
   // Measured once per range and speed: this is painted on every sentence, and the paper does not change.
   if(!session.bakeMeasure||session.bakeMeasure.key!==key)session.bakeMeasure={key,seconds:RA.remainingSeconds(units,0,rate)};
   const seconds=session.bakeMeasure.seconds;
   if(!seconds)return null;
   return {seconds,megabytes:seconds*8/1024,making:seconds/4};
  }
  /* The paper as chapters: its own title first, then one chapter per section, in the order the player
     would read them and with whatever the 본문 / +캡션 / +참고문헌 choice includes. */
  function bakeChapters(session){
   const player=session.player;if(!player)return [];
   const lang=session.langCode||'en';
   const out=[];
   for(const u of player.units()){
    const name=u.kind==='caption'?t('캡션'):u.kind==='reference'?t('참고문헌'):u.sectionLabel||t('본문');
    /* Exactly what the panel says out loud, not what the page shows: the extraction module's
       citation-free sentence, then the symbols, units, powers, temperatures and addresses turned into
       words (RA.speechText). Without this the file read "10.1038/s41586" as a string of digits and
       "95 °C" as a glyph, while the panel beside it read them properly. */
    const said=RA.speechText(RA.sayable(u),lang);
    if(!said)continue;
    const last=out[out.length-1];
    if(!last||last.title!==name)out.push({title:name,parts:[said]});
    else last.parts.push(said);
   }
   /* The file says which paper it is before it starts: in a car, in a list of papers, that is the only
      thing that tells one file from the next. */
   const {said}=bakeNames(session);
   const chapters=out.map(c=>({title:c.title,text:c.parts.join(' ')})).filter(c=>c.text.trim());
   return chapters.length?[{title:'',text:(said+'.').replace(/\.+$/,'.')}, ...chapters]:[];
  }
  function bakeNames(session){
   const item=itemOf(session.reader);
   const title=fieldOf(item,'title')||t('논문');
   let artist='';
   try{
    const names=(item&&item.getCreators?item.getCreators():[]).map(c=>clean(c.lastName||c.name||'')).filter(Boolean);
    artist=names.length>3?names[0]+' et al.':names.join(', ');
   }catch(_){}
   const year=/\d{4}/.exec(fieldOf(item,'date')||'');
   const venue=fieldOf(item,'publicationTitle');
   /* What the file says first. Only what the item actually holds: a filler like "논문 음성" is a shelf
      label, not something to read out. */
   const stop=text=>String(text||'').replace(/\s*[.·]\s*$/,'');
   const said=[title,artist,[venue,year?year[0]:''].filter(Boolean).join(' ')].map(stop).filter(Boolean).join('. ');
   return {title,said,tags:{artist,album:venue||t('논문 음성'),year:year?year[0]:'',genre:'Audiobook'}};
  }
  async function startBake(session){
   if(session.bake&&['speaking','encoding','waiting'].includes(session.bake.state))return;
   session.bake={state:'starting',done:0,total:0};paintBake(session);
   try{
    await ensurePlayer(session);
    const chapters=bakeChapters(session);
    if(!chapters.length)throw new Error(t('읽을 본문이 없습니다.'));
    const bridge=await bridgeVoices();
    if(!bridge)throw Object.assign(new Error(t('이 Mac에 음성 모델이 없습니다. 터미널에서 bridge/install.sh를 실행하세요.')),{own:true});
    // The voice the panel is set to, when it is one of this Mac's models; otherwise the model's own default.
    const [kind,,id]=String(session.player.state().voiceURI||'').split(':');
    const mine=bridge.models.some(m=>m.id===kind);
    const {title,tags}=bakeNames(session);
    const body={title,chapters,tags,lang:session.langCode||'en',speed:Number(setting('readAloudSpeed',100))/100,
     model:mine?kind:'',voice:mine?id:''};
    const r=await Z.HTTP.request('POST',bridge.config.base+'/v1/audio/book',{headers:{'Content-Type':'application/json',Authorization:'Bearer '+bridge.config.token},
     body:JSON.stringify(body),responseType:'json',timeout:20000,successCodes:false,errorDelayMax:0});
    const job=r&&(r.status===202||r.status===200)?r.response:null;
    if(!job||!job.id)throw new Error(String(r&&r.response&&r.response.error&&r.response.error.message||t('만들기를 시작할 수 없습니다'))+(r?' ('+r.status+')':''));
    session.bake={...job,config:bridge.config};
    pollBake(session);
   }catch(error){
    session.bake={state:'failed',error:describe(error),done:0,total:0};
   }
   paintBake(session);
  }
  function pollBake(session){
   const win=session.doc&&session.doc.defaultView;if(!win)return;
   if(session.bakeTimer)try{win.clearTimeout(session.bakeTimer);}catch(_){}
   session.bakeTimer=win.setTimeout(async()=>{
    session.bakeTimer=null;
    const bake=session.bake;
    if(session.destroyed||!bake||!bake.id||!bake.config)return;
    try{
     const r=await Z.HTTP.request('GET',bake.config.base+'/v1/audio/book/'+bake.id,{headers:{Authorization:'Bearer '+bake.config.token},
      responseType:'json',timeout:15000,successCodes:false,errorDelayMax:0});
     if(session.destroyed||session.bake!==bake)return;
     if(r&&r.status===200&&r.response&&r.response.id)session.bake={...bake,...r.response,_pollFails:0};
     else if(r&&r.status===404)session.bake={...bake,state:'failed',error:t('만들던 작업이 사라졌습니다')};
    }catch(error){
     const fails=(bake._pollFails||0)+1;
     if(fails<3)session.bake={...bake,_pollFails:fails};
     else session.bake={...bake,state:'failed',error:describe(error)};
    }
    paintBake(session);
    if(['speaking','encoding','waiting'].includes(session.bake.state))pollBake(session);
   },BAKE_POLL);
  }
  function paintBake(session){
   const ui=session.ui;if(!ui||!ui.bake)return;
   const bake=session.bake||{},busy=['starting','waiting','speaking','encoding'].includes(bake.state);
   const minutes=s=>s>=90?T('{0}분',Math.round(s/60)):T('{0}초',Math.round(s));
   const size=bakeSize(session);
   /* The folder, short enough to read: the last two parts of the path, with the whole of it as the tooltip. */
   const where=bake.out||bake.file||session.bakeOut||'';
   ui.bakeWhere.textContent=where?where.replace(/\/[^/]*\.\w+$/,'').split('/').slice(-2).join('/'):'';
   ui.bakeWhere.setAttribute('title',where||'');
   ui.bakeWhere.hidden=!where;

   let note='',at=0;
   if(bake.state==='starting')note=t('본문을 모으는 중…');
   else if(bake.state==='waiting')note=bake.ahead?T('앞에 {0}편 · 차례를 기다리는 중…',bake.ahead):t('차례를 기다리는 중…');
   else if(bake.state==='speaking'){
    at=bake.total?Math.round(bake.done/bake.total*100):0;
    note=T('{0}/{1} 문장 · {2} 만들었습니다',bake.done,bake.total,minutes(bake.seconds||0));
   }
   else if(bake.state==='encoding'){at=100;note=T('{0} 분량을 파일로 묶는 중…',minutes(bake.seconds||0));}
   else if(bake.state==='done'){
    at=100;
    const mb=bake.bytes?Math.max(1,Math.round(bake.bytes/1048576)):size?Math.max(1,Math.round(size.megabytes)):0;
    note=mb?T('{0} · {1}MB · 폴더에 넣었습니다',minutes(bake.seconds||0),mb):T('{0} · 폴더에 넣었습니다',minutes(bake.seconds||0));
   }
   else if(bake.state==='failed')note=bake.error||t('만들지 못했습니다');
   else if(bake.state==='cancelled')note=t('취소했습니다');
   else if(session.bakeHave){
    const have=session.bakeHave,days=Math.floor((Date.now()-have.at)/86400000);
    note=T('이미 있습니다 · {0}MB · {1}',Math.max(1,Math.round((have.bytes||0)/1048576)),days<=0?t('오늘'):T('{0}일 전',days));
   }
   else if(size)note=T('약 {0} 분량 · 약 {1}MB · 만드는 데 {2}쯤',minutes(size.seconds),Math.max(1,Math.round(size.megabytes)),minutes(size.making));
   else note=t('▶를 한 번 누르면 분량을 알려줍니다.');

   ui.bakeNote.textContent=note;
   ui.bakeNote.setAttribute('data-state',bake.state||'');
   ui.bakeNote.setAttribute('title',bake.file||session.bakeHave&&session.bakeHave.file||'');
   ui.bakeMeter.hidden=!busy&&bake.state!=='done';
   ui.bakeFill.style.width=at+'%';
   ui.bakeMeter.setAttribute('aria-valuenow',String(at));
   ui.bake.disabled=busy;
   ui.bakeStop.hidden=!busy;
   const label=ui.bake.querySelector('.sc-ra-btn-text');
   if(label)label.textContent=t(bake.state==='done'||session.bakeHave&&!bake.state?'한 번 더 만들기':'만들기');
   ui.bake.setAttribute('title',t(bake.state==='done'?'한 번 더 만들면 파일이 하나 더 생깁니다':BAKE_TIP));
  }
  /* A bake runs on this Mac whether or not the panel is open, so reopening a paper picks its bake back
     up rather than offering to start a second one. The same request says whether the folder already
     holds this paper. */
  async function catchUpBake(session,bridge){
   const {title}=bakeNames(session);
   if(!title||session.destroyed)return;
   let body=null;
   try{
    const r=await Z.HTTP.request('GET',bridge.config.base+'/v1/audio/book?title='+encodeURIComponent(title),
     {headers:{Authorization:'Bearer '+bridge.config.token},responseType:'json',timeout:8000,successCodes:false,errorDelayMax:0});
    body=r&&r.status===200?r.response:null;
   }catch(_){return;}
   if(!body||session.destroyed)return;
   session.bakeHave=body.have||null;
   const mine=(body.jobs||[]).find(job=>job&&job.title===title&&['waiting','speaking','encoding'].includes(job.state));
   if(mine&&!session.bake){session.bake={...mine,config:bridge.config,out:body.out};pollBake(session);}
   paintBake(session);
  }
  /* Stop it: one still waiting is dropped, one being spoken stops at the next sentence. */
  async function stopBake(session){
   const bake=session.bake;
   if(!bake||!bake.id||!bake.config)return;
   session.bake={...bake,state:'cancelled'};paintBake(session);
   try{await Z.HTTP.request('DELETE',bake.config.base+'/v1/audio/book/'+bake.id,{headers:{Authorization:'Bearer '+bake.config.token},
    responseType:'json',timeout:10000,successCodes:false,errorDelayMax:0});}catch(error){log(error);}
  }
  function renderTranscript(session){
   const ui=session.ui,doc=session.doc,player=session.player;
   ui.transcript.replaceChildren();
   if(!player){ui.listenNote.textContent=t('▶를 누르면 문장 목록이 여기에 나타납니다. 문장을 누르면 그 문장부터 읽습니다.');return;}
   const units=player.units();let label=null,group=null;
   ui.listenNote.textContent=T('{0}문장 · 문장을 누르면 거기서부터 읽습니다.',units.length)+' '+keysLine();
   units.forEach((u,i)=>{
    const name=u.kind==='caption'?t('캡션'):u.kind==='reference'?t('참고문헌'):u.sectionLabel||t('본문');
    if(name!==label||!group){label=name;const h=el(doc,'h4',{'class':'sc-ra-h'},ui.transcript);h.textContent=name;group=el(doc,'div',{'class':'sc-ra-group'},ui.transcript);}
    const b=el(doc,'button',{type:'button','class':'sc-ra-sentence','data-opens':'audio','data-index':i},group);
    b.textContent=u.text;b.addEventListener('click',()=>{session.scrolledAt=0;playFrom(session,i,{jump:true});});
   });
   markCurrent(session);setBadge(session,'listen',units.length);paintBake(session);
  }
  const FOLLOW_PAUSE_MS=8000;
  function markCurrent(session){
   const list=session.ui.transcript;if(!list||!session.player)return;
   const state=session.player.state();
   const prev=list.querySelector('[aria-current="true"]');if(prev)prev.removeAttribute('aria-current');
   const now=list.querySelector('[data-index="'+state.index+'"]');
   const resting=Date.now()-(session.scrolledAt||0)<FOLLOW_PAUSE_MS;
   if(now&&state.status!=='idle'){now.setAttribute('aria-current','true');if(session.tab==='listen'&&!resting&&now.scrollIntoView)try{now.scrollIntoView({block:'nearest'});}catch(_){}}
  }

  /* ---- the player ------------------------------------------------------- */
  function setBadge(session,tab,count){
   const b=session.ui.tabs[tab].badge;if(!b)return;
   b.textContent=String(count);b.hidden=!count;
  }
  function spawnSay(args,onexit){
   // The live self-check blocks every process launch while it runs, and counts the attempt.
   if(guard&&guard('nsIProcess /usr/bin/say'))return {kill(){}};
   const C=root.Components||globalThis.Components;
   const file=C.classes['@mozilla.org/file/local;1'].createInstance(C.interfaces.nsIFile);file.initWithPath('/usr/bin/say');
   const proc=C.classes['@mozilla.org/process/util;1'].createInstance(C.interfaces.nsIProcess);proc.init(file);
   proc.runwAsync(args,args.length,{observe(subject,topic){let status=-1;try{if(topic==='process-finished')status=proc.exitValue;}catch(_){}onexit(status);}});
   return {kill(){try{proc.kill();}catch(_){}}};
  }
  /* ---- natural voices ----
     1. The voice chosen in Zotero's own Read Aloud, for a language that has one: Zotero's server, the account's
        credits (about two free hours of standard voices), the same voice and the same quota as the reader's ▶.
     2. Supertonic 3 on this Mac through the AI bridge (bridge/tts): free, no quota. It also takes over for the rest
        of the paper when Zotero's credits run out or its server cannot be reached.
     3. The system voices (speechSynthesis, then `say`), below. */
  const QUOTA=/quota|limit/;
  // Voices the bridge or Zotero speaks (an audio element), as opposed to the system's own speech queue.
  const NATURAL_KINDS=['zotero','supertonic','kokoro'];
  function zoteroVoiceIDs(){
   let map={};try{map=JSON.parse(String(Z.Prefs.get('reader.readAloudVoices')||'{}'))||{};}catch(_){}
   const out={};
   for(const [lang,v] of Object.entries(map)){const id=v&&(v.voice||v.tierVoices&&(v.tierVoices.standard||v.tierVoices.premium));if(typeof id==='string'&&/^[\w-]+$/.test(id))out[lang]=id;}
   return out;
  }
  /* The bridge answers this on the thread that does the speaking, and one ONNX session holds the whole
     machine: while a paper is being baked for the car, even this list -- a constant -- can take seconds.
     Four seconds of patience was not enough, so the Supertonic voices kept dropping out of the menu and
     the paper fell back to a system voice mid-afternoon. The patience is longer now, and the last list
     the bridge gave stands while a slow answer is asked for again; only a bridge that has said nothing
     for ten minutes -- uninstalled, or stopped -- loses its voices from the menu. */
  let bridgeVoiceCheck=null;
  async function bridgeVoices(){
   const last=bridgeVoiceCheck;
   if(voicesFresh(last,Date.now()))return last.value;
   let value=null;
   try{
    const config=runtime.assist&&typeof runtime.assist.bridge==='function'?await runtime.assist.bridge():null;
    if(config){
     const ask=()=>Z.HTTP.request('GET',config.base+'/v1/audio/voices',{headers:{Authorization:'Bearer '+config.token},responseType:'json',timeout:15000,successCodes:false,errorDelayMax:0});
     let r=null;
     try{r=await ask();}catch(_){r=null;}
     if(!r||r.status!==200){
      await new Promise(resolve=>setTimeout(resolve,1200));
      try{r=await ask();}catch(_){r=null;}
     }
     const body=r&&r.status===200?r.response:null;
     if(body&&body.available&&Array.isArray(body.models)&&body.models.length)value={config,models:body.models,out:body.bake&&body.bake.out||''};
    }
   }catch(_){value=null;}
   bridgeVoiceCheck=voiceCache(last,value,Date.now());
   return bridgeVoiceCheck.value;
  }
  async function naturalEngine(session){
   const win=Z.getMainWindow?Z.getMainWindow():null;
   if(!win||typeof win.Audio!=='function'||typeof win.Blob!=='function')return null;
   let zotero={};
   try{if(await Z.Sync.Data.Local.getAPIKey())zotero=zoteroVoiceIDs();}catch(_){zotero={};}
   const bridge=await bridgeVoices();
   const voices=[];
   for(const [lang,id] of Object.entries(zotero))voices.push({voiceURI:`zotero:${lang}:${id}`,name:t('Zotero 읽어주기'),lang,localService:false,default:true,model:'zotero'});
   // Every local model the bridge has, for every language it speaks: one entry each, named by its model.
   for(const model of bridge?bridge.models:[]){
    for(const lang of model.langs&&model.langs.length?model.langs:['en'])for(const v of model.voices||[])
     voices.push({voiceURI:`${model.id}:${lang}:${v.id}`,name:`${model.label} · ${v.id}${v.style?' ('+v.style+')':''}`,lang,localService:true,default:!zotero[lang]&&v.id===model.default,model:model.id});
   }
   if(!voices.length)return null;
   const modelIDs=(bridge?bridge.models:[]).map(m=>m.id);
   const toURL=(blob,playbackRate=1)=>{const url=win.URL.createObjectURL(blob);return {url,playbackRate,release(){try{win.URL.revokeObjectURL(url);}catch(_){}}};};
   const local=({text,lang,model,voice,rate})=>{
    let cancel=null,aborted=false;
    const {config}=bridge;const code=String(lang||'en').toLowerCase().split(/[-_]/)[0];
    const promise=Promise.resolve(Z.HTTP.request('POST',config.base+'/v1/audio/speech',{headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.token},
     body:JSON.stringify({input:text,lang:code,model:model||modelIDs[0]||'',voice:voice||'',speed:rate}),responseType:'arraybuffer',timeout:60000,successCodes:false,errorDelayMax:0,
     cancellerReceiver:fn=>{cancel=fn;if(aborted)fn();}})).then(r=>{
      if(!r||r.status!==200||!r.response)throw Object.assign(new Error('이 Mac의 음성 모델이 응답하지 않습니다 ('+(r&&r.status)+'). 터미널에서 bridge/install.sh를 다시 실행해 보세요.'),{own:true});
      return toURL(new win.Blob([r.response],{type:'audio/wav'}));
     });
    return {promise,abort(){aborted=true;try{cancel&&cancel();}catch(_){}}};
   };
   const remote=({text,voice,rate})=>{
    let aborted=false;
    const promise=(async()=>{
     let result=null;
     const face=typeof session.reader._getReadAloudRemoteInterface==='function'?session.reader._getReadAloudRemoteInterface(win):null;
     if(face&&face.getAudio)result=await face.getAudio({text},{id:voice});
     else{const client=Z.Sync.Runner.getAPIClient({apiKey:await Z.Sync.Data.Local.getAPIKey()});result=await client.getReadAloudAudio({text},voice);}
     if(aborted)throw Object.assign(new Error('cancelled'),{code:'cancelled'});
     if(!result||!result.audio)throw Object.assign(new Error(String(result&&result.error||'unknown')),{zotero:true});
     return toURL(result.audio,rate);
    })();
    return {promise,abort(){aborted=true;}};
   };
   const synth=({text,lang,voiceURI,rate})=>{
    const [kind,voiceLang,id]=String(voiceURI||'').split(':');
    const code=voiceLang||lang;
    if(kind==='zotero'&&!session.zoteroVoiceOff){
     const job=remote({text,voice:id,rate});
     if(!bridge)return job;
     // Out of credits or offline: this piece and the rest of the paper are read by a model on this Mac.
     let inner=null;
     const promise=job.promise.catch(error=>{
      if(!error||!error.zotero)throw error;
      if(!session.zoteroVoiceOff){session.zoteroVoiceOff=QUOTA.test(error.message)?'quota':'error';try{renderPlayer(session);}catch(_){}}
      inner=local({text,lang:code,model:'',voice:'',rate});return inner.promise;
     });
     return {promise,abort(){job.abort();inner&&inner.abort();}};
    }
    if(bridge&&modelIDs.includes(kind))return local({text,lang:code,model:kind,voice:id,rate});
    if(bridge)return local({text,lang:code,model:'',voice:'',rate});
    return remote({text,voice:id,rate});
   };
   return RA.audioEngine({synth,makeAudio:url=>new win.Audio(url),voices});
  }
  /* Every engine this Mac can offer, in one list, so the panel's voice menu holds them all and switching from
     one model to another does not start the paper over. A live self-check speaks nothing and sends nothing, so
     it gets the system voices alone. */
  async function pickEngine(session){
   const win=session.reader._iframeWindow||session.doc.defaultView;
   const parts=[];
   if(!guard){
    try{const natural=await naturalEngine(session);if(natural&&natural.available())parts.push({kinds:NATURAL_KINDS.slice(),engine:natural});}catch(error){log(error);}
   }
   const speech=RA.speechEngine(win);
   if(!speech.available()){
    // Voices load late in Gecko: give them a moment, as the reader's own read-aloud does.
    try{
     if(win.speechSynthesis&&win.speechSynthesis.addEventListener)await new Promise(resolve=>{const done=()=>resolve();win.speechSynthesis.addEventListener('voiceschanged',done,{once:true});win.setTimeout(done,1500);});
    }catch(_){}
   }
   const system=speech.available()?speech:await sayFallback(win);
   if(system)parts.push({kinds:['system'],engine:system,fallback:true});
   if(!parts.length)throw new Error('이 컴퓨터에서 쓸 수 있는 음성이 없습니다. 시스템 설정 → 접근성 → 음성 콘텐츠에서 음성을 내려받으세요.');
   return parts.length===1?parts[0].engine:RA.multiEngine(parts);
  }
  async function sayFallback(win){
   const mac=Z.isMac||/Mac/i.test(String(win.navigator&&win.navigator.platform||''));
   if(mac&&typeof io()?.exists==='function'&&await io().exists('/usr/bin/say').catch(()=>false))return RA.sayEngine({spawn:spawnSay});
   return null;
  }
  /* The voices are in the menu before anything is read: an engine knows its voices without the paper's text,
     so the panel can offer them (and the models behind them) as soon as it opens. */
  async function ensureVoices(session){
   if(session.player||session.voicesPromise||session.destroyed||guard)return session.voicesPromise;
   session.voicesPromise=(async()=>{
    const engine=session.engine||await pickEngine(session);
    if(session.destroyed||session.player)return;
    session.engine=engine;
    const voices=engine.voices()||[];
    const lang=session.langCode||'en';
    const chosen=RA.pickVoice(voices,lang,String(setting(voiceKey(lang),'')||''));
    fillVoices(session,voices,lang,chosen);
    noteVoices(session,voices,lang,chosen);
   })().catch(error=>{log(error);}).finally(()=>{session.voicesPromise=null;});
   return session.voicesPromise;
  }
  /* What the voice menu ended up holding, beside the layout report: which engines answered and with how many
     voices, so the menu can be checked without opening it. */
  function noteVoices(session,voices,lang,chosen){
   try{
    const counts={};
    for(const v of voices){const kind=String(v.voiceURI||'').split(':')[0],id=NATURAL_KINDS.includes(kind)?kind:'system';counts[id]=(counts[id]||0)+1;}
    const shown=voices.filter(v=>String(v.lang||'').toLowerCase().startsWith(lang)).length;
    const line=`${new Date().toISOString()} voices lang=${lang} menu=${shown||voices.length} chosen=${chosen?chosen.name:'-'} `+
     Object.entries(counts).map(([k,n])=>k+'='+n).join(' ');
    writeReport(session,'voices',line);
   }catch(error){log(error);}
  }
  async function ensurePlayer(session){
   if(session.player)return session.player;
   if(session.playerPromise)return session.playerPromise;
   // Every await below may outlive the reader: a closed session makes no player, and a player made too late is destroyed.
   const alive=()=>{if(session.destroyed)throw Object.assign(new Error('The reader was closed'),{closed:true});};
   session.playerPromise=(async()=>{
    const {structured}=await structure(session);alive();
    const engine=session.engine||await pickEngine(session);alive();
    const filters=session.filters||{captions:false,references:false};
    // Everything is composed once; the player's own switches decide what is read.
    const units=RA.composeUnits(structured,{captions:true,references:true},tools(session));
    if(!units.length)throw new Error('읽을 본문이 없습니다. 아래 ‘건너뛴 내용’을 열어 보세요.');
    const lang=RA.paperLanguage(units);
    const voices=engine.voices();
    // Korean papers keep a voice of their own, so choosing Yuna for one does not replace Samantha for the rest
    const saved=String(setting(voiceKey(lang),'')||'');
    const savedVoice=voices.find(v=>v.voiceURI===saved);
    const voice=RA.pickVoice(voices,lang,savedVoice&&String(savedVoice.lang||'').toLowerCase().startsWith(lang)?saved:'');
    const headings=setting('readAloudHeadings',true)!==false;
    const player=RA.create({engine,lang:voice&&voice.lang||lang,voiceURI:voice?voice.voiceURI:'',rate:Number(setting('readAloudSpeed',100))/100,filters,
     headings,pauses:headings?SPEECH_PAUSES:{},
     onChange:event=>onPlayerEvent(session,event),onCredit:(unit,seconds)=>credit(session,unit,seconds)});
    const resume=session.data.position&&session.data.position.sig?session.data.position:null;
    player.load(units,{resume:null});
    if(session.destroyed){player.destroy();alive();}
    session.player=player;session.engine=engine;session.langCode=lang;session.resumePosition=resume;
    fillVoices(session,voices,lang,voice);
    renderTranscript(session);renderPlayer(session);
    return player;
   })();
   // The first ▶ on a paper reads its text and finds a voice: say so, instead of a still "not started yet".
   session.preparing=true;showReading(session);
   try{return await session.playerPromise;}finally{session.playerPromise=null;session.preparing=false;if(!session.destroyed&&session.ui)renderPlayer(session);}
  }
  /* The menu holds every voice of every engine for the paper's language, the models grouped and named, so the
     reader can hear the same paragraph in another one without losing their place. */
  const ENGINE_ORDER=['zotero','supertonic','kokoro','system'];
  const engineOf=v=>{const kind=String(v&&v.voiceURI||'').split(':')[0];return NATURAL_KINDS.includes(kind)?kind:'system';};
  function fillVoices(session,voices,lang,current){
   const same=voices.filter(v=>String(v.lang||'').toLowerCase().startsWith(lang));
   const list=(same.length?same:voices).slice();
   list.sort((a,b)=>ENGINE_ORDER.indexOf(engineOf(a))-ENGINE_ORDER.indexOf(engineOf(b)));
   const items=[{value:'',label:t('자동')},...list.slice(0,120).map(v=>({value:v.voiceURI,label:engineOf(v)==='system'?t('시스템')+' · '+v.name:v.name}))];
   const saved=setting(voiceKey(lang),'');
   const short=name=>String(name||'').replace(/\s*\([^)]*\)\s*$/,'').trim();
   session.ui.voice.set({items,current:saved&&items.some(i=>i.value===saved)?saved:'',label:current?short(current.name):t('목소리')});
  }
  async function withPlayer(session,fn){if(session.destroyed)return;const p=await ensurePlayer(session);if(!session.destroyed)fn(p);}
  const isMacOS=()=>{try{if(typeof Z.isMac==='boolean')return Z.isMac;}catch(_){}try{return /Mac/i.test(String(root.navigator&&root.navigator.platform||''));}catch(_){return true;}};
  const keyHints=()=>KEY_HINTS[isMacOS()?'mac':'other'];
  const keysLine=()=>{const k=keyHints();return T('단축키: {0} 재생·일시정지, {1} 이전 문장, {2} 다음 문장.',k.toggle,k.prev,k.next);};
  const playTip=()=>t(PLAY_TIP)+' '+keysLine();
  /* The player's keys (see shortcutOf), heard on the reader's document and on each PDF view in the capture phase,
     so they work with the panel closed. Play/pause starts from the page on screen like the toolbar ▶; the sentence
     keys act once the player has started. A start while Zotero's own Read Aloud plays goes through the same question
     as the ▶ button (startPlayback), never over it. */
  function onShortcut(session,event){
   if(session.destroyed||stopped)return;
   const action=shortcutOf(event);if(!action)return;
   if(action!=='toggle'&&(!session.player||session.player.state().status==='idle'))return;
   try{event.preventDefault();event.stopPropagation();}catch(_){}
   const run=action==='toggle'?togglePlay(session):withPlayer(session,p=>p[action]());
   Promise.resolve(run).catch(error=>{log(error);say(session,describe(error),true);});
  }
  /* Zotero 9's own Read Aloud (always on, the toolbar's #read-aloud) speaks through the same queue. Zotero 10 keeps
     active and paused on its read-aloud manager, not in the reader's state; without them a playing Zotero voice was
     never seen and ours would start over it. */
  const builtInState=reader=>{try{
   const core=coreOf(reader),st=core?._state?.readAloudState;if(!st)return null;
   if('active' in st)return st;
   const m=core._readAloudManager;return m?{...st,active:!!m.active,paused:!!m.paused}:st;
  }catch(_){return null;}};
  const builtInPlaying=reader=>{const st=builtInState(reader);return !!(st&&st.active&&!st.paused);};
  function stopBuiltIn(reader){
   const core=coreOf(reader);
   try{if(core&&typeof core.toggleReadAloudPopup==='function')core.toggleReadAloudPopup(false);else if(core&&typeof core.toggleReadAloudPaused==='function')core.toggleReadAloudPaused(true);}catch(error){log(error);}
  }
  /* Everything that starts sound goes through here: never after the reader closed, never over Zotero's own
     Read Aloud without asking, and only one of our players at a time across readers. */
  /* The reader whose own Read Aloud is playing, this one or any other open reader. */
  function clashingReader(skip){
   const readers=new Set([...sessions.values()].map(s=>s.reader));
   try{for(const r of Z.Reader?._readers||[])readers.add(r);}catch(_){}
   for(const r of readers)if(r!==skip&&builtInPlaying(r))return r;
   return null;
  }
  async function startPlayback(session,go,{ignore=null}={}){
   if(session.destroyed)return;
   const other=clashingReader(ignore);
   if(other){
    // Kept with the start: "중지하고 시작" stops the reader where it was found playing, then starts this one.
    session.pendingPlay={reader:other,go:()=>startPlayback(session,go,{ignore:other})};
    if(!session.open)setOpen(session,true,{remember:false});
    if(isFolded(session))setCollapsed(session,false,{remember:false});
    session.ui.clash.hidden=false;tabstops(session);return;
   }
   const p=await ensurePlayer(session);
   if(session.destroyed||p.destroyed)return;
   go(p);
  }
  function pauseOthers(session){for(const other of sessions.values())if(other!==session&&other.player&&other.player.state().status==='playing')other.player.pause();}
  async function playFrom(session,index,{jump=false}={}){
   return startPlayback(session,p=>{p.play(index);if(jump){const u=p.units()[index];if(u)goToPage(session,pageNumberOf(u),u.rects);}});
  }
  async function togglePlay(session){
   // A second press while the first is still reading the paper is the same press, not a second start.
   if(session.destroyed||session.playerPromise)return;
   const current=session.player?session.player.state().status:'idle';
   if(current==='playing'){session.player.pause();return;}
   // From the top of the page being read when nothing is playing; "이어서 듣기" is the way back to the saved sentence.
   return startPlayback(session,p=>{const status=p.state().status;if(status==='idle'||status==='done'||status==='error')p.play(startIndexForPage(session,p));else p.toggle();});
  }
  function startIndexForPage(session,player){
   const page=currentPage(session.reader);
   if(!page)return 0;
   const at=player.units().findIndex(u=>pageNumberOf(u)>=page);
   return at>=0?at:0;
  }
  const filterId=f=>f&&f.references?'references':f&&f.captions?'captions':'body';
  async function resumeListening(session){
   return startPlayback(session,p=>{
    const pos=session.data.position;
    // The range that was being listened to comes back first: a caption or a reference is found only in its own range,
    // and an index counts sentences of that range.
    if(pos&&pos.filter&&pos.filter!==filterId(session.filters))setFilter(session,pos.filter);
    let index=pos&&pos.sig?p.units().findIndex(u=>RA.signature(u)===pos.sig):-1;
    if(index<0&&pos&&Number.isInteger(pos.index)&&pos.index<p.units().length&&(pos.filter||'body')===filterId(session.filters))index=pos.index;
    p.play(Math.max(0,index));
   });
  }
  function setRate(session,rate){
   setSettingQuiet('readAloudSpeed',Math.round(rate*100));
   if(session.player)session.player.setRate(rate);
   session.ui.rateText.textContent=rate.toFixed(1)+'×';
  }
  function setVoice(session,uri){
   const voices=session.engine?session.engine.voices()||[]:[];
   const chosen=uri?voices.find(x=>x.voiceURI===uri):null;
   setSettingQuiet(voiceKey(chosen?String(chosen.lang||''):session.langCode||''),uri);
   const p=session.player;if(!p)return;
   // 자동 is the same choice the first ▶ makes, not whatever the system default voice happens to be
   const v=chosen||RA.pickVoice(voices,session.langCode,'');
   p.setVoice(v?v.voiceURI:'',v?v.lang:session.langCode);
   session.ui.voice.set({current:uri,label:v?v.name:t('목소리')});
  }
  function setSettingQuiet(key,value){try{Promise.resolve(runtime.setSetting(key,value,{apply:false})).catch(log);}catch(error){log(error);}}
  function setFilter(session,id){
   session.filters={captions:id!=='body',references:id==='references'};
   const p=session.player;
   if(p){
    const wasPlaying=p.state().status==='playing';
    p.setFilters(session.filters);       // keeps the position on the same sentence, restarts it if it was playing
    renderTranscript(session);
    if(!wasPlaying)markCurrent(session);
   }
   renderPlayer(session);
  }
  function onPlayerEvent(session,{type,state}){
   if(session.destroyed)return;
   if(state.status==='playing'&&(type==='status'||type==='sentence'))pauseOthers(session);
   renderPlayer(session);
   if(type==='interrupted')say(session,t('다른 읽어주기가 시작되어 멈췄습니다'),true);
   if(type==='sentence'||type==='status'&&state.status==='playing'){
    if(state.unit)markCurrent(session);
    if(type==='sentence'){
     if(state.unit)highlight(session,state.unit);session.data.position={index:state.index,sig:RA.signature(state.unit),page:pageNumberOf(state.unit),filter:filterId(session.filters),at:Date.now()};saveSoon(session);}
   }
   if(state.status==='idle'||state.status==='done')clearHighlight(session);
   if(state.status==='error')say(session,state.error==='no-audio'?t('소리가 나지 않습니다. 시스템 음성 설정을 확인하세요.'):
    state.error==='voice-stuck'?t('이 목소리가 문장을 끝내지 못합니다. 다른 목소리를 골라 보세요.'):T('읽기를 멈췄습니다: {0}',state.error),true);
   /* A sentence the voice would not finish, and what the player did about it. Written down because this is what
      "it keeps reading the same part" looks like from inside: without it there is nothing to look at afterwards. */
   if(type==='revived'||type==='skipped')writeReport(session,'stuck',
    `${new Date().toISOString()} ${type} sentence ${state.index+1}/${state.total} · revived=${state.revived} skipped=${state.skipped} · voice=${state.voiceURI||'auto'} engine=${state.engine} rate=${state.rate}`);
  }
  function renderPlayer(session){
   const ui=session.ui,p=session.player,state=p?p.state():null,playing=!!(state&&state.status==='playing');
   const playBtn=ui.play,f0=session.filters||{captions:false,references:false};
   const label=playing?t('일시정지'):state&&state.status==='paused'?t('이어 읽기'):f0.captions?t('읽기 시작'):t('본문만 읽기');
   playBtn.replaceChildren(icon(session.doc,playing?'pause':'play'));el(session.doc,'span',{'class':'sc-ra-btn-text',text:label},playBtn);
   playBtn.setAttribute('aria-label',label);playBtn.title=playing?label+' ('+keyHints().toggle+')':label+' — '+playTip();
   ui.railPlay.replaceChildren(icon(session.doc,playing?'pause':'play'));ui.railPlay.setAttribute('aria-label',label);ui.railPlay.title=label;
   // The toolbar ▷ doubles as play/pause, so listening does not need the panel open.
   const tb=session.toolbarState&&session.toolbarState.listen;
   if(tb)try{tb.replaceChildren(icon(tb.ownerDocument||session.doc,playing?'pause':'play',18));tb.setAttribute('aria-pressed',String(playing));tb.setAttribute('aria-label',playing?t('일시정지'):t('본문만 읽기'));tb.title=playing?t('일시정지')+' ('+keyHints().toggle+')':t('본문만 읽기')+' — '+playTip();}catch(_){}
   const has=!!state&&state.total>0;
   for(const b of [ui.prev,ui.next,ui.sectionPrev,ui.sectionNext])b.disabled=!has;
   if(state&&state.unit){
    const where=state.unit.kind==='caption'?t('캡션'):state.unit.kind==='reference'?t('참고문헌'):state.unit.sectionLabel;
    const left=RA.remainingSeconds(p.units(),state.index,state.rate);
    // The section name is last: it is the part that may be cut short in a narrow panel.
    ui.progress.textContent=T('문장 {0}/{1}',state.index+1,state.total)+' · '+(left<60?t('1분 안 남음'):T('약 {0}분 남음',Math.round(left/60)))+(where?' · '+where:'');
   }else ui.progress.textContent=has?'':session.preparing?(readingText(session)||t('준비하는 중…')):t('아직 시작하지 않았습니다');
   const pct=has?Math.round((state.index+(state.status==='done'?1:0))/state.total*100):0;
   ui.meter.hidden=!has;ui.meter.setAttribute('aria-valuenow',String(pct));ui.meterFill.style.width=pct+'%';
   const pos=session.data&&session.data.position;
   const idle=!state||state.status==='idle';
   ui.resume.hidden=!(pos&&pos.sig&&idle);ui.more.hidden=ui.resume.hidden;
   if(!ui.resume.hidden){const text=ui.resume.querySelector('.sc-ra-btn-text');if(text)text.textContent=pos.page?T('이어서 듣기 · p. {0}',pos.page):t('이어서 듣기');}
   for(const[name,b]of Object.entries(ui.filters)){const f_=session.filters||{captions:false,references:false};b.setAttribute('aria-pressed',String(name==='body'?!f_.captions:name==='captions'?f_.captions&&!f_.references:f_.references));}
   {const first=Object.values(ui.filters)[0];if(first)slideIndicator(first.parentNode);}
  }

  /* -- following along in the PDF --
     The mark is an overlay in the page element, sized from the page's live viewport (zoom and rotation), and
     scrolled into view directly: reader.navigate() is kept for explicit jumps (a transcript line, a citation),
     because every navigate adds a Back entry, blinks for two seconds and centres the page. pdf.js empties a
     page when it re-renders (zoom, rotation), so the mark is put back on pagerendered / textlayerrendered. */
  function clearHighlight(session,{keepUnit=false}={}){
   for(const n of session.marks||[]){try{n.remove();}catch(_){}}session.marks=[];session.markedPage=null;
   if(!keepUnit){session.markedUnit=null;session.sentTo=null;try{clearTimeout(session.keepTimer);}catch(_){}}
  }
  function liveViewport(session,page,which='primary'){
   try{
    const app=waive(viewerWindow(session.reader,which)?.PDFViewerApplication),pv=app&&waive(app.pdfViewer),view=pv&&pv.getPageView&&waive(pv.getPageView(page-1));
    const v=view&&waive(view.viewport);if(!v||!(v.width>0))return null;
    return {width:Number(v.width),height:Number(v.height),transform:Array.from(v.transform||[]).map(Number)};
   }catch(_){return null;}
  }
  function drawMarks(session,unit){
   clearHighlight(session,{keepUnit:true});session.markedUnit=unit;
   const page=pageNumberOf(unit);if(!page)return false;
   const size=session.pageSizes&&session.pageSizes[page-1];
   if(!(size&&size.width>0&&size.height>0&&Array.isArray(unit.rects)&&unit.rects.length))return false;
   const doc=viewerDoc(session.reader),pageEl=doc&&doc.querySelector('.page[data-page-number="'+page+'"]');
   if(!pageEl)return false;
   const view=liveViewport(session,page)||size;
   for(const box of mergeBands(overlayBoxes(unit.rects.slice(0,12),size,liveViewport(session,page)),view)){
    const mark=doc.createElementNS(HTML,'div');mark.setAttribute('data-sc-ra-hl','1');
    /* Percentages of the page, so the box follows every zoom level until the next re-render redraws it.
       multiply: the yellow darkens the white paper and leaves the black glyphs black, instead of a translucent
       film over the words (the reader, 2026-10-11: "글자 불투명하게는 안했으면"). The colour is kept under full
       opacity so a renderer without blending still shows the text through it. */
    mark.style.cssText=`position:absolute;left:${box.left}%;top:${box.top}%;width:${box.width}%;height:${box.height}%;background:rgba(255,225,97,0.9);mix-blend-mode:multiply;border-radius:2px;box-shadow:0 0 0 1px rgba(214,163,0,0.4);pointer-events:none;z-index:6;`;
    pageEl.appendChild(mark);session.marks.push(mark);
   }
   session.markedPage=page;
   return session.marks.length>0;
  }
  /* pdf.js empties a page as it re-renders it, and a page turn is exactly when it re-renders: a mark
     drawn in the moment before the render lands is swept away with the old canvas, and the reader is
     left with an unmarked page until the next sentence happens to redraw it (the reader, 2026-10-13:
     "페이지 넘어갈때 표시 제대로 안해주는버그있다"). pagerendered puts it back when that event reaches
     chrome; this watches the mark itself for a second afterwards, which needs nothing from content. */
  const KEEP_TRIES=4,KEEP_EVERY=220;
  function keepMark(session){
   try{clearTimeout(session.keepTimer);}catch(_){}
   let left=KEEP_TRIES;
   const check=()=>{
    if(session.destroyed||!session.markedUnit||uiState().follow===false)return;
    if(!(session.marks||[]).length||!session.marks.every(m=>m.isConnected))drawMarks(session,session.markedUnit);
    if(--left>0)session.keepTimer=setTimeout(check,KEEP_EVERY);
   };
   session.keepTimer=setTimeout(check,KEEP_EVERY);
  }
  function highlight(session,unit){
   if(uiState().follow===false)return;
   const drawn=drawMarks(session,unit);
   /* The voice has gone over onto a page the viewer has not built: there is no element to put the mark
      in and nothing to scroll to, so the page would stay unmarked until somebody scrolled to it by
      hand. Asking the reader to go there builds the page, and the render draws the mark on it. */
   if(!drawn){
    const page=pageNumberOf(unit),hasRects=Array.isArray(unit&&unit.rects)&&unit.rects.length;
    if(page&&hasRects&&session.sentTo!==page){session.sentTo=page;goToPage(session,page,unit.rects);}
    return;
   }
   session.sentTo=null;
   keepMark(session);
   const first=session.marks[0];if(!first)return;
   // Scroll only when the sentence is not on screen.
   let visible=false;
   try{const win=viewerDoc(session.reader)?.defaultView,r=first.getBoundingClientRect();visible=r.height>0&&r.top>=48&&r.bottom<=win.innerHeight-48;}catch(_){}
   // The viewer document is content: the options go over as a content object, or pdf.js's page would jump to the top.
   if(!visible)try{first.scrollIntoView(toContent({block:'nearest',inline:'nearest'},viewerDoc(session.reader)?.defaultView));}catch(error){log(error);}
  }
  function redrawMarks(session){
   if(session.destroyed||!session.markedUnit||uiState().follow===false)return;
   if((session.marks||[]).length&&session.marks.every(m=>m.isConnected))return;
   drawMarks(session,session.markedUnit);
  }
  /* pdf.js's own events, through a function the content side may call. */
  function watchRendering(session){
   unwatchRendering(session);
   try{
    const vwin=viewerWindow(session.reader),bus=vwin&&vwin.PDFViewerApplication&&vwin.PDFViewerApplication.eventBus;
    if(!bus||typeof bus.on!=='function')return;
    const raw=coreOf(session.reader)?._primaryView?._iframeWindow;
    const fn=contentFunction(()=>{
     try{redrawMarks(session);}catch(error){log(error);}
     // A page pdf.js has only just laid out has no links on it yet: it gets them now — and, because a
     // render can be the first moment this viewer's document exists, its listener too.
     try{wireFigureLinks(session);}catch(error){log(error);}
     try{drawFigureLinks(session);}catch(error){log(error);}
     // Preprint line numbers stay hidden across every page pdf.js draws or draws again.
     try{if(lineNumsHidden())paintLineNumbers(session).catch(log);}catch(error){log(error);}
     // The first page pdf.js paints is the first moment a deferred fit can be measured.
     try{if(session.fitPending&&(session.open||session.figOpen||hasSidePin(session))){session.fitPending=false;fitPage(session,true);centrePage(session);}}catch(error){log(error);}
    },raw);
    for(const name of ['pagerendered','textlayerrendered'])bus.on(name,fn);
    session.renderWatch={bus,fn};
   }catch(error){log(error);}
  }
  function unwatchRendering(session){
   const w=session.renderWatch;session.renderWatch=null;if(!w)return;
   for(const name of ['pagerendered','textlayerrendered'])try{w.bus.off(name,w.fn);}catch(_){}
  }
  function credit(session,unit,seconds){
   if(session.destroyed||setting('readAloudCredit',true)===false||!(seconds>0))return;
   // The reading clock already counts a person who is touching the reader; this counts only the listening in between.
   /* The clock keeps counting for idleSeconds after the last touch (60 s by default); only the part of
      this sentence past that reach is listening the clock missed. With the clock off, all of it is. */
   // The clock also stops the moment Zotero loses focus (reading.js): listening from another app is all credit.
   const top=session.reader&&session.reader._window,focused=!(top&&top.document&&typeof top.document.hasFocus==='function')||top.document.hasFocus();
   if(setting('recordReading',true)!==false&&focused){
    const idle=Math.max(5,Number(setting('idleSeconds',60))||60)*1000,end=Date.now();
    seconds=Math.min(seconds,(end-((session.lastActivity||0)+idle))/1000);
    if(!(seconds>0))return;
   }
   const reader=session.reader,item=itemOf(reader);if(!item||typeof runtime.addReading!=='function')return;
   const page=pageNumberOf(unit),total=pageCount(reader);
   if(!page||!total||page>total)return;
   const location={attachmentID:reader.itemID,pageIndex:page-1,totalPages:total};
   Promise.resolve(runtime.addReading(item,seconds,location,location)).catch(log);
  }
  /* A start at a point of the page, in the extraction's page space. */
  function playAt(session,pageIndex,x,y){
   return structure(session).then(()=>{
    if(session.destroyed)return;
    const size=session.pageSizes&&session.pageSizes[pageIndex];if(!size||!(size.width>0))return;
    return startPlayback(session,p=>{const at=p.indexNear(pageIndex,x,y);if(at>=0)p.play(at);});
   }).catch(error=>say(session,describe(error),true));
  }
  /* Alt(Option)+double-click on the page starts reading there. A plain double-click is how people select a word, so it is left alone.
     The point goes through the view's live viewport, so a page the reader has turned still finds the sentence under the pointer. */
  function onDoubleClick(session,event,which='primary'){
   if(!session.open||!event||!event.altKey)return;
   try{
    const target=event.target,pageEl=target&&target.closest&&target.closest('.page[data-page-number]');if(!pageEl||!pageEl.getBoundingClientRect)return;
    const page=Number(pageEl.getAttribute('data-page-number')),rect=pageEl.getBoundingClientRect();
    if(!(rect.width>0&&rect.height>0))return;
    const fx=(event.clientX-rect.left)/rect.width,fy=(event.clientY-rect.top)/rect.height;
    const live=liveViewport(session,page,which);
    structure(session).then(()=>{
     const size=session.pageSizes&&session.pageSizes[page-1];if(!size||!(size.width>0))return;
     const at=pointToPage(fx,fy,live,size);if(!at)return;
     return playAt(session,page-1,at[0],at[1]);
    }).catch(error=>say(session,describe(error),true));
   }catch(error){log(error);}
  }
  /* "여기서부터 듣기" in the reader's text-selection popup. The selection's position is in PDF user space; the
     extraction's page space is that through the page's transform. */
  function selectionPopup({reader,doc,params,append}){
   if(stopped||!reader||reader.type!=='pdf'||typeof append!=='function')return;
   const position=params&&params.annotation&&params.annotation.position;
   if(!position||!Number.isInteger(position.pageIndex)||!position.rects||!position.rects.length)return;
   // Its own tab stop in the popup, as Zotero's "Add to note" is; the corners of the panel's buttons.
   const b=el(doc,'button',{type:'button','class':'sc-ra-selection-listen','data-opens':'audio','data-tabstop':'1',title:t(PLAY_TIP)});
   b.textContent=t('여기서부터 듣기');
   b.style.cssText=`display:block;width:100%;margin-top:4px;padding:4px 10px;border-radius:${BUTTON_RADIUS};text-align:center;color:var(--fill-primary);background:var(--material-button);box-shadow:0 .5px 2.5px rgba(0,0,0,.3),0 0 0 .5px rgba(0,0,0,.05);`;
   const r=Array.from(position.rects[0]).map(Number),pageIndex=position.pageIndex;
   /* "AI에게 묻기" beside it when text is selected: the passage goes to the chat with its page. */
   const selected=clean(params&&params.annotation&&params.annotation.text);
   let ask=null;
   if(selected){
    ask=el(doc,'button',{type:'button','class':'sc-ra-selection-ask','data-opens':'ai','data-tabstop':'1',title:t('선택한 부분을 AI에게 묻기')});
    ask.textContent=t('AI에게 묻기');ask.style.cssText=b.style.cssText;
    ask.addEventListener('click',()=>{
     const session=sessions.get(reader)||createSession(reader);if(!session)return;
     Promise.resolve(askPassage(session,selected,pageIndex+1)).catch(error=>say(session,describe(error),true));
    });
   }
   b.addEventListener('click',()=>{
    const session=sessions.get(reader)||createSession(reader);if(!session)return;
    structure(session).then(()=>{
     const size=session.pageSizes&&session.pageSizes[pageIndex];if(!size||!Array.isArray(size.transform))return;
     const [a,b_,c,d,e,f]=size.transform,x=(r[0]+r[2])/2,y=(r[1]+r[3])/2;
     return playAt(session,pageIndex,a*x+c*y+e,b_*x+d*y+f);
    }).catch(error=>say(session,describe(error),true));
   });
   if(ask)append(b,ask);else append(b);
  }

  /* ---- open, close, tabs ----------------------------------------------------
     The panel takes its own column: the reader's view containers (#split-view and the React .split-view) end
     where the panel begins, and pdf.js is told to fit again, so the paper is never under the panel. The width is
     the user's (dragged on the left edge, 280 px to half the reader), and the panel folds to a 52 px rail. */
  const docWidth=session=>{try{return Number(session.doc.documentElement.clientWidth)||Number(session.doc.defaultView.innerWidth)||0;}catch(_){return 0;}};
  const viewContainers=session=>{try{return [...session.doc.querySelectorAll('#split-view, .split-view')];}catch(_){return [];}};
  /* What the reader's own sidebar (annotations, thumbnails, outline) takes at the start of the split area.
     Measured without double-counting our own left rail or side-pinned drawer so the left rail sits cleanly
     beside Zotero's sidebar instead of covering it. */
  function sidebarWidth(session){
   const total=docWidth(session),rtl=(()=>{try{return (session.doc.documentElement.getAttribute('dir')||'ltr')==='rtl';}catch(_){return false;}})();
   try{
    const body=session.doc.body;
    if(body&&body.classList&&body.classList.contains('sidebar-open')){
     const bar=session.doc.getElementById('sidebarContainer');
     const br=bar&&rectOf(bar);
     const cap=v=>total>0?Math.min(total,v):v;
     if(br&&br.width>0)return Math.max(0,cap(Math.round(br.width)));
     const cssVar=session.doc.documentElement&&session.doc.documentElement.style&&session.doc.documentElement.style.getPropertyValue('--sidebar-width');
     const px=Number(String(cssVar||'').replace('px',''));
     if(Number.isFinite(px)&&px>0)return Math.max(0,cap(Math.round(px)));
    }
   }catch(_){}
   const ours=Number(session.figPushed)||0;
   for(const node of viewContainers(session)){
    let r=null;try{r=node.getBoundingClientRect&&node.getBoundingClientRect();}catch(_){r=null;}
    if(!r||!(r.width>0||r.left>0||r.right>0))continue;
    const side=rtl?total-Number(r.right):Number(r.left);
    if(Number.isFinite(side))return Math.max(0,Math.min(total,side-ours));
   }
   return 0;
  }
  /* The widest the panel may be: half the reader, and never so wide that the PDF gets less than MIN_PDF. */
  function maxPanelWidth(session){
   const total=docWidth(session);if(!(total>0))return Infinity;
   // The figure column (and any side-pinned drawer) at the other end is not this panel's room to take.
   return Math.min(Math.floor(total*0.5),total-sidebarWidth(session)-(Number(session.figPushed)||0)-MIN_PDF);
  }
  function panelWidth(session){
   const saved=Number(uiState().width)||WIDTH,max=maxPanelWidth(session);
   return Math.round(Math.min(Math.max(MIN_WIDTH,max),Math.max(MIN_WIDTH,saved)));
  }
  /* Folded: by the user, or by the window when even the narrowest panel would leave the PDF under MIN_PDF. The
     second is not remembered and undoes itself when the room comes back. */
  const isFolded=session=>!!(session.collapsed||session.autoFolded);
  const occupied=session=>!session.open?0:isFolded(session)?RAIL_WIDTH:panelWidth(session);
  const anyHorizontalColumn=session=>!!(session.open||session.figOpen||hasSidePin(session));
  /* Making the paper's own frame narrower, so the panel stands beside it instead of over it.
     inset-inline-end is what Zotero's context pane uses, and it only narrows a view that is positioned; a view
     laid out in flow ignores it and the paper stays under the panel, which is what the reader saw. So each way
     is applied and then measured, and the first one that really moves the view's right edge is kept for the
     session; the measurement runs again when the slide has settled, in case the first answer was the animation. */
  const PUSH_PROPS=['inset-inline-end','margin-inline-end','width','max-width'];
  const PUSH_WAYS=[
   {name:'inset',props:{'inset-inline-end':w=>w+'px'}},
   {name:'margin',props:{'margin-inline-end':w=>w+'px'}},
   {name:'width',props:{'width':w=>`calc(100% - ${w}px)`,'max-width':w=>`calc(100% - ${w}px)`}}
  ];
  function rememberLayout(session,node){
   if(!session.layoutOriginal)session.layoutOriginal=new Map();
   if(session.layoutOriginal.has(node))return;
   const saved={};
   for(const prop of PUSH_PROPS)saved[prop]={value:node.style.getPropertyValue(prop),priority:typeof node.style.getPropertyPriority==='function'?node.style.getPropertyPriority(prop):''};
   session.layoutOriginal.set(node,saved);
  }
  function restoreLayout(session,node,props){
   const saved=session.layoutOriginal&&session.layoutOriginal.get(node);if(!saved)return;
   for(const prop of props){const o=saved[prop];if(o&&o.value)node.style.setProperty(prop,o.value,o.priority);else node.style.removeProperty(prop);}
  }
  function applyWay(session,way,w){
   for(const node of viewContainers(session)){
    if(!node.style)continue;
    rememberLayout(session,node);
    restoreLayout(session,node,PUSH_PROPS.filter(prop=>!(prop in way.props)));
    for(const prop of Object.keys(way.props))node.style.setProperty(prop,way.props[prop](w),'important');
   }
  }
  /* Whether every view container now ends at or before the panel: true, false, or null when nothing in this
     document can be measured (a reader that has not been laid out yet), where the first way is kept. */
  function pushedAside(session,w){
   const total=docWidth(session);let seen=false;
   if(!(total>0))return null;
   for(const node of viewContainers(session)){
    const r=rectOf(node);if(!r||!(r.width>0))continue;
    seen=true;if(r.right>total-w+2)return false;
   }
   return seen?true:null;
  }
  /* The ways in the order to try: the one that worked for this session first. */
  const pushOrder=session=>{
   const at=session.pushWay?PUSH_WAYS.findIndex(way=>way.name===session.pushWay):-1;
   return at>0?[PUSH_WAYS[at],...PUSH_WAYS.filter((_,i)=>i!==at)]:PUSH_WAYS;
  };
  /* Narrow the view to leave w for the panel, trying each way until the measurement agrees. While the slide runs
     the measured edge is still on its way, so the transition is put on only after a way has been chosen. */
  function pushViews(session,w,{measure=true,keepTransition=false}={}){
   if(!(w>0)){
    for(const node of viewContainers(session)){
     if(!node.style)continue;
     if(!keepTransition)try{node.style.removeProperty('transition');}catch(_){}
     restoreLayout(session,node,PUSH_PROPS);
    }
    session.layoutOriginal=null;session.pushedWidth=0;return true;
   }
   if(!keepTransition)for(const node of viewContainers(session))if(node.style)try{node.style.removeProperty('transition');}catch(_){}
   let ok=false;
   for(const way of pushOrder(session)){
    applyWay(session,way,w);
    const told=measure?pushedAside(session,w):true;
    // Nothing to measure: the first way stays, and checkColumn looks again once the reader has been laid out.
    if(told===null){session.pushWay=session.pushWay||way.name;ok=true;break;}
    if(told){session.pushWay=way.name;ok=true;break;}
   }
   // None of them could be shown to work: keep the way Zotero's own context pane uses and let checkColumn look again.
   if(!ok){session.pushWay=null;applyWay(session,PUSH_WAYS[0],w);}
   session.pushedWidth=w;session.pushOK=ok;
   return ok;
  }
  /* Freeze iframe pointer capture & disable layout CSS transitions while the user drags a resizer
     so mouse sweeps never snag on the PDF iframe and panels track the cursor 1:1 at 60fps. */
  function setDragging(session,on){
   const next=!!on;
   if(session.resizing===next)return;
   session.resizing=next;
   const core=coreOf(session.reader);
   for(const view of [core&&core._primaryView,core&&core._secondaryView]){
    try{
     const fr=view&&waive(view)._iframe;
     if(fr&&fr.style){if(next)fr.style.pointerEvents='none';else fr.style.removeProperty('pointer-events');}
    }catch(_){}
   }
   for(const node of [session.ui&&session.ui.root,session.fig&&session.fig.root,session.pin&&session.pin.root]){
    if(node)try{if(next)node.setAttribute('data-dragging','true');else node.removeAttribute('data-dragging');}catch(_){}
   }
   if(next){
    for(const node of viewContainers(session))if(node.style)try{node.style.removeProperty('transition');}catch(_){}
   }
  }
  function applyLayout(session,open,{forceSettle=false}={}){
   if(open!==undefined)session.open=!!open;
   session.autoFolded=!!(session.open&&!session.collapsed&&maxPanelWidth(session)<MIN_WIDTH);
   const w=occupied(session),root_=session.ui.root;
   const dragging=!!session.resizing;
   // A self-check probe measures where the panel ends up, so it opens without the slide.
   const moving=!dragging&&session.appliedWidth!==undefined&&session.appliedWidth!==w&&(session.allowSlide||(!session.probing&&!probing))&&!reducedMotion(session);
   const was=session.appliedWidth;
   session.appliedWidth=w;
   session.lastDocW=docWidth(session);
   session.lastSidebarW=sidebarWidth(session);
   if(was!==w||forceSettle){
    if(!dragging)session.ownLayoutUntil=Date.now()+(moving?SLIDE_MS+140:120);
    // Read before the column moves: how the paper was zoomed, and whether it fitted, is what closing restores.
    if((w>0||anyHorizontalColumn(session))&&!session.zoomAdjusted)try{noteZoom(session);}catch(error){log(error);}
    session.fitPending=anyHorizontalColumn(session)||forceSettle;
   }
   if(!dragging)try{writeReport(session,'open',`${new Date().toISOString()} open=${session.open?1:0} panel=${w} was=${was===undefined?'-':was} total=${Math.round(docWidth(session))} folded=${isFolded(session)?1:0} way=${session.pushWay||'none'}`);}catch(error){log(error);}
   try{slidePanel(session,root_,moving);}catch(error){log(error);}
   root_.setAttribute('data-collapsed',String(isFolded(session)));
   try{root_.style.setProperty('--sc-ra-w',(isFolded(session)?RAIL_WIDTH:panelWidth(session))+'px');}catch(_){}
   if(session.ui.railExpand)session.ui.railExpand.title=session.autoFolded?t('창이 좁아 접어 두었습니다. 창을 넓히면 다시 펼쳐집니다.'):t('패널 펼치기');
   if(moving&&!(w>0)){
    for(const node of viewContainers(session))if(node.style)try{node.style.setProperty('transition',SLIDE_PROPS);}catch(_){}
    for(const node of viewContainers(session))rectOf(node);
    pushViews(session,0,{keepTransition:true});
   }else{
    pushViews(session,w,{measure:!dragging});
    if(moving&&w>0){
     const way=PUSH_WAYS.find(x=>x.name===session.pushWay)||PUSH_WAYS[0];
     applyWay(session,way,Math.max(0,Number(was)||0));
     for(const node of viewContainers(session))rectOf(node);
     for(const node of viewContainers(session))if(node.style)try{node.style.setProperty('transition',SLIDE_PROPS);}catch(_){}
     applyWay(session,way,w);
    }
   }
   try{positionPinDrawer(session);}catch(error){log(error);}
   if(!dragging&&(was!==w||forceSettle)){
    settleLater(session,anyHorizontalColumn(session),moving);
    if(moving)try{clearSlide(session);}catch(error){log(error);}
   }
   if(!dragging){
    try{tabstops(session);}catch(error){log(error);}
    // The pills sit by measurement, so they are placed again once the panel has its new width.
    try{const tm=layoutTimers(session);if(tm)tm.set(()=>{if(!session.destroyed)slideAll(session);},(moving?SLIDE_MS:0)+40);}catch(_){}
   }
  }
  /* Hidden tabs/windows have their content-window setTimeout throttled past 1 s by Gecko, so layout
     timers (refit, slide cleanup) use the unthrottled chrome timer whenever session.doc.hidden is true. */
  function layoutTimers(session){
   try{if(session&&session.doc&&session.doc.hidden&&typeof setTimeout==='function'&&typeof clearTimeout==='function')return {set:setTimeout,clear:clearTimeout};}catch(_){}
   try{const w=session&&session.doc&&session.doc.defaultView;if(w&&w.setTimeout)return {set:(fn,ms)=>w.setTimeout(fn,ms),clear:id=>w.clearTimeout(id)};}catch(_){}
   return typeof setTimeout==='function'&&typeof clearTimeout==='function'?{set:setTimeout,clear:clearTimeout}:null;
  }
  function clearLayoutHandle(entry){
   if(!entry)return;
   try{entry.clear(entry.id);}catch(_){}
  }
  /* The paper is told to follow the panel, the left rail, the pin drawer, Zotero's own right context pane,
     or a window resize. Two-pass settling guarantees that once layout & CSS transitions settle, pdf.js re-lays out
     and centres the page cleanly in the remaining room without firing redundant bounce repaints. */
  function settleLater(session,open,moving){
   const narrowed=open;
   const tm=layoutTimers(session);
   if(!tm||session.destroyed)return;
   if(session.settleTimers)for(const entry of session.settleTimers)clearLayoutHandle(entry);
   session.settledRoom=0;
   const base=moving?SLIDE_MS:0;
   const when=moving?[base+25,base+240]:[0,160];
   const last=when[when.length-1];
   session.settleTimers=when.map(delay=>({clear:tm.clear,id:tm.set(()=>{
    if(session.destroyed||session.resizing)return;
    settlePage(session,narrowed,delay===last);
   },delay)}));
  }
  function settlePage(session,narrowed,last){
   const active=!!(narrowed||anyHorizontalColumn(session));
   const willFit=session.fitPending||!active;
   const roomBefore=viewRoom(session);
   // If pass 1 already converged at the exact same room width, skip redundant pdf.js refit on pass 2.
   const alreadySettled=last&&!session.fitPending&&session.settledRoom>0&&roomBefore>0&&Math.abs(roomBefore-session.settledRoom)<=2;
   if(!alreadySettled){
    const didNamed=refitNow(session);
    /* Only while a width change is settling: a zoom the reader sets while everything stands still stays theirs. */
    if(willFit)try{fitPage(session,active,{namedDone:didNamed});}catch(error){log(error);}
    try{centrePage(session);}catch(error){log(error);}
   }
   const roomAfter=viewRoom(session)||roomBefore||session.lastRoom||0;
   session.lastRoom=roomAfter;
   if(!last&&roomAfter>0)session.settledRoom=roomAfter;
   if(!last)return;
   session.fitPending=false;
   if(session.open)try{checkColumn(session,occupied(session));}catch(error){log(error);}
  }
  /* Centre the page inside its remaining column. pdf.js uses align-items:safe center, which centres a page
     that fits (when scrollLeft is 0) and left-aligns one that overflows; setting scrollLeft to half the
     overflow keeps the middle of the page over the middle of the column. */
  function centrePage(session){
   try{
    const app=waive(viewerWindow(session.reader)?.PDFViewerApplication),pv=app&&waive(app.pdfViewer),c=pv&&waive(pv.container);
    if(!c)return false;
    const over=Math.max(0,(Number(c.scrollWidth)||0)-(Number(c.clientWidth)||0));
    const want=Math.round(over/2);
    if(Math.abs((Number(c.scrollLeft)||0)-want)>1)c.scrollLeft=want;
    return true;
   }catch(error){log(error);return false;}
  }
  function viewRoom(session){
   try{const v=waive(viewOf(session.reader)),c=v&&v._container,w=c?Number(c.clientWidth)||0:0;if(w>0)return w;}catch(_){}
   for(const node of viewContainers(session)){const r=rectOf(node);if(r&&r.width>0)return Math.round(r.width);}
   return 0;
  }
  function zoomState(session){
   try{
    const app=waive(viewerWindow(session.reader)?.PDFViewerApplication),pv=app&&waive(app.pdfViewer),c=pv&&waive(pv.container);
    if(!pv||!c)return null;
    const page=c.querySelector('.page');const width=page?page.getBoundingClientRect().width:0;
    // The smaller of the two: pdf.js's is the narrower one once it has caught up (it leaves out the scrollbar),
    // and ours is the narrower one while it has not.
    const inner=Number(c.clientWidth)||0,outer=viewRoom(session);
    return {pv,value:String(pv.currentScaleValue),scale:Number(pv.currentScale)||0,page:width,room:outer>0?(inner>0?Math.min(inner,outer):outer):inner};
   }catch(_){return null;}
  }
  /* Only live-refitting named modes (page-width, page-fit, auto) recalculate automatically in pdf.js.
     page-actual is fixed at 1.0, so it is scaled down responsively when the column narrows past it. */
  const LIVE_NAMED_ZOOM=/^(?:page-width|page-fit|auto)$/;
  function noteZoom(session){
   const z=zoomState(session);
   session.zoomBefore=z&&!LIVE_NAMED_ZOOM.test(z.value)?{value:z.value,scale:z.scale,fitted:z.page>0&&z.page<=z.room}:null;
  }
  /* Re-apply a live named zoom (page-width, page-fit, auto) cleanly. If pdf.js's inner container width
     still lags behind the outer view box (e.g., hidden window or mid-resize), temporarily bridge
     container.style.width to the outer width for the synchronous #setScale calculation, then restore. */
  function applyNamedScale(pv,scale,outer){
   if(!pv||typeof scale!=='string'||!LIVE_NAMED_ZOOM.test(scale))return;
   const c=waive(pv.container);
   let pinned=false,prevW='',prevPrio='';
   try{
    if(c&&c.style&&outer>0){
     const inner=Number(c.clientWidth)||0;
     if(inner>outer+2||(inner>0&&inner<outer-24)){
      prevW=c.style.getPropertyValue?c.style.getPropertyValue('width'):String(c.style.width||'');
      prevPrio=c.style.getPropertyPriority?c.style.getPropertyPriority('width'):'';
      if(c.style.setProperty)c.style.setProperty('width',Math.round(outer)+'px','important');
      else c.style.width=Math.round(outer)+'px';
      void c.clientWidth;
      pinned=true;
     }
    }
    pv.currentScaleValue=scale;
    if(typeof pv.update==='function')try{pv.update();}catch(_){}
   }finally{
    if(pinned&&c&&c.style){
     try{
      if(prevW){if(c.style.setProperty)c.style.setProperty('width',prevW,prevPrio);else c.style.width=prevW;}
      else if(c.style.removeProperty)c.style.removeProperty('width');
      else c.style.width='';
     }catch(_){}
    }
   }
  }
  function fitPage(session,narrowed,{namedDone=false}={}){
   const z=zoomState(session);
   // A reader restored into a window that is not on screen lays nothing out: fit it when pdf.js first paints.
   if(!z||!(z.room>0)||!(z.page>0)){if(narrowed&&anyHorizontalColumn(session))session.fitPending=true;return;}
   const MARGIN=24;
   if(narrowed){
    if(LIVE_NAMED_ZOOM.test(z.value)){if(!namedDone)try{applyNamedScale(z.pv,z.value,viewRoom(session));}catch(error){log(error);}return;}
    const prev=session.zoomAdjusted;
    if(z.page>z.room-1){
     const scale=Math.max(0.25,z.scale*(z.room-MARGIN)/z.page);
     if(Math.abs(scale-z.scale)<1e-3)return;
     const from=prev?prev.from:(session.zoomBefore&&session.zoomBefore.value)||z.value;
     const fromScale=prev?prev.fromScale:(session.zoomBefore&&session.zoomBefore.scale)||z.scale;
     try{z.pv.currentScale=scale;session.zoomAdjusted={from,fromScale,to:scale};}catch(error){log(error);}
     return;
    }
    // Room grew again while a panel is still open (e.g., user dragged panel narrower): expand back up to original scale.
    if(prev&&Math.abs(z.scale-prev.to)<1e-2&&z.scale<prev.fromScale-1e-3){
     const target=Math.min(prev.fromScale,Math.max(0.25,z.scale*(z.room-MARGIN)/z.page));
     if(Math.abs(target-z.scale)>=1e-3){
      try{
       if(Math.abs(target-prev.fromScale)<1e-3){z.pv.currentScaleValue=prev.from;session.zoomAdjusted=null;}
       else{z.pv.currentScale=target;session.zoomAdjusted={...prev,to:target};}
      }catch(error){log(error);}
     }
    }
   }else{
    const a=session.zoomAdjusted;session.zoomAdjusted=null;session.zoomBefore=null;
    if(!a){
     if(!namedDone&&LIVE_NAMED_ZOOM.test(z.value))try{applyNamedScale(z.pv,z.value,viewRoom(session));}catch(error){log(error);}
     return;
    }
    if(Math.abs(z.scale-a.to)<1e-2)try{z.pv.currentScaleValue=a.from;}catch(error){log(error);}
   }
  }
  /* Watch the reader's own view container and body classes for ANY external resize — Zotero's right context
     pane opening/closing, Zotero's left sidebar toggling/resizing, or the window resizing — even when our
     Paper Assistant is closed, so the PDF always shrinks and re-centres responsively. */
  function watchContainerResize(session){
   const win=session.doc&&session.doc.defaultView;if(!win)return;
   const onRoomChange=()=>{
    if(session.destroyed||session.resizing)return;
    try{syncSidebarOffset(session);}catch(_){}
    // Ignore our own panel slide transitions so they never feed back into a recursive resize storm.
    if(Date.now()<(session.ownLayoutUntil||0))return;
    const room=viewRoom(session);
    if(!(room>0))return;
    const prev=Number(session.lastRoom)||0;
    if(prev>0&&Math.abs(room-prev)<3)return;
    session.lastRoom=room;
    if(!(prev>0))return;
    const shrank=room<prev;
    if(shrank&&!session.zoomAdjusted)try{noteZoom(session);}catch(_){}
    session.fitPending=true;
    settleLater(session,shrank||anyHorizontalColumn(session),false);
   };
   if(typeof win.ResizeObserver==='function'){
    try{
     const ro=new win.ResizeObserver(()=>{
      if(session.destroyed||session.resizing)return;
      if(session.roTimer)try{win.clearTimeout(session.roTimer);}catch(_){}
      session.roTimer=win.setTimeout(()=>{session.roTimer=null;onRoomChange();},70);
     });
     for(const node of viewContainers(session))ro.observe(node);
     const bar=session.doc.getElementById('sidebarContainer');if(bar)ro.observe(bar);
     session.resizeObserver=ro;
    }catch(_){}
   }
   if(typeof win.MutationObserver==='function'&&session.doc.body){
    try{
     const mo=new win.MutationObserver(()=>{if(!session.destroyed&&!session.resizing){syncSidebarOffset(session);onRoomChange();}});
     mo.observe(session.doc.body,{attributes:true,attributeFilter:['class']});
     session.bodyObserver=mo;
    }catch(_){}
   }
   session.lastRoom=viewRoom(session)||0;
  }
  function syncSidebarOffset(session){
   const sw=sidebarWidth(session);
   if(session.fig&&session.fig.root)try{session.fig.root.style.setProperty('--sc-sidebar-w',sw+'px');}catch(_){}
   try{positionPinDrawer(session);}catch(_){}
  }

  /* ---- 왼쪽 내비게이터 레일 (그림·표 / 참고문헌 / 목차) + 분할 고정 + 확대 모달 ----
     Inspired by Manuscript AI Studio's paper navigator:
     - Left rail sits cleanly next to Zotero's sidebar (never covering it) and narrows #split-view.
     - Tabs: Figures & Tables (grouped cards with lazy thumbnails + active preview), References
       (searchable, sortable by number or citation count, expandable with in-text page chips),
       and Outline (clickable section headings with current-section highlight).
     - Pin Drawer: pin up to 6 figures/tables in a resizable bottom or side split with zoom/pan.
     - Lightbox: crisp full-screen figure modal with wheel-zoom, drag-pan, dblclick, ←/→, Esc. */
  const FIG_WIDTH=440,FIG_MIN=280,PIN_SIDE_W=480,PIN_SIDE_MIN=280,PIN_BOT_H=400,PIN_BOT_MIN=180,MAX_PINS=6;
  const START_PROP='margin-inline-start',BOTTOM_PROP='margin-bottom';
  const figState=()=>{const s=uiState();if(!s.fig||typeof s.fig!=='object')s.fig={};return s.fig;};
  const validFigTab=id=>id==='refs'||id==='outline'?id:'figures';
  const pinMode=session=>session.pinMode||(figState().pinMode==='side'?'side':'bottom');
  const hasPins=session=>!!(session.pins&&session.pins.length);
  const hasSidePin=session=>hasPins(session)&&pinMode(session)==='side';
  const hasBottomPin=session=>hasPins(session)&&pinMode(session)==='bottom';

  /* ---- Preprint margin line numbers, hidden on request ----
     The running numbers down a bioRxiv/medRxiv margin are covered in the paper's own colour (sampled
     from the drawn page beside them, so dark and sepia reader themes stay seamless). The boxes come
     from the page's text once per page; nothing in the PDF or its text layer is changed, so selection,
     search and annotations are as they were, and turning it off simply takes the covers away. */
  const LN_ATTR='data-sc-ln';
  const lineNumsHidden=()=>uiState().lineNums==='hide';
  function lineBoxesFor(session,pdf,number){
   const cache=session.lnBoxes||(session.lnBoxes=new Map());
   if(cache.has(number))return cache.get(number);
   const job=(async()=>{
    try{
     const page=waive(await waive(pdf).getPage(number));
     const view=Array.from(page.view||[0,0,612,792]).map(Number);
     const tc=waive(await waive(page).getTextContent());
     const items=Array.from(tc&&tc.items||[]).map(it=>{const w=waive(it);return {str:String(w&&w.str||''),width:Number(w&&w.width)||0,height:Number(w&&w.height)||0,transform:w&&w.transform?Array.from(w.transform).map(Number):null};});
     return {view,rotate:Number(page.rotate)||0,boxes:typeof FIG.findLineNumberBoxes==='function'?FIG.findLineNumberBoxes(items,view):[]};
    }catch(_){return {view:[0,0,612,792],rotate:0,boxes:[]};}
   })();
   cache.set(number,job);
   return job;
  }
  // A colour of the paper just left of a box, read off a drawn page canvas (waived for Gecko Xrays);
  // falls back to the reader theme's --background-color (Sepia/Dark/Custom) before pure white.
  function paperColourAt(canvas,fx,fy,doc=null){
   let fallback='#ffffff';
   try{
    const d=doc||(canvas&&canvas.ownerDocument);
    const win=d&&d.defaultView;
    const bg=win&&win.getComputedStyle?String(win.getComputedStyle(d.documentElement).getPropertyValue('--background-color')||'').trim():'';
    if(bg&&bg!=='transparent'&&bg!=='rgba(0, 0, 0, 0)')fallback=bg;
   }catch(_){}
   try{
    const raw=waive(canvas);
    const ctx=raw&&raw.getContext&&raw.getContext('2d');if(!ctx||typeof ctx.getImageData!=='function')return fallback;
    const W=Number(raw.width)||0,H=Number(raw.height)||0;if(!(W>0&&H>0))return fallback;
    const gap=Math.max(2,Math.round(W*0.004));
    const px=Math.max(0,Math.min(W-1,Math.round(fx*W)-gap));
    const py=Math.max(0,Math.min(H-1,Math.round(fy*H)));
    const d=ctx.getImageData(px,py,1,1).data;
    if(d&&d[3]>=200)return `rgb(${d[0]},${d[1]},${d[2]})`;
    return fallback;
   }catch(_){return fallback;}
  }
  const boxFractions=(b,view)=>{
   const vx0=Math.min(view[0],view[2]),vy1=Math.max(view[1],view[3]);
   const W=Math.abs(view[2]-view[0])||612,H=Math.abs(view[3]-view[1])||792;
   return {left:(b[0]-vx0)/W,top:(vy1-b[3])/H,width:(b[2]-b[0])/W,height:(b[3]-b[1])/H};
  };
  // Paint the boxes straight onto a canvas we drew ourselves (figure previews, pin drawer, lightbox).
  function paintLineBoxesOn(canvas,info){
   if(!canvas||!(canvas.width>0)||!info||!info.boxes.length||info.rotate%360)return false;
   let ctx=null;try{ctx=canvas.getContext('2d');}catch(_){}
   if(!ctx)return false;
   for(const b of info.boxes){
    const f=boxFractions(b,info.view);
    ctx.fillStyle=paperColourAt(canvas,f.left,f.top+f.height/2);
    ctx.fillRect(Math.floor(f.left*canvas.width)-1,Math.floor(f.top*canvas.height)-1,Math.ceil(f.width*canvas.width)+2,Math.ceil(f.height*canvas.height)+2);
   }
   return true;
  }
  async function paintLineNumbers(session){
   if(session.destroyed||session.lnPainting)return;
   session.lnPainting=true;
   try{
    for(const which of ['primary','secondary']){
     const doc=viewerDoc(session.reader,which);if(!doc)continue;
     if(!lineNumsHidden()){for(const n of [...doc.querySelectorAll('['+LN_ATTR+']')])try{n.remove();}catch(_){}continue;}
     const win=viewerWindow(session.reader,which);
     const app=win&&waive(win.PDFViewerApplication);
     const pdf=app&&waive(app.pdfDocument);if(!pdf)continue;
     const pv=app&&waive(app.pdfViewer);
     const turned=Number(pv&&pv.pagesRotation)||0;
     for(const pageEl of [...doc.querySelectorAll('.page[data-page-number]')]){
      const canvas=pageEl.querySelector('canvas');
      if(!canvas||!(waive(canvas).width>0))continue;
      const existing=[...pageEl.querySelectorAll('['+LN_ATTR+']')];
      const info=await lineBoxesFor(session,pdf,Number(pageEl.getAttribute('data-page-number')));
      if(session.destroyed||!lineNumsHidden())return;
      if(!info.boxes.length||(info.rotate+turned)%360||!pageEl.isConnected)continue;
      if(existing.length===info.boxes.length){
       // Re-sync cover background whenever Zotero switches theme (Original / Sepia / Dark) and redraws the canvas.
       for(let i=0;i<existing.length;i++){
        const f=boxFractions(info.boxes[i],info.view);
        const col=paperColourAt(canvas,f.left,f.top+f.height/2,doc);
        if(existing[i].style.backgroundColor!==col)existing[i].style.background=col;
       }
       continue;
      }
      for(const old of existing)try{old.remove();}catch(_){}
      for(const b of info.boxes){
       const f=boxFractions(b,info.view);
       const cover=doc.createElementNS(HTML,'div');
       cover.setAttribute(LN_ATTR,'1');
       cover.style.cssText=`position:absolute;left:${(f.left*100).toFixed(3)}%;top:${(f.top*100).toFixed(3)}%;width:${(f.width*100).toFixed(3)}%;height:${(f.height*100).toFixed(3)}%;background:${paperColourAt(canvas,f.left,f.top+f.height/2,doc)};pointer-events:none;z-index:2;`;
       pageEl.appendChild(cover);
      }
     }
    }
   }catch(error){log(error);}
   finally{session.lnPainting=false;}
  }
  function setLineNumbersHidden(session,hide){
   uiState().lineNums=hide?'hide':'show';
   // The live self-check presses this on a probe reader; only a person's press is remembered.
   if(!(session&&session.probing))persistUI();
   for(const s of sessions.values()){
    try{clearPageCanvasCache(s);}catch(_){}
    paintLineNumbers(s).then(()=>{
     if(s.destroyed)return;
     paintLineNumbersButton(s);
     if(s.figOpen&&s.figHeld)try{showFigure(s,s.figHeld);}catch(_){}
     if(hasPins(s))try{drawPinCanvas(s);}catch(_){}
     if(s.lbItem&&s.lb&&!s.lb.root.hidden)try{drawLightboxCanvas(s,s.lbItem);}catch(_){}
    }).catch(log);
   }
  }
  function paintLineNumbersButton(session){
   const b=session.toolbarState&&session.toolbarState.lineNums;if(!b)return;
   const hidden=lineNumsHidden();
   try{b.setAttribute('aria-pressed',String(hidden));b.replaceChildren(icon(b.ownerDocument||session.doc,hidden?'lineNumsOff':'lineNums',18));const label=t(hidden?'줄번호 다시 보기':'프리프린트 줄번호 숨기기');b.title=label;b.setAttribute('aria-label',label);}catch(_){}
  }
  /* ---- Zotero's own split view, one press away: side by side, or one above the other ---- */
  const splitTypeOf=reader=>{try{const c=coreOf(reader);return (c&&(c.splitType||(c._state&&c._state.splitType)))||null;}catch(_){return null;}};
  function canSplit(reader){
   try{const c=coreOf(reader);return !!(reader&&(typeof reader.toggleVerticalSplit==='function'||(c&&typeof c.toggleVerticalSplit==='function')));}catch(_){return false;}
  }
  function toggleSplit(reader,type){
   const name=type==='vertical'?'toggleVerticalSplit':'toggleHorizontalSplit';
   try{if(typeof reader[name]==='function'){reader[name]();return true;}}catch(error){log(error);}
   try{const c=coreOf(reader);if(c&&typeof c[name]==='function'){c[name]();return true;}}catch(error){log(error);}
   return false;
  }
  function paintSplitButtons(state,reader){
   if(!state)return;
   const on=splitTypeOf(reader);
   const pairs=[[state.splitV,'vertical','좌우로 나눠 보기'],[state.splitH,'horizontal','위아래로 나눠 보기']];
   for(const[b,type,label]of pairs){
    if(!b)continue;
    const pressed=on===type;
    try{b.setAttribute('aria-pressed',String(pressed));const text=t(pressed?'나눠 보기 닫기':label);b.title=text;b.setAttribute('aria-label',text);}catch(_){}
   }
  }

  function openExternalURL(url){
   if(!url)return;
   try{if(typeof Z.launchURL==='function'){Z.launchURL(url);return;}}catch(error){log(error);}
   try{root.open&&root.open(url,'_blank');}catch(_){}
  }
  function setReturnPage(session,page){
   const n=Number(page)||0;
   session.returnPage=n>0?n:null;
   const fig=session.fig;if(!fig||!fig.returnBar)return;
   fig.returnBar.hidden=!(n>0);
   if(n>0&&fig.returnBtn){
    const label=T('p.{0}으로 돌아가기',n);
    const txt=fig.returnBtn.querySelector('.sc-ra-btn-text');
    if(txt)txt.textContent=label;
    fig.returnBtn.setAttribute('aria-label',label);
    fig.returnBtn.title=label;
   }
  }
  function jumpWithReturn(session,page,rects){
   const here=currentPage(session.reader),target=Number(page)||0;
   if(here&&target&&here!==target)setReturnPage(session,here);
   goToPage(session,page,rects);
  }
  function syncFigureSearchClear(session){
   const fig=session.fig;if(!fig||!fig.searchClear||!fig.search)return;
   fig.searchClear.hidden=!fig.search.value;
  }

  function figMaxWidth(session){
   const total=docWidth(session);if(!(total>0))return FIG_WIDTH;
   const pinSide=hasSidePin(session)?Math.max(PIN_SIDE_MIN,Number(figState().pinW)||PIN_SIDE_W):0;
   return Math.max(FIG_MIN,Math.min(Math.floor(total*0.48),total-sidebarWidth(session)-occupied(session)-pinSide-MIN_PDF));
  }
  function figWidth(session){
   const saved=Number(figState().width)||FIG_WIDTH;
   return Math.round(Math.min(Math.max(FIG_MIN,figMaxWidth(session)),Math.max(FIG_MIN,saved)));
  }
  function pinSideWidth(session){
   const total=docWidth(session),saved=Number(figState().pinW)||PIN_SIDE_W;
   const railW=session.figOpen?figWidth(session):0;
   const max=total>0?Math.max(PIN_SIDE_MIN,Math.min(Math.floor(total*0.48),total-sidebarWidth(session)-railW-occupied(session)-MIN_PDF)):PIN_SIDE_W;
   return Math.round(Math.min(max,Math.max(PIN_SIDE_MIN,saved)));
  }
  function pinBottomHeight(session){
   const vh=(()=>{try{return Number(session.doc.documentElement.clientHeight)||Number(session.doc.defaultView.innerHeight)||900;}catch(_){return 900;}})();
   const saved=Number(figState().pinH)||PIN_BOT_H;
   const max=Math.max(PIN_BOT_MIN,Math.floor((vh-80)*0.70));
   return Math.round(Math.min(max,Math.max(PIN_BOT_MIN,saved)));
  }
  function pushViewsStart(session,w){
   for(const node of viewContainers(session)){
    if(!node.style)continue;
    if(!session.figOriginal)session.figOriginal=new Map();
    if(!session.figOriginal.has(node)){
     let value='',priority='';
     try{value=node.style.getPropertyValue(START_PROP);priority=typeof node.style.getPropertyPriority==='function'?node.style.getPropertyPriority(START_PROP):'';}catch(_){}
     session.figOriginal.set(node,{value,priority});
    }
    try{
     if(w>0)node.style.setProperty(START_PROP,w+'px','important');
     else{const o=session.figOriginal.get(node);if(o&&o.value)node.style.setProperty(START_PROP,o.value,o.priority);else node.style.removeProperty(START_PROP);}
    }catch(error){log(error);}
   }
   if(!(w>0))session.figOriginal=null;
   session.figPushed=w>0?w:0;
  }
  function pushViewsBottom(session,h){
   for(const node of viewContainers(session)){
    if(!node.style)continue;
    if(!session.pinBottomOriginal)session.pinBottomOriginal=new Map();
    if(!session.pinBottomOriginal.has(node)){
     let value='',priority='';
     try{value=node.style.getPropertyValue(BOTTOM_PROP);priority=typeof node.style.getPropertyPriority==='function'?node.style.getPropertyPriority(BOTTOM_PROP):'';}catch(_){}
     session.pinBottomOriginal.set(node,{value,priority});
    }
    try{
     if(h>0)node.style.setProperty(BOTTOM_PROP,h+'px','important');
     else{const o=session.pinBottomOriginal.get(node);if(o&&o.value)node.style.setProperty(BOTTOM_PROP,o.value,o.priority);else node.style.removeProperty(BOTTOM_PROP);}
    }catch(error){log(error);}
   }
   if(!(h>0))session.pinBottomOriginal=null;
   session.pinBottomPushed=h>0?h:0;
  }
  function positionPinDrawer(session){
   const pin=session.pin;if(!pin||!pin.root)return;
   const on=hasPins(session)&&!session.destroyed;
   pin.root.hidden=!on;
   if(!on)return;
   const mode=pinMode(session);
   pin.root.setAttribute('data-mode',mode);
   const sw=sidebarWidth(session),railW=session.figOpen?figWidth(session):0,endW=occupied(session);
   if(mode==='side'){
    pin.root.style.setProperty('--sc-pin-start',(sw+railW)+'px');
    pin.root.style.setProperty('--sc-pin-w',pinSideWidth(session)+'px');
    pin.root.style.removeProperty('--sc-pin-end');
    pin.root.style.removeProperty('--sc-pin-h');
   }else{
    pin.root.style.setProperty('--sc-pin-start',(sw+railW)+'px');
    pin.root.style.setProperty('--sc-pin-end',endW+'px');
    pin.root.style.setProperty('--sc-pin-h',pinBottomHeight(session)+'px');
    pin.root.style.removeProperty('--sc-pin-w');
   }
  }
  function slideFigurePane(session,root_,on,moving){
   if(!root_)return;
   const tm=layoutTimers(session),rtl=(()=>{try{return (session.doc.documentElement.getAttribute('dir')||'ltr')==='rtl';}catch(_){return false;}})();
   const away=`translateX(${rtl?'':'-'}100%)`;
   if(session.figSlideHide){clearLayoutHandle(session.figSlideHide);session.figSlideHide=null;}
   if(on){
    const wasHidden=root_.hidden;root_.hidden=false;
    if(moving&&wasHidden){
     root_.style.transition='none';root_.style.transform=away;
     void root_.getBoundingClientRect();
     root_.style.transition=`transform ${SLIDE_MS}ms ${SLIDE_EASE}`;root_.style.transform='';
    }else{try{root_.style.removeProperty('transition');}catch(_){}root_.style.transform='';}
   }else if(moving&&!root_.hidden&&tm){
    root_.style.transition=`transform ${SLIDE_MS}ms ${SLIDE_EASE}`;root_.style.transform=away;
    session.figSlideHide={clear:tm.clear,id:tm.set(()=>{session.figSlideHide=null;if(!session.figOpen){root_.hidden=true;root_.style.transform='';}},SLIDE_MS)};
   }else{try{root_.style.removeProperty('transition');}catch(_){}root_.hidden=true;root_.style.transform='';}
  }
  function applyFigureLayout(session,{forceSettle=false}={}){
   const on=!!(session.figOpen&&!session.destroyed);
   const dragging=!!session.resizing;
   const railW=on?figWidth(session):0;
   const sidePinW=(!session.destroyed&&hasSidePin(session))?pinSideWidth(session):0;
   const botPinH=(!session.destroyed&&hasBottomPin(session))?pinBottomHeight(session):0;
   const startTotal=railW+sidePinW;
   const wasStart=Number(session.figPushed)||0;
   const wasBot=Number(session.pinBottomPushed)||0;
   const changed=startTotal!==wasStart||botPinH!==wasBot;
   const moving=!dragging&&changed&&!session.probing&&!probing&&!reducedMotion(session);
   const root_=session.fig&&session.fig.root;
   if(root_){
    try{root_.style.setProperty('--sc-fig-w',(railW||figWidth(session))+'px');root_.style.setProperty('--sc-sidebar-w',sidebarWidth(session)+'px');}catch(_){}
    slideFigurePane(session,root_,on,moving);
   }
   session.lastDocW=docWidth(session);
   session.lastSidebarW=sidebarWidth(session);
   if((startTotal>0||botPinH>0)&&!session.zoomAdjusted&&wasStart===0)try{noteZoom(session);}catch(error){log(error);}
   if(moving){
    for(const node of viewContainers(session))if(node.style)try{node.style.setProperty('transition',SLIDE_PROPS);}catch(_){}
    for(const node of viewContainers(session))rectOf(node);
   }
   pushViewsStart(session,startTotal);
   pushViewsBottom(session,botPinH);
   positionPinDrawer(session);
   if(!dragging&&(changed||forceSettle)){
    session.ownLayoutUntil=Date.now()+(moving?SLIDE_MS+140:120);
    session.fitPending=anyHorizontalColumn(session)||forceSettle;
   }
   if(session.open)applyLayout(session,undefined,{forceSettle:!dragging&&(changed||forceSettle)});
   else if(!dragging&&(changed||forceSettle)){
    settleLater(session,anyHorizontalColumn(session),moving);
    if(moving)try{clearSlide(session);}catch(error){log(error);}
   }
   paintFigureButton(session);
   if(!dragging)try{tabstops(session);}catch(error){log(error);}
  }
  function setFigureOpen(session,on,{remember=true,tab=null,focus=null}={}){
   const want=!!on;
   if(tab)session.figTab=validFigTab(tab);
   if(focus)session.figHeld=focus;
   if(session.figOpen===want){
    if(want){
     paintFigureTab(session);
     if(session.figTab==='figures')drawHeldFigure(session);
     renderNavigatorTab(session);
    }
    return;
   }
   session.figOpen=want;
   if(remember&&!session.probing){figState().open=want;persistUI();}
   applyFigureLayout(session);
   if(!want){session.figHeldDrawn=null;return;}
   paintFigureTab(session);
   loadFigures(session).then(()=>{
    if(session.destroyed||!session.figOpen)return;
    updateNavigatorBadges(session);
    const items=allFigItems(session);
    if(items.length){
     const target=focus||session.figHeld||figureHere(session)||items[0];
     showFigure(session,target);
    }else{
     sayFigure(session,t('이 논문에서는 그림·표 캡션을 찾지 못했습니다'));
    }
    renderNavigatorTab(session);
   }).catch(error=>{log(error);sayFigure(session,describe(error));});
  }
  const allFigItems=session=>(session.figItems&&session.figItems.length?session.figItems:session.figures)||[];
  /* Scan unindexed back pages via pdf.js text content so preprints whose margin line numbers hid
     a figure caption (e.g. "1369 Figure 2 | ...") recover every figure without touching .state.json.
     Uses an already-loaded pdfDocument directly (never sleeps waiting for one). */
  async function recoverBackPageCaptions(session,structured){
   try{
    const win=viewerWindow(session.reader);
    const app=win&&waive(win.PDFViewerApplication);
    const pdf=app&&waive(app.pdfDocument);
    if(!pdf||!(pdf.numPages>1)||typeof pdf.getPage!=='function')return;
    const items=session.figItems||[];
    const mainNums=items.filter(f=>f.group==='main'&&f.number>0).map(f=>f.number);
    const maxMain=mainNums.length?Math.max(...mainNums):0;
    const hasGap=maxMain>mainNums.length;
    const lastBody=FIG.lastBodyPage(structured,{pageBase:PAGE_BASE});
    const lastRef=(session.refs||[]).reduce((m,r)=>Math.max(m,Number(r.page)||0),0);
    const start=Math.max(1,Math.min(
     items.length?Math.min(...items.map(f=>f.page)):pdf.numPages,
     Math.max(lastBody,lastRef)+1
    ));
    if(!hasGap&&items.length>0&&start>pdf.numPages)return;
    // If extraction found zero figures (e.g. published journal boxed captions or older .struct cache),
    // scan body pages from page 1 as well; otherwise scan from the back-matter figure section.
    const fromPage=items.length===0?1:Math.max(1,Math.min(start,pdf.numPages-15));
    const scanLimit=items.length===0?24:18;
    const pageTexts=new Map();
    let scanned=0;
    for(let p=fromPage;p<=pdf.numPages&&scanned<scanLimit;p++){
     scanned++;
     try{
      const page=waive(await waive(pdf).getPage(p));
      const tc=waive(await waive(page).getTextContent());
      const rawView=page&&page.view;
      const view=rawView&&rawView.length>=4?Array.from(rawView):[0,0,612,792];
      const ox=Math.min(view[0],view[2]),oy=Math.min(view[1],view[3]);
      const pw=Math.abs(view[2]-view[0])||612,ph=Math.abs(view[3]-view[1])||792;
      const rawItems=Array.from(tc&&tc.items||[]).map(it=>{
       const w=waive(it);
       const tr=w&&w.transform&&w.transform.length>=6?Array.from(w.transform):null;
       return tr
        ?{str:String(w.str||''),width:Number(w.width)||0,height:Number(w.height)||0,transform:[tr[0],tr[1],tr[2],tr[3],tr[4]-ox,tr[5]-oy]}
        :{str:String(w&&w.str||'')};
      });
      const txt=typeof FIG.assemblePdfPageText==='function'
       ?FIG.assemblePdfPageText(rawItems,{pageWidth:pw,pageHeight:ph})
       :rawItems.map(it=>it.str).join(' ');
      if(txt.trim())pageTexts.set(p,txt);
     }catch(_){}
    }
    if(!pageTexts.size)return;
    const merged=FIG.recoverFromPageTexts(items,pageTexts,{lastBody,lastRef,tables:true,geometry:typeof FIG.assemblePdfPageText==='function'});
    if(merged.length>items.length||merged.some((f,i)=>!items[i]||(f.text||'')!==(items[i].text||''))){
     session.figItems=merged;
     session.figures=figState().tables===true?merged:merged.filter(f=>f.kind==='figure');
    }
   }catch(error){log(error);}
  }
  /* The figures, tables, references and outline of this paper, read once off the extraction the panel
     already does for voice and translation. */
  function loadFigures(session){
   if(session.figuresPromise)return session.figuresPromise;
   session.figuresPromise=(async()=>{
    const {structured}=await structure(session);
    session.figItems=FIG.figuresOf(structured,{tables:true,pageBase:PAGE_BASE});
    session.figures=FIG.figuresOf(structured,{tables:figState().tables===true,pageBase:PAGE_BASE});
    session.refs=FIG.referencesOf(structured,{pageBase:PAGE_BASE});
    session.outline=FIG.outlineOf(structured,{pageBase:PAGE_BASE});
    session.figBody=FIG.bodyByPage(structured,{pageBase:PAGE_BASE});
    await recoverBackPageCaptions(session,structured);
    session.figMentions=FIG.mentionPagesByItem(allFigItems(session),session.figBody);
    session.figAtEnd=FIG.keepsFiguresAtEnd(session.figures,{lastBody:FIG.lastBodyPage(structured,{pageBase:PAGE_BASE})});
    updateNavigatorBadges(session);
    return session.figures;
   })();
   session.figuresPromise.catch(()=>{session.figuresPromise=null;});
   return session.figuresPromise;
  }
  function figureHere(session){
   const page=currentPage(session.reader);
   const text=(session.figBody&&session.figBody.get(Number(page)))||'';
   return FIG.figureFor(allFigItems(session),text,{held:null});
  }
  function sayFigure(session,text){
   const fig=session.fig;if(!fig)return;
   if(fig.note){fig.note.textContent=String(text||'');fig.note.hidden=!text;}
  }
  function paintFigureButton(session){
   const b=session.ui&&session.ui.figureBtn;
   if(b){
    b.setAttribute('aria-pressed',String(!!session.figOpen));
    b.title=t(session.figOpen?'그림 창 닫기':'그림을 본문 왼쪽에 함께 띄우기');
   }
   const nav=session.toolbarState&&session.toolbarState.nav;
   if(nav)try{nav.setAttribute('aria-pressed',String(!!session.figOpen));}catch(_){}
  }
  function stepFigureBy(session,delta){
   const next=FIG.stepTo(allFigItems(session),session.figHeld,delta);
   if(!next)return;
   // Stepping by hand is a choice: the pane stops following the text until the reader says otherwise.
   session.figFollow=false;
   paintFigureFollow(session);
   showFigure(session,next);
  }
  function paintFigureFollow(session){
   const b=session.fig&&session.fig.follow;if(!b)return;
   const on=session.figFollow!==false;
   b.setAttribute('aria-pressed',String(on));
   b.title=t(on?'본문을 따라 그림이 바뀝니다':'본문을 따라가지 않습니다');
  }
  function scheduleFigure(session){
   if(!session.figOpen||session.figTimer)return;
   const win=session.doc.defaultView;if(!win||!win.setTimeout)return;
   session.figTimer=win.setTimeout(()=>{
    session.figTimer=null;
    if(session.destroyed||!session.figOpen)return;
    if(session.figTab==='outline'){renderOutlineTab(session);return;}
    if(session.figFollow===false)return;
    const want=figureHere(session);
    if(want&&(!session.figHeld||want.label!==session.figHeld.label||want.page!==session.figHeld.page))showFigure(session,want);
   },300);
  }
  function showFigure(session,figure){
   if(!figure)return;
   session.figHeld=figure;
   const fig=session.fig;
   if(fig){
    if(fig.label)fig.label.textContent=figure.label||t('그림');
    if(fig.where)fig.where.textContent=T('{0}쪽',figure.page);
    if(fig.caption){renderCaption(session.doc,fig.caption,figure.text||'',figure.label||'');fig.caption.hidden=!figure.text;}
    if(fig.activeCard)fig.activeCard.hidden=false;
    const list=allFigItems(session);
    const at=list.findIndex(f=>(f.id&&figure.id?f.id===figure.id:f.label===figure.label&&f.page===figure.page));
    if(fig.prev)fig.prev.disabled=at<=0;
    if(fig.next)fig.next.disabled=at<0||at>=list.length-1;
    if(fig.activePin){
     const pinned=isPinned(session,figure);
     fig.activePin.setAttribute('aria-pressed',String(pinned));
     const txt=fig.activePin.querySelector('.sc-ra-btn-text');
     if(txt)txt.textContent=t(pinned?'고정 해제':'분할 고정');
    }
    if(fig.gallery){
     for(const card of fig.gallery.querySelectorAll('.sc-thumb')){
      card.setAttribute('data-selected',String(card.getAttribute('data-fig-id')===String(figure.id||figure.label)));
     }
    }
   }
   sayFigure(session,'');
   drawFigure(session,figure).catch(error=>{log(error);sayFigure(session,t('이 쪽을 그릴 수 없습니다'));});
  }
  const drawHeldFigure=session=>{if(session.figHeld)showFigure(session,session.figHeld);};
  /* Bounded LRU cache of rendered & whitespace-trimmed figure canvases per session (max 18 pages)
     so stepping between figures in the rail, pin drawer and lightbox is instant (<1ms). */
  const PAGE_CACHE_MAX=18;
  function clearPageCanvasCache(session){
   const cache=session.pageCanvasCache;if(!cache)return;
   for(const c of cache.values())try{c.width=c.height=0;}catch(_){}
   cache.clear();
  }
  /* Shared high-DPI pdf.js page renderer (content compartment safe, auto-trimmed whitespace, LRU cache). */
  async function renderPdfPageToCanvas(session,pageNum,pane,targetCssWidth,maxDpr=3,{stageEl=null,trim=true}={}){
   if(!pane||typeof pane.getContext!=='function')return false;
   const win=viewerWindow(session.reader);
   const app=win&&waive(win.PDFViewerApplication);
   const pdf=app&&waive(app.pdfDocument);
   if(!pdf)return false;
   const number=Math.max(1,Math.min(Number(pdf.numPages)||1,Math.round(Number(pageNum)||1)));
   const room=Math.max(140,Math.round(targetCssWidth||400));
   const dpr=Math.min(maxDpr,Number(session.doc.defaultView.devicePixelRatio)||1);
   const bucket=Math.round((room*dpr)/180)*180;
   const cacheKey=`${number}@${bucket}:${trim?'T':'F'}:${lineNumsHidden()?'N':'L'}`;
   const cache=session.pageCanvasCache||(session.pageCanvasCache=new Map());
   const hit=cache.get(cacheKey);
   if(hit&&hit.width>0&&hit.height>0){
    // Refresh LRU order and blit synchronously (<1ms) with zero flash.
    cache.delete(cacheKey);cache.set(cacheKey,hit);
    pane.width=hit.width;pane.height=hit.height;
    const ctx=pane.getContext('2d');
    ctx.clearRect(0,0,pane.width,pane.height);
    try{ctx.drawImage(hit,0,0);return true;}catch(_){}
   }
   if(stageEl)try{stageEl.setAttribute('data-loading','true');}catch(_){}
   try{
    const page=waive(await waive(pdf).getPage(number));
    if(session.destroyed)return false;
    const shape=viewportFor(Array.from(page.view||[0,0,612,792]).map(Number),Number(page.rotate)||0,{userUnit:Number(page.userUnit)||1});
    const scale=Math.max(0.05,(room*dpr)/(Number(shape.width)||612));
    const viewport=waive(page).getViewport(toContent({scale},win));
    const cdoc=waive(win.document);
    const inner=cdoc.createElement('canvas');
    inner.width=Math.max(1,Math.round(Number(viewport.width)||room*dpr));
    inner.height=Math.max(1,Math.round(Number(viewport.height)||room*dpr));
    const params=toContent({},win);
    params.canvasContext=inner.getContext('2d');
    params.viewport=viewport;
    await waive(waive(page).render(params)).promise;
    if(session.destroyed){try{inner.width=inner.height=0;}catch(_){}return false;}
    pane.width=inner.width;pane.height=inner.height;
    const ctx=pane.getContext('2d');
    ctx.clearRect(0,0,pane.width,pane.height);
    try{
     ctx.drawImage(waive(inner),0,0);
    }catch(_){
     const url=typeof inner.toDataURL==='function'?inner.toDataURL('image/png'):'';
     if(url){
      await new Promise(resolve=>{
       const img=session.doc.createElementNS(HTML,'img');
       img.onload=()=>{try{ctx.drawImage(img,0,0);}catch(_){}resolve();};
       img.onerror=()=>resolve();
       img.src=url;
      });
     }
    }
    try{inner.width=inner.height=0;}catch(_){}
    if(lineNumsHidden()){
     const info=await lineBoxesFor(session,pdf,number);
     if(session.destroyed)return false;
     paintLineBoxesOn(pane,info);
    }
    if(trim)trimCanvasWhitespace(pane,session.doc,{pad:Math.max(12,Math.round(10*dpr))});
    // Snapshot trimmed result into bounded LRU cache so switching figures is instant.
    try{
     if(pane.width>0&&pane.height>0&&pane.width*pane.height<=9.5e6){
      const snap=session.doc.createElementNS(HTML,'canvas');
      snap.width=pane.width;snap.height=pane.height;
      const sctx=snap.getContext&&snap.getContext('2d');
      if(sctx){
       sctx.drawImage(pane,0,0);
       cache.set(cacheKey,snap);
       while(cache.size>PAGE_CACHE_MAX){
        const oldest=cache.keys().next().value;
        const oldCanvas=cache.get(oldest);
        cache.delete(oldest);
        try{if(oldCanvas)oldCanvas.width=oldCanvas.height=0;}catch(_){}
       }
      }
     }
    }catch(_){}
    return true;
   }finally{
    if(stageEl)try{stageEl.removeAttribute('data-loading');}catch(_){}
   }
  }
  /* Quietly pre-warm the next figure page in the LRU cache after 180ms idle so stepping -> is instant. */
  function prewarmAdjacentFigure(session,item,targetW){
   if(session.destroyed||session.probing||!item)return;
   const win=session.doc&&session.doc.defaultView;
   if(!win||!win.setTimeout)return;
   if(session.prewarmTimer)try{win.clearTimeout(session.prewarmTimer);}catch(_){}
   session.prewarmTimer=null;
   const next=FIG.stepTo(allFigItems(session),item,1);
   if(!next||next.page===item.page)return;
   session.prewarmTimer=win.setTimeout(()=>{
    session.prewarmTimer=null;
    if(session.destroyed||session.probing)return;
    const scratch=session.doc.createElementNS(HTML,'canvas');
    if(!scratch||typeof scratch.getContext!=='function')return;
    renderPdfPageToCanvas(session,next.page,scratch,targetW,2.5,{trim:true}).finally(()=>{try{scratch.width=scratch.height=0;}catch(_){}});
   },180);
  }
  async function drawFigure(session,figure){
   const token=++session.figToken;
   const pane=session.fig&&session.fig.canvas;
   if(!pane||typeof pane.getContext!=='function')return false;
   const stage=pane.parentNode;
   const room=Math.max(220,Math.round((Number(session.fig.body&&session.fig.body.clientWidth)||figWidth(session))-20));
   const ok=await renderPdfPageToCanvas(session,figure.page,pane,room,3,{stageEl:stage,trim:true});
   if(!ok||session.destroyed||session.figToken!==token||!session.figOpen)return false;
   pane.style.width='100%';pane.style.height='auto';
   prewarmAdjacentFigure(session,figure,room);
   return true;
  }
  /* Lazy thumbnail cache for Manuscript AI Studio–style figure cards (1 render per page, queued). */
  function requestThumbnail(session,pageNum,imgEl,placeholderEl){
   if(session.destroyed||!imgEl)return;
   const cache=session.thumbCache||(session.thumbCache=new Map());
   if(cache.has(pageNum)){
    imgEl.src=cache.get(pageNum);imgEl.hidden=false;
    if(placeholderEl)placeholderEl.hidden=true;
    return;
   }
   const queue=session.thumbQueue||(session.thumbQueue=[]);
   if(queue.some(q=>q.imgEl===imgEl))return;
   queue.push({pageNum,imgEl,placeholderEl});
   drainThumbnailQueue(session);
  }
  async function drainThumbnailQueue(session){
   if(session.thumbBusy||session.destroyed)return;
   const queue=session.thumbQueue;if(!queue||!queue.length)return;
   session.thumbBusy=true;
   try{
    while(queue.length&&!session.destroyed&&session.figOpen){
     const job=queue.shift();
     const cache=session.thumbCache||(session.thumbCache=new Map());
     if(cache.has(job.pageNum)){
      job.imgEl.src=cache.get(job.pageNum);job.imgEl.hidden=false;
      if(job.placeholderEl)job.placeholderEl.hidden=true;
      continue;
     }
     const scratch=session.doc.createElementNS(HTML,'canvas');
     if(typeof scratch.getContext!=='function')continue;
     const ok=await renderPdfPageToCanvas(session,job.pageNum,scratch,440,2,{trim:true});
     if(ok&&!session.destroyed){
      let url='';try{url=scratch.toDataURL('image/png');}catch(_){}
      try{scratch.width=scratch.height=0;}catch(_){}
      if(url){
       cache.set(job.pageNum,url);
       job.imgEl.src=url;job.imgEl.hidden=false;
       if(job.placeholderEl)job.placeholderEl.hidden=true;
      }
     }
    }
   }catch(error){log(error);}
   session.thumbBusy=false;
  }

  /* ---- Navigator Rail Rendering (Figures & Tables / References / Outline) ---- */
  function updateNavigatorBadges(session){
   const fig=session.fig;if(!fig||!fig.tabBadges)return;
   const counts={figures:allFigItems(session).length,refs:(session.refs||[]).length,outline:(session.outline||[]).length};
   for(const[k,b]of Object.entries(fig.tabBadges)){b.textContent=String(counts[k]||0);b.hidden=!counts[k];}
  }
  function paintFigureTab(session){
   const fig=session.fig;if(!fig||!fig.tabs)return;
   const id=validFigTab(session.figTab);
   session.figTab=id;
   for(const[k,btn]of Object.entries(fig.tabs))btn.setAttribute('aria-selected',String(k===id));
   for(const[k,pane]of Object.entries(fig.panes))pane.hidden=k!==id;
   if(fig.search){
    fig.search.placeholder=t(id==='refs'?'저자·연도·제목·번호 검색…':id==='outline'?'목차 제목 검색…':'그림·표 캡션 검색…');
   }
  }
  function renderNavigatorTab(session,{scrollActive=false}={}){
   if(!session.fig||session.destroyed)return;
   updateNavigatorBadges(session);
   const id=validFigTab(session.figTab);
   if(id==='figures')renderFiguresGallery(session);
   else if(id==='refs')renderReferencesTab(session);
   else renderOutlineTab(session,{scrollActive});
  }
  const FIG_GROUPS=[
   {id:'main',label:'본문 그림'},
   {id:'extended',label:'확장 데이터 그림'},
   {id:'supp',label:'보충 그림'},
   {id:'table',label:'표'}
  ];
  function renderFiguresGallery(session){
   const fig=session.fig;if(!fig||!fig.gallery)return;
   const doc=session.doc,host=fig.gallery;
   host.replaceChildren();
   const items=allFigItems(session);
   const query=clean(fig.search&&fig.search.value).toLowerCase();
   const filtered=query?items.filter(f=>(f.label+' '+(f.text||'')).toLowerCase().includes(query)):items;
   if(!filtered.length){
    el(doc,'p',{'class':'sc-ra-note',text:t(items.length?'검색 결과가 없습니다':'이 논문에서는 그림·표 캡션을 찾지 못했습니다')},host);
    return;
   }
   const curPage=currentPage(session.reader);
   const heldId=session.figHeld&&(session.figHeld.id||session.figHeld.label);
   const win=doc.defaultView;
   if(session.thumbObserver)try{session.thumbObserver.disconnect();}catch(_){}
   const ioObs=typeof win.IntersectionObserver==='function'?new win.IntersectionObserver(entries=>{
    for(const e of entries){
     if(!e.isIntersecting)continue;
     const stage=e.target;ioObs.unobserve(stage);
     const p=Number(stage.getAttribute('data-thumb-page'));
     const img=stage.querySelector('.sc-thumb-img');
     const ph=stage.querySelector('.sc-thumb-placeholder');
     if(p>0&&img)requestThumbnail(session,p,img,ph);
    }
   },{root:fig.body,rootMargin:'180px'}):null;
   session.thumbObserver=ioObs;

   for(const grp of FIG_GROUPS){
    const groupItems=filtered.filter(f=>(f.group||(f.kind==='table'?'table':'main'))===grp.id);
    if(!groupItems.length)continue;
    const wrap=el(doc,'section',{'class':'sc-fig-group'},host);
    const h=el(doc,'h4',{'class':'sc-fig-group-h'},wrap);
    el(doc,'span',{text:t(grp.label)},h);
    el(doc,'span',{'class':'sc-ra-badge',text:String(groupItems.length)},h);
    for(const item of groupItems){
     const id=item.id||item.label;
     const card=el(doc,'article',{'class':'sc-thumb','data-fig-id':id,'data-selected':String(heldId===id)},wrap);
     const stage=el(doc,'div',{'class':'sc-thumb-stage','data-thumb-page':String(item.page),title:t('확대 모달')},card);
     const ph=el(doc,'span',{'class':'sc-thumb-placeholder',text:T('{0}쪽',item.page)},stage);
     const img=el(doc,'img',{'class':'sc-thumb-img',alt:item.label,hidden:true},stage);
     stage.addEventListener('click',()=>{showFigure(session,item);openLightbox(session,item);});
     if(ioObs)ioObs.observe(stage);else requestThumbnail(session,item.page,img,ph);

     const top=el(doc,'div',{'class':'sc-thumb-top'},card);
     const titleBtn=el(doc,'button',{type:'button','class':'sc-thumb-title','data-safe':'view',text:item.label,title:item.label},top);
     titleBtn.addEventListener('click',()=>{
      session.figFollow=false;paintFigureFollow(session);showFigure(session,item);
      try{if(fig.body){if(typeof fig.body.scrollTo==='function')fig.body.scrollTo({top:0,behavior:'smooth'});else fig.body.scrollTop=0;}}catch(_){}
     });
     const mentionPages=(session.figMentions&&session.figMentions.get(item.id))||[];
     if(curPage&&mentionPages.includes(curPage))el(doc,'span',{'class':'sc-thumb-pill','data-tone':'accent',text:t('현재 쪽')},top);
     if(isPinned(session,item))el(doc,'span',{'class':'sc-thumb-pill','data-tone':'accent',text:t('고정됨')},top);
     el(doc,'span',{'class':'sc-thumb-pill',text:`p.${item.page}`},top);

     if(item.text){const capEl=el(doc,'p',{'class':'sc-thumb-cap'},card);renderCaption(doc,capEl,item.text,item.label||'');}
     const acts=el(doc,'div',{'class':'sc-thumb-actions'},card);
     const zoomBtn=el(doc,'button',{type:'button','class':'sc-thumb-btn','data-safe':'view',text:t('확대')},acts);
     zoomBtn.addEventListener('click',()=>{showFigure(session,item);openLightbox(session,item);});
     const pinned=isPinned(session,item);
     const pinBtn=el(doc,'button',{type:'button','class':'sc-thumb-btn','data-safe':'view','aria-pressed':String(pinned),text:t(pinned?'고정 해제':'고정')},acts);
     pinBtn.addEventListener('click',()=>togglePin(session,item));
     const goBtn=el(doc,'button',{type:'button','class':'sc-thumb-btn','data-safe':'view',text:T('{0}쪽',item.page),title:t('페이지 이동')},acts);
     goBtn.addEventListener('click',()=>jumpWithReturn(session,item.page));
     const mentionBtn=el(doc,'button',{type:'button','class':'sc-thumb-btn','data-safe':'view',text:mentionPages.length?`${t('본문 언급')} (${mentionPages.length})`:t('본문 언급'),disabled:!mentionPages.length,title:t('본문 인용 위치로 이동')},acts);
     mentionBtn.addEventListener('click',()=>cyclePages(session,'fig:'+id,mentionPages));
    }
   }
   tabstops(session);
  }
  function cyclePages(session,key,pages){
   if(!pages||!pages.length)return;
   const cursors=session.pageCursors||(session.pageCursors=new Map());
   const idx=(cursors.get(key)||0)%pages.length;
   cursors.set(key,idx+1);
   jumpWithReturn(session,pages[idx]);
  }
  function renderReferencesTab(session){
   const fig=session.fig;if(!fig||!fig.refsHost)return;
   const doc=session.doc,host=fig.refsHost;
   const keptScroll=fig.body?Number(fig.body.scrollTop)||0:0;
   host.replaceChildren();
   const refs=session.refs||[];
   if(!refs.length){
    el(doc,'p',{'class':'sc-ra-note',text:t('이 논문에서는 참고문헌을 찾지 못했습니다')},host);
    return;
   }
   const sort=session.refSort||'num';
   const bar=el(doc,'div',{'class':'sc-ref-bar'},host);
   const seg=el(doc,'div',{'class':'sc-ra-seg',role:'group'},bar);
   for(const[id,label]of [['num','번호순'],['cited','인용 많은순']]){
    const b=el(doc,'button',{type:'button','class':'sc-ra-seg-btn','data-safe':'view','aria-pressed':String(sort===id),text:t(label)},seg);
    b.addEventListener('click',()=>{session.refSort=id;renderReferencesTab(session);});
   }
   const citedCount=refs.filter(r=>r.citeCount>0).length;
   el(doc,'p',{'class':'sc-ref-meta',text:T('총 {0}건 · 본문 인용 확인 {1}건',refs.length,citedCount)},bar);

   const query=clean(fig.search&&fig.search.value).toLowerCase();
   let list=query?refs.filter(r=>(String(r.num||'')+' '+r.text+' '+(r.doi||'')).toLowerCase().includes(query)):refs.slice();
   if(sort==='cited')list.sort((a,b)=>(b.citeCount-a.citeCount)||(a.num-b.num));
   else list.sort((a,b)=>(a.num||9999)-(b.num||9999));

   if(!list.length){
    el(doc,'p',{'class':'sc-ra-note',text:t('검색 결과가 없습니다')},host);
    return;
   }
   const opened=session.openRefs||(session.openRefs=new Set());
   const listEl=el(doc,'div',{'class':'sc-ref-list'},host);
   for(const r of list){
    const isOpen=opened.has(r.id);
    const card=el(doc,'article',{'class':'sc-ref-card','data-ref-id':r.id,'data-open':String(isOpen)},listEl);
    const head=el(doc,'div',{'class':'sc-ref-head'},card);
    const toggle=el(doc,'button',{type:'button','class':'sc-ref-toggle','data-safe':'view','aria-expanded':String(isOpen)},head);
    if(r.num>0)el(doc,'span',{'class':'sc-ref-num',text:`[${r.num}]`},toggle);
    el(doc,'span',{'class':'sc-ref-snippet',text:r.text},toggle);
    toggle.addEventListener('click',()=>{
     if(opened.has(r.id))opened.delete(r.id);else opened.add(r.id);
     renderReferencesTab(session);
    });
    const foot=el(doc,'div',{'class':'sc-ref-foot'},card);
    if(r.citedPages&&r.citedPages.length){
     const cBtn=el(doc,'button',{type:'button','class':'sc-ref-chip','data-safe':'view','data-tone':'accent',text:T('인용 {0}회',Math.max(r.citeCount,r.citedPages.length)),title:t('본문 인용 위치로 이동')},foot);
     cBtn.addEventListener('click',()=>cyclePages(session,'ref:'+r.id,r.citedPages));
     if(isOpen){
      for(const p of r.citedPages.slice(0,8)){
       const pb=el(doc,'button',{type:'button','class':'sc-ref-chip','data-safe':'view',text:`p.${p}`},foot);
       pb.addEventListener('click',()=>jumpWithReturn(session,p));
      }
     }
    }
    const goRef=el(doc,'button',{type:'button','class':'sc-ref-chip','data-safe':'view',text:`${t('목록 위치')} p.${r.page}`},foot);
    goRef.addEventListener('click',()=>jumpWithReturn(session,r.page));
    if(r.doi){
     const doiBtn=el(doc,'button',{type:'button','class':'sc-ref-chip','data-opens':'network',text:t('DOI 열기'),title:r.doi},foot);
     doiBtn.addEventListener('click',()=>openExternalURL('https://doi.org/'+encodeURI(r.doi)));
    }
    const copyRef=el(doc,'button',{type:'button','class':'sc-ref-chip','data-safe':'view',text:t('복사')},foot);
    copyRef.addEventListener('click',()=>{
     copyText(session,r.raw||r.text);
     copyRef.textContent=t('복사됨');
     try{doc.defaultView.setTimeout(()=>{if(copyRef.isConnected)copyRef.textContent=t('복사');},1200);}catch(_){}
    });
   }
   if(fig.body&&keptScroll>0)try{fig.body.scrollTop=keptScroll;}catch(_){}
   tabstops(session);
  }
  function renderOutlineTab(session,{scrollActive=false}={}){
   const fig=session.fig;if(!fig||!fig.outlineHost)return;
   const doc=session.doc,host=fig.outlineHost;
   host.replaceChildren();
   const outline=session.outline||[];
   if(!outline.length){
    el(doc,'p',{'class':'sc-ra-note',text:t('이 논문에서는 목차를 찾지 못했습니다')},host);
    return;
   }
   const query=clean(fig.search&&fig.search.value).toLowerCase();
   const list=query?outline.filter(o=>o.heading.toLowerCase().includes(query)):outline;
   if(!list.length){
    el(doc,'p',{'class':'sc-ra-note',text:t('검색 결과가 없습니다')},host);
    return;
   }
   const curPage=currentPage(session.reader)||0;
   let activeId=null;
   for(const o of outline)if(curPage>=o.page)activeId=o.id;
   const wrap=el(doc,'div',{'class':'sc-outline-list'},host);
   let activeBtn=null;
   for(const o of list){
    const isAct=o.id===activeId;
    const b=el(doc,'button',{type:'button','class':'sc-outline-item','data-safe':'view','data-level':String(o.level),'aria-current':String(isAct),title:o.heading},wrap);
    if(isAct)activeBtn=b;
    el(doc,'span',{'class':'sc-outline-text',text:o.heading},b);
    el(doc,'span',{'class':'sc-outline-page',text:`p.${o.page}`},b);
    b.addEventListener('click',()=>jumpWithReturn(session,o.page));
   }
   if(scrollActive&&activeBtn&&activeBtn.scrollIntoView)try{activeBtn.scrollIntoView({block:'nearest'});}catch(_){}
   tabstops(session);
  }

  /* ---- Resizable Pin Drawer (Side or Bottom Split, up to 6 tabs) ---- */
  const isPinned=(session,fig)=>!!(session.pins&&fig&&session.pins.some(p=>p.id===(fig.id||fig.label)));
  function buildPinDrawer(session){
   const doc=session.doc,pin=session.pin={};
   const root_=el(doc,'aside',{'class':'sc-pin','data-sc-ra':'1','data-mode':pinMode(session),'aria-label':t('고정된 그림·표'),hidden:true});
   pin.root=root_;
   pin.resizer=el(doc,'div',{'class':'sc-pin-resizer',role:'separator','aria-label':t('고정 창 크기 조절'),title:t('고정 창 크기 조절')},root_);
   const bar=el(doc,'header',{'class':'sc-pin-bar'},root_);
   pin.tabs=el(doc,'div',{'class':'sc-pin-tabs'},bar);
   const tools=el(doc,'div',{'class':'sc-pin-tools'},bar);
   pin.prev=button(session,tools,{title:'이전 그림',iconName:'prev',cls:'sc-ra-icon',mark:'view',onClick:()=>stepPinFigure(session,-1)});
   pin.next=button(session,tools,{title:'다음 그림',iconName:'next',cls:'sc-ra-icon',mark:'view',onClick:()=>stepPinFigure(session,1)});
   button(session,tools,{title:'축소',iconName:'zoomOut',cls:'sc-ra-icon',mark:'view',onClick:()=>zoomPin(session,-0.2)});
   pin.zoomText=el(doc,'span',{'class':'sc-pin-zoom',text:'100%'},tools);
   button(session,tools,{title:'확대하기',iconName:'zoomIn',cls:'sc-ra-icon',mark:'view',onClick:()=>zoomPin(session,0.2)});
   button(session,tools,{label:'화면 맞춤',cls:'sc-ra-link',mark:'view',onClick:()=>zoomPin(session,0)});
   pin.modeBtn=button(session,tools,{title:'하단·측면 분할 전환',iconName:'splitV',cls:'sc-ra-icon',mark:'view',onClick:()=>togglePinMode(session)});
   button(session,tools,{title:'확대 모달',iconName:'expand2',cls:'sc-ra-icon',mark:'view',onClick:()=>{const cur=activePin(session);if(cur)openLightbox(session,cur);}});
   button(session,tools,{title:'분할 고정 창 닫기',iconName:'close',cls:'sc-ra-icon',mark:'view',onClick:()=>clearPins(session)});
   pin.stage=el(doc,'div',{'class':'sc-pin-stage'},root_);
   pin.canvas=el(doc,'canvas',{'class':'sc-pin-canvas'},pin.stage);
   pin.cap=el(doc,'p',{'class':'sc-pin-cap',hidden:true},root_);
   wirePinInteractions(session);
   return root_;
  }
  function wirePinInteractions(session){
   const pin=session.pin,doc=session.doc;
   const win=doc.defaultView;
   let drag=null,rafId=0,pendingVal=null;
   const flushDrag=()=>{
    rafId=0;if(!drag||pendingVal===null)return;
    if(drag.mode==='side')figState().pinW=pendingVal;
    else figState().pinH=pendingVal;
    pendingVal=null;
    applyFigureLayout(session);
   };
   pin.resizer.addEventListener('pointerdown',event=>{
    if(drag)return;
    const mode=pinMode(session);
    drag={id:event.pointerId,mode,x:Number(event.clientX),y:Number(event.clientY),w:pinSideWidth(session),h:pinBottomHeight(session)};
    setDragging(session,true);
    try{pin.resizer.setPointerCapture(drag.id);}catch(_){}
    event.preventDefault();
   });
   pin.resizer.addEventListener('pointermove',event=>{
    if(!drag)return;
    pendingVal=drag.mode==='side'
     ?Math.max(PIN_SIDE_MIN,Math.round(drag.w+(Number(event.clientX)-drag.x)))
     :Math.max(PIN_BOT_MIN,Math.round(drag.h+(drag.y-Number(event.clientY))));
    if(win&&typeof win.requestAnimationFrame==='function'){if(!rafId)rafId=win.requestAnimationFrame(flushDrag);}
    else flushDrag();
   });
   const endResize=()=>{
    if(!drag)return;
    if(rafId&&win&&typeof win.cancelAnimationFrame==='function')try{win.cancelAnimationFrame(rafId);}catch(_){}
    if(pendingVal!==null)flushDrag();
    try{pin.resizer.releasePointerCapture(drag.id);}catch(_){}
    drag=null;setDragging(session,false);applyFigureLayout(session,{forceSettle:true});persistUI();drawPinCanvas(session);
   };
   for(const name of ['pointerup','pointercancel','lostpointercapture'])pin.resizer.addEventListener(name,endResize);
   on(session,doc.defaultView,'blur',endResize);
   let pan=null;
   pin.stage.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;
    pan={id:event.pointerId,x:event.clientX,y:event.clientY,sl:pin.stage.scrollLeft,st:pin.stage.scrollTop};
    pin.stage.classList.add('is-panning');
    try{pin.stage.setPointerCapture(pan.id);}catch(_){}
   });
   pin.stage.addEventListener('pointermove',event=>{
    if(!pan)return;
    pin.stage.scrollLeft=pan.sl-(event.clientX-pan.x);
    pin.stage.scrollTop=pan.st-(event.clientY-pan.y);
   });
   const endPan=()=>{if(!pan)return;try{pin.stage.releasePointerCapture(pan.id);}catch(_){}pan=null;pin.stage.classList.remove('is-panning');};
   for(const name of ['pointerup','pointercancel','lostpointercapture'])pin.stage.addEventListener(name,endPan);
   pin.stage.addEventListener('wheel',event=>{
    if(!event.ctrlKey&&!event.metaKey)return;
    event.preventDefault();
    zoomPin(session,event.deltaY<0?0.2:-0.2);
   });
   pin.stage.addEventListener('dblclick',()=>{
    if((session.pinZoom||1)>1.05)zoomPin(session,0);
    else{session.pinZoom=1.8;const cur=activePin(session);if(cur)cur.zoom=1.8;paintPinZoom(session);}
   });
  }
  const activePin=session=>(session.pins||[]).find(p=>p.id===session.pinActive)||(session.pins||[])[0]||null;
  function stepPinFigure(session,delta){
   const cur=activePin(session);if(!cur)return;
   const next=FIG.stepTo(allFigItems(session),cur,delta);
   if(!next)return;
   const id=next.id||next.label;
   const existing=(session.pins||[]).find(p=>p.id===id);
   if(existing){
    session.pinActive=existing.id;
    session.pinZoom=existing.zoom||1;
   }else{
    const idx=session.pins.findIndex(p=>p.id===cur.id);
    const entry={...next,id,zoom:1};
    if(idx>=0)session.pins[idx]=entry;
    else session.pins.push(entry);
    session.pinActive=id;
    session.pinZoom=1;
   }
   renderPinDrawer(session);
   if(session.figOpen&&session.figTab==='figures')renderFiguresGallery(session);
  }
  function togglePin(session,figure){
   if(!figure)return;
   const id=figure.id||figure.label;
   session.pins=session.pins||[];
   const idx=session.pins.findIndex(p=>p.id===id);
   if(idx>=0){
    session.pins.splice(idx,1);
    if(session.pinActive===id){
     const fallback=session.pins[0]||null;
     session.pinActive=fallback?fallback.id:null;
     session.pinZoom=fallback&&fallback.zoom?fallback.zoom:1;
    }
   }else{
    if(session.pins.length>=MAX_PINS)session.pins.shift();
    session.pins.push({...figure,id,zoom:1});
    session.pinActive=id;
    session.pinZoom=1;
   }
   applyFigureLayout(session);
   renderPinDrawer(session);
   if(session.figOpen&&session.figTab==='figures')renderFiguresGallery(session);
   if(session.figHeld)showFigure(session,session.figHeld);
  }
  function clearPins(session){
   session.pins=[];session.pinActive=null;session.pinZoom=1;
   applyFigureLayout(session);
   renderPinDrawer(session);
   if(session.figOpen&&session.figTab==='figures')renderFiguresGallery(session);
   if(session.figHeld)showFigure(session,session.figHeld);
  }
  function togglePinMode(session){
   const next=pinMode(session)==='bottom'?'side':'bottom';
   session.pinMode=next;
   if(!session.probing){figState().pinMode=next;persistUI();}
   applyFigureLayout(session);
   renderPinDrawer(session);
  }
  function zoomPin(session,delta){
   const next=delta===0?1:Math.max(0.5,Math.min(3,Math.round(((session.pinZoom||1)+delta)*10)/10));
   session.pinZoom=next;
   const cur=activePin(session);if(cur)cur.zoom=next;
   paintPinZoom(session);
  }
  function paintPinZoom(session){
   const pin=session.pin;if(!pin)return;
   const z=session.pinZoom||1;
   if(pin.zoomText)pin.zoomText.textContent=Math.round(z*100)+'%';
   if(pin.canvas){
    if(z<=1.01){
     pin.canvas.style.width='auto';
     pin.canvas.style.maxWidth='100%';
     pin.canvas.style.maxHeight='100%';
     pin.canvas.style.height='auto';
    }else{
     pin.canvas.style.width=Math.round(z*100)+'%';
     pin.canvas.style.maxWidth='none';
     pin.canvas.style.maxHeight='none';
     pin.canvas.style.height='auto';
    }
   }
  }
  function renderPinDrawer(session){
   const pin=session.pin;if(!pin||!pin.root)return;
   const list=session.pins||[];
   if(!list.length){pin.root.hidden=true;return;}
   const cur=activePin(session);
   session.pinActive=cur.id;
   session.pinZoom=cur.zoom||1;
   pin.tabs.replaceChildren();
   const doc=session.doc;
   for(const item of list){
    const tab=el(doc,'div',{'class':'sc-pin-tab','data-active':String(item.id===cur.id)},pin.tabs);
    const go=el(doc,'button',{type:'button','class':'sc-pin-tab-go','data-safe':'view',text:item.label,title:`${item.label} · p.${item.page}`},tab);
    go.addEventListener('click',()=>{session.pinActive=item.id;session.pinZoom=item.zoom||1;renderPinDrawer(session);});
    tab.addEventListener('auxclick',event=>{if(event.button===1){event.preventDefault();togglePin(session,item);}});
    const x=el(doc,'button',{type:'button','class':'sc-pin-tab-x','data-safe':'view','aria-label':t('탭 닫기'),text:'×'},tab);
    x.addEventListener('click',event=>{event.stopPropagation();togglePin(session,item);});
   }
   const all=allFigItems(session);
   const at=all.findIndex(f=>(f.id&&cur.id?f.id===cur.id:f.label===cur.label&&f.page===cur.page));
   if(pin.prev)pin.prev.disabled=at<=0;
   if(pin.next)pin.next.disabled=at<0||at>=all.length-1;
   if(pin.modeBtn){
    const mode=pinMode(session);
    pin.modeBtn.replaceChildren(icon(doc,mode==='bottom'?'splitV':'splitH'));
    pin.modeBtn.title=t(mode==='bottom'?'측면 분할':'하단 분할');
   }
   if(pin.cap){renderCaption(session.doc,pin.cap,cur.text||'',cur.label||'');pin.cap.hidden=!cur.text;}
   paintPinZoom(session);
   drawPinCanvas(session);
  }
  async function drawPinCanvas(session){
   const cur=activePin(session);
   const pin=session.pin;
   if(!cur||!pin||!pin.canvas||pin.root.hidden)return;
   const token=++session.pinToken;
   const room=Math.max(320,Math.round((Number(pin.stage&&pin.stage.clientWidth)||520)*1.15));
   const ok=await renderPdfPageToCanvas(session,cur.page,pin.canvas,room,3,{stageEl:pin.stage,trim:true});
   if(ok&&session.pinToken===token)paintPinZoom(session);
  }

  /* ---- Full-Screen Lightbox Modal (Wheel/Pinch Zoom + Drag Pan + Double Click + Full Keys + Esc) ---- */
  function buildLightbox(session){
   const doc=session.doc,lb=session.lb={};
   const root_=el(doc,'div',{'class':'sc-lb','data-sc-ra':'1',role:'dialog','aria-modal':'true','aria-label':t('확대 모달'),tabindex:'-1',hidden:true});
   lb.root=root_;
   const head=el(doc,'header',{'class':'sc-lb-head'},root_);
   const tw=el(doc,'div',{'class':'sc-lb-title-wrap'},head);
   lb.title=el(doc,'strong',{'class':'sc-lb-title'},tw);
   lb.page=el(doc,'span',{'class':'sc-lb-page'},tw);
   lb.count=el(doc,'span',{'class':'sc-lb-count'},tw);
   const tools=el(doc,'div',{'class':'sc-lb-tools'},head);
   lb.prev=button(session,tools,{title:'이전 그림',iconName:'prev',cls:'sc-ra-icon',mark:'view',onClick:()=>stepLightbox(session,-1)});
   lb.next=button(session,tools,{title:'다음 그림',iconName:'next',cls:'sc-ra-icon',mark:'view',onClick:()=>stepLightbox(session,1)});
   button(session,tools,{title:'축소',iconName:'zoomOut',cls:'sc-ra-icon',mark:'view',onClick:()=>setLightboxZoom(session,(session.lbZoom||1)-0.25)});
   lb.zoomText=el(doc,'span',{'class':'sc-pin-zoom',text:'100%'},tools);
   button(session,tools,{title:'확대하기',iconName:'zoomIn',cls:'sc-ra-icon',mark:'view',onClick:()=>setLightboxZoom(session,(session.lbZoom||1)+0.25)});
   button(session,tools,{label:'화면 맞춤',cls:'sc-ra-link',mark:'view',onClick:()=>resetLightboxTransform(session)});
   lb.capToggle=button(session,tools,{label:'캡션 숨기기',cls:'sc-ra-link',mark:'view',onClick:()=>toggleLightboxCaption(session)});
   lb.pinBtn=button(session,tools,{label:'분할 고정',iconName:'pin',cls:'sc-ra-link',mark:'view',onClick:()=>{if(session.lbItem){togglePin(session,session.lbItem);paintLightboxMeta(session);}}});
   button(session,tools,{label:'페이지 이동',cls:'sc-ra-link',mark:'view',onClick:()=>{if(session.lbItem){const p=session.lbItem.page;closeLightbox(session);jumpWithReturn(session,p);}}});
   button(session,tools,{title:'그림 확대 닫기',iconName:'close',cls:'sc-ra-icon',mark:'view',onClick:()=>closeLightbox(session)});
   lb.stage=el(doc,'div',{'class':'sc-lb-stage'},root_);
   lb.canvas=el(doc,'canvas',{'class':'sc-lb-canvas'},lb.stage);
   lb.cap=el(doc,'p',{'class':'sc-lb-cap',hidden:true,title:t('캡션 숨기기')},root_);
   lb.cap.addEventListener('click',()=>{
    try{const sel=doc.defaultView&&doc.defaultView.getSelection&&String(doc.defaultView.getSelection()||'').trim();if(sel)return;}catch(_){}
    toggleLightboxCaption(session);
   });
   wireLightboxInteractions(session);
   return root_;
  }
  function wireLightboxInteractions(session){
   const lb=session.lb;
   let pan=null,lastPanAt=0;
   lb.stage.addEventListener('click',event=>{
    if(Date.now()-lastPanAt<250)return;
    if(event.target===lb.stage)closeLightbox(session);
   });
   lb.stage.addEventListener('wheel',event=>{
    event.preventDefault();
    const prevZ=session.lbZoom||1;
    // Trackpad pinch on macOS sends ctrlKey=true with fine deltaY; regular wheel uses clean 0.2 steps.
    const nextZ=event.ctrlKey
     ?Math.max(0.5,Math.min(4,Math.round(prevZ*Math.exp(-event.deltaY*0.012)*20)/20))
     :Math.max(0.5,Math.min(4,Math.round((prevZ+(event.deltaY<0?0.2:-0.2))*20)/20));
    if(nextZ===prevZ)return;
    // Zoom toward the pointer position so inspecting a panel keeps that detail under the cursor.
    try{
     const sr=lb.stage.getBoundingClientRect();
     if(sr&&sr.width>0&&sr.height>0){
      const px=event.clientX-(sr.left+sr.width/2);
      const py=event.clientY-(sr.top+sr.height/2);
      const ratio=nextZ/prevZ;
      session.lbTx=px-(px-(session.lbTx||0))*ratio;
      session.lbTy=py-(py-(session.lbTy||0))*ratio;
     }
    }catch(_){}
    setLightboxZoom(session,nextZ);
   });
   lb.stage.addEventListener('dblclick',()=>{
    if((session.lbZoom||1)>1.05)resetLightboxTransform(session);
    else setLightboxZoom(session,2);
   });
   lb.stage.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;
    if(event.target===lb.stage&&(session.lbZoom||1)<=1.01)return;
    pan={id:event.pointerId,x:event.clientX,y:event.clientY,tx:session.lbTx||0,ty:session.lbTy||0,moved:false};
    lb.stage.classList.add('is-panning');
    try{lb.stage.setPointerCapture(pan.id);}catch(_){}
   });
   lb.stage.addEventListener('pointermove',event=>{
    if(!pan)return;
    const dx=event.clientX-pan.x,dy=event.clientY-pan.y;
    if(Math.abs(dx)>5||Math.abs(dy)>5)pan.moved=true;
    session.lbTx=pan.tx+dx;
    session.lbTy=pan.ty+dy;
    applyLightboxTransform(session);
   });
   const end=()=>{
    if(!pan)return;
    if(pan.moved)lastPanAt=Date.now();
    try{lb.stage.releasePointerCapture(pan.id);}catch(_){}
    pan=null;lb.stage.classList.remove('is-panning');
   };
   for(const name of ['pointerup','pointercancel','lostpointercapture'])lb.stage.addEventListener(name,end);
  }
  function applyLightboxTransform(session){
   const lb=session.lb;if(!lb)return;
   const z=session.lbZoom||1,tx=session.lbTx||0,ty=session.lbTy||0;
   if(lb.zoomText)lb.zoomText.textContent=Math.round(z*100)+'%';
   if(lb.canvas)lb.canvas.style.transform=`translate(${Math.round(tx)}px,${Math.round(ty)}px) scale(${z})`;
  }
  function resetLightboxTransform(session){session.lbZoom=1;session.lbTx=0;session.lbTy=0;applyLightboxTransform(session);}
  function fitLightboxCanvasSize(session){
   const lb=session.lb;if(!lb||!lb.canvas||lb.root.hidden||!(lb.canvas.width>0)||!(lb.canvas.height>0))return;
   const stageW=Math.max(480,Math.round((Number(lb.stage&&lb.stage.clientWidth)||1100)-20));
   const stageH=Math.max(360,Math.round((Number(lb.stage&&lb.stage.clientHeight)||760)-20));
   const ar=(lb.canvas.width||1)/(lb.canvas.height||1);
   let w=stageW,h=w/ar;
   if(h>stageH){h=stageH;w=h*ar;}
   lb.canvas.style.width=Math.round(w)+'px';
   lb.canvas.style.height=Math.round(h)+'px';
  }
  function toggleLightboxCaption(session){
   const lb=session.lb,item=session.lbItem;if(!lb||!item||!item.text)return;
   session.lbCapHidden=!session.lbCapHidden;
   paintLightboxMeta(session);
   fitLightboxCanvasSize(session);
  }
  function setLightboxZoom(session,z){
   session.lbZoom=Math.max(0.5,Math.min(4,Math.round(z*20)/20));
   applyLightboxTransform(session);
   // Debounced crisp high-res re-render when zoomed past 1.35x so fine figure text stays vector-sharp.
   const tm=layoutTimers(session);
   if(session.lbZoomTimer){clearLayoutHandle(session.lbZoomTimer);session.lbZoomTimer=null;}
   if(tm&&session.lbItem&&session.lbZoom>1.35&&session.lbZoom>(session.lbDrawnZoom||1)+0.35){
    session.lbZoomTimer={clear:tm.clear,id:tm.set(()=>{
     session.lbZoomTimer=null;
     if(!session.destroyed&&session.lbItem&&session.lb&&!session.lb.root.hidden)drawLightboxCanvas(session,session.lbItem,{zoomBoost:session.lbZoom});
    },180)};
   }
  }
  function paintLightboxMeta(session){
   const lb=session.lb,item=session.lbItem;if(!lb||!item)return;
   lb.title.textContent=item.label||'';
   lb.page.textContent=T('{0}쪽',item.page);
   const hasCap=!!item.text;
   const capHidden=!!session.lbCapHidden;
   renderCaption(session.doc,lb.cap,item.text||'',item.label||'');
   lb.cap.hidden=!hasCap||capHidden;
   if(lb.capToggle){
    lb.capToggle.hidden=!hasCap;
    const lbl=t(capHidden?'캡션 보기':'캡션 숨기기');
    const txt=lb.capToggle.querySelector('.sc-ra-btn-text');
    if(txt)txt.textContent=lbl;
    lb.capToggle.setAttribute('aria-label',lbl);
    lb.capToggle.setAttribute('aria-pressed',String(capHidden));
   }
   const list=allFigItems(session);
   const at=list.findIndex(f=>(f.id&&item.id?f.id===item.id:f.label===item.label&&f.page===item.page));
   if(lb.count){lb.count.textContent=at>=0&&list.length>1?`${at+1} / ${list.length}`:'';lb.count.hidden=!(at>=0&&list.length>1);}
   if(lb.prev)lb.prev.disabled=at<=0;
   if(lb.next)lb.next.disabled=at<0||at>=list.length-1;
   if(lb.pinBtn){
    const pinned=isPinned(session,item);
    const txt=lb.pinBtn.querySelector('.sc-ra-btn-text');
    if(txt)txt.textContent=t(pinned?'고정 해제':'분할 고정');
   }
  }
  function openLightbox(session,item){
   if(!item||!session.lb)return;
   if(session.lb.root.hidden){
    try{session.lbReturnFocus=session.doc.activeElement||null;}catch(_){session.lbReturnFocus=null;}
   }
   session.lbItem=item;
   session.lb.root.hidden=false;
   resetLightboxTransform(session);
   paintLightboxMeta(session);
   drawLightboxCanvas(session,item);
   try{session.lb.root.focus&&session.lb.root.focus({preventScroll:true});}catch(_){}
  }
  function closeLightbox(session){
   if(!session.lb)return;
   const back=session.lbReturnFocus;session.lbReturnFocus=null;
   session.lb.root.hidden=true;
   session.lbItem=null;
   if(back&&back.isConnected&&typeof back.focus==='function')try{back.focus({preventScroll:true});}catch(_){}
  }
  function stepLightbox(session,delta){
   const next=FIG.stepTo(allFigItems(session),session.lbItem,delta);
   if(next)openLightbox(session,next);
  }
  async function drawLightboxCanvas(session,item,{zoomBoost=1}={}){
   const lb=session.lb;if(!lb||!lb.canvas)return;
   const token=++session.lbToken;
   const stageW=Math.max(480,Math.round((Number(lb.stage&&lb.stage.clientWidth)||1100)-20));
   const targetW=Math.min(Math.round(Math.min(stageW,1800)*Math.min(2.2,Math.max(1,zoomBoost))),2800);
   const ok=await renderPdfPageToCanvas(session,item.page,lb.canvas,targetW,3,{stageEl:lb.stage,trim:true});
   if(!ok||session.destroyed||session.lbToken!==token)return;
   session.lbDrawnZoom=Math.max(1,zoomBoost);
   fitLightboxCanvasSize(session);
   if(zoomBoost<=1.01)prewarmAdjacentFigure(session,item,targetW);
  }

  /* ---- Inline Citation Popover (Manuscript AI Studio .pv-cite-pop style) ---- */
  function buildCitationPopover(session){
   const doc=session.doc;
   const pop=el(doc,'div',{'class':'sc-cite-pop','data-sc-ra':'1',role:'dialog','aria-label':t('참고문헌'),hidden:true});
   const head=el(doc,'header',{'class':'sc-cite-pop-head'},pop);
   const title=el(doc,'strong',{'class':'sc-cite-pop-title'},head);
   button(session,head,{title:'인용 정보 닫기',iconName:'close',cls:'sc-ra-icon',mark:'view',onClick:()=>closeCitationPopover(session)});
   const body=el(doc,'div',{'class':'sc-cite-pop-body'},pop);
   session.citePop=pop;session.citePopTitle=title;session.citePopBody=body;
   return pop;
  }
  function closeCitationPopover(session){if(session.citePop)session.citePop.hidden=true;session.citePopAnchor=null;}
  function repositionCitationPopover(session){
   if(!session.citePop||session.citePop.hidden)return;
   const doc=session.doc,anchorRect=session.citePopAnchor;
   const vw=docWidth(session)||1000;
   const vh=(()=>{try{return Number(doc.documentElement.clientHeight)||Number(doc.defaultView.innerHeight)||700;}catch(_){return 700;}})();
   const minLeft=sidebarWidth(session)+(Number(session.figPushed)||0)+12;
   const maxRight=vw-occupied(session)-12;
   const availW=Math.max(240,maxRight-minLeft);
   const popW=Math.min(380,availW,vw-24),popH=Math.min(340,vh-80);
   let left=anchorRect?anchorRect.left:Math.round(minLeft+(availW-popW)/2);
   let top=anchorRect?anchorRect.bottom+8:Math.round((vh-popH)/2);
   if(left+popW>maxRight)left=Math.max(minLeft,maxRight-popW);
   if(left<minLeft)left=Math.min(minLeft,Math.max(12,vw-popW-12));
   if(top+popH>vh-12)top=Math.max(48,(anchorRect?anchorRect.top-popH-8:48));
   session.citePop.style.left=Math.round(left)+'px';
   session.citePop.style.top=Math.round(top)+'px';
  }
  function openCitationPopover(session,refIds,label,anchorRect){
   if(!session.citePop)return;
   const refs=session.refs||[];
   const matched=refIds.map(id=>refs.find(r=>r.id===id)).filter(Boolean);
   if(!matched.length)return;
   const doc=session.doc;
   session.citePopTitle.textContent=T('인용 {0}',label||matched.map(r=>r.num||r.firstAuthor).join(', '));
   session.citePopBody.replaceChildren();
   for(const r of matched){
    const entry=el(doc,'div',{'class':'sc-cite-entry'},session.citePopBody);
    const p=el(doc,'p',{'class':'sc-cite-entry-text'},entry);
    if(r.num>0){el(doc,'strong',{'class':'sc-ref-num',text:`[${r.num}] `},p);}
    p.appendChild(doc.createTextNode(r.text));
    const acts=el(doc,'div',{'class':'sc-cite-entry-actions'},entry);
    if(r.citedPages&&r.citedPages.length){
     const cyc=el(doc,'button',{type:'button','class':'sc-ref-chip','data-safe':'view','data-tone':'accent',text:T('본문 인용 {0}회',Math.max(r.citeCount,r.citedPages.length)),title:t('본문 인용 위치로 이동')},acts);
     cyc.addEventListener('click',()=>{closeCitationPopover(session);cyclePages(session,'ref:'+r.id,r.citedPages);});
    }
    const showList=el(doc,'button',{type:'button','class':'sc-ref-chip','data-safe':'view',text:t('목록에서 보기')},acts);
    showList.addEventListener('click',()=>{
     closeCitationPopover(session);
     focusReferenceInRail(session,r.id);
    });
    const jump=el(doc,'button',{type:'button','class':'sc-ref-chip','data-safe':'view',text:`${t('목록 위치')} p.${r.page}`},acts);
    jump.addEventListener('click',()=>{closeCitationPopover(session);jumpWithReturn(session,r.page);});
    if(r.doi){
     const doiBtn=el(doc,'button',{type:'button','class':'sc-ref-chip','data-opens':'network',text:t('DOI 열기'),title:r.doi},acts);
     doiBtn.addEventListener('click',()=>openExternalURL('https://doi.org/'+encodeURI(r.doi)));
    }
    const cp=el(doc,'button',{type:'button','class':'sc-ref-chip','data-safe':'view',text:t('복사')},acts);
    cp.addEventListener('click',()=>{
     copyText(session,r.raw||r.text);
     cp.textContent=t('복사됨');
     try{doc.defaultView.setTimeout(()=>{if(cp.isConnected)cp.textContent=t('복사');},1200);}catch(_){}
    });
   }
   session.citePopAnchor=anchorRect||null;
   session.citePop.hidden=false;
   repositionCitationPopover(session);
  }
  function focusReferenceInRail(session,refId){
   const opened=session.openRefs||(session.openRefs=new Set());
   opened.add(refId);
   setFigureOpen(session,true,{tab:'refs'});
   loadFigures(session).then(()=>{
    if(session.destroyed||!session.figOpen)return;
    session.figTab='refs';paintFigureTab(session);renderReferencesTab(session);
    const card=session.fig&&session.fig.refsHost&&session.fig.refsHost.querySelector(`[data-ref-id="${refId}"]`);
    if(card){
     card.setAttribute('data-flash','true');
     try{card.scrollIntoView&&card.scrollIntoView({block:'center'});}catch(_){}
     try{session.doc.defaultView.setTimeout(()=>{if(card.isConnected)card.removeAttribute('data-flash');},1600);}catch(_){}
    }
   }).catch(log);
  }

  /* ---- 본문 속 "Fig. 1A", "Table 1", "¹⁻⁵", "[1–5]", "(Author et al., 2022)" 정식 논문 링크 ---- */
  const FIG_LINK='data-sc-ra-fig';
  const REF_LINK='data-sc-ra-ref';
  const LINKS_AFTER=1500;
  const VIEWER_LINK_CSS=
   `[${FIG_LINK}]{position:absolute;z-index:7;cursor:pointer;border-radius:3px;box-sizing:border-box;`+
   `border-bottom:1.5px solid rgba(48,96,216,0.58);background:rgba(48,96,216,0.045);`+
   `transition:background-color 120ms ease,border-color 120ms ease}`+
   `[${FIG_LINK}]:hover{background:rgba(48,96,216,0.14);border-bottom-color:rgba(48,96,216,0.95)}`+
   `[${REF_LINK}]{position:absolute;z-index:7;cursor:pointer;border-radius:3px;box-sizing:border-box;`+
   `border-bottom:1.25px dotted rgba(48,96,216,0.62);background:rgba(48,96,216,0.03);`+
   `transition:background-color 120ms ease,border-color 120ms ease}`+
   `[${REF_LINK}]:hover{background:rgba(48,96,216,0.16);border-bottom-style:solid;border-bottom-color:rgba(48,96,216,0.95)}`+
   `:root[data-color-scheme=dark] [${FIG_LINK}]{border-bottom-color:rgba(122,167,255,0.68);background:rgba(122,167,255,0.09)}`+
   `:root[data-color-scheme=dark] [${FIG_LINK}]:hover{background:rgba(122,167,255,0.22);border-bottom-color:rgba(155,190,255,0.95)}`+
   `:root[data-color-scheme=dark] [${REF_LINK}]{border-bottom-color:rgba(122,167,255,0.68);background:rgba(122,167,255,0.06)}`+
   `:root[data-color-scheme=dark] [${REF_LINK}]:hover{background:rgba(122,167,255,0.22);border-bottom-style:solid;border-bottom-color:rgba(155,190,255,0.95)}`;

  function injectViewerStyle(session,doc){
   if(!doc||session.viewerStyle&&session.viewerStyle.ownerDocument===doc&&session.viewerStyle.isConnected)return;
   try{if(session.viewerStyle)session.viewerStyle.remove();}catch(_){}
   try{
    const style=doc.createElementNS(HTML,'style');
    style.setAttribute('data-sc-ra-style','1');
    style.textContent=VIEWER_LINK_CSS;
    (doc.head||doc.documentElement).appendChild(style);
    session.viewerStyle=style;
   }catch(_){}
  }
  function clearFigureLinks(session){
   for(const node of session.figLinks||[])try{node.remove();}catch(_){}
   session.figLinks=[];
   session.linkedLayers=new WeakMap();
   session.lastLinkStamp='';
  }
  function clearViewerStyle(session){
   try{session.viewerStyle&&session.viewerStyle.remove();}catch(_){}
   session.viewerStyle=null;
  }
  /* pdf.js builds its text layer with disableNormalization:true (viewer.mjs: TextLayerBuilder.render),
     so what stands in the DOM is what the font had: "ﬁ" as one character, a typographic minus, a
     non-breaking space. "ﬁg. 1b" is not "fig. 1b" to a regular expression, and a paper set in a font
     with ligatures loses every mention it has. The same walk also has to put something between two
     lines: pdf.js ends a line with <br> and the span before it rarely ends in a space, so "in" at the
     end of one line and "Fig. 1B" at the start of the next read as "inFig. 1B" and the mention is
     gone — while "Fig. 1" above "because" reads as "Fig. 1because" and underlines the b of because.

     The raw text is what the offsets of the Range are measured in, so it must not change length. The
     match runs on a normalised copy instead, with a map back: one entry per normalised character,
     holding the raw offset it came from. */
  function textLayerRun(doc,layer){
   const parts=[];let raw='';
   let walker=null;
   const SHOW=doc.defaultView&&doc.defaultView.NodeFilter?(doc.defaultView.NodeFilter.SHOW_TEXT|doc.defaultView.NodeFilter.SHOW_ELEMENT):5;
   try{walker=doc.createTreeWalker(layer,SHOW);}catch(_){return {parts,text:'',map:[0]};}
   for(let node=walker.nextNode();node;node=walker.nextNode()){
    const type=Number(node.nodeType)||0;
    if(type===1){
     // A line ended. One space stands for it, belonging to no span, so no match can start or end in it.
     const name=String(node.nodeName||node.tagName||'').toLowerCase();
     if(name==='br'&&raw&&!/\s$/.test(raw))raw+=' ';
     continue;
    }
    if(type!==3)continue;
    const value=String(node.nodeValue||'');
    if(!value)continue;
    parts.push({node,at:raw.length,len:value.length});
    raw+=value;
   }
   const {text,map}=FIG.normalizeRun(raw);
   return {parts,text,map};
  }
  // A match found in the normalised copy, back in the raw offsets the Range is measured in.
  const rawAt=(map,at)=>FIG.rawOffset(map,at);
  function rangeBoxes(doc,pageRect,parts,start,end){
   /* A match that begins at offset 0 of a span — "(" then "Fig. 1B", which is how pdf.js splits a
      parenthesis from the words after it — used to be anchored to the END of the span before it, and
      across a line break that is the end of the previous LINE. The range then reached back over the
      break and Gecko returned a stray rectangle there. A start belongs to the span it is inside; an
      end belongs to the span it is at the end of. */
   const place=(at,end_)=>{
    for(const part of parts){
     if(!part.node)continue;
     if(end_?(at>part.at&&at<=part.at+part.len):(at>=part.at&&at<part.at+part.len))return {node:part.node,offset:at-part.at};
    }
    return null;
   };
   const from=place(start,false),to=place(end,true);
   if(!from||!to)return [];
   let range=null,rects=[];
   try{range=doc.createRange();range.setStart(from.node,from.offset);range.setEnd(to.node,to.offset);rects=Array.from(range.getClientRects());}catch(_){rects=[];}
   try{range&&range.detach&&range.detach();}catch(_){}
   const out=[];
   for(const r of rects){
    if(!(r.width>0.5&&r.height>0.5))continue;
    out.push({
     left:((r.left-pageRect.left)/pageRect.width)*100,
     top:((r.top-pageRect.top)/pageRect.height)*100,
     width:(r.width/pageRect.width)*100,
     height:(r.height/pageRect.height)*100
    });
   }
   return out;
  }
  function mentionBoxes(doc,pageEl,layer){
   const items=arguments[3]||[];
   const out=[];
   const {parts,text,map}=textLayerRun(doc,layer);
   if(!text)return out;
   const page=pageEl.getBoundingClientRect();
   if(!(page.width>0&&page.height>0))return out;
   for(const hit of FIG.mentionSpans(text,{tables:true})){
    const matched=FIG.matchMention(items,hit);
    if(!matched)continue;
    for(const b of rangeBoxes(doc,page,parts,rawAt(map,hit.start),rawAt(map,hit.end))){
     out.push({...b,item:matched,numbers:hit.numbers});
    }
   }
   return out;
  }
  // A hyphenated word is one word, known by its first letter: "Min-young" is a name, and "young" alone would not be.
  const WORDS=/\p{L}+(?:[-\u2010\u2011'\u2019]\p{L}+)*/gu,isWord=word=>/^\p{Ll}[^\p{Lu}]{2,}$/u.test(word);
  /* Find bracketed ([1–5]), author-year ((Tesson et al., 2022)), AND superscript numeric (1–5, 6, 12–14)
     inline reference citations on one laid-out PDF page. */
  function citationBoxes(doc,pageEl,layer,refs,pageNum,prose=null){
   const out=[];
   if(!refs||!refs.length)return out;
   const page=pageEl.getBoundingClientRect();
   if(!(page.width>0&&page.height>0))return out;
   const byNum=new Map(),byId=new Map();let maxNum=0;
   for(const r of refs){byId.set(r.id,r);if(r.num>0){byNum.set(r.num,r);if(r.num>maxNum)maxNum=r.num;}}
   const seenRects=[];
   const overlaps=b=>seenRects.some(s=>Math.abs(s.left-b.left)<0.6&&Math.abs(s.top-b.top)<0.6);

   // 1. Bracketed & Author-Year citations via Range
   const {parts,text,map}=textLayerRun(doc,layer);
   if(text){
    for(const hit of FIG.citationSpans(text,refs)){
     for(const b of rangeBoxes(doc,page,parts,rawAt(map,hit.start),rawAt(map,hit.end))){
      if(overlaps(b))continue;
      seenRects.push(b);
      out.push({...b,refIds:hit.refIds,label:hit.text});
     }
    }
   }

   // 2. Visually superscript numeric citations (bioRxiv / Nature / Science style, e.g. systems¹⁻⁵, (BREX)⁶)
   if(maxNum>0){
    /* pdf.js wraps marked content in <span class="markedContent">, which carries display:contents —
       its getBoundingClientRect() is 0x0 and its textContent is a whole subtree. Counting those as
       neighbours exhausts the four-span lookback on a tagged PDF (Nature, Science, a Word export)
       and every superscript citation in it is silently skipped. */
    const laid=Array.from(layer.querySelectorAll('span:not(.markedContent),br'));
    const spans=laid.filter(s=>s.childNodes.length&&String(s.textContent||'').trim());
    /* Page 1 also carries the names and addresses of the authors, whose superscripts ("Mira Fenwick²˒⁴",
       "¹Institute of …") are never citations. Where they stand differs from paper to paper: above a heading,
       above a text that has none, or in small print under it. Two things do not differ.
       The number of an address belongs to the word after it, so a gap is seen before it:
       "… Oslo. ²Institute of". A citation belongs to the word before it: "systems¹⁻⁵ have". The gap is measured
       between the letters: some papers have a space of no width before every number, others have it inside a piece. */
    const newWord=new Set();let space=false; // the pieces after a blank piece or at the start of a line
    if(pageNum===1)for(const s of laid){
     const t=String(s.textContent||'');
     if(!t.trim()){space=space||!!t||s.tagName==='BR';continue;}
     if(space)newWord.add(s);
     space=false;
    }
    // Where the letters of a piece begin and end. The gaps seen are none at all, or a fifth of the height of the text and more.
    const GAP=0.15,edge=s=>{
     const box=s.getBoundingClientRect(),t=String(s.textContent||''),node=s.firstChild;
     if(t===t.trim()||!node||node.nodeType!==3)return box;
     try{const range=doc.createRange();range.setStart(node,t.length-t.trimStart().length);range.setEnd(node,t.trimEnd().length);
      const ink=range.getBoundingClientRect();return ink.width>0?ink:box;}catch(_){return box;}
    };
    /* And the number of an author stands after a name, not after the words of a sentence: a number on page 1 is a
       citation when the letters before it are found in the page's prose. Letters only: the extractor drops the
       superscripts. */
    const letters=value=>String(value||'').replace(/[^\p{L}]+/gu,'');
    const said=letters(prose&&prose.said),filed=letters(prose&&prose.filed),named=letters(prose&&prose.named),told=letters(prose&&prose.told);
    const inSentence=(i,apart)=>{
     // 16 letters are enough. They never take 64 pieces of text, except on a page made to send every number back to its start.
     let before='',words='',found=0;
     for(let j=i-1;j>=Math.max(0,i-64)&&found<16;j--){
      const piece=String(spans[j].textContent||'')+(newWord.has(spans[j+1])?' ':'');
      // Names set in small capitals are read as "s|omer": a word cut after its first letter begins with a capital.
      words=(/^\p{Ll}/u.test(words)?piece.replace(/(?<!\p{L})\p{Ll}$/u,first=>first.toUpperCase()):piece)+words;
      before=piece+before;found+=letters(piece).length;
     }
     before=FIG.repairLigatures(before); // as the extractor did: some fonts are read as "acƟons"
     const tail=letters(before).slice(-16);
     if(tail.length<4)return false;
     const [last='',second='']=(FIG.repairLigatures(words).match(WORDS)||[]).slice(-2).reverse(),inText=said.includes(tail),inNames=named.includes(tail);
     if(!apart){
      // What stands in the text and in a list of names too is an author the text names, unless it ends in a word of prose.
      if(inText&&(!inNames||isWord(last)))return true;
      if(told.includes(tail))return true;
      // The extractor can lose the thread of a page. A whole word of prose right before the number is enough then,
      // and in Korean, which has no capitals, the end of a sentence ("이끼는 자란다.¹").
      if(!inNames&&/(?:^|\s)["'(\u2018\u201c]?\p{Ll}[\p{Ll}'\u2019\u2010\u2011-]{2,}[^\p{L}\s]*\s*$|\p{Script=Hangul}\s?다\.\s*$/u.test(words))return true;
     }
     /* Prose found among the front matter has to end in words of prose here too, or the last author would pass. So has
        the text before a gap, and then no word may be joined to the number: "(ref. ¹²)", "in our work ¹⁴.", not "the ¹³C". */
     if(inNames||!(inText||filed.includes(tail)))return false;
     if(!isWord(last)&&!(inText?/^\p{Ll}/u.test(second):second.length>3&&isWord(second)))return false;
     const next=spans[i+1];
     return !(apart&&next&&/^\s*\p{L}/u.test(String(next.textContent||''))&&Math.abs(edge(next).left-edge(spans[i]).right)<edge(spans[i-1]).height*GAP);
    };
    for(let i=1;i<spans.length;i++){
     const sp=spans[i];
     const raw=String(sp.textContent||'').trim();
     if(!/^\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*$/.test(raw))continue;
     const r=sp.getBoundingClientRect();
     if(!(r.width>1&&r.height>1))continue;
     let prev=null,prevR=null;
     for(let j=i-1;j>=Math.max(0,i-4);j--){
      const cand=spans[j],cr=cand.getBoundingClientRect();
      if(!(cr.width>1&&cr.height>1))continue;
      const vOverlap=Math.min(cr.bottom,r.bottom)-Math.max(cr.top,r.top);
      if(vOverlap>=-cr.height*0.35&&r.left>=cr.right-cr.height*0.6&&r.left-cr.right<cr.height*1.4){
       prev=cand;prevR=cr;break;
      }
     }
     if(!prev||!prevR)continue;
     const isSup=(r.height<prevR.height*0.86)||(r.bottom<prevR.bottom-prevR.height*0.14);
     if(!isSup)continue;
     const prevText=String(prev.textContent||'');
     const nextText=spans[i+1]?String(spans[i+1].textContent||''):'';
     if(!FIG.isSafeSupContext(raw,prevText,maxNum,nextText))continue;
     if(pageNum===1&&!inSentence(i,edge(sp).left-edge(prev).right>prevR.height*GAP))continue;
     const nums=FIG.expandNumericList(raw,maxNum).filter(n=>byNum.has(n));
     if(!nums.length)continue;
     const b={
      left:((r.left-page.left)/page.width)*100,
      top:((r.top-page.top)/page.height)*100,
      width:(r.width/page.width)*100,
      height:(r.height/page.height)*100
     };
     if(overlaps(b))continue;
     seenRects.push(b);
     const refIds=nums.map(n=>byNum.get(n).id);
     out.push({...b,refIds,label:raw});
     if(pageNum>0){
      for(const id of refIds){
       const ref=byId.get(id);
       if(ref&&!ref.citedPages.includes(pageNum)){
        ref.citedPages.push(pageNum);
        ref.citedPages.sort((a,b_)=>a-b_);
        ref.citeCount=Math.max(ref.citeCount+1,ref.citedPages.length);
       }
      }
     }
    }
   }
   return out;
  }
  /* The prose of page n as the extractor read it: `said`, its sentences and captions, and `filed`, what it put
     aside with the names, addresses and dates, where the first lines of an abstract set beside them can end up.
     Prose is known by its words: in a list of names or an address nearly all of them begin with a capital. Such a
     list is `named`, wherever it was: the text names its authors too ("These authors contributed equally: …"). */
  function proseOfPage(structured,n){
   const paper=structured||{},said=[],named=[];
   const isProse=(text,least)=>{const words=(text.match(WORDS)||[]).filter(word=>word.length>=least);return words.filter(word=>/^\p{Lu}/u.test(word)).length*3<words.length*2;};
   const here=rows=>(rows||[]).filter(row=>row&&Number(row.page)+PAGE_BASE===n).map(row=>String(row.text||''));
   const proseIn=(texts,least)=>texts.filter(text=>isProse(text,least)||!named.push(text)).join(' ');
   // The back matter is read too: a list of abbreviations after the abstract makes the extractor file the whole introduction there.
   for(const section of paper.sections||[])for(const paragraph of section&&section.paragraphs||[])said.push(...here(paragraph.sentences));
   // The authors can be run into the first sentence of the abstract: "Mira Fenwick, Otto Brandel, Ines Calloway Mosses hold …".
   const aside=here(paper.skipped&&paper.skipped.other),NAME="\\p{Lu}[\\p{L}.'\u2019\u2010\u2011-]*",names=new RegExp(`^(?:${NAME}(?:\\s+${NAME})+\\s*[,;&]\\s*){2,}(?:${NAME}\\s+)*`,'u');
   const text=said.map(sentence=>sentence.replace(names,run=>{named.push(run);return '';}));
   // The small words count in the text, where a sentence can name an office or two, and not in the front matter: "Université de la Forêt".
   return {said:proseIn([...text,...here(paper.captions)],1),
           filed:proseIn(aside.flatMap(text=>text.split(/(?<=[.!?])\s+/)),4),
           // Korean has no capitals to tell a name by, but its sentences end in "다.", and names and addresses do not.
           told:aside.filter(text=>/다\./.test(text)).join(' '),
           named:named.join(' ')};
  }
  function drawFigureLinks(session,{force=false}={}){
   const items=allFigItems(session),refs=session.refs||[];
   if(session.destroyed||(!items.length&&!refs.length))return 0;
   const doc=viewerDoc(session.reader);
   if(!doc)return 0;
   injectViewerStyle(session,doc);
   const stamp=`${items.length}:${refs.length}`;
   if(force||session.lastLinkStamp!==stamp||!session.linkedLayers){
    clearFigureLinks(session);
    session.linkedLayers=new WeakMap();
    session.lastLinkStamp=stamp;
   }else{
    session.figLinks=(session.figLinks||[]).filter(n=>n&&n.isConnected);
   }
   /* The bibliography names other papers' figures and other papers' numbers, so it gets no links.
      A single floor was wrong for the papers that need it most: Nature and bioRxiv put Methods and
      Extended Data AFTER the references, so the body outlasts them, and the floor became Infinity —
      which painted links across the whole bibliography instead of none. The reference list is a BAND
      of pages, not a floor: the pages its own entries sit on, and nothing else. */
   const refPages=new Set();
   for(const r of refs){const n=Number(r.page);if(Number.isFinite(n)&&n>0)refPages.add(n);}
   const bodyPages=session.figBody&&session.figBody.size?session.figBody:null;
   // A page the body also speaks on is a page of the body: a reference list rarely shares one.
   if(bodyPages)for(const n of Array.from(refPages))if(bodyPages.has(n))refPages.delete(n);
   let drawn=0;
   for(const pageEl of Array.from(doc.querySelectorAll('.page[data-page-number]'))){
    const layer=pageEl.querySelector('.textLayer');
    if(!layer)continue;
    const pageNum=Number(pageEl.getAttribute('data-page-number'))||0;
    if(refPages.has(pageNum))continue;
    // Incremental: skip pages whose current textLayer is already stamped so scrolling never flickers links.
    if(session.linkedLayers.get(layer)===stamp)continue;
    for(const old of Array.from(pageEl.querySelectorAll(`[${FIG_LINK}],[${REF_LINK}]`)))try{old.remove();}catch(_){}
    let pageCount_=0;
    if(items.length){
     for(const box of mentionBoxes(doc,pageEl,layer,items)){
      const item=box.item;
      const link=doc.createElementNS(HTML,'div');
      link.setAttribute(FIG_LINK,String(item.number||0));
      link.setAttribute('data-sc-ra-fig-id',String(item.id||item.label));
      const snippet=item.text?item.text.slice(0,90)+(item.text.length>90?'…':''):'';
      link.setAttribute('title',`${item.label} · p.${item.page} (${t('클릭: 옆에 보기 · Shift+클릭: 크게 보기')})${snippet?' — '+snippet:''}`);
      link.style.cssText=`left:${box.left}%;top:${box.top}%;width:${box.width}%;height:${box.height}%;`;
      pageEl.appendChild(link);
      session.figLinks.push(link);
      pageCount_++;drawn++;
     }
    }
    if(refs.length){
     for(const box of citationBoxes(doc,pageEl,layer,refs,pageNum,pageNum===1?proseOfPage(session.structured,1):null)){
      const first=refs.find(r=>r.id===box.refIds[0]);
      const link=doc.createElementNS(HTML,'div');
      link.setAttribute(REF_LINK,box.refIds.join(','));
      link.setAttribute('data-sc-ra-ref-label',String(box.label||''));
      const tip=first?`${first.num?'['+first.num+'] ':''}${first.text.slice(0,110)}${box.refIds.length>1?` (+${box.refIds.length-1})`:''}`:t('참고문헌');
      link.setAttribute('title',tip);
      link.style.cssText=`left:${box.left}%;top:${box.top}%;width:${box.width}%;height:${box.height}%;`;
      pageEl.appendChild(link);
      session.figLinks.push(link);
      pageCount_++;drawn++;
     }
    }
    // Only stamp once the textLayer actually contains text nodes (so empty pre-render layers re-run once populated).
    if(pageCount_>0||String(layer.textContent||'').trim().length>10)session.linkedLayers.set(layer,stamp);
   }
   return drawn;
  }
  function wireFigureLinks(session){
   const doc=viewerDoc(session.reader);
   if(!doc||session.figClick)return;
   let down=null;
   session.figDown=event=>{
    down={x:Number(event.clientX)||0,y:Number(event.clientY)||0};
    const onRef=!!(event.target&&event.target.closest&&event.target.closest('['+REF_LINK+']'));
    if(!onRef&&session.citePop&&!session.citePop.hidden)closeCitationPopover(session);
   };
   on(session,doc,'pointerdown',session.figDown,true);
   /* Zotero's own PDF view listens for pointerup on the viewer's WINDOW and navigates the reader to
      whatever it finds under the pointer (reader.js: PDFView._init registers pointerdown/mousedown in
      the capture phase and pointerup in the bubble phase; _handlePointerUp calls navigate()). A bubble
      listener on the window is the LAST thing a pointerup reaches, so a capture listener on the
      document is the first: the press is answered here and the event is stopped, or the paper scrolls
      away to the figure's page before the click we were waiting for is ever dispatched. The click is
      still listened for, because a press that never became a pointerup (a pen, an assistive device)
      still has to work; whichever comes first does the work and the other is swallowed. */
   const act=event=>{
    try{
     if(down&&(Math.abs((Number(event.clientX)||0)-down.x)>5||Math.abs((Number(event.clientY)||0)-down.y)>5)){down=null;return;}
     down=null;
     try{const sel=doc.defaultView&&doc.defaultView.getSelection&&String(doc.defaultView.getSelection()||'').trim();if(sel)return;}catch(_){}
     const onLink=!!(event.target&&event.target.closest&&(event.target.closest('['+FIG_LINK+']')||event.target.closest('['+REF_LINK+']')));
     // One press, one answer: pointerup does it and the click that follows is swallowed, or the other way round.
     if(onLink&&Date.now()-(session.figActedAt||0)<700){stopIt(event);return;}
     if(onLink)session.figActedAt=Date.now();

     const figNode=event.target&&event.target.closest&&event.target.closest('['+FIG_LINK+']');
     if(figNode){
      const id=figNode.getAttribute('data-sc-ra-fig-id');
      const number=Number(figNode.getAttribute(FIG_LINK));
      const pool=allFigItems(session);
      const want=(id&&pool.find(f=>f.id===id))||pool.find(f=>f.kind==='figure'&&f.number===number)||pool.find(f=>f.number===number);
      if(!want)return;
      stopIt(event);
      closeCitationPopover(session);
      session.figFollow=false;
      paintFigureFollow(session);
      // Shift/Cmd/Ctrl+click pops the full-screen Lightbox immediately; plain click opens the Left Rail (Esc closes either!).
      if(event.shiftKey||event.metaKey||event.ctrlKey){
       session.figHeld=want;
       openLightbox(session,want);
       return;
      }
      // Pass focus directly so setFigureOpen draws the clicked figure once with zero double-render flash.
      setFigureOpen(session,true,{tab:'figures',focus:want});
      return;
     }

     const refNode=event.target&&event.target.closest&&event.target.closest('['+REF_LINK+']');
     if(refNode){
      const ids=String(refNode.getAttribute(REF_LINK)||'').split(',').filter(Boolean);
      if(!ids.length)return;
      stopIt(event);
      const label=refNode.getAttribute('data-sc-ra-ref-label')||'';
      let anchor=null;
      try{
       const nr=refNode.getBoundingClientRect();
       const fr=viewOf(session.reader)&&viewOf(session.reader)._iframe&&viewOf(session.reader)._iframe.getBoundingClientRect();
       if(nr&&fr)anchor={left:fr.left+nr.left,top:fr.top+nr.top,bottom:fr.top+nr.bottom,right:fr.left+nr.right};
       else if(nr)anchor=nr;
      }catch(_){}
      loadFigures(session).then(()=>{if(!session.destroyed)openCitationPopover(session,ids,label,anchor);}).catch(error=>log(error));
     }
    }catch(error){log(error);}
   };
   session.figClick=act;
   session.figUp=act;
   on(session,doc,'pointerup',session.figUp,true);
   on(session,doc,'click',session.figClick,true);
  }
  /* Taken for good: Zotero's handlers sit on the viewer's window, and an event that is merely
     defaulted-away still reaches them. */
  function stopIt(event){
   try{event.preventDefault&&event.preventDefault();}catch(_){}
   try{event.stopPropagation&&event.stopPropagation();}catch(_){}
   try{event.stopImmediatePropagation&&event.stopImmediatePropagation();}catch(_){}
  }
  function refreshFigureLinks(session){
   if(session.destroyed)return;
   loadFigures(session).then(()=>{
    if(session.destroyed)return;
    wireFigureLinks(session);
    drawFigureLinks(session);
   }).catch(error=>log(error));
  }
  function buildFigurePane(session){
   const doc=session.doc,fig=session.fig={};
   session.figTab='figures';
   const root_=el(doc,'aside',{'class':'sc-fig','data-sc-ra':'1','aria-label':t('그림·참고문헌 레일'),hidden:true});
   fig.root=root_;
   /* Keep button order in .sc-fig-head: [0]=prev, [1]=next, ..., [last]=close (contract for existing tests). */
   const head=group(el(doc,'header',{'class':'sc-fig-head'},root_));
   fig.prev=button(session,head,{title:'이전 그림',iconName:'prev',cls:'sc-ra-icon',mark:'view',onClick:()=>stepFigureBy(session,-1)});
   const name=el(doc,'div',{'class':'sc-fig-name'},head);
   fig.label=el(doc,'strong',{'class':'sc-fig-label',text:t('그림·표')},name);
   fig.where=el(doc,'span',{'class':'sc-fig-where'},name);
   fig.next=button(session,head,{title:'다음 그림',iconName:'next',cls:'sc-ra-icon',mark:'view',onClick:()=>stepFigureBy(session,1)});
   fig.follow=button(session,head,{title:'본문을 따라 그림이 바뀝니다',iconName:'list',cls:'sc-ra-icon',mark:'view',onClick:()=>{
    session.figFollow=session.figFollow===false;
    figState().follow=session.figFollow;persistUI();
    paintFigureFollow(session);
    if(session.figFollow!==false){const want=figureHere(session);if(want)showFigure(session,want);}
   }});
   button(session,head,{title:'그림 창 닫기',iconName:'close',cls:'sc-ra-icon',mark:'view',onClick:()=>setFigureOpen(session,false)});

   const nav=group(el(doc,'div',{'class':'sc-fig-nav'},root_));
   const tabs=el(doc,'nav',{'class':'sc-fig-tabs',role:'tablist','aria-label':t('그림·참고문헌 레일')},nav);
   fig.tabs={};fig.tabBadges={};
   for(const[id,label]of [['figures','그림·표'],['refs','참고문헌'],['outline','목차']]){
    const b=el(doc,'button',{type:'button',role:'tab','class':'sc-fig-tab','data-safe':'view','data-fig-tab':id,'aria-selected':String(id==='figures')},tabs);
    el(doc,'span',{'class':'sc-fig-tab-text',text:t(label)},b);
    fig.tabBadges[id]=el(doc,'span',{'class':'sc-ra-badge',hidden:true},b);
    fig.tabs[id]=b;
    b.addEventListener('click',()=>{session.figTab=id;paintFigureTab(session);renderNavigatorTab(session,{scrollActive:id==='outline'});});
   }
   const searchWrap=el(doc,'div',{'class':'sc-fig-search-wrap'},nav);
   fig.search=el(doc,'input',{type:'text','class':'sc-fig-search',placeholder:t('그림·표 캡션 검색…'),'aria-label':t('그림·표 캡션 검색…')},searchWrap);
   fig.searchClear=el(doc,'button',{type:'button','class':'sc-fig-search-clear','data-safe':'view','aria-label':t('검색 지우기'),title:t('검색 지우기'),text:'×',hidden:true},searchWrap);
   fig.searchClear.addEventListener('click',()=>{
    fig.search.value='';syncFigureSearchClear(session);renderNavigatorTab(session);
    try{fig.search.focus();}catch(_){}
   });
   fig.search.addEventListener('input',()=>{
    syncFigureSearchClear(session);
    const win=doc.defaultView;
    if(session.searchTimer)try{win.clearTimeout(session.searchTimer);}catch(_){}
    if(win&&win.setTimeout)session.searchTimer=win.setTimeout(()=>{session.searchTimer=null;if(!session.destroyed)renderNavigatorTab(session);},75);
    else renderNavigatorTab(session);
   });
   fig.returnBar=el(doc,'div',{'class':'sc-fig-return',hidden:true},root_);
   fig.returnBtn=button(session,fig.returnBar,{label:'읽던 쪽으로',iconName:'prev',cls:'sc-ra-link sc-fig-return-go',mark:'view',onClick:()=>{
    const back=session.returnPage;setReturnPage(session,0);if(back)goToPage(session,back);
   }});
   button(session,fig.returnBar,{title:'돌아가기 닫기',iconName:'close',cls:'sc-ra-icon',mark:'view',onClick:()=>setReturnPage(session,0)});

   fig.body=el(doc,'div',{'class':'sc-fig-body'},root_);
   fig.panes={};

   const figPane=fig.panes.figures=el(doc,'div',{'class':'sc-fig-pane','data-fig-pane':'figures'},fig.body);
   fig.activeCard=el(doc,'section',{'class':'sc-fig-active',hidden:true},figPane);
   const stage=el(doc,'div',{'class':'sc-fig-stage',title:t('확대 모달')},fig.activeCard);
   fig.canvas=el(doc,'canvas',{'class':'sc-fig-canvas'},stage);
   el(doc,'span',{'class':'sc-fig-zoom-hint','aria-hidden':'true',text:t('크게 보기')},stage);
   stage.addEventListener('click',()=>{if(session.figHeld)openLightbox(session,session.figHeld);});
   fig.note=el(doc,'p',{'class':'sc-ra-note sc-fig-note',hidden:true},fig.activeCard);
   const activeActs=el(doc,'div',{'class':'sc-fig-active-actions'},fig.activeCard);
   button(session,activeActs,{label:'확대 모달',iconName:'expand2',cls:'sc-ra-link',mark:'view',onClick:()=>{if(session.figHeld)openLightbox(session,session.figHeld);}});
   fig.activePin=button(session,activeActs,{label:'분할 고정',iconName:'pin',cls:'sc-ra-link',mark:'view',onClick:()=>{if(session.figHeld)togglePin(session,session.figHeld);}});
   button(session,activeActs,{label:'페이지 이동',cls:'sc-ra-link',mark:'view',onClick:()=>{if(session.figHeld)jumpWithReturn(session,session.figHeld.page);}});
   fig.caption=el(doc,'p',{'class':'sc-fig-caption',hidden:true},fig.activeCard);
   fig.gallery=el(doc,'div',{'class':'sc-fig-gallery'},figPane);

   fig.panes.refs=el(doc,'div',{'class':'sc-fig-pane','data-fig-pane':'refs',hidden:true},fig.body);
   fig.refsHost=fig.panes.refs;

   fig.panes.outline=el(doc,'div',{'class':'sc-fig-pane','data-fig-pane':'outline',hidden:true},fig.body);
   fig.outlineHost=fig.panes.outline;

   fig.resizer=group(el(doc,'div',{'class':'sc-fig-resizer',role:'separator','aria-orientation':'vertical','aria-label':t('그림 창 너비 조절'),title:t('끌어서 그림 창 너비 조절'),tabindex:'-1'},root_));
   wireFigureResizer(session);
   paintFigureFollow(session);
   paintFigureTab(session);
   return root_;
  }
  function wireFigureResizer(session){
   const handle=session.fig.resizer,doc=session.doc,win=doc.defaultView;
   let from=0,width=0,id=null,rafId=0,pendingW=null;
   const flush=()=>{
    rafId=0;if(id===null||pendingW===null)return;
    figState().width=pendingW;pendingW=null;
    applyFigureLayout(session);
   };
   const move=event=>{
    if(id===null)return;
    pendingW=Math.round(Math.min(Math.max(FIG_MIN,figMaxWidth(session)),Math.max(FIG_MIN,width+(Number(event.clientX)-from))));
    if(win&&typeof win.requestAnimationFrame==='function'){if(!rafId)rafId=win.requestAnimationFrame(flush);}
    else flush();
   };
   const end=()=>{
    if(id===null)return;
    if(rafId&&win&&typeof win.cancelAnimationFrame==='function')try{win.cancelAnimationFrame(rafId);}catch(_){}
    if(pendingW!==null)flush();
    try{handle.releasePointerCapture(id);}catch(_){}
    id=null;
    setDragging(session,false);
    applyFigureLayout(session,{forceSettle:true});
    persistUI();
    drawHeldFigure(session);
   };
   handle.addEventListener('pointerdown',event=>{
    if(id!==null)return;
    id=event.pointerId;from=Number(event.clientX);width=figWidth(session);
    setDragging(session,true);
    try{handle.setPointerCapture(id);}catch(_){}
    event.preventDefault();
   });
   handle.addEventListener('pointermove',move);
   for(const name of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(name,end);
   on(session,doc.defaultView,'blur',end);
   handle.addEventListener('keydown',event=>{
    const step=event.key==='ArrowLeft'?-24:event.key==='ArrowRight'?24:0;
    if(!step)return;
    event.preventDefault();
    figState().width=Math.round(Math.min(Math.max(FIG_MIN,figMaxWidth(session)),Math.max(FIG_MIN,figWidth(session)+step)));
    applyFigureLayout(session,{forceSettle:true});persistUI();drawHeldFigure(session);
   });
  }
  /* Opening and closing slide: the panel comes in from the right edge as the view's edge moves left with it,
     like a sliding door, and goes back the same way. Reduced motion or a hidden document: no slide (a CSS
     transition on a hidden Gecko document freezes at 0% with the panel off-screen). */
  const SLIDE_MS=240,SLIDE_EASE='cubic-bezier(.2,.8,.2,1)';
  const SLIDE_PROPS=`inset-inline-end ${SLIDE_MS}ms ${SLIDE_EASE}, margin-inline-end ${SLIDE_MS}ms ${SLIDE_EASE}, margin-inline-start ${SLIDE_MS}ms ${SLIDE_EASE}, margin-bottom ${SLIDE_MS}ms ${SLIDE_EASE}, width ${SLIDE_MS}ms ${SLIDE_EASE}, max-width ${SLIDE_MS}ms ${SLIDE_EASE}`;
  const reducedMotion=session=>{try{if(session.doc&&session.doc.hidden)return true;const w=session.doc.defaultView;return typeof w.matchMedia!=='function'||!!w.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch(_){return true;}};
  function slidePanel(session,root_,moving){
   const tm=layoutTimers(session),rtl=(()=>{try{return (session.doc.documentElement.getAttribute('dir')||'ltr')==='rtl';}catch(_){return false;}})();
   const away=`translateX(${rtl?'-':''}100%)`;
   if(session.slideHide){clearLayoutHandle(session.slideHide);session.slideHide=null;}
   if(session.open){
    const wasHidden=root_.hidden;root_.hidden=false;
    if(moving&&wasHidden){
     root_.style.transition='none';root_.style.transform=away;
     void root_.getBoundingClientRect();
     root_.style.transition=`transform ${SLIDE_MS}ms ${SLIDE_EASE}`;root_.style.transform='';
    }
    else{try{root_.style.removeProperty('transition');}catch(_){}root_.style.transform='';}
   }
   else if(moving&&!root_.hidden&&tm){
    root_.style.transition=`transform ${SLIDE_MS}ms ${SLIDE_EASE}`;root_.style.transform=away;
    session.slideHide={clear:tm.clear,id:tm.set(()=>{session.slideHide=null;if(!session.open){root_.hidden=true;root_.style.transform='';}},SLIDE_MS)};
   }
   else{try{root_.style.removeProperty('transition');}catch(_){}root_.hidden=true;root_.style.transform='';}
  }
  function clearSlide(session){
   const tm=layoutTimers(session);if(!tm)return;
   if(session.slideClear)clearLayoutHandle(session.slideClear);
   session.slideClear={clear:tm.clear,id:tm.set(()=>{session.slideClear=null;
    for(const node of viewContainers(session))try{node.style.removeProperty('transition');}catch(_){}
    try{session.ui.root.style.removeProperty('transition');}catch(_){}
    try{session.fig&&session.fig.root&&session.fig.root.style.removeProperty('transition');}catch(_){}
   },SLIDE_MS+60)};
  }
  const reportLines={};
  function writeReport(session,key,line){
   try{
    if(guard||session.probing)return;
    reportLines[key]=line;
    const text=Object.keys(reportLines).sort().map(k=>reportLines[k]).join('\n')+'\n';
    const where=Z.DataDirectory.dir+'/style-custom-reader-layout.txt';
    Promise.resolve(Z.File.putContentsAsync(where,text)).catch(error=>log(error));
   }catch(error){log(error);}
  }
  function checkColumn(session,w){
   try{
    const total=docWidth(session),nodes=viewContainers(session),view=session.doc.defaultView;
    const rows=nodes.map(node=>{try{const r=node.getBoundingClientRect(),cs=view.getComputedStyle(node);return `${node.id?'#'+node.id:'.'+String(node.className||'').split(/\s+/)[0]} right=${Math.round(r.right)} w=${Math.round(r.width)} pos=${cs.position} inset=${node.style.getPropertyValue('inset-inline-end')||'-'}/${cs.insetInlineEnd||cs.right} disp=${cs.display}`;}catch(error){return `${node.id?'#'+node.id:'.'+String(node.className||'')} unmeasurable`;}});
    rows.push(`room=${viewRoom(session)}`);
    try{const v=waive(coreOf(session.reader)&&coreOf(session.reader)._primaryView),c=v&&v._container;
     if(c){const r=c.getBoundingClientRect();rows.push(`container right=${Math.round(r.right)} w=${Math.round(r.width)} client=${Math.round(c.clientWidth)}`);}}catch(_){}
    let frame=null,pageNote='',scale='';
    try{const core=coreOf(session.reader),v=core&&waive(core._primaryView),fr=v&&v._iframe;if(fr){frame=fr.getBoundingClientRect();
     const app=waive(waive(fr.contentWindow).PDFViewerApplication),pv=app&&waive(app.pdfViewer),c=pv&&waive(pv.container);
     if(pv){scale=`${pv.currentScaleValue}`;const pg=c&&c.querySelector('.page');
      let pinned='';try{pinned=` docEl=${String(waive(fr.contentDocument).documentElement.style.width||'-')}`;}catch(_){}
      if(pg){const r=pg.getBoundingClientRect();pageNote=` page=${Math.round(frame.left+r.left)}..${Math.round(frame.left+r.right)} inner=${Math.round(c.clientWidth)} scrollW=${Math.round(c.scrollWidth)} scroll=${Math.round(c.scrollLeft)}${pinned}`;}
      else pageNote=pinned;}}}catch(_){}
    if(frame)rows.push(`iframe right=${Math.round(frame.right)} w=${Math.round(frame.width)} style.w=${(()=>{try{return waive(coreOf(session.reader)._primaryView)._iframe.style.width||'-';}catch(_){return '?';}})()} zoom=${scale}${pageNote}`);
    const reaches=node=>{try{const r=node.getBoundingClientRect();return r.width>0&&r.right>total-w+2;}catch(_){return false;}};
    const under=!nodes.length||nodes.some(reaches)||!!(frame&&frame.width>0&&frame.right>total-w+2);
    const line=`${new Date().toISOString()} ${under?'UNDER':'beside'} total=${Math.round(total)} panel=${w} way=${session.pushWay||'none'} ${rows.join(' | ')||'no view container'}`;
    const key=line.replace(/^\S+ /,'');
    if(session.columnReport!==key){session.columnReport=key;Z.Prefs.set('extensions.style-custom.readerColumnLast',line,true);}
    writeReport(session,'layout',line);
    if(under&&w>0&&!session.pushRetry){
     session.pushRetry=true;
     const tried=session.pushWay;
     session.pushWay=PUSH_WAYS[(Math.max(0,PUSH_WAYS.findIndex(way=>way.name===tried))+1)%PUSH_WAYS.length].name;
     for(const node of nodes)if(node.style)try{node.style.removeProperty('transition');}catch(_){}
     if(pushViews(session,w))refit(session,20);
     view.setTimeout(()=>{session.pushRetry=false;if(!session.destroyed&&session.open)checkColumn(session,occupied(session));},300);
    }else if(!under)session.pushRetry=false;
   }catch(_){}
  }
  function refit(session,delay=0){
   const tm=layoutTimers(session);if(!tm)return;
   tm.set(()=>{if(!session.destroyed)refitNow(session);},delay);
  }
  function refitNow(session){
   if(session.destroyed)return false;
   let didNamed=false;
   const core=coreOf(session.reader);
   for(const view of [core&&core._primaryView,core&&core._secondaryView]){
    try{
     const w=view&&view._iframeWindow;if(!w)continue;
     let outer=0;
     try{const v=waive(view);
      /* Clear any stale inline PIXEL width pin so reader.css width:100% tracks the container, while
         never stripping height:100% from pdf_view_PDFView (which sets height:100% inline only). */
      if(v._iframe&&v._iframe.style){
       const sw=String(v._iframe.style.width||'');
       if(/^\d+(?:\.\d+)?px$/i.test(sw))try{v._iframe.style.removeProperty('width');}catch(_){}
       const sh=String(v._iframe.style.height||'');
       if(typeof v._resizeIframeImmediate==='function'&&/^\d+(?:\.\d+)?px$/i.test(sh))try{v._iframe.style.removeProperty('height');}catch(_){}
      }
      if(typeof v._resizeIframeImmediate==='function'&&v._iframe&&v._container)v._resizeIframeImmediate();
      if(v._iframe&&v._iframe.getBoundingClientRect){const r=v._iframe.getBoundingClientRect();if(r&&r.width>0)outer=r.width;}
     }catch(error){log(error);}
     if(!(outer>0))outer=viewRoom(session);
     if(typeof w.dispatchEvent==='function'&&w.Event)w.dispatchEvent(new w.Event('resize'));
     const app=waive(waive(w).PDFViewerApplication),pv=app&&waive(app.pdfViewer);
     const scale=pv&&pv.currentScaleValue;
     if(typeof scale==='string'&&LIVE_NAMED_ZOOM.test(scale)){applyNamedScale(pv,scale,outer);didNamed=true;}
    }catch(error){log(error);}
   }
   return didNamed;
  }
  function setCollapsed(session,collapsed,{remember=true}={}){
   session.collapsed=!!collapsed;applyLayout(session);
   if(!collapsed&&session.autoFolded)say(session,t('창이 좁아 접어 두었습니다. 창을 넓히면 다시 펼쳐집니다.'));
   if(remember&&!session.probing){uiState().collapsed=session.collapsed;persistUI();}
  }
  function wireResizer(session){
   const handle=session.ui.resizer,doc=session.doc,win=doc.defaultView;
   const setWidth=(w,save)=>{
    const max=maxPanelWidth(session);
    uiState().width=Math.round(Math.min(Math.max(MIN_WIDTH,max),Math.max(MIN_WIDTH,w)));
    handle.setAttribute('aria-valuenow',String(uiState().width));applyLayout(session,{forceSettle:save});
    if(save)persistUI();
   };
   let drag=null,rafId=0,pendingW=null;
   const flush=()=>{rafId=0;if(!drag||pendingW===null)return;const w=pendingW;pendingW=null;setWidth(w,false);};
   handle.addEventListener('pointerdown',event=>{
    if(event.button!==undefined&&event.button!==0)return;
    drag={x:event.clientX,width:panelWidth(session),pointer:event.pointerId};
    setDragging(session,true);
    try{handle.setPointerCapture(event.pointerId);}catch(_){}
    event.preventDefault&&event.preventDefault();
   });
   handle.addEventListener('pointermove',event=>{
    if(!drag)return;
    const ltr=(doc.documentElement.getAttribute('dir')||'ltr')!=='rtl';
    pendingW=drag.width+(ltr?drag.x-event.clientX:event.clientX-drag.x);
    if(win&&typeof win.requestAnimationFrame==='function'){if(!rafId)rafId=win.requestAnimationFrame(flush);}
    else flush();
   });
   // A drag ends on release, on a cancelled pointer, when the capture is lost (another window, a menu), when the
   // window loses focus, and when the panel goes: never a drag that keeps resizing on the next move.
   const end=()=>{
    if(!drag)return;
    if(rafId&&win&&typeof win.cancelAnimationFrame==='function')try{win.cancelAnimationFrame(rafId);}catch(_){}
    if(pendingW!==null)flush();
    const id=drag.pointer;drag=null;
    try{if(id!==undefined&&handle.hasPointerCapture&&handle.hasPointerCapture(id))handle.releasePointerCapture(id);}catch(_){}
    setDragging(session,false);
    applyLayout(session,undefined,{forceSettle:true});
    persistUI();
   };
   for(const name of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(name,end);
   session.onBlur=end;on(session,doc.defaultView,'blur',session.onBlur);
   session.endDrag=end;
   handle.addEventListener('keydown',event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();setWidth(panelWidth(session)+(event.key==='ArrowLeft'?16:-16),true);}});
  }
  /* The chosen item in a segmented row or the tab bar is a white pill that slides to it, the way the reader
     asked for on 2026-10-11. The pill is one element per track, placed from the DOM: a track that cannot be
     measured yet (a panel that is not on screen) keeps data-ind off, and the CSS paints the chosen button
     itself instead, so the choice is always visible. */
  const INDICATOR='sc-ra-ind';
  function slideIndicator(track){
   try{
    if(!track||!track.isConnected)return;
    const doc=track.ownerDocument;
    let pill=track.firstElementChild&&track.firstElementChild.classList.contains(INDICATOR)?track.firstElementChild:track.querySelector(':scope > .'+INDICATOR);
    if(!pill){pill=doc.createElementNS('http://www.w3.org/1999/xhtml','span');pill.className=INDICATOR;pill.setAttribute('aria-hidden','true');track.insertBefore(pill,track.firstChild);}
    const chosen=track.querySelector('[aria-pressed="true"],[aria-selected="true"]');
    const box=track.getBoundingClientRect(),mark=chosen&&chosen.getBoundingClientRect();
    if(!chosen||!mark||!(mark.width>0)||!(box.width>0)){track.removeAttribute('data-ind');pill.hidden=true;return;}
    const rtl=(()=>{try{return doc.defaultView.getComputedStyle(track).direction==='rtl';}catch(_){return false;}})();
    const offset=rtl?box.right-mark.right:mark.left-box.left;
    pill.hidden=false;
    track.style.setProperty('--sc-ind-w',Math.round(mark.width)+'px');
    track.style.setProperty('--sc-ind-x',(rtl?-1:1)*Math.round(offset)+'px');
    track.setAttribute('data-ind','on');
   }catch(error){log(error);}
  }
  /* Every track in the panel, after anything that may have moved one: a choice, a new width, a redrawn card. */
  function slideAll(session){
   const root_=session&&session.ui&&session.ui.root;if(!root_)return;
   for(const track of root_.querySelectorAll('.sc-ra-seg,.sc-ra-tabs'))slideIndicator(track);
  }
  function setOpen(session,open,{remember=true}={}){
   session.open=!!open;
   if(session.open)paintTab(session,validTab(session.tab||uiState().tab));
   applyLayout(session);
   // The toolbar button may belong to a toolbar that was redrawn since: never let it stop the panel from opening.
   try{if(session.toolbarState)session.toolbarState.panel.setAttribute('aria-pressed',String(session.open));}catch(_){session.toolbarState=null;}
   if(remember&&!session.probing){uiState().open=session.open;persistUI();}
   if(session.open){showTab(session,validTab(session.tab||uiState().tab));ensureReady(session);ensureVoices(session);slideAll(session);}
  }
  function paintTab(session,id){
   for(const[name,pane]of Object.entries(session.ui.panes))pane.hidden=name!==id;
   for(const[name,t_]of Object.entries(session.ui.tabs))t_.button.setAttribute('aria-selected',String(name===id));
   slideIndicator(session.ui.tabs[id]&&session.ui.tabs[id].button.parentNode);
   tabstops(session);
  }
  function showTab(session,id){
   id=validTab(id);session.tab=id;
   if(!session.probing){uiState().tab=id;persistUI();}
   paintTab(session,id);
   if(id==='translate')prepareTranslate(session);
   // The summary shown is the one for the settings now (another model or language may have been chosen meanwhile).
   if(id==='ask'&&session.loaded)renderSummary(session);
   if(id==='listen'){session.scrolledAt=0;markCurrent(session);}
  }
  async function ensureReady(session){
   if(session.ready||session.destroyed)return;
   session.ready=true;
   try{
    await loadData(session);
    if(session.destroyed)return;
    session.loaded=true;
    renderSummary(session);renderChat(session,{scroll:'bottom'});renderPlayer(session);renderTranscript(session);
    // Translations already made for this paper are shown without asking for anything.
    if(session.tab==='translate'&&session.open)prepareTranslate(session);
   }catch(error){log(error);}
  }

  /* ---- sessions per reader ------------------------------------------------- */
  const ACTIVITY=['pointermove','pointerdown','keydown','wheel'];
  /* Every listener on the reader's documents and window goes through on() and is removed by off() with the same
     function and the same capture flag. The capture flag is always a plain boolean: the viewer documents are reached
     through Zotero's waived _internalReader, so they are content, and a chrome options object such as
     {capture:true,passive:true} cannot be read there (it registered as capture=false, and removing it with
     capture=true left four activity listeners behind in the live check). Firefox already treats wheel listeners
     on a document as passive. */
  function on(session,target,type,fn,capture=false){
   if(!target||typeof fn!=='function')return;
   try{target.addEventListener(type,fn,!!capture);}catch(error){log(error);return;}
   (session.listening||(session.listening=[])).push({target,type,fn,capture:!!capture});
  }
  function off(session,target=null){
   session.listening=(session.listening||[]).filter(r=>{
    if(target&&r.target!==target)return true;
    try{r.target.removeEventListener(r.type,r.fn,r.capture);}catch(_){}
    return false;
   });
  }
  /* The viewer document is replaced when the reader reloads the file: listeners and the render watch follow it. */
  function attachViewer(session){
   const vdoc=viewerDoc(session.reader),second=viewerDoc(session.reader,'secondary');
   if(vdoc!==session.vdoc){
    detachPrimary(session);
    if(vdoc){
     session.onDbl=session.onDbl||(event=>onDoubleClick(session,event,'primary'));
     on(session,vdoc,'dblclick',session.onDbl,true);
     for(const name of ACTIVITY)on(session,vdoc,name,session.onActivity,true);
     if(session.onShortcut)on(session,vdoc,'keydown',session.onShortcut,true);
     if(session.onKey)on(session,vdoc,'keydown',session.onKey,true);
     session.vdoc=vdoc;session.marks=[];
     watchRendering(session);
     /* The links were drawn from pagerendered but wired from a single timer 1.5 s after the session
        was ready. A viewer that finishes loading after that — a background tab, a cold start, a PDF
        that asked for a password, a reload — got the underlines and no listener, so every one of them
        was dead. detachPrimary clears the listener with the old document, so this is where it belongs:
        wherever a viewer document appears, its links are wired to it. */
     try{wireFigureLinks(session);}catch(error){log(error);}
     if(session.figures&&session.figures.length)try{drawFigureLinks(session);}catch(error){log(error);}
    }
   }
   // The second pane of a split view takes the same gesture.
   if(second!==session.vdoc2){
    detachSecondary(session);
    if(second&&second!==vdoc){
     session.onDbl2=session.onDbl2||(event=>onDoubleClick(session,event,'secondary'));
     on(session,second,'dblclick',session.onDbl2,true);
     for(const name of ACTIVITY)on(session,second,name,session.onActivity,true);
     if(session.onShortcut)on(session,second,'keydown',session.onShortcut,true);
     if(session.onKey)on(session,second,'keydown',session.onKey,true);
     session.vdoc2=second;
     // The second pane draws its own pages: hidden line numbers follow it there too.
     try{
      const vwin2=viewerWindow(session.reader,'secondary');
      const bus2=vwin2&&vwin2.PDFViewerApplication&&vwin2.PDFViewerApplication.eventBus;
      if(bus2&&typeof bus2.on==='function'){
       const raw2=coreOf(session.reader)?._secondaryView?._iframeWindow;
       const fn2=contentFunction(()=>{try{if(lineNumsHidden())paintLineNumbers(session).catch(log);}catch(error){log(error);}},raw2);
       bus2.on('pagerendered',fn2);session.renderWatch2={bus:bus2,fn:fn2};
      }
     }catch(error){log(error);}
     if(lineNumsHidden())paintLineNumbers(session).catch(log);
    }
   }
  }
  function detachPrimary(session){
   const vdoc=session.vdoc;session.vdoc=null;unwatchRendering(session);
   try{clearFigureLinks(session);clearViewerStyle(session);}catch(_){}
   session.figClick=null;session.figDown=null;session.figUp=null;session.figActedAt=0;
   if(!vdoc)return;
   off(session,vdoc);
  }
  function detachSecondary(session){
   const w=session.renderWatch2;session.renderWatch2=null;
   if(w)try{w.bus.off('pagerendered',w.fn);}catch(_){}
   const vdoc=session.vdoc2;session.vdoc2=null;if(!vdoc)return;
   off(session,vdoc);
  }
  function detachViewer(session){detachPrimary(session);detachSecondary(session);}
  /* probe: a session the live self-check made for itself (never saves). quiet: made by a check on the user's reader;
     an ordinary session afterwards, but its first look at the cache touches no file time (probing until released). */
  function createSession(reader,{probe=false,quiet=false}={}){
   const doc=reader._iframeWindow&&reader._iframeWindow.document;if(!doc||!doc.documentElement)return null;
   const attachment=attachmentOf(reader);if(!attachment)return null;
   const session={probing:probe||quiet,noSave:probe,reader,doc,id:++sequence,name:attachment.libraryID+'-'+attachment.key,menus:new Set(),filters:{captions:false,references:false},tab:validTab(uiState().tab),open:false,collapsed:uiState().collapsed===true,destroyed:false,marks:[],pins:[],figToken:0,pinToken:0,lbToken:0,data:{v:1,summary:{},chat:[],tr:{}},ready:false};
   buildPanel(session);
   const host=doc.body||doc.documentElement;
   host.appendChild(session.ui.root);
   session.figFollow=figState().follow!==false;
   host.appendChild(buildFigurePane(session));
   host.appendChild(buildPinDrawer(session));
   host.appendChild(buildLightbox(session));
   host.appendChild(buildCitationPopover(session));
   stylesheet().then(css=>{if(session.destroyed||!css)return;const style=doc.createElementNS(HTML,'style');style.setAttribute('data-sc-ra-style','1');style.textContent=css;(doc.head||doc.documentElement).appendChild(style);session.style=style;});
   // Let the panel know the reader's pointer activity, so listening is credited only when the person is not already being counted.
   session.onActivity=()=>{session.lastActivity=Date.now();if(session.open&&session.tab==='translate')scheduleFollow(session);if(session.figOpen)scheduleFigure(session);};
   for(const name of ACTIVITY)on(session,doc,name,session.onActivity,true);
   session.onShortcut=event=>onShortcut(session,event);
   on(session,doc,'keydown',session.onShortcut,true);
   attachViewer(session);
   watchContainerResize(session);
   // Any window or Zotero right-pane resize updates our panels AND responsively refits & centres the PDF.
   session.onResize=()=>{
    try{syncSidebarOffset(session);}catch(_){}
    try{fitLightboxCanvasSize(session);}catch(_){}
    try{repositionCitationPopover(session);}catch(_){}
    if(session.figOpen||hasPins(session))applyFigureLayout(session);
    else if(session.open)applyLayout(session,undefined,{forceSettle:true});
    else{
     const room=viewRoom(session);
     if(room>0&&room!==session.lastRoom){
      const shrank=(session.lastRoom||0)>0&&room<session.lastRoom;
      session.lastRoom=room;
      if(shrank&&!session.zoomAdjusted)try{noteZoom(session);}catch(_){}
      session.fitPending=true;
      settleLater(session,shrank,false);
     }
    }
   };
   on(session,doc.defaultView,'resize',session.onResize);
   session.say=(m,e)=>say(session,m,e);
   session.onProgress=()=>showReading(session);
   sessions.set(reader,session);
   ensureReady(session).then(()=>{
    if(session.destroyed||session.noSave)return;
    try{const win=session.doc.defaultView;session.figLinkTimer=win.setTimeout(()=>{session.figLinkTimer=null;refreshFigureLinks(session);},LINKS_AFTER);}catch(error){log(error);}
    const want=uiState().open===true||(uiState().open===undefined&&setting('aiSummaryOnOpen',false)===true);
    if(want&&!session.open)setOpen(session,true,{remember:false});
   });
   return session;
  }
  function destroySession(session){
   if(session.destroyed)return;
   session.destroyed=true;sessions.delete(session.reader);
   try{session.player&&session.player.destroy();}catch(_){}
   for(const tok of [session.chatToken,session.summaryToken])try{tok&&tok.cancel();}catch(_){}
   try{session.tr&&session.tr.service.cancel();}catch(_){}
   if(session.followTimer)try{session.doc.defaultView.clearTimeout(session.followTimer);}catch(_){}session.followTimer=null;
   if(session.keepTimer)try{clearTimeout(session.keepTimer);}catch(_){}session.keepTimer=null;
   if(session.bakeTimer)try{session.doc.defaultView.clearTimeout(session.bakeTimer);}catch(_){}session.bakeTimer=null;
   if(session.roTimer)try{session.doc.defaultView.clearTimeout(session.roTimer);}catch(_){}session.roTimer=null;
   if(session.settleTimers)for(const entry of session.settleTimers)clearLayoutHandle(entry);
   session.settleTimers=null;
   if(session.slideHide){clearLayoutHandle(session.slideHide);session.slideHide=null;}
   if(session.figSlideHide){clearLayoutHandle(session.figSlideHide);session.figSlideHide=null;}
   if(session.slideClear){clearLayoutHandle(session.slideClear);session.slideClear=null;}
   if(session.lbZoomTimer){clearLayoutHandle(session.lbZoomTimer);session.lbZoomTimer=null;}
   if(session.prewarmTimer)try{session.doc.defaultView.clearTimeout(session.prewarmTimer);}catch(_){}session.prewarmTimer=null;
   if(session.searchTimer)try{session.doc.defaultView.clearTimeout(session.searchTimer);}catch(_){}session.searchTimer=null;
   try{setDragging(session,false);}catch(_){}
   try{clearPageCanvasCache(session);}catch(_){}
   if(session.figTimer)try{session.doc.defaultView.clearTimeout(session.figTimer);}catch(_){}session.figTimer=null;
   if(session.figLinkTimer)try{session.doc.defaultView.clearTimeout(session.figLinkTimer);}catch(_){}session.figLinkTimer=null;
   try{session.resizeObserver&&session.resizeObserver.disconnect();}catch(_){}session.resizeObserver=null;
   try{session.bodyObserver&&session.bodyObserver.disconnect();}catch(_){}session.bodyObserver=null;
   try{session.thumbObserver&&session.thumbObserver.disconnect();}catch(_){}session.thumbObserver=null;
   if(session.thumbCache)session.thumbCache.clear();
   if(session.thumbQueue)session.thumbQueue.length=0;
   try{clearFigureLinks(session);clearViewerStyle(session);}catch(_){}
   try{session.figOpen=false;session.pins=[];applyFigureLayout(session);}catch(_){}
   try{session.fig&&session.fig.root&&session.fig.root.remove();}catch(_){}
   try{session.pin&&session.pin.root&&session.pin.root.remove();}catch(_){}
   try{session.lb&&session.lb.root&&session.lb.root.remove();}catch(_){}
   try{session.citePop&&session.citePop.remove();}catch(_){}
   if(!session.noSave)try{saveNow(session);}catch(_){}
   clearHighlight(session);
   try{session.open=false;applyLayout(session);}catch(_){}
   try{session.ui.root.remove();}catch(_){}try{session.style&&session.style.remove();}catch(_){}
   try{session.endDrag&&session.endDrag();}catch(_){}
   detachViewer(session);
   off(session);          // everything else on the reader's document and window: click, keydown, activity, resize, blur
   try{if(session.saveTimer)session.doc.defaultView.clearTimeout(session.saveTimer);if(session.sayTimer)session.doc.defaultView.clearTimeout(session.sayTimer);}catch(_){}
   try{session.toolbarState=null;}catch(_){}
  }
  /* Started by a self-check (the pref is still set while this module is created): nothing runs by itself in that session. */
  const quietStart=(()=>{try{return !!(Z.Prefs&&Z.Prefs.get&&Z.Prefs.get('extensions.style-custom.selfCheck',true));}catch(_){return false;}})();
  /* Check whether the reader's DOM actually lost our column styles or changed width/sidebar size
     since the last layout pass, so the 1-second sync() tick never forces unnecessary reflows. */
  function layoutNeedsSync(session){
   if(session.resizing||session.slideClear||session.slideHide||session.figSlideHide)return false;
   const dw=docWidth(session),sw=sidebarWidth(session);
   if(Math.abs(dw-(Number(session.lastDocW)||0))>=2||Math.abs(sw-(Number(session.lastSidebarW)||0))>=2)return true;
   const nodes=viewContainers(session);
   if(session.open&&occupied(session)>0){
    const way=PUSH_WAYS.find(x=>x.name===session.pushWay)||PUSH_WAYS[0];
    const prop=Object.keys(way.props)[0];
    if(nodes.some(n=>n.style&&!n.style.getPropertyValue(prop)))return true;
   }
   if((session.figOpen||hasSidePin(session))&&nodes.some(n=>n.style&&!n.style.getPropertyValue(START_PROP)))return true;
   if(hasBottomPin(session)&&nodes.some(n=>n.style&&!n.style.getPropertyValue(BOTTOM_PROP)))return true;
   return false;
  }
  /* Called by reader-tools every second with the PDF readers of one window and the selected tab. */
  function sync(win,readers,selectedTabID){
   if(stopped)return;
   const live=new Set(readers.filter(r=>r.type==='pdf'));
   for(const[reader,session]of [...sessions])if(reader._window===win&&!live.has(reader))destroySession(session);
   for(const reader of live){
    if(reserved.has(reader))continue;
    let session=sessions.get(reader);
    const doc=reader._iframeWindow&&reader._iframeWindow.document;
    if(session&&(session.doc!==doc||!session.ui.root.isConnected)){destroySession(session);session=null;}
    if(!session)session=createSession(reader);
    if(!session)continue;
    attachViewer(session);
    if(!session.renderWatch)watchRendering(session);   // pdf.js may not have been ready when the session began
    if(layoutNeedsSync(session)){
     if(session.figOpen||hasPins(session))applyFigureLayout(session);
     else if(session.open)applyLayout(session);      // only re-apply when Zotero re-rendered and dropped the column
    }
    const shown=!selectedTabID||!reader.tabID||reader.tabID===selectedTabID;
    if(shown&&!session.autoChecked&&session.loaded&&!probing&&!quietStart){
      session.autoChecked=true;
      // The one thing that runs by itself, and only because the reader asked for it in the settings.
      if(setting('aiSummaryOnOpen',false)===true&&!summaryEntry(session)&&!session.data.autoSummary&&runtime.assist?.available?.()){
       session.data.autoSummary=true;saveSoon(session);runSummary(session,{auto:true});
      }
    }
   }
   pruneSoon();
  }
  /* Toolbar buttons in spatial left-to-right order:
     [0] Left Navigator Rail (Figures/Refs/Outline — opens on the LEFT),
     [1] side-by-side split, [2] top-and-bottom split (Zotero's own split view), [3] hide preprint line numbers,
     [4] play/pause read-aloud,
     [5] Paper Assistant panel (opens on the RIGHT). */
  function mountToolbar({reader,doc,container}){
   if(stopped)return null;
   const state={};
   const nav=el(doc,'button',{type:'button','class':'toolbar-button sc-ra-toolbar','data-safe':'view','data-sc-btn':'nav',title:t('그림·참고문헌 레일'),'aria-label':t('그림·참고문헌 레일'),'aria-pressed':'false'},container);
   nav.appendChild(icon(doc,'nav',18));
   const splitable=canSplit(reader);
   const splitV=el(doc,'button',{type:'button','class':'toolbar-button sc-ra-toolbar','data-safe':'view','data-sc-btn':'splitV',title:t('좌우로 나눠 보기'),'aria-label':t('좌우로 나눠 보기'),'aria-pressed':'false',hidden:!splitable},container);
   splitV.appendChild(icon(doc,'splitV',18));
   const splitH=el(doc,'button',{type:'button','class':'toolbar-button sc-ra-toolbar','data-safe':'view','data-sc-btn':'splitH',title:t('위아래로 나눠 보기'),'aria-label':t('위아래로 나눠 보기'),'aria-pressed':'false',hidden:!splitable},container);
   splitH.appendChild(icon(doc,'splitH',18));
   const lineNums=el(doc,'button',{type:'button','class':'toolbar-button sc-ra-toolbar','data-safe':'view','data-sc-btn':'lineNums',title:t('프리프린트 줄번호 숨기기'),'aria-label':t('프리프린트 줄번호 숨기기'),'aria-pressed':String(lineNumsHidden())},container);
   lineNums.appendChild(icon(doc,lineNumsHidden()?'lineNumsOff':'lineNums',18));
   const listen=el(doc,'button',{type:'button','class':'toolbar-button sc-ra-toolbar','data-opens':'audio','data-sc-btn':'listen',title:t('본문만 읽기')+' — '+playTip(),'aria-label':t('본문만 읽기'),'aria-pressed':'false'},container);
   listen.appendChild(icon(doc,'play',18));
   const panel=el(doc,'button',{type:'button','class':'toolbar-button sc-ra-toolbar','data-safe':'view','data-sc-btn':'panel',title:t('논문 도우미 (요약·대화·번역)'),'aria-label':t('논문 도우미 (요약·대화·번역)'),'aria-pressed':'false'},container);
   panel.appendChild(icon(doc,'panel',18));
   state.panel=panel;state.listen=listen;state.nav=nav;state.splitV=splitV;state.splitH=splitH;state.lineNums=lineNums;
   const sessionOf=()=>sessions.get(reader)||createSession(reader);
   panel.addEventListener('click',()=>{const s=sessionOf();if(!s)return;s.toolbarState=state;setOpen(s,!s.open);});
   listen.addEventListener('click',async()=>{
    const s=sessionOf();if(!s)return;s.toolbarState=state;
    try{await togglePlay(s);}catch(error){log(error);if(!s.open)setOpen(s,true,{remember:false});say(s,describe(error),true);}
   });
   nav.addEventListener('click',()=>{const s=sessionOf();if(!s)return;s.toolbarState=state;setFigureOpen(s,!s.figOpen);});
   const splitPress=type=>{
    if(!toggleSplit(reader,type))return;
    const repaint=()=>{paintSplitButtons(state,reader);const s=sessions.get(reader);if(s){try{attachViewer(s);}catch(error){log(error);}}};
    repaint();
    try{const w=doc.defaultView;if(w&&w.setTimeout){w.setTimeout(repaint,120);w.setTimeout(repaint,600);}}catch(_){}
   };
   splitV.addEventListener('click',()=>splitPress('vertical'));
   splitH.addEventListener('click',()=>splitPress('horizontal'));
   lineNums.addEventListener('click',()=>{const s=sessionOf();if(s)s.toolbarState=state;setLineNumbersHidden(s,!lineNumsHidden());paintLineNumbersButton(s||{toolbarState:state});});
   paintSplitButtons(state,reader);paintLineNumbersButton({toolbarState:state});
   const s=sessions.get(reader);if(s){s.toolbarState=state;panel.setAttribute('aria-pressed',String(!!s.open));nav.setAttribute('aria-pressed',String(!!s.figOpen));}
   return {remove(){for(const b of [nav,splitV,splitH,lineNums,listen,panel])b.remove();const cur=sessions.get(reader);if(cur&&cur.toolbarState===state)cur.toolbarState=null;}};
  }
  function releaseWindow(win){for(const[reader,session]of [...sessions])if(reader._window===win)destroySession(session);}

  /* ---- the cache folder stays bounded ------------------------------------
     Extracted text for at most 200 papers or 100 MB in style-custom-reader/, least recently used first; the saved
     work per paper (.state) for up to 5,000 papers or 300 MB; both go when the item is gone. Once per run, a
     minute after the first reader is seen. */
  let pruneTimer=null,pruneWin=null,pruned=false;
  function pruneSoon(){
   if(stopped||pruned||pruneTimer!==null||quietStart)return;
   const win=[...sessions.values()][0]?.doc?.defaultView;if(!win||!win.setTimeout)return;
   pruneWin=win;
   pruneTimer=win.setTimeout(()=>{pruneTimer=null;pruneWin=null;if(stopped)return;pruned=true;pruneCache().catch(log);},60000);
  }
  function cancelPrune(){if(pruneTimer===null)return;try{pruneWin.clearTimeout(pruneTimer);}catch(_){}pruneTimer=null;pruneWin=null;}
  async function pruneCache({maxPapers=CACHE_PAPERS,maxBytes=CACHE_BYTES,maxStates=STATE_PAPERS,maxStateBytes=STATE_BYTES}={}){
   const fs=io(),dir=folder();if(!fs||!fs.getChildren)return {removed:0};
   let children;try{children=await fs.getChildren(dir);}catch(_){return {removed:0};}
   /* Two kinds of file per paper. The .struct is the extracted text: it can be made again, so it goes first, least
      recently used. The .state is the person's work (summary, conversation, translations, listening position): it
      stays until the item is gone, or until far more papers than any reading list hold one. */
   const kinds={struct:new Map(),state:new Map()};
   for(const file of children||[]){
    const m=/([^/\\]+?)\.(struct|state)\.json$/.exec(file);if(!m)continue;
    let st;try{st=await fs.stat(file);}catch(_){continue;}
    kinds[m[2]].set(m[1],{name:m[1],file,bytes:Number(st.size)||0,used:Number(st.lastModified||st.lastModifiedMs)||0});
   }
   const live=new Set([...sessions.values()].map(s=>s.name));
   const gone=name=>{const m=/^(\d+)-([A-Z0-9]{8})$/.exec(name);if(!m||live.has(name))return false;try{return Z.Items.getByLibraryAndKey(Number(m[1]),m[2])===false;}catch(_){return false;}};
   const drop=[];
   const bounded=(map,limit,bytesLimit)=>{
    const keep=[];for(const p of map.values())(gone(p.name)?drop:keep).push(p);
    // Open papers first (always kept), then the most recently used.
    keep.sort((a,b)=>(live.has(b.name)?1:0)-(live.has(a.name)?1:0)||b.used-a.used);
    let bytes=0,count=0;
    for(const p of keep){count++;bytes+=p.bytes;if(!live.has(p.name)&&(count>limit||bytes>bytesLimit))drop.push(p);}
   };
   bounded(kinds.struct,maxPapers,maxBytes);bounded(kinds.state,maxStates,maxStateBytes);
   for(const p of drop)try{await fs.remove(p.file);}catch(error){log(error);}
   return {removed:new Set(drop.map(p=>p.name)).size,files:drop.length};
  }

  /* ---- the self-check probe: measure, press nothing --------------------- */
  const rgb=value=>{const m=/rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?\)/.exec(String(value||''));return m?[Number(m[1]),Number(m[2]),Number(m[3]),m[4]===undefined?1:Number(m[4])]:null;};
  const luminance=([r,g,b])=>{const c=[r,g,b].map(v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);});return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2];};
  const contrastOf=(a,b)=>{const l1=luminance(a),l2=luminance(b);return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05);};
  function backdrop(win,node){
   // The colour behind text: composite translucent layers up to the first opaque one.
   const layers=[];for(let n=node;n&&n.nodeType===1;n=n.parentElement){const c=rgb(win.getComputedStyle(n).backgroundColor);if(c&&c[3]>0){layers.push(c);if(c[3]>=1)break;}}
   let base=[255,255,255];if(!layers.length||layers[layers.length-1][3]<1){const scheme=win.getComputedStyle(node).colorScheme||'';base=/dark/.test(scheme)&&!/light/.test(scheme)?[30,30,30]:[255,255,255];}
   for(const c of layers.reverse())base=[0,1,2].map(i=>c[i]*c[3]+base[i]*(1-c[3]));
   return base;
  }
  /* Page 1 through the real pdf.js, read only (nothing is written to the cache): the check that extraction does not fall back. */
  async function probeExtraction(session){
   const out={fallback:true,rects:0,sentences:0,error:''};
   try{
    if(!root.StyleCustomPaperText){out.error='the extraction module is not loaded';return out;}
    const pdf=await pdfDocumentOf(session,{tries:20});if(!pdf){out.error='pdf.js has no document';return out;}
    const got=await readPage(session,pdf,1,{fonts:true});
    const structured=root.StyleCustomPaperText.structure({pages:[got.page],meta:{}});
    const units=(root.StyleCustomPaperText.readingOrder?root.StyleCustomPaperText.readingOrder(structured):[])||[];
    out.fallback=false;out.sentences=units.length;out.rects=units.filter(u=>Array.isArray(u.rects)&&u.rects.length).length;
   }catch(error){out.error=String(error&&error.message||error);}
   return out;
  }
  const rectOf=node=>{try{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};}catch(_){return null;}};
  /* Measure the panel on one reader without clicking anything: open it, visit each tab, read sizes, colours and
     overflow, check that the paper is beside the panel and not under it, put it back. While probing nothing is
     persisted, no translation is prepared and no summary starts by itself. */
  async function probe(reader){
   const result={reader:reader.itemID,problems:[],checked:0,tabs:{}};
   // A panel made for the probe reads the cache without touching any file's time (a read by a check is not a use).
   const session=sessions.get(reader)||createSession(reader,{quiet:true});if(!session){result.problems.push('no panel could be mounted');return result;}
   const win=session.doc.defaultView,wasOpen=session.open,wasTab=session.tab,wasCollapsed=session.collapsed;
   // Sound that was already playing is the user's, not the probe's: compare before with after.
   const audioBefore=audioOf(session);
   probing++;session.probing=true;
   try{
    await ensureReady(session);
    setOpen(session,true,{remember:false});session.collapsed=false;applyLayout(session);
    const unmarked=unmarkedButtons(session.ui.root);if(unmarked.length)result.problems.push('buttons without data-safe/data-opens/data-writes: '+unmarked.map(b=>clean(b.textContent||b.getAttribute('aria-label'))).join(' | '));
    await sleepIn(win,60);
    // The paper is beside the panel, never under it.
    const panelRect=rectOf(session.ui.root);
    for(const view of viewContainers(session)){
     const r=rectOf(view);if(!r||!panelRect||!(r.width>0))continue;
     if(r.right>panelRect.left+1)result.problems.push(`the PDF view (${view.id?'#'+view.id:'.'+view.className}) reaches ${Math.round(r.right)}px, under the panel that starts at ${Math.round(panelRect.left)}px`);
    }
    // Rows that must stay on one line inside their card.
    for(const sel of ['.sc-ra-seg','.sc-ra-tabs','.sc-ra-transport','.sc-ra-opts']){
     const node=session.ui.root.querySelector(sel),box=node&&rectOf(node);if(!box)continue;
     const card=node.closest('.sc-ra-card')||session.ui.root,cr=rectOf(card);
     for(const child of node.children){const r=rectOf(child);if(r&&r.width>0&&(r.right>box.right+1||(cr&&r.right>cr.right+1)))result.problems.push(`${sel}: "${clean(child.textContent||child.getAttribute('aria-label')).slice(0,20)}" overflows by ${Math.round(r.right-Math.min(box.right,cr?cr.right:box.right))}px`);}
     if(node.scrollWidth>node.clientWidth+1&&node.clientWidth>0)result.problems.push(`${sel} overflows (${node.scrollWidth}>${node.clientWidth})`);
    }
    for(const id of ['ask','translate','listen']){
     session.tab=id;paintTab(session,id);
     if(id==='translate')renderTranslate(session);
     await sleepIn(win,30);
     const rootRect=rectOf(session.ui.root);
     const found=[];
     const all=[session.ui.root,...session.ui.root.querySelectorAll('*')];
     for(const node of all){
      if(node.hidden||node.closest('[hidden]'))continue;
      const style=win.getComputedStyle(node);if(style.display==='none'||style.visibility==='hidden')continue;
      const own=[...node.childNodes].some(n=>n.nodeType===3&&clean(n.textContent));
      result.checked++;
      if(own){
       const size=parseFloat(style.fontSize);if(size&&size<11)found.push(`${node.tagName.toLowerCase()}.${node.className||''}: ${size}px text under 11px`);
       const fg=rgb(style.color),bg=backdrop(win,node);
       if(fg){const eff=fg[3]<1?[0,1,2].map(i=>fg[i]*fg[3]+bg[i]*(1-fg[3])):fg;const ratio=contrastOf(eff,bg);if(ratio<4.5)found.push(`${node.tagName.toLowerCase()}.${node.className||''} "${clean(node.textContent).slice(0,24)}": contrast ${ratio.toFixed(2)}:1`);}
      }
      // An icon-only button: its stroke colour against its own background.
      if(node.tagName==='BUTTON'&&!own&&node.querySelector&&node.querySelector('svg')&&!node.disabled){
       const fg=rgb(style.color),bg=backdrop(win,node);
       if(fg){const eff=fg[3]<1?[0,1,2].map(i=>fg[i]*fg[3]+bg[i]*(1-fg[3])):fg;const ratio=contrastOf(eff,bg);if(ratio<3)found.push(`icon button "${clean(node.getAttribute('aria-label')).slice(0,20)}": contrast ${ratio.toFixed(2)}:1`);}
      }
      if(rootRect&&node!==session.ui.root&&node.getBoundingClientRect){
       const r=node.getBoundingClientRect();
       if(r.width>0&&r.right>rootRect.right+1&&!node.closest('.sc-ra-menu'))found.push(`${node.tagName.toLowerCase()}.${node.className||''} pokes out ${Math.round(r.right-rootRect.right)}px to the right`);
      }
      // A page link inside a sentence (.sc-ra-cite) is an inline target, sized by the line it sits in (WCAG 2.5.8 exempts it).
      if(node.tagName==='BUTTON'&&node.getBoundingClientRect&&!(node.classList&&node.classList.contains('sc-ra-cite'))){const r=node.getBoundingClientRect();if(r.width>0&&(r.height<22||r.width<22))found.push(`button "${clean(node.textContent||node.getAttribute('aria-label')).slice(0,20)}" is ${Math.round(r.width)}x${Math.round(r.height)}px`);}
      if(style.overflowX==='hidden'&&node.scrollWidth>node.clientWidth+1&&node.clientWidth>0&&!/sc-ra-(sentence|row-meta|pill-text|progress|tab-text|status)/.test(node.className||''))found.push(`${node.tagName.toLowerCase()}.${node.className||''} clips its text (${node.scrollWidth}>${node.clientWidth})`);
     }
     result.tabs[id]=found.length;result.problems.push(...found.map(x=>id+': '+x));
    }
    // The text of page 1 comes from pdf.js with positions, not from the plain-text fallback.
    result.extraction=await probeExtraction(session);
    if(result.extraction.fallback)result.problems.push('page 1 extraction fell back to plain text: '+(result.extraction.error||'unknown'));
    else if(result.extraction.sentences&&!result.extraction.rects)result.problems.push('page 1 extraction has no rectangles');
    const audioAfter=audioOf(session);result.player=audioAfter.player;result.audio={before:audioBefore,after:audioAfter};
    if(audioAfter.player==='playing'&&audioBefore.player!=='playing'||audioAfter.speaking&&!audioBefore.speaking)result.problems.push('the probe started audio');
   }finally{
    session.tab=wasTab;session.collapsed=wasCollapsed;setOpen(session,wasOpen,{remember:false});if(wasOpen)paintTab(session,validTab(wasTab));
    session.probing=false;probing--;
   }
   return result;
  }
  function audioOf(session){
   let speaking=false;try{const s=session.reader._iframeWindow&&session.reader._iframeWindow.speechSynthesis;speaking=!!(s&&s.speaking===true);}catch(_){}
   return {player:session.player?session.player.state().status:'idle',speaking};
  }
  async function probeAll(){
   const out=[];
   for(const reader of Z.Reader?._readers||[]){
    if(reader.type!=='pdf'||!reader._internalReader||!reader._iframeWindow||reader._iframeWindow.closed)continue;
    out.push(await probe(reader));
   }
   return out;
  }
  /* ---- the live reader self-check's handle ----------------------------------
     A handle on one reader for src/selfcheck-reader.js, which does the measuring. Everything here goes through the
     same functions the panel uses (readPage, extractWithPdfjs, overlayBoxes with the live viewport, setOpen,
     setCollapsed, selectionPopup), on a session in probe mode: nothing is persisted (no tab, width or open state,
     no .struct/.state file, no cache time touched), nothing is pressed, no summary starts by itself.
     fresh: the reader was opened by the check itself; any session sync() made for it is replaced by a probe session
     and release() destroys it (the leak check counts what is left). Otherwise the reader is the user's: release()
     only puts the panel back the way it was. */
  const OURS_IN_DOC='[data-sc-ra],[data-sc-ra-style],.sc-ra-selection-listen,.sc-ra-selection-ask',OURS_IN_VIEW='[data-sc-ra-hl],['+FIG_LINK+'],['+REF_LINK+'],[data-sc-ra-style]';
  const countIn=(doc,sel)=>{try{return doc?doc.querySelectorAll(sel).length:0;}catch(_){return 0;}};
  function diagnose(reader,{fresh=false}={}){
   if(stopped||!reader)return null;
   if(fresh){
    reserved.add(reader);
    const made=sessions.get(reader);if(made){made.noSave=true;destroySession(made);}
   }
   const doc=reader._iframeWindow&&reader._iframeWindow.document;
   const baseline={doc:countIn(doc,OURS_IN_DOC),view:countIn(viewerDoc(reader),OURS_IN_VIEW)};
   const existing=fresh?null:sessions.get(reader);
   // A user's reader without a panel yet gets the ordinary session sync() would have made; only the check's own is a probe session.
   const session=existing||createSession(reader,{probe:fresh,quiet:true});if(!session)return null;
   const was={open:session.open,tab:session.tab,collapsed:session.collapsed,probing:session.probing};
   session.probing=true;probing++;
   const vdoc=()=>viewerDoc(reader)||session.vdoc;
   let released=false,handlerRefs=null;
   const handlers=()=>handlerRefs||{doc:[session.onDocClick,session.onKey,session.onActivity,session.onShortcut].filter(Boolean),view:[session.onDbl,session.onActivity,session.onShortcut,session.onKey,session.figClick,session.figDown].filter(Boolean),win:[session.onResize].filter(Boolean),watch:session.renderWatch?session.renderWatch.fn:null};
   const handle={
    fresh,baseline,session,reader,doc:session.doc,
    get win(){return session.doc.defaultView;},
    viewerDoc:vdoc,
    viewerApp:()=>viewerWindow(reader)?.PDFViewerApplication||null,
    panel:()=>session.ui.root,
    viewContainers:()=>viewContainers(session),
    /* The panel as the reader meets it, after its saved state and its stylesheet are in. */
    async ready(){
     await ensureReady(session);await stylesheet();
     for(let i=0;i<40&&!session.style&&!session.destroyed;i++)await sleepIn(session.doc.defaultView,25);
     return !!session.style;
    },
    open(){session.collapsed=false;setOpen(session,true,{remember:false});},
    collapse(on=true){setCollapsed(session,on,{remember:false});},
    close(){setOpen(session,false,{remember:false});},
    /* The slide is off for a probe; the push check turns it on to measure what the reader sees. */
    slide(on){session.allowSlide=!!on;},
    showTab(id){session.tab=validTab(id);paintTab(session,session.tab);if(session.tab==='translate')renderTranslate(session);},
    /* Inline inset of each view container: the value and priority the panel must give back exactly. */
    layout:()=>viewContainers(session).map(node=>({id:node.id?'#'+node.id:'.'+String(node.className||'').split(/\s+/)[0],value:node.style?node.style.getPropertyValue('inset-inline-end'):'',priority:node.style&&typeof node.style.getPropertyPriority==='function'?node.style.getPropertyPriority('inset-inline-end'):''})),
    /* Pages through the panel's own reader of pdf.js, with timings and the fonts pdf.js named. */
    async readPages(numbers){
     const pdf=await pdfDocumentOf(session,{tries:40});if(!pdf)throw new Error('pdf.js has no document');
     const stats={fonts:0,named:0,pages:0},pages=[],sizes=[],ms=[];
     for(const n of numbers){if(n<1||n>pdf.numPages)continue;const t0=Date.now();const got=await readPage(session,pdf,n,{fonts:true,stats});ms.push(Date.now()-t0);pages.push(got.page);sizes[n-1]=got.size;}
     return {numPages:pdf.numPages,pages,sizes,ms,fonts:stats};
    },
    /* The whole document through the very function the panel uses (without its cache). */
    async extractAll(){const t0=Date.now();const got=await extractWithPdfjs(session);return got?{...got,ms:Date.now()-t0}:null;},
    structure(pages){const item=itemOf(reader);return paperText().structure({pages,meta:{title:fieldOf(item,'title'),abstract:fieldOf(item,'abstractNote')}});},
    units(structured,filters={captions:false,references:false}){return RA.composeUnits(structured,filters,paperText());},
    pageNumberOf,
    /* The follow-along mark's boxes for one sentence: what drawMarks() would put on the page, in percent of the page. */
    overlay(unit,sizes){
     const page=pageNumberOf(unit),size=page&&sizes&&sizes[page-1];
     if(!size||!Array.isArray(unit.rects)||!unit.rects.length)return {page,boxes:[]};
     const view=liveViewport(session,page)||size;
     return {page,boxes:mergeBands(overlayBoxes(unit.rects.slice(0,12),size,liveViewport(session,page)),view)};
    },
    /* What the view's iframe is pinned to, beside what its container is: when these two disagree the
       paper is laid out for a column that is not the one it is in. */
    iframeInfo(){
     try{
      const v=waive(viewOf(reader)),fr=v&&v._iframe,c=v&&v._container;
      const r=fr&&fr.getBoundingClientRect?fr.getBoundingClientRect():null;
      return {inline:fr&&fr.style?String(fr.style.width||''):'',
              rect:r?{left:Math.round(r.left),right:Math.round(r.right),width:Math.round(r.width)}:null,
              container:c?Math.round(Number(c.clientWidth)||0):0};
     }catch(_){return null;}
    },
    /* The figure window and the links the text carries to it. */
    async figures(){await loadFigures(session);return {list:(session.figures||[]).map(f=>({label:f.label,number:f.number,page:f.page})),atEnd:!!session.figAtEnd};},
    figureOpen(on){setFigureOpen(session,!!on,{remember:false});},
    figureState(){
     const root_=session.fig&&session.fig.root,r=root_&&root_.getBoundingClientRect?root_.getBoundingClientRect():null;
     return {open:!!session.figOpen,pushed:Number(session.figPushed)||0,
             label:session.fig&&session.fig.label?String(session.fig.label.textContent||''):'',
             held:session.figHeld?{label:session.figHeld.label,page:session.figHeld.page}:null,
             rect:r?{left:Math.round(r.left),right:Math.round(r.right),width:Math.round(r.width)}:null,
             start:viewContainers(session).map(node=>node.style?String(node.style.getPropertyValue('margin-inline-start')||''):'')};
    },
    async drawLinks(){await loadFigures(session);wireFigureLinks(session);return drawFigureLinks(session);},
    async redrawLinks(){await loadFigures(session);wireFigureLinks(session);return drawFigureLinks(session,{force:true});},
    linkSample(){
     const doc=viewerDoc(reader);
     if(!doc)return [];
     return Array.from(doc.querySelectorAll('['+FIG_LINK+']')).slice(0,6).map(node=>{
      const r=node.getBoundingClientRect?node.getBoundingClientRect():null;
      return {figure:node.getAttribute(FIG_LINK),w:r?Math.round(r.width):0,h:r?Math.round(r.height):0};
     });
    },
    /* A press, the way a finger makes one: pointerdown, then a cancelable pointerup. The live check
       used to send a bare `click`, which is the one event Zotero's PDF view does NOT act on — so it
       proved the half of the path that was never broken. What matters is that the pointerup is taken
       (`defaultPrevented`), because the same pointerup reaches Zotero's own listener on the viewer's
       window and navigates the reader away if it is not. */
    pressLink(number,link=null){
     const doc=viewerDoc(reader);
     const node=link||(doc&&doc.querySelector('['+FIG_LINK+'="'+String(number)+'"]'));
     if(!node)return false;
     const win=doc.defaultView;
     let box=null;try{box=node.getBoundingClientRect();}catch(_){}
     const at=box?{clientX:Math.round(box.left+box.width/2),clientY:Math.round(box.top+box.height/2)}:{clientX:0,clientY:0};
     /* The options have to be a CONTENT object. A plain chrome dictionary handed to a content
        constructor crosses an Xray, which shows the constructor none of its properties: the event
        came out bubbling but NOT cancelable, so preventDefault() did nothing and the probe reported
        "the pointerup was not taken" on a build where it was. cloneInto is what the rest of this
        file uses to reach pdf.js, and a PointerEvent carries the coordinates the handler reads
        instead of them being bolted on afterwards. */
     const send=(type,cancelable)=>{
      const init=toContent({bubbles:true,cancelable,composed:true,
        clientX:at.clientX,clientY:at.clientY,button:0,buttons:type==='pointerdown'?1:0,
        pointerId:1,pointerType:'mouse',isPrimary:true},win);
      let event=null;
      for(const Kind of [win.PointerEvent,win.MouseEvent,win.Event]){
       if(!Kind)continue;
       try{event=new Kind(type,init);break;}catch(_){}
      }
      if(!event)return null;
      node.dispatchEvent(event);
      return event;
     };
     /* What decides whether the paper scrolls away is not defaultPrevented but whether the press ever
        REACHES Zotero's listener, which sits on the viewer's window in the bubble phase (reader.js:
        PDFView._init / _handlePointerUp -> navigate()). A capture listener on the document stops it
        first, so the question to ask is "did the window see it?". 0.59.73 measured a cancelable
        PointerEvent whose defaultPrevented stayed false although the figure opened on it — the flag
        is not the thing that protects the page, so it is reported beside the answer, not as it. */
     let sawIt=null;
     const spy=event=>{sawIt={defaultPrevented:!!event.defaultPrevented};};
     try{win.addEventListener('pointerup',spy,false);}catch(_){}
     try{send('pointerdown',true);}catch(_){}
     let up=null;
     try{up=send('pointerup',true);}catch(_){}
     try{win.removeEventListener('pointerup',spy,false);}catch(_){}
     if(!up)return false;
     return {pressed:true,way:'pointerup',taken:!!up.defaultPrevented,cancelable:!!up.cancelable,
             reachedWindow:!!sawIt,atWindow:sawIt,
             kind:String(up.constructor&&up.constructor.name||'Event'),at};
    },
    /* The reference links on one page, as the reader sees them: the text under each and the numbers it opens. */
    citationLinks(page){
     const doc=viewerDoc(reader),byId=new Map((session.refs||[]).map(r=>[r.id,r.num]));
     return Array.from(doc?doc.querySelectorAll('.page[data-page-number="'+page+'"] ['+REF_LINK+']'):[]).map(node=>({
      label:node.getAttribute('data-sc-ra-ref-label')||'',numbers:String(node.getAttribute(REF_LINK)||'').split(',').map(id=>byId.get(id)||0),node}));
    },
    /* The popover such a link opens: the numbers of the references in it. */
    citationState(){
     const pop=session.citePop,open=!!pop&&!pop.hidden;
     return {open,numbers:open?Array.from(pop.querySelectorAll('.sc-ref-num')).map(n=>Number((String(n.textContent||'').match(/\d+/)||[])[0])||0):[]};
    },
    closeCitation(){closeCitationPopover(session);},
    selectionPopup(params,append){return selectionPopup({reader,doc:session.doc,params,append});},
    readAloudState:()=>builtInState(reader),
    /* The AI round trip through the panel's own summary and chat code (runSummary, sendQuick, the Stop button), on
       the probe session: saveSoon() does nothing while probing, and restore() puts the session's summaries and
       conversation back as they were, so nothing made here outlives the check. The caller decides which AI calls
       may pass (selfcheck-reader.js keeps the guards on). */
    ai:(()=>{
     const saved={data:null};
     const keep=()=>{if(!saved.data)saved.data=JSON.stringify({summary:session.data.summary||{},chat:session.data.chat||[]});};
     const wait=ms=>sleepIn(session.doc.defaultView,ms);
     return {
      status:()=>{try{return runtime.assist&&typeof runtime.assist.status==='function'?runtime.assist.status():null;}catch(_){return null;}},
      refresh:async()=>{try{return runtime.assist&&typeof runtime.assist.refresh==='function'?await runtime.assist.refresh():null;}catch(_){return null;}},
      language:()=>aiSettings().language,
      pages:()=>pageCount(reader),
      /* One summary, exactly as the "요약 만들기" button makes it (force: an earlier one is not reused). firstMs: when
         the first streamed text reached the panel (null when the server sent it in one piece). */
      async summary({poll=20}={}){
       keep();await ensureReady(session);
       const t0=Date.now();let done=false,firstMs=null;
       const running=runSummary(session,{force:true});running.then(()=>{done=true;},()=>{done=true;});
       while(!done&&!session.destroyed&&firstMs===null){if(session.summaryDraft)firstMs=Date.now()-t0;else await wait(poll);}
       await running.catch(()=>{});
       const entry=summaryEntry(session);
       return {state:session.summaryState||'idle',error:session.summaryError||'',text:entry&&session.summaryState==='done'?String(entry.text||''):'',ms:Date.now()-t0,firstMs,truncated:!!(entry&&entry.truncated)};
      },
      /* One quick-prompt question, as its chip sends it. firstMs: when the first text reached the panel's answer.
         stopAfterFirst: the panel's Stop button is pressed as soon as that happens. */
      async ask(id,{stopAfterFirst=false,poll=20,settleMs=2000}={}){
       keep();await ensureReady(session);
       const t0=Date.now();
       const running=sendQuick(session,id);
       const answer=session.data.chat[session.data.chat.length-1];
       let done=false;running.then(()=>{done=true;},()=>{done=true;});
       const out={firstMs:null,ms:null,stopped:false,stopMs:null,endAfterStopMs:null,lengthAtStop:null,lengthAfter:null};
       while(!done&&!(answer&&answer.content)&&!session.destroyed)await wait(poll);
       if(answer&&answer.content)out.firstMs=Date.now()-t0;
       if(stopAfterFirst&&!done&&answer&&answer.content){
        out.lengthAtStop=answer.content.length;const at=Date.now();out.stopMs=at-t0;out.stopped=true;
        // The real button, as a press would reach it (it is a view-only control: data-safe="view").
        const stopButton=session.ui.stop;
        if(stopButton&&typeof stopButton.click==='function')stopButton.click();else if(session.chatToken)session.chatToken.cancel();
        await running.catch(()=>{});out.endAfterStopMs=Date.now()-at;
        await wait(settleMs);out.lengthAfter=answer.content.length;
       }else await running.catch(()=>{});
       out.ms=Date.now()-t0;
       out.content=answer?String(answer.content||''):'';out.error=answer?String(answer.error||''):'';
       out.busy=!!session.chatBusy;
       return out;
      },
      restore(){
       if(!saved.data)return;
       const back=JSON.parse(saved.data);saved.data=null;
       session.data.summary=back.summary;session.data.chat=back.chat;session.summaryState='idle';session.summaryError='';
       if(!session.destroyed&&session.ui){try{renderSummary(session);renderChat(session);}catch(error){log(error);}}
      }
     };
    })(),
    speech(){
     const win=reader._iframeWindow,s=win&&win.speechSynthesis;let voices=0;
     try{voices=s&&typeof s.getVoices==='function'?s.getVoices().length:0;}catch(_){}
     return {present:!!s,voices,speaking:!!(s&&s.speaking),pending:!!(s&&s.pending)};
    },
    player:()=>session.player?session.player.state():null,
    handlers,
    targets:()=>({doc:session.doc,view:vdoc(),win:session.doc.defaultView}),
    count:()=>({doc:countIn(session.doc,OURS_IN_DOC),view:countIn(vdoc(),OURS_IN_VIEW)}),
    alive:()=>sessions.get(reader)===session&&!session.destroyed,
    release(){
     if(released)return;released=true;
     handlerRefs=handlers();
     probing--;
     if(fresh){destroySession(session);return;}
     session.tab=was.tab;session.collapsed=was.collapsed;setOpen(session,was.open,{remember:false});if(was.open)paintTab(session,validTab(was.tab));
     session.probing=was.probing;
    }
   };
   return handle;
  }
  /* A reader the self-check opened stays out of sync() until it is closed (or the check lets it go). */
  function reserve(reader,on=true){if(!reader)return;if(on)reserved.add(reader);else reserved.delete(reader);}
  /* The live self-check's guard on side effects this module starts itself (the `say` process): fn(label) → true blocks. */
  function setGuard(fn){guard=typeof fn==='function'?fn:null;}
  function stop(){
   if(stopped)return;stopped=true;
   cancelPrune();
   for(const session of [...sessions.values()])destroySession(session);
   sessions.clear();
  }
  return Object.freeze({sync,mountToolbar,releaseWindow,selectionPopup,probe,probeAll,diagnose,reserve,setGuard,pruneCache,stop,sessions:()=>[...sessions.values()],owner});
 }
 return Object.freeze({create,renderMarkdown,unmarkedButtons,pressable,shortcutOf,voicesFresh,voiceCache,VOICES_KEEP,KEY_HINTS,icon,ICONS,WIDTH,MIN_WIDTH,RAIL_WIDTH,MIN_PDF,BUTTON_RADIUS,viewportFor,overlayBoxes,mergeBands,pointToPage,findContentBounds,trimCanvasWhitespace});
});
