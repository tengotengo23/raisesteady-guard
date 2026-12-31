// Short in-memory leases. A browser cannot extend a grant without the service.
export function temporaryAccess(view,now) {
 if(!view || !['parent','together'].includes(view.mode) || !Number.isInteger(view.seconds) ||
    view.seconds<1 || view.seconds>3600)return null;
 return {mode:view.mode,supervised:view.supervised===true,at:now,until:now+Math.min(11000,view.seconds*1000),ends:now+view.seconds*1000};
}
// What every window's toolbar icon shows while an adult mode is on (P2-416): the mode's letter and the minutes
// left, its own colour, and a title that says how to return to Child. Child mode shows nothing.
export function adultBadge(lease,now,t){
 const mode=currentMode(lease,now);
 if(mode==='child')return {text:'',title:'',color:''};
 const n=Math.max(1,Math.ceil((lease.ends-now)/60000));
 const key=lease.supervised?'pcBadgeVideo':mode==='parent'?'pcBadgeParent':'pcBadgeTogether';
 return {text:t(mode==='parent'?'pcLetterParent':'pcLetterTogether')+n,title:t(key,{n}),color:mode==='parent'?'#9b1c1c':'#1d4f91'};
}
export function currentMode(lease,now){
 return lease && now>=lease.at && now<lease.until ? lease.mode : 'child';
}
export function accessRules(s,mode,supervised=false){
 if(mode==='parent')return {...s,timeOver:false,videoOver:false,homework:false,bedtime:false,
   blockAI:false,browseLeftSec:Infinity,videoLeftSec:Infinity};
 if(mode==='together'&&!supervised&&!s.paused&&!s.homework&&!s.bedtime)
   return {...s,timeOver:false,videoOver:false,browseLeftSec:Infinity,videoLeftSec:Infinity};
 return s;
}
