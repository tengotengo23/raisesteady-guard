// Toolbar popup: time left, what is on, one honest line, the parent link.
import { APP_NAME } from '../ui/brand.js';
import { setupEmergency } from '../ui/emergency.js';
import { loadI18n, applyI18n, fmtMinutes } from '../ui/i18n.js';
import { api, ask, getStatus, el, setMeter } from '../ui/page.js';

const $ = (id) => document.getElementById(id);

async function main() {
  const t = await loadI18n('core');
  applyI18n(t);
  setupEmergency($('sos'), t).catch(() => {});
  document.title = APP_NAME;
  $('name').textContent = APP_NAME;
  const s = await getStatus(5000);
  if (!s) {
    $('statusText').textContent = t('statusMissing');
    $('retryStatus').hidden = false;
    $('retryStatus').onclick = () => location.reload();
    return;
  }
  $('statusNotice').hidden = true;
  $('ppTime').parentElement.hidden = $('ppOn').parentElement.hidden = false;
  $('parent').hidden = false;
  const voiceButton = $('voiceOpen');
  if (voiceButton) {
    voiceButton.hidden = !!(s.videoVoiceOff || s.paused || s.homework || s.timeOver || s.videoOver || s.finish?.until);
    voiceButton.onclick = async () => {
      try {
        const [active] = await api.tabs.query({active: true, currentWindow: true});
        const opened = await api.tabs.sendMessage(active.id, {type:'kg:open-voice'}, {frameId:0});
        if (opened?.ok) { window.close(); return; }
      } catch { /* No permitted player on this tab. */ }
      $('voiceInfo').hidden = false;
    };
  }
  if(!s.standalone && s.access){
    $('pc').hidden=false;
    const mode=t(({parent:'pcParent',together:'pcTogether',child:'pcChild'})[s.access]);
    // The minutes left with the mode (P2-416), as on the toolbar badge and the parent page.
    $('pcMode').textContent=s.access!=='child'&&s.accessLeftSec>0?`${mode} · ${t('leftFmt',{t:fmtMinutes(t,s.accessLeftSec)})}`:mode;
    $('backChild').hidden=s.access==='child';
    $('backChild').onclick=async()=>{await ask('return-child');window.close()};
  }
  $('finishTime').hidden = !s.finish?.until;
  if (s.finish?.until) $('finishTime').textContent = t('finishOn', {time:s.finish.time});
  const extra = s.extraMin || 0;
  for (const [k, left, min] of [['browse', s.browseLeftSec, s.limits.browseMin], ['video', s.videoLeftSec, s.limits.videoMin]]) {
    $(`${k}Left`).textContent = left == null ? t('noLimit') : left <= 0 ? t('usedUp') : t('leftFmt', { t: fmtMinutes(t, left) });
    setMeter($(`${k}Meter`), left, min == null ? null : min + extra);
  }
  const row = (label, on) => el('li', {}, el('span', { text: label }), el('span', { class: on ? 'pp-on' : 'pp-off', text: t(on ? 'on' : 'off') }));
  $('list').replaceChildren(
    row(t('f_safesearch'), true),
    row(t('f_suggest'), true),
    row(t('f_filter'), true),
    row(t('f_focus'), s.config.focusMode),
    row(t('f_ads'), s.config.adblock),
    el('li', {}, el('span', { text: s.bedtime ? t('f_bedtime', s.bedtime) : t('f_bedtimeOff') })),
  );
  $('setup').hidden = !(s.standalone && !s.setupDone);
  // Pause and homework time (P2-160), and the honest line about searches while they are recorded.
  const now = s.paused ? t('r_paused_t', { until: s.pausedUntil || '' }) : s.homework ? t('r_homework_t', { end: s.homeworkEnd || '' }) : '';
  $('now').textContent = now;
  $('now').hidden = !now;
  $('honestPlayback').hidden = !s.showPlayback;
  $('honestSearches').hidden = !s.searchesOn;
  const link = $('parent');
  link.href = s.parentUrl;
  if (s.standalone) {
    link.removeAttribute('target');
    link.addEventListener('click', (e) => { e.preventDefault(); api.runtime.openOptionsPage(); window.close(); });
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const quiet = $('quietHelp');
  if (quiet?.open) {
    quiet.open = false;
    quiet.querySelector('summary')?.focus();
  }
});

main();
