// Together mode. Never fetch images again or send pixels off this page.
// A small local sample is a warning signal only. It cannot recognise a scene.
(() => {
  'use strict';
  const api=globalThis.browser??globalThis.chrome;
  if(!api?.runtime || globalThis.kgImageGuard)return;
  globalThis.kgImageGuard=true;
  const attr='data-kg-image-state';
  const masks=new WeakSet();
  let enabled=false,style,control,target,labels,observer;
  const post=async type=>{try{return await api.runtime.sendMessage({type:'kg:core:'+type})}catch{return null}};
  const canvas=document.createElement('canvas');canvas.width=canvas.height=24;
  const suspicious=/(?:graphic[-_ ]?(?:injury|violence)|gore(?!\p{L})|bloody|bloodbath|decapitat|nsfw|porn|nudes?(?!\p{L})|порно|окровав|расчлен|кровав|სისხლიან|პორნო)/iu;
  // P2-418 (G09): names and lessons that carry one of these words ("Bloody Sunday", "Al Gore") are read without it.
  // Queen "Bloody Mary" is also a ghost in horror pictures: the name does not count beside a word for fright.
  const mary=/bloody[-_ ]mary/giu,fright=/horror|ghost|jump[-_ ]?scare|scary|creepy|призрак|ужас|страшн|скример|მოჩვენებ|საშინელ/iu;
  const names=/bloody[-_ ](?:sunday|assizes|code|tower)|(?<!\p{L})al(?:bert)?[-_ ]gore(?!\p{L})(?![-_ ]+(?:gallery|video|scene))|gore[-_ ]?tex|кровав\p{L}*[-_ ]воскресен\p{L}*|სისხლიანი[-_ ]კვირა\p{L}*/giu;
  // Dark red on black is also lava, Mars or a rose. A caption that says so answers the colour sample only,
  // never the words above.
  const redSubjects=/(?<!\p{L})(?:volcan|lava|magma|mars(?!\p{L})|planet|eclipse|nebula|galaxy|ros(?:e|es|a)(?!\p{L})|tulip|poppy|poppies|cherr(?:y|ies)|strawberr|apples?(?!\p{L})|autumn|sunset|ladybird|ladybug|curtain|heart diagram|вулкан|лав(?:а|ы|ой)(?!\p{L})|магм|марс(?!\p{L})|планет|затмени|туманност|роз(?:а|ы)(?!\p{L})|тюльпан|мак(?:и)?(?!\p{L})|вишн|клубник|осен|закат|ვულკან|ლავა|მაგმა|მარსი|პლანეტ|დაბნელებ|ვარდი|ტიტა|ყაყაჩო|ალუბალ|მარწყვ|შემოდგომ)/iu;
  // No exemption when the caption also has a word for injury, death or crime ("sunset murder scene").
  const harm=/(?<!\p{L})(?:wound|injur|stab(?:b|s?(?!\p{L}))|murder|corpse|dead body|kill(?:s|ed|er|ers|ing)?(?!\p{L})|victim|crim(?:e|es|inal)(?!\p{L})|gunshot|massacre|suicid|autops|ранен|ран(?:а|ы|ой)(?!\p{L})|убий|убит|труп(?!п)|м[её]ртв|жертв|преступл|самоуби|ჭრილობ|მკვლელ|მოკლ(?:ულ|ა(?!\p{L})|ეს)|გვამ(?:ი|ის|ებ)?(?!\p{L})|მკვდ|მსხვერპლ|დანაშაულ)/iu;
  const subject=text=>redSubjects.test(text)&&!harm.test(text);
  function classify(img){
    const origin=img.currentSrc||img.src;
    const metadata=[img.alt,img.title,origin.startsWith('data:')?'':origin.slice(0,400)].join(' ');
    const words=metadata.replace(names,' ');
    if(suspicious.test(fright.test(words)?words:words.replace(mary,' ')))return 'hidden';
    if(!img.naturalWidth||!img.naturalHeight)return 'unreadable';
    // A small source may be enlarged into a full thumbnail by CSS.
    if((img.naturalWidth<72||img.naturalHeight<56)&&(img.width<72||img.height<56))return 'small';
    try{
      // Reset the canvas origin if a previous cross-origin sample failed.
      canvas.width=24;
      // Let the browser choose accelerated or software 2D rendering.
      const ctx=canvas.getContext('2d');
      ctx.drawImage(img,0,0,24,24);
      const p=ctx.getImageData(0,0,24,24).data;
      let darkRed=0,shadow=0;
      for(let i=0;i<p.length;i+=4){
        if(p[i+3]<160)continue;
        if(p[i]>76&&p[i]<202&&p[i]>p[i+1]*2.1&&p[i]>p[i+2]*1.9)darkRed++;
        if(Math.max(p[i],p[i+1],p[i+2])<64)shadow++;
      }
      return darkRed>85&&shadow>75&&!subject([img.alt,img.title].join(' '))?'hidden':'ok';
    }catch{
      // The browser forbids inspecting cross-origin pixels without CORS.
      return 'unreadable';
    }
  }
  function scan(img){
    if(!enabled||!(img instanceof HTMLImageElement)||!img.isConnected)return;
    if(masks.has(img)){img.setAttribute(attr,'reported');return}
    if(!img.complete){img.removeAttribute(attr);return}
    const result=classify(img);
    if(result==='small')sizes?.observe(img);
    else sizes?.unobserve(img);
    img.setAttribute(attr,result==='small'?'ok':result);
  }
  const sizes=globalThis.ResizeObserver && new ResizeObserver(entries=>{
    for(const {target:img,contentRect:r} of entries)if(r.width>=72&&r.height>=56)scan(img);
  });
  function show(e){
    if(!enabled||!(e.target instanceof HTMLImageElement))return;
    const r=e.target.getBoundingClientRect();
    if(r.width<72||r.height<56)return;
    target=e.target;
    control.textContent=masks.has(target)?labels.hidden:
      target.getAttribute(attr)==='unreadable'?labels.unreadable:labels.report;
    control.hidden=false;
    control.style.left=Math.max(0,Math.min(innerWidth-control.offsetWidth,r.left+4))+'px';
    control.style.top=Math.max(0,Math.min(innerHeight-control.offsetHeight,r.top+4))+'px';
  }
  function hide(){if(control)control.hidden=true;target=null}
  function load(e){scan(e.target)}
  function init(config){
    if(!config || config.mode!=='together'){
      if(!enabled)return;
      enabled=false;observer?.disconnect();sizes?.disconnect();hide();
      document.removeEventListener('load',load,true);
      document.removeEventListener('pointerover',show,true);
      window.removeEventListener('scroll',hide,true);
      style?.remove();control?.remove();
      for(const img of document.querySelectorAll('img['+attr+']')){
        if(img.getAttribute(attr)==='ok')img.removeAttribute(attr);
        // Do not reveal a masked image to a child on mode expiry.
        else img.style.setProperty('filter','brightness(0)','important');
      }
      return;
    }
    if(enabled)return;
    if(!document.documentElement){
      document.addEventListener('DOMContentLoaded',()=>post('image-mode').then(init),{once:true});return;
    }
    enabled=true;labels=config;
    style=document.createElement('style');
    style.textContent='img:not(['+attr+'="ok"]){filter:brightness(0)!important;transition:none!important}';
    document.documentElement.append(style);
    control=document.createElement('button');control.hidden=true;control.type='button';
    control.setAttribute('data-kg-report-image','');
    control.style.cssText='position:fixed!important;z-index:2147483647!important;background:#282858!important;color:white!important;border:1px solid white!important;font:600 13px system-ui!important;padding:8px!important;border-radius:9px!important;max-width:90vw!important;cursor:pointer!important';
    control.addEventListener('click',e=>{
      if(!e.isTrusted||!enabled||!target||masks.has(target))return;
      e.preventDefault();e.stopPropagation();
      masks.add(target);target.setAttribute(attr,'reported');
      target.style.setProperty('filter','brightness(0)','important');
      control.textContent=labels.hidden;
      post('hide-image');
    });
    document.documentElement.append(control);
    document.addEventListener('load',load,true);
    document.addEventListener('pointerover',show,true);
    window.addEventListener('scroll',hide,true);
    observer=new MutationObserver(records=>{
      const changed=new Set();
      for(const r of records){
        if(r.type==='attributes'){changed.add(r.target);continue}
        for(const child of r.addedNodes){
          if(child.nodeType!==1)continue;
          if(child instanceof HTMLImageElement)changed.add(child);
          child.querySelectorAll?.('img').forEach(img=>changed.add(img));
        }
      }
      changed.forEach(scan);
    });
    observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['src','srcset','alt','title']});
    document.querySelectorAll('img').forEach(scan);
  }
  api.runtime.onMessage.addListener(msg=>{if(msg?.type==='kg:images:mode')init(msg)});
  // Hold images until the first mode response on a new page. The
  // background script does not need access to any image or its URL.
  const pending=document.createElement('style');
  pending.textContent='img{visibility:hidden!important}';
  document.documentElement?.append(pending);
  const timer=setTimeout(()=>pending.remove(),3000);
  post('image-mode').then(init).finally(()=>{clearTimeout(timer);pending.remove()});
  window.addEventListener('pageshow',e=>{if(e.persisted)post('image-mode').then(init)});
})();
