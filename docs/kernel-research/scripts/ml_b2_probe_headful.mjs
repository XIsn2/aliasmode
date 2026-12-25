const port = process.argv[2] || "9447";
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find(t => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise(r => ws.onopen = r);
function send(method, params={}) { return new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({id:i, method, params})); }); }
const expr = `(async () => {
  await new Promise(r => setTimeout(r, 1500));
  const draw = (ctx) => { ctx.fillStyle='#f60'; ctx.fillRect(10,10,80,40); ctx.fillStyle='#069'; ctx.fillText('Hello Prism 123', 30, 90); };
  const c = document.createElement('canvas'); c.width=300; c.height=150; const x=c.getContext('2d'); draw(x);
  const dataUrl = c.toDataURL(); const img = x.getImageData(0,0,300,150).data;
  let h=0; for (let i=0;i<img.length;i+=97) h = (h*31 + img[i]) >>> 0;
  const blob = await new Promise(r => c.toBlob(r)); const blobBuf = new Uint8Array(await blob.arrayBuffer()); let bh=0; for (let i=0;i<blobBuf.length;i+=97) bh=(bh*31+blobBuf[i])>>>0;
  // iframe same-origin canvas
  let iframeHash=null; try { const f=document.createElement('iframe'); document.body.appendChild(f); const fc=f.contentDocument.createElement('canvas'); fc.width=300; fc.height=150; const fx=fc.getContext('2d'); draw(fx); const fd=fx.getImageData(0,0,300,150).data; let fh=0; for(let i=0;i<fd.length;i+=97) fh=(fh*31+fd[i])>>>0; iframeHash=fh; } catch(e){ iframeHash='err:'+e.message; }
  // OffscreenCanvas
  let offHash=null; try { const oc=new OffscreenCanvas(300,150); const ox=oc.getContext('2d'); draw(ox); const od=ox.getImageData(0,0,300,150).data; let oh=0; for(let i=0;i<od.length;i+=97) oh=(oh*31+od[i])>>>0; offHash=oh; } catch(e){ offHash='err:'+e.message; }
  // Worker canvas via blob
  let workerHash=null; try { const src='onmessage=()=>{const c=new OffscreenCanvas(300,150);const x=c.getContext("2d");x.fillStyle="#f60";x.fillRect(10,10,80,40);x.fillStyle="#069";x.fillText("Hello Prism 123",30,90);const d=x.getImageData(0,0,300,150).data;let h=0;for(let i=0;i<d.length;i+=97)h=(h*31+d[i])>>>0;postMessage(h);}'; const w=new Worker(URL.createObjectURL(new Blob([src],{type:'text/javascript'}))); workerHash=await new Promise(r=>{w.onmessage=e=>r(e.data);w.postMessage(1);setTimeout(()=>r('timeout'),3000)}); } catch(e){ workerHash='err:'+e.message; }
  // WebGL
  let glInfo=null; try { const g=document.createElement('canvas').getContext('webgl'); if(g){ const dbg=g.getExtension('WEBGL_debug_renderer_info'); glInfo={vendor:g.getParameter(g.VENDOR),renderer:g.getParameter(g.RENDERER),uvendor:dbg?g.getParameter(dbg.UNMASKED_VENDOR_WEBGL):null,urenderer:dbg?g.getParameter(dbg.UNMASKED_RENDERER_WEBGL):null}; } } catch(e){}
  // WebGPU
  let wg=null; try { if (navigator.gpu) { const a = await navigator.gpu.requestAdapter(); if (a) wg = { vendor:a.info?.vendor, architecture:a.info?.architecture, device:a.info?.device, description:a.info?.description, fallback:a.isFallbackAdapter }; } } catch(e){ wg='err:'+e.message; }
  // Audio
  let audioHash=null; try { const oc=new OfflineAudioContext(1,44100,44100); const o=oc.createOscillator(); o.type='triangle'; o.frequency.value=10000; const g=oc.createGain(); g.gain.value=0.1; o.connect(g); g.connect(oc.destination); o.start(0); const buf=await oc.startRendering(); const d=buf.getChannelData(0); let s=0; for(let i=0;i<d.length;i+=101) s=(s*33+Math.round(d[i]*1e6))>>>0; audioHash=s; } catch(e){ audioHash='err:'+e.message; }
  let voices = speechSynthesis.getVoices();
  if (!voices.length) { await new Promise(r=>{speechSynthesis.onvoiceschanged=()=>{voices=speechSynthesis.getVoices();r();};setTimeout(r,2000);}); }
  return {
    ua:navigator.userAgent, platform:navigator.platform, langs:navigator.languages, lang:navigator.language,
    hc:navigator.hardwareConcurrency, dm:navigator.deviceMemory, wd:navigator.webdriver,
    screen:[screen.width,screen.height,screen.availWidth,screen.availHeight,screen.colorDepth,devicePixelRatio],
    tz:Intl.DateTimeFormat().resolvedOptions().timeZone, locale:Intl.DateTimeFormat().resolvedOptions().locale,
    dnt:navigator.doNotTrack, canvasPixelHash:h, canvasBlobHash:bh, iframeHash, offHash, workerHash, glInfo, wg, audioHash,
    voicesCount: voices.length, voices: voices.slice(0,8).map(v=>v.name+'|'+v.lang),
    rect: (()=>{const d=document.createElement('div'); d.textContent='abc'; document.body.appendChild(d); const r=d.getBoundingClientRect(); d.remove(); return [r.width,r.height,r.x,r.y];})(),
    fonts: ['Arial','Times New Roman','Courier New','Microsoft YaHei','SimSun','Consolas'].map(f=>[f, document.fonts.check('12px "'+f+'"')]),
    mem: navigator.deviceMemory, plugins:navigator.plugins?.length,
  };
})()`;
const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
console.log(JSON.stringify(r.result?.result?.value ?? r, null, 2));
ws.close();
