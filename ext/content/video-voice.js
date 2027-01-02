// Translate a playing video on this device. No network client, video download,
// microphone, profile, transcript storage, or page-to-extension command bridge.
(() => {
  'use strict';
  const g = globalThis;
  const regional = {en:'en-US',ru:'ru-RU',ka:'ka-GE',es:'es-ES',de:'de-DE',fr:'fr-FR',it:'it-IT',
    tr:'tr-TR',uk:'uk-UA',pt:'pt-BR',pl:'pl-PL',zh:'zh-CN',ko:'ko-KR',ja:'ja-JP',ar:'ar-SA',hi:'hi-IN'};
  const base = tag => String(tag || '').toLowerCase().split(/[-_]/)[0];
  const clean = text => String(text || '').slice(0,1200).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/\s+/gu,' ').trim().slice(0,420);
  function nextWords(prev, current) {
    if (!prev) return current;
    if (prev === current || prev.endsWith(' '+current)) return '';
    // Live captions often scroll by half a line. Speak the new words only.
    const a = prev.split(' '), b = current.split(' ');
    for (let i=Math.min(a.length,b.length); i>=1; i--) {
      if (i===1 && a.length>1 && b.length>1) break;
      if (a.slice(-i).join(' ') === b.slice(0,i).join(' ')) return b.slice(i).join(' ');
    }
    return current;
  }
  function localVoice(voices, language) {
    return voices.find(v => v.localService === true && base(v.lang) === language) || null;
  }
  function audioEngine(env) {
    // Older engines can silently ignore start(track) and open the microphone.
    // Restrict this to desktop Chromium with the track overload AND local packs.
    const data=env.navigator?.userAgentData;
    const SR=env.SpeechRecognition || env.webkitSpeechRecognition;
    if (data?.mobile !== false || !data.brands?.some(b => b.brand==='Chromium' && Number.parseInt(b.version,10)>=139)
        || !['Windows','Linux','macOS','Chrome OS'].includes(data.platform)
        || !SR?.available || !('processLocally' in SR.prototype)) return null;
    return SR;
  }
  function recognize(env, video, language, result, error) {
    const Engine = audioEngine(env);
    if (!Engine || video.srcObject || video.mediaKeys || !video.captureStream) throw Error('NoAudio');
    const recognizer = new Engine();
    recognizer.processLocally = true;
    if (recognizer.processLocally !== true) throw Error('NoAudio');
    recognizer.continuous = true;
    recognizer.lang = regional[language];
    recognizer.interimResults = false;
    const stream = video.captureStream();
    let closed=false;
    const close = () => {
      if (closed) return;
      closed=true;
      recognizer.onresult=recognizer.onend=recognizer.onerror=null;
      try { recognizer.abort(); } catch { /* already stopped */ }
      for (const track of stream.getTracks()) track.stop();
    };
    try {
      const track = stream.getAudioTracks().find(t=>t.kind==='audio' && t.readyState==='live' && t.enabled);
      for (const t of stream.getTracks()) if (t!==track) t.stop();
      if (!track) throw Error('NoAudio');
      recognizer.onresult = event => {
        if (closed) return;
        const lines=[];
        for (let i=event.resultIndex;i<event.results.length;i++) {
          if (event.results[i].isFinal) lines.push(event.results[i][0]?.transcript || '');
        }
        if (lines.length) result(clean(lines.join(' ')));
      };
      recognizer.onend=recognizer.onerror=()=>{ if(!closed) { close(); error(); } };
      recognizer.start(track);
      return close;
    } catch (e) { close(); throw e; }
  }

  // No unbounded transcript queue. Under load keep only the newest pending
  // segment. Seek, pause, permission loss and stop invalidate even late results.
  function pipeline(translate, deliver, fail, clock=()=>performance.now()) {
    let generation=0, running=false, pending=null;
    async function drain() {
      if (running) return;
      running=true;
      while (pending) {
        const item=pending, id=generation;
        pending=null;
        try {
          const words=clean(await translate(item.text));
          if (id===generation && words && clock()-item.at < 6500) deliver(words);
        } catch { if (id===generation) fail(); }
      }
      running=false;
    }
    return {
      add(text) { if (clean(text)) { pending={text:clean(text),at:clock()}; void drain(); } },
      reset() { generation++; pending=null; }
    };
  }
  const trackList = video => Array.from(video.textTracks || []).filter(t=>['subtitles','captions'].includes(t.kind));
  function publisherAudio(video,lang){
    const list=Array.from(video.audioTracks||[]);
    const old=list.filter(t=>t.enabled);
    if(old.length!==1 || base(old[0].language)===lang)return null;
    const next=list.find(t=>!t.enabled && base(t.language)===lang &&
      ['','main','alternative','translation'].includes(t.kind||''));
    if(!next)return null;
    return ()=>{
      const original=old[0];
      try{
        next.enabled=true;
        if(!next.enabled)throw Error('unavailable');
        original.enabled=false;
      }catch(err){
        original.enabled=true;next.enabled=false;throw err;
      }
      return ()=>{
        const current=Array.from(video.audioTracks||[]);
        if(current.includes(original) && current.includes(next) && next.enabled &&
            current.filter(t=>t.enabled).length===1){
          original.enabled=true;next.enabled=false;
        }
      };
    };
  }
  function captionText(video, track, youtube) {
    if (track && track.mode!=='disabled') {
      const text = Array.from(track.activeCues || []).slice(-4)
        .map(c=>c.getCueAsHTML?.().textContent || c.text || '').join(' ');
      if (clean(text)) return clean(text);
    }
    if (!youtube) return '';
    const root=video.closest('#movie_player, .html5-video-player');
    return clean(Array.from(root?.querySelectorAll('.ytp-caption-window-container .ytp-caption-segment') || [])
      .slice(-16).map(s=>s.textContent).join(' '));
  }
  function volumeDuringSpeech(video) {
    let before=null, applied=null;
    return {
      lower(fraction) {
        if (before===null || video.volume!==applied) before=video.volume;
        video.volume=before*fraction;
        applied=video.volume;
      },
      restore() {
        if (before!==null && video.volume===applied) video.volume=before;
        applied=before=null;
      }
    };
  }
  if (typeof document==='undefined') {
    g.__kgVoice={base,clean,nextWords,localVoice,audioEngine,recognize,pipeline,trackList,captionText,volumeDuringSpeech,publisherAudio};
    return;
  }
  if (window.top!==window || !g.isSecureContext) return;
  const api=g.browser || g.chrome;
  if (!api?.runtime?.onMessage) return;
  const youtube=/(^|\.)youtube\.com$/i.test(location.hostname);
  let active=null, shortcut=null, lastOffer=-Infinity, lastPair=null;
  function allowed(video) {
    if (document.hidden || !video?.isConnected || video.srcObject || video.mediaKeys ||
        document.documentElement.classList.contains('kg-hold') || video.ended ||
        !video.currentSrc || video.readyState<1) return false;
    if (youtube && (g.kgVoicePermitted?.()!==true || !video.closest('#movie_player,.html5-video-player') ||
        video.closest('.ad-showing,.ad-interrupting'))) return false;
    const rect=video.getBoundingClientRect();
    return Math.min(innerWidth,rect.right)-Math.max(0,rect.left)>=200 &&
      Math.min(innerHeight,rect.bottom)-Math.max(0,rect.top)>=108 &&
      getComputedStyle(video).visibility==='visible' && getComputedStyle(video).opacity!=='0';
  }
  const access = open => api.runtime.sendMessage({type:'kg:core:voice-access', open});
  async function open(selected) {
    shortcut?.();
    if (active?.valid()) { active.expand(); return true; }
    active?.close();
    const video = selected || Array.from(document.querySelectorAll('video')).filter(allowed)
      .sort((x,y)=>Number(x.paused)-Number(y.paused)||y.clientWidth*y.clientHeight-x.clientWidth*x.clientHeight)[0];
    if (!video) return false;
    const url=location.href, src=video.currentSrc;
    const permit=await access(true);
    if (!permit?.ok || !permit.labels || url!==location.href || src!==video.currentSrc || !allowed(video)) return false;
    active?.close();
    active=panel(video,permit.labels,permit.lang);
    return true;
  }
  api.runtime.onMessage.addListener((message,sender,reply)=>{
    if (message?.type==='kg:core:config-changed' || message?.type==='kg:core:recheck') {
      lastPair=null;
      shortcut?.();active?.close();
    }
    if (message?.type!=='kg:open-voice' || sender.id!==api.runtime.id ||
        sender.url!==api.runtime.getURL('pages/popup.html')) return false;
    open().then(ok=>reply({ok}),()=>reply({ok:false}));
    return true;
  });

  // An in-player entry point on YouTube. Elsewhere the toolbar keeps the
  // extension completely idle until the viewer asks for the translation panel.
  if (youtube) {
    document.addEventListener('pointermove',event=>{
      if (!event.isTrusted || active || shortcut || performance.now()-lastOffer<5000) return;
      const player=event.target.closest?.('#movie_player,.html5-video-player');
      const video=player?.querySelector('video');
      if(!video || video.paused || !allowed(video)) return;
      lastOffer=performance.now();
      const src=video.currentSrc;
      access(true).then(res=>{
        if(active || shortcut || !res?.labels || src!==video.currentSrc || !allowed(video))return;
        const box=document.createElement('div'), root=box.attachShadow({mode:'closed'});
        const b=document.createElement('button'),css=document.createElement('style');
        css.textContent=':host{all:initial;position:absolute!important;top:12px!important;left:12px!important;z-index:55!important}button{font:650 14px/1.35 system-ui,sans-serif;cursor:pointer;border:2px solid #282858;border-radius:24px;color:#282858;background:#fedb71;box-shadow:2px 3px 0 #15152b75;min-height:44px;padding:8px 15px}button:focus-visible{outline:3px solid white;outline-offset:2px}';
        b.type='button';b.lang=res.lang;b.textContent='A↔  '+res.labels.Title;
        b.setAttribute('aria-label',res.labels.Title);root.append(css,b);
        const expiry=setTimeout(()=>shortcut===remove&&remove(),4300);
        const remove=()=>{
          clearTimeout(expiry);box.remove();video.removeEventListener('pause',remove);
          if(shortcut===remove)shortcut=null;
        };
        b.addEventListener('click',e=>{
          if(!e.isTrusted)return;
          e.preventDefault();e.stopPropagation();remove();
          if(allowed(video))open(video).catch(()=>{});
        });
        video.addEventListener('pause',remove);shortcut=remove;player.append(box);
      }).catch(()=>{});
    },{passive:true});
  }
  function panel(video,t,uiLang) {
    const src=video.currentSrc, url=location.href, youtubePlayer=video.closest('ytd-watch-flexy');
    const id=youtubePlayer?.getAttribute('video-id');
    const box=document.createElement('div');
    const shadow=box.attachShadow({mode:'closed'});
    const life=new AbortController();
    const on=(el,event,fn)=>el.addEventListener(event,fn,{signal:life.signal});
    const make=(tag,cls='',text='')=>{
      const el=document.createElement(tag);
      if(cls) el.className=cls;
      if(text) el.textContent=text;
      return el;
    };
    const style=make('style');
    style.textContent=`
      :host{all:initial;position:fixed!important;display:block!important;z-index:2147483644!important;
        font:500 14px/1.42 system-ui,"Segoe UI","Noto Sans Georgian",sans-serif!important;pointer-events:none!important;
        color-scheme:light dark!important;direction:ltr!important}
      *{box-sizing:border-box} [hidden]{display:none!important}
      .card,.pill{--paper:#fff;--ink:#282858;--sub:#4a4a65;--field:#f5f5f0;
        pointer-events:auto;color:var(--ink);background:var(--paper);border:2px solid #282858;
        border-radius:19px;box-shadow:3px 4px 0 #15152b70,0 9px 26px #110f3040;max-width:100%}
      .card{width:340px;padding:14px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
      .row,.pair,.pill,.title,.slider{display:flex;gap:9px;align-items:center}
      .row,.title{justify-content:space-between}.pair>*{min-width:0;flex:1}
      .title{font-weight:750;font-size:16px}.brand{line-height:1.2;display:flex;align-items:center;gap:8px}
      .mark{flex:none;display:inline-grid;place-items:center;background:#fedb71;color:#282858;border-radius:11px;
        font-weight:900;width:34px;height:34px;letter-spacing:-1px;font-size:19px}
      .pill{width:max-content;padding:5px 9px 5px 6px;font-weight:650}
      button,select,input{font:inherit;cursor:pointer;accent-color:#5264ba}
      button,select{border-radius:12px;min-height:42px;background:var(--field);border:1px solid transparent;
        color:var(--ink);padding:7px 10px}
      .title button,.pill button{width:40px;min-height:40px;background:transparent;padding:4px;font-size:20px}
      .pill .open{font-size:14px;width:auto;max-width:230px;overflow-wrap:anywhere;text-align:left}
      button:hover{filter:brightness(.93)}button:disabled{opacity:.62;cursor:wait}
      :focus-visible{outline:3px solid #7675eb;outline-offset:1px}
      select{width:100%;margin-top:4px;border-color:#8e91ab;font-weight:600;font-size:14px}
      label,.small{display:block;font-size:13px;color:var(--sub);margin-top:10px}
      .small{margin:9px 0}.local{font-size:12px;display:flex;align-items:center;gap:5px;color:var(--sub)}
      .local:before{content:"";display:inline-block;border-radius:50%;width:8px;height:8px;background:#429576}
      input[type=checkbox]{width:18px;height:18px;vertical-align:middle;margin:0 6px 0 0}
      .slider{display:grid;grid-template-columns:1fr 41px;gap:3px 12px}.slider input{grid-column:1/3;width:100%;margin:0;min-height:24px}
      output{text-align:right;font-variant-numeric:tabular-nums}
      .go,.get{font-weight:700;width:100%;min-height:44px;background:#fedb71;color:#282858}.stop{background:#e9d9ff}
      .status{font-size:13px;font-weight:600;margin:9px 0;color:var(--ink)}
      .sub{position:absolute;bottom:14%;left:4%;width:92%;text-align:center;pointer-events:none;font-weight:650;
        font-size:clamp(16px,2vw,27px);color:white;text-shadow:0 1px 3px #08081d;overflow-wrap:anywhere}
      .sub span{background:#15152bed;padding:.07em .3em;border-radius:5px;box-decoration-break:clone;-webkit-box-decoration-break:clone}
      @media(prefers-color-scheme:dark){.card,.pill{--paper:#212142;--ink:#f2f1fa;--sub:#c3c2dc;--field:#303055;border-color:#8e91ab}}
      @media(forced-colors:active){button,select{border:1px solid ButtonText}.card,.pill{border:2px solid CanvasText}}
    `;
    const card=make('section','card'),pill=make('div','pill'),sub=make('div','sub'),line=make('span');
    card.lang=pill.lang=uiLang; card.setAttribute('role','dialog');card.setAttribute('aria-label',t.Title);
    sub.append(line);sub.hidden=pill.hidden=true;
    const button=(text,label,cls='')=>{
      const b=make('button',cls,text);b.type='button';b.setAttribute('aria-label',label);b.title=label;return b;
    };
    const top=make('div','title'),brand=make('div','brand'),caption=make('div','',t.Title);
    const end=button('×',t.Close),fold=button('−',t.Back);
    const mark=make('span','mark','A↔');mark.setAttribute('aria-hidden','true');
    brand.append(mark,caption);caption.append(make('div','local',t.Local));
    const actions=make('div','row');actions.append(fold,end);top.append(brand,actions);card.append(top);
    const title=button(t.Ready,t.Show,'open'),halt=button('■',t.Stop);
    pill.append(mark.cloneNode(true),title,halt);
    const langs=Object.keys(regional);
    let language;
    try { language=new Intl.DisplayNames([uiLang],{type:'language'}); } catch { /* use codes */ }
    function select(parent,name,choices,value) {
      const label=make('label','',name),control=make('select');
      for(const [key,display] of choices) {
        const o=make('option','',display);o.value=key;control.append(o);
      }
      control.value=value;label.append(control);parent.append(label);return control;
    }
    const pair=make('div','pair');card.append(pair);
    const list=langs.map(k=>[k,language?.of(k)||k]);
    const tracks=trackList(video), shown=tracks.find(t=>t.mode==='showing');
    const sourceLanguage=base((shown||tracks[0])?.language);
    const source=select(pair,t.Source,list,langs.includes(sourceLanguage)?sourceLanguage:(lastPair?.from||'en'));
    const locale=base(uiLang);
    const target=select(pair,t.Target,list,lastPair?.to || (langs.includes(locale)?locale:'en'));
    const canListen=!!(audioEngine(g) && video.captureStream);
    const method=select(card,t.Input,[['cc',t.CC],['audio',t.Audio]],
      tracks.length || youtube && video.closest('#movie_player,.html5-video-player')?.querySelector('.ytp-caption-segment') || !canListen?'cc':'audio');
    const flags=make('div','pair');card.append(flags);
    function check(text) {
      const label=make('label'),input=make('input');input.type='checkbox';input.checked=true;
      label.append(input,document.createTextNode(text));flags.append(label);return input;
    }
    const voice=check(t.Read),show=check(t.Captions);
    function slider(name,n) {
      const label=make('label','slider',name),value=make('output'),el=make('input');
      el.type='range';el.min='0';el.max='100';el.value=String(n);el.setAttribute('aria-label',name);
      value.textContent=n+'%';on(el,'input',()=>{value.textContent=el.value+'%';});
      label.append(value,el);card.append(label);return el;
    }
    const original=slider(t.Original,22),dub=slider(t.Voice,90);
    const defaultMode=method.value;
    function chooseMode(){
      const native=method.value==='native';
      for(const item of [flags,original.parentElement,dub.parentElement])item.hidden=native;
      source.disabled=native;
    }
    function offerPublished(){
      method.querySelector('option[value=native]')?.remove();
      if(publisherAudio(video,target.value)){
        const opt=make('option','',t.Publisher);opt.value='native';method.prepend(opt);method.value='native';
      }else method.value=defaultMode;
      chooseMode();
    }
    offerPublished();
    on(target,'change',offerPublished);
    on(method,'change',chooseMode);
    const status=make('div','status'),note=make('p','small',t.Note),go=button(t.Start,t.Start,'go'),install=button(t.Install,t.Install,'get');
    status.setAttribute('role','status');install.hidden=true;
    card.append(note,status,install,go);
    shadow.append(style,sub,pill,card);
    const duck=volumeDuringSpeech(video),synth=g.speechSynthesis;
    // Voice discovery may finish asynchronously on the first call.
    synth?.getVoices?.();
    let session=null, speaking=null, closed=false, clearTimer=0, permittedUntil=performance.now()+4500;
    let checking=false,nextCheck=0;
    let packRequest=null;
    function releasePackControls(){
      if(!packRequest)return;
      clearTimeout(packRequest.timer);
      packRequest=null;
      install.disabled=go.disabled=false;
      install.hidden=true;
    }
    const valid=()=>!closed && performance.now()<permittedUntil && src===video.currentSrc && url===location.href &&
      (!youtubePlayer || (youtubePlayer.isConnected && youtubePlayer.getAttribute('video-id')===id)) && allowed(video);
    const running=s=>session===s && valid();
    const message=text=>{ if(status.textContent!==text) status.textContent=text; };
    function layout(){
      const rect=video.getBoundingClientRect(),fs=document.fullscreenElement;
      if(fs && (!fs.contains(video)||fs===video)) {close();return;}
      const parent=fs||document.documentElement;
      if(box.parentNode!==parent)parent.append(box);
      const x=Math.max(0,rect.left)+10,y=Math.max(0,rect.top)+10;
      box.style.setProperty('top',y+'px','important');
      box.style.setProperty('left',x+'px','important');
      box.style.setProperty('width',Math.max(0,Math.min(rect.right,innerWidth)-x-10)+'px','important');
      box.style.setProperty('height',Math.max(0,Math.min(rect.bottom,innerHeight)-y-10)+'px','important');
      sub.style.bottom=shown || youtube?'23%':'14%';
      card.style.maxHeight=Math.max(100,innerHeight-y-15)+'px';
    }
    function expand(){card.hidden=false;pill.hidden=true;go.focus({preventScroll:true});}
    function collapse(){card.hidden=true;pill.hidden=false;title.textContent=target.value.toUpperCase()+' · '+(session?.restoreAudio?t.Publisher:t.Ready);title.focus({preventScroll:true});}
    function hush(){
      const mine=speaking;speaking=null;
      if(mine){mine.onend=mine.onerror=null;try{synth.cancel();}catch{ /* voice gone */ }}
      duck.restore();
    }
    function reset(s){
      s.queue?.reset();s.reader?.();s.reader=null;s.last='';s.raw='';s.since=0;s.began=null;s.waiting=null;
      line.textContent='';sub.hidden=true;clearTimeout(clearTimer);hush();
    }
    function stop(reason=''){
      releasePackControls();
      const s=session;session=null;
      if(s){
        reset(s);s.abort.abort();
        try{s.restoreAudio?.();}catch{ /* player replaced the audio list */ }
        if(s.track && s.track.mode==='hidden' && s.restore) s.track.mode='disabled';
        try{s.translator?.destroy();}catch{ /* already disposed */ }
      }
      for(const el of [source,target,method])el.disabled=false;
      chooseMode();
      go.textContent=t.Start;go.setAttribute('aria-label',t.Start);go.classList.remove('stop');
      fold.disabled=true;install.hidden=true;message(reason);
    }
    function close(){
      if(closed)return;
      closed=true;clearInterval(tick);life.abort();stop();box.remove();active=null;
    }
    function problem(text) {stop(text);expand();}
    function deliver(s,text,spokenOnly=false) {
      if (!running(s) || video.paused || video.seeking || video.ended) return;
      if(!spokenOnly){
        line.lang=s.to;line.textContent=text;sub.hidden=!show.checked;
        clearTimeout(clearTimer);
        clearTimer=setTimeout(()=>{sub.hidden=true;line.textContent='';},Math.min(7200,Math.max(2200,text.length*70)));
      }
      const v=localVoice(synth?.getVoices?.()||[],s.to);
      if(!voice.checked || !Number(dub.value)) return;
      const fallback=()=>{
        hush();show.checked=true;sub.hidden=false;message(t.NoVoice);
        title.textContent=s.to.toUpperCase()+' · '+t.NoVoice;
      };
      if(!v || !g.SpeechSynthesisUtterance) {fallback();return;}
      if(speaking){s.waiting={text,at:performance.now()};return;}
      if(synth.speaking||synth.pending){fallback();return;}
      const words=new SpeechSynthesisUtterance(text);
      words.voice=v;words.lang=v.lang;words.volume=Number(dub.value)/100;
      words.rate=Math.min(1.42,Math.max(1,video.playbackRate*1.06));
      speaking=words;
      words.onstart=()=>{ if(speaking===words && running(s)) duck.lower(Number(original.value)/100); };
      words.onend=()=>{
        if(speaking!==words)return;
        speaking=null;duck.restore();
        const next=s.waiting;s.waiting=null;
        if(next && performance.now()-next.at<3000)deliver(s,next.text,true);
      };
      words.onerror=()=>{if(speaking===words && session===s){speaking=null;fallback();}};
      try{synth.speak(words);}catch{fallback();}
    }
    function resume(s){
      if(!running(s) || !s.queue || video.seeking || video.paused) return;
      if(s.audio && !s.reader) {
        try{
          s.reader=recognize(g,video,s.from,text=>{if(running(s)&&!video.paused)s.queue.add(text);},
            ()=>{if(session===s) problem(t.NoAudio);});
          message(t.Listen);
        }catch{problem(t.NoAudio);}
      }
    }
    async function start(){
      if(session || packRequest || !valid())return;
      const s={from:source.value,to:target.value,audio:method.value==='audio',abort:new AbortController(),last:'',raw:'',since:0,began:null};
      session=s;
      for(const el of [source,target,method])el.disabled=true;
      install.hidden=true;
      go.classList.add('stop');go.textContent=t.Stop;go.setAttribute('aria-label',t.Stop);
      message(t.Starting);
      try{
        if(method.value==='native'){
          const activate=publisherAudio(video,s.to);
          if(!activate){problem(t.NoAudio);return;}
          s.restoreAudio=activate();
          lastPair={from:s.from,to:s.to};
          fold.disabled=false;message(t.Publisher);collapse();return;
        }
        const Engine=audioEngine(g);
        if(s.audio){
          if(!Engine||!canListen) {problem(t.NoAudio);return;}
          const state=await Engine.available({langs:[regional[s.from]],processLocally:true});
          if(!running(s)) return;
          if(state!=='available'){
            problem(state==='downloadable'?t.Pack:state==='downloading'?t.Preparing:t.NoAudio);
            install.hidden=!(state==='downloadable' && Engine.install);
            return;
          }
        }
        // If the publisher provided the requested subtitles, use those directly.
        const native=!s.audio && trackList(video).find(track=>base(track.language)===s.to);
        if(!native && s.from!==s.to){
          const opts={sourceLanguage:s.from,targetLanguage:s.to};
          if(!g.Translator || (await g.Translator.availability(opts))==='unavailable'){
            if(running(s))problem(t.NoPair);return;
          }
          if(!running(s))return;
          const instance=await g.Translator.create({...opts,signal:s.abort.signal,monitor:events=>{
            events.addEventListener('downloadprogress',e=>{
              if(running(s))message(t.Preparing+' '+Math.round(100*e.loaded/Math.max(e.total||1,e.loaded))+'%');
            });
          }});
          if(!running(s)){instance.destroy();return;}
          s.translator=instance;
        }
        if(!running(s))return;
        if(!s.audio){
          const matches=trackList(video).filter(track=>base(track.language)===s.from || !track.language);
          s.track=native||matches.find(track=>track.mode==='showing')||matches[0];
          if(s.track?.mode==='disabled'){s.restore=true;s.track.mode='hidden';}
          if(!s.track && !youtube){problem(t.Wait);return;}
        }
        s.queue=pipeline(text=>s.translator?s.translator.translate(text,{signal:s.abort.signal}):text,
          text=>deliver(s,text),()=>{if(session===s)problem(t.Error);});
        lastPair={from:s.from,to:s.to}; // language codes only, forgotten when this page closes
        fold.disabled=false;
        message(video.paused?t.Quiet:t.Ready);s.checkAt=performance.now()+4000;
        if(!video.paused)collapse();
        resume(s);
      }catch{if(session===s)problem(s.audio && !audioEngine(g)?t.NoAudio:t.Error);}
    }
    function poll(s,now){
      if(s.audio || video.paused || video.seeking || !s.queue)return;
      const text=captionText(video,s.track,youtube);
      if(text!==s.raw){s.raw=text;s.since=now;s.began??=now;}
      if(!text){
        s.began=null;
        if(now-s.since>1100)s.last='';
        if(!s.received && now>s.checkAt){message(t.Wait);title.textContent=t.Wait;}
        return;
      }
      if(text===s.last || (!s.track && now-s.since<270 && now-s.began<1550))return;
      s.began=null;
      if(!s.received){s.received=true;message(t.Ready);title.textContent=s.to.toUpperCase()+' · '+t.Ready;}
      const fresh=nextWords(s.last,text);
      s.last=text;
      if(fresh)s.queue.add(fresh);
    }
    function tickNow(){
      if(!valid()||!box.isConnected){close();return;}
      const now=performance.now();
      if(now>=nextCheck && !checking){
        checking=true;nextCheck=now+1800;
        access(false).then(resp=>{
          if(closed)return;
          if(!resp?.ok || !valid() || resp.lang!==uiLang){close();return;}
          permittedUntil=performance.now()+4500;checking=false;
        }).catch(close);
      }
      try { if(session)poll(session,now); }catch{problem(t.Error);}
    }
    const tick=setInterval(tickNow,130);
    const trusted=(el,fn)=>on(el,'click',e=>{if(e.isTrusted && valid())fn();});
    trusted(end,close);trusted(halt,close);trusted(fold,collapse);trusted(title,expand);
    trusted(go,()=>session?stop():void start());
    trusted(install,async()=>{
      if(method.value!=='audio' || packRequest || session || install.hidden)return;
      const lang=source.value;
      // The browser owns the download. Changing input or timing out must
      // immediately let the viewer use captions without waiting for it.
      const request=packRequest={};
      const finish=text=>{
        if(packRequest!==request)return;
        releasePackControls();
        if(valid())message(text);
      };
      request.timer=setTimeout(()=>finish(t.NoAudio),45000);
      install.disabled=go.disabled=true;message(t.Preparing);
      try{
        const ok=await audioEngine(g).install({langs:[regional[lang]],processLocally:true});
        finish(ok?t.Done:t.NoAudio);
      }catch{finish(t.NoAudio);}
    });
    for(const el of [source,target,method])on(el,'change',()=>{releasePackControls();install.hidden=true;message('');});
    on(original,'input',()=>{if(speaking)duck.lower(Number(original.value)/100);});
    on(dub,'input',()=>{if(!Number(dub.value)){hush();show.checked=true;sub.hidden=!line.textContent;}});
    on(show,'change',()=>{if(!voice.checked || !Number(dub.value))show.checked=true;sub.hidden=!show.checked||!line.textContent;});
    on(voice,'change',()=>{if(!voice.checked){hush();show.checked=true;sub.hidden=!line.textContent;}});
    on(shadow,'keydown',e=>{e.stopPropagation();if(e.key==='Escape'&&e.isTrusted)close();});
    for(const event of ['pause','seeking','waiting'])on(video,event,()=>{if(session){reset(session);message(t.Quiet);}});
    for(const event of ['playing','seeked'])on(video,event,()=>{
      if(session?.restoreAudio)message(t.Publisher);
      if(session?.queue){message(t.Ready);resume(session);}
    });
    for(const event of ['emptied','ended','encrypted','error','loadstart'])on(video,event,close);
    for(const event of ['pagehide','popstate','hashchange'])on(window,event,close);
    on(document,'yt-navigate-start',close);
    on(document,'visibilitychange',()=>{if(document.hidden)close();});
    on(document,'fullscreenchange',layout);
    on(window,'scroll',layout);on(window,'resize',layout);
    const resize=new ResizeObserver(layout);resize.observe(video);
    life.signal.addEventListener('abort',()=>resize.disconnect(),{once:true});
    fold.disabled=true;layout();expand();
    return {valid,expand,close};
  }
})();
