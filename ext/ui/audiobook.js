// A parent can keep one local audiobook in this browser profile. No folder
// access, cloud sync, analytics, remote URLs or new extension permissions.
import { ask } from './page.js';

const mediaTypes = { mp3: 'audio/mpeg', m4b: 'audio/mp4', m4a: 'audio/mp4', ogg:'audio/ogg', wav:'audio/wav' };
const key = 'current';
const $ = id => document.getElementById(id);
export function audioType(file) {
  const ext = file?.name?.split('.').pop()?.toLowerCase();
  return file?.size > 0 && file.size <= 512 * 1024 * 1024 && Object.hasOwn(mediaTypes,ext) ? mediaTypes[ext] : '';
}
function bookStore(mode, work) {
  return new Promise((resolve,reject) => {
    const req = indexedDB.open('guard-family-audio',1);
    req.onupgradeneeded = () => req.result.createObjectStore('books');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('books',mode);
      const q = work(tx.objectStore('books'));
      tx.oncomplete = () => { db.close(); resolve(q.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export function setupAudio(t) {
  const audio = $('bookPlayer'), form = $('bookForm'), pin = $('bookPin'), file = $('bookFile');
  const status = $('bookStatus'), dialog = $('lesson');
  const notify = typeof BroadcastChannel === 'function' ? new BroadcastChannel('guard-family-audio') : null;
  let url, book, tick = 0, version = 0;
  function remember() {
    if (!book || !Number.isFinite(audio.currentTime) || !audio.readyState) return;
    try { localStorage.setItem('guard.book.position',JSON.stringify({ id:book.id, at:audio.ended ? 0 : audio.currentTime })); } catch {}
  }
  function stop() {
    version++;
    remember();
    book = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    audio.hidden = $('bookRemove').hidden = $('bookStart').hidden = true;
    if (url) URL.revokeObjectURL(url);
    url = null;
    form.reset();
    $('bookAdmin').open = false;
    $('bookName').textContent = status.textContent = '';
  }
  async function open() {
    stop();
    const current = version;
    try {
      const value = await bookStore('readonly', store => store.get(key));
      if (current !== version) return;
      if (!value) { $('bookAdmin').open = true; return; }
      book = value;
      $('bookName').textContent = book.title;
      url = URL.createObjectURL(book.audio);
      audio.src = url;
      audio.hidden = $('bookRemove').hidden = false;
    } catch { if (current === version) status.textContent = t('bookError'); }
  }
  audio.addEventListener('loadedmetadata', () => {
    try {
      const pos = JSON.parse(localStorage.getItem('guard.book.position'));
      if (book && pos?.id === book.id && pos.at > 0 && pos.at < audio.duration) { audio.currentTime = pos.at; $('bookStart').hidden = false; } // resumed: offer the start
    } catch {}
  });
  $('bookStart').addEventListener('click', () => { audio.currentTime = 0; $('bookStart').hidden = true; remember(); audio.focus(); });
  audio.addEventListener('error', () => {
    if (!book || !audio.getAttribute('src')) return;
    audio.pause();
    audio.hidden = $('bookStart').hidden = true;
    $('bookAdmin').open = true;
    status.textContent = t('bookError');
  });
  audio.addEventListener('pause',remember);
  audio.addEventListener('ended',remember);
  audio.addEventListener('timeupdate', () => {
    if (Date.now() - tick >= 5000) { tick=Date.now(); remember(); }
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const remove = e.submitter === $('bookRemove');
    const selected = file.files[0], type = audioType(selected);
    if (!remove && !type) { pin.value=''; status.textContent=t('bookError'); return; }
    const current = ++version;
    const check = ask('pin',{pin:pin.value});
    pin.value = '';
    const result = await check;
    if (current !== version || !dialog.open || $('audiobook').hidden) return;
    if (!result?.ok) { status.textContent=t('bookLocked'); return; }
    try {
      await bookStore('readwrite', store => remove ? store.delete(key) : store.put({
        id: crypto.randomUUID(), title:selected.name.slice(0,160), audio:selected.slice(0,selected.size,type),
      }, key));
      if (book) stop();
      try {localStorage.removeItem('guard.book.position');} catch {}
      notify?.postMessage('change');
      if (dialog.open && !$('audiobook').hidden) await open();
    } catch { status.textContent=t('bookError'); }
  });
  if (notify) notify.onmessage = () => {
    if (dialog.open && !$('audiobook').hidden) open();
  };
  dialog.addEventListener('close',stop);
  window.addEventListener('pagehide',stop);
  return open;
}
