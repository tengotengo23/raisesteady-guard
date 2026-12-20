// One elapsed-time window shared by browsing and video. Extra minutes
// granted by a parent remain separate. Nothing here changes content rules.
import { normBedtime, parseHM, isBedtimeAt, LOCAL_CLOCK } from './schedule.js';

const STEPS = [5,3,1];

export function finishAt(state, { day, record, self, bed, now, clock=LOCAL_CLOCK, homeworkStart }) {
  if (day !== clock.day(now) || !record || state.paused || state.bedtime || state.homework ||
      isBedtimeAt(now,bed,clock)) return null;
  const used = record.used ?? 0;
  if (!Number.isInteger(used) || used < 0 || used > STEPS.length) return null;
  const seconds = clock.secondsSinceMidnight(now);
  let cutoff = 86400;
  for (const time of [normBedtime(bed)?.start, homeworkStart]) {
    const start = parseHM(time);
    if (start != null && start*60 > seconds) cutoff = Math.min(cutoff,start*60);
  }
  const end = Math.round(now+(cutoff-seconds)*1000);
  const shown = ms => {
    const s = Math.floor(clock.secondsSinceMidnight(ms));
    return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(v=>String(v).padStart(2,'0')).join(':');
  };
  if (record.until > now) {
    if (!used || !Number.isSafeInteger(record.until) || record.until > now+STEPS[used-1]*60000 ||
        (record.byChild && !self)) return null;
    const until = Math.min(end,record.until);
    return {day,used,until,time:shown(until)};
  }
  if (!(state.timeOver && state.limits.browseMin>0 || state.videoOver && state.limits.videoMin>0)) return null;
  const next = STEPS[used];
  if (!next) return {day,used,self,done:true};
  const until = Math.min(end,now+next*60000);
  return {day,used,next,self,short:until<now+next*60000,time:shown(until),proposed:until};
}

export function withFinish(state, finish, now) {
  const s={...state,finish};
  if (!finish?.until || finish.until<=now || s.bedtime || s.homework || s.paused) return s;
  const seconds = Math.ceil((finish.until-now)/1000);
  if (s.limits.browseMin>0) {
    s.browseLeftSec = Math.max(s.browseLeftSec,seconds);
    s.timeOver = false;
  }
  if (s.limits.videoMin>0) {
    s.videoLeftSec = Math.max(s.videoLeftSec,seconds);
    s.videoOver = false;
  }
  return s;
}
