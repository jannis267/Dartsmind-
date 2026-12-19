// Attrappen für die Bibliotheken vom CDN (im Test ohne Internet). Peer läuft über BroadcastChannel zwischen zwei Seiten.
exports.peer = `
(function(){
  const bc = new BroadcastChannel('mockpeer'); const peers = {};
  class Conn { constructor(peer, rid, cid){ this.peer=peer; this.rid=rid; this.cid=cid; this.open=false; this.h={}; }
    on(e,f){ (this.h[e]=this.h[e]||[]).push(f); }
    emit(e,a){ (this.h[e]||[]).forEach(f=>f(a)); }
    send(d){ bc.postMessage({to:this.rid, from:this.peer.id, cid:this.cid, kind:'data', data:d}); }
    close(){ if(this.open){ this.open=false; bc.postMessage({to:this.rid, from:this.peer.id, cid:this.cid, kind:'close'}); this.emit('close'); } }
    _open(){ this.open=true; this.emit('open'); } }
  class Peer { constructor(id){ this.id=id||('anon-'+Math.random().toString(36).slice(2)); this.h={}; this.conns={}; this.destroyed=false; peers[this.id]=this; setTimeout(()=>this.emit('open',this.id),10); }
    on(e,f){ (this.h[e]=this.h[e]||[]).push(f); }
    emit(e,a){ (this.h[e]||[]).forEach(f=>f(a)); }
    connect(rid){ const cid=Math.random().toString(36).slice(2); const c=new Conn(this,rid,cid); this.conns[cid]=c; bc.postMessage({to:rid, from:this.id, cid, kind:'connect'}); return c; }
    reconnect(){} destroy(){ this.destroyed=true; delete peers[this.id]; } }
  bc.onmessage = (ev) => { const m=ev.data; const p=peers[m.to]; if(!p) return;
    if(m.kind==='connect'){ const c=new Conn(p,m.from,m.cid); p.conns[m.cid]=c; p.emit('connection',c); setTimeout(()=>{ c._open(); bc.postMessage({to:m.from, from:p.id, cid:m.cid, kind:'accept'}); },5); }
    else { const c=p.conns[m.cid]; if(!c) return;
      if(m.kind==='accept') c._open(); else if(m.kind==='data') c.emit('data', m.data); else if(m.kind==='close'){ c.open=false; c.emit('close'); } } };
  window.Peer = Peer;
})();`;
exports.qr = `window.qrcode=function(){const n=25;return{addData(){},make(){},getModuleCount(){return n},isDark(r,c){return ((r*7+c*13)%5)<2}}};`;
exports.jsqr = `window.jsQR=function(){return null};`;
