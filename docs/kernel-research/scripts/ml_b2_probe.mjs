const port = process.argv[2] || "9444";
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find(t => t.type === "page");
if (!page) { console.log("no page", targets); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise(r => ws.onopen = r);
function send(method, params={}) { return new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({id:i, method, params})); }); }
const expr = `(async () => {
  const c = document.createElement('canvas'); c.width=300; c.height=150; const x=c.getContext('2d');
  x.fillStyle='#f60'; x.fillRect(10,10,80,40); x.fillStyle='#069'; x.fillText('Hello Prism 123', 30, 90);
  const dataUrl = c.toDataURL(); const img = x.getImageData(0,0,300,150).data;
  let h=0; for (let i=0;i<img.length;i+=97) h = (h*31 + img[i]) >>> 0;
  let gl=null, glInfo=null; try { const g=document.createElement('canvas').getContext('webgl'); if(g){ gl=1; const dbg=g.getExtension('WEBGL_debug_renderer_info'); glInfo={vendor:g.getParameter(g.VENDOR),renderer:g.getParameter(g.RENDERER),uvendor:dbg?g.getParameter(dbg.UNMASKED_VENDOR_WEBGL):null,urenderer:dbg?g.getParameter(dbg.UNMASKED_RENDERER_WEBGL):null}; } } catch(e){}
  let wg=null; try { if (navigator.gpu) { const a = await navigator.gpu.requestAdapter(); if (a) wg = { vendor:a.info?.vendor, architecture:a.info?.architecture, device:a.info?.device, description:a.info?.description }; } } catch(e){ wg='err:'+e.message; }
  let audioHash=null; try { const oc=new OfflineAudioContext(1,44100,44100); const o=oc.createOscillator(); o.type='triangle'; o.frequency.value=10000; const g=oc.createGain(); g.gain.value=0.1; o.connect(g); g.connect(oc.destination); o.start(0); const buf=await oc.startRendering(); const d=buf.getChannelData(0); let s=0; for(let i=0;i<d.length;i+=101) s=(s*33+Math.round(d[i]*1e6))>>>0; audioHash=s; } catch(e){ audioHash='err:'+e.message; }
  return {
    ua:navigator.userAgent, platform:navigator.platform, langs:navigator.languages, lang:navigator.language,
    hc:navigator.hardwareConcurrency, dm:navigator.deviceMemory, wd:navigator.webdriver,
    screen:[screen.width,screen.height,screen.availWidth,screen.availHeight,screen.colorDepth,devicePixelRatio],
    tz:Intl.DateTimeFormat().resolvedOptions().timeZone, locale:Intl.DateTimeFormat().resolvedOptions().locale,
    dnt:navigator.doNotTrack, canvasDataUrlHash:dataUrl.length+':'+dataUrl.slice(-40), canvasPixelHash:h, gl, glInfo, wg, audioHash,
    voices: (speechSynthesis.getVoices()||[]).slice(0,5).map(v=>v.name+'|'+v.lang), voicesCount: speechSynthesis.getVoices().length,
    rect: (()=>{const d=document.createElement('div'); d.textContent='abc'; document.body.appendChild(d); const r=d.getBoundingClientRect(); d.remove(); return [r.width,r.height,r.x,r.y];})(),
    fonts: ['Arial','Times New Roman','Courier New','Microsoft YaHei'].map(f=>[f, document.fonts.check('12px "'+f+'"')]),
  };
})()`;
const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
console.log(JSON.stringify(r.result?.result?.value ?? r, null, 2));
ws.close();
