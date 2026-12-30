// Which examples this browser profile has already shown as solved, so that a reload or a new tab cannot turn a
// remembered answer into "solved alone". Only example names are kept: no answers, scores, ages or times.
const KEY = 'kg.learn.seen';
const ERASED = 'kg.learn.erased';
const unsaved = new Set(); // names the browser refused to store: kept for this page only
let met = 0; // the last erasure this page has dealt with: the same one comes with every refresh

function read() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

export function seenExamples() {
  return {
    has: (id) => unsaved.has(id) || read().includes(id),
    add(id) {
      try { localStorage.setItem(KEY, JSON.stringify([...read().filter((x) => x !== id), id].slice(-200))); } catch { unsaved.add(id); }
    },
  };
}

// "Turn off and erase progress" on the parent page reaches this list too. The agent sends the moment of the last
// erasure with its state; a moment this browser has not met yet clears the list, once.
export function eraseSeen(moment) {
  if (!Number.isInteger(moment) || moment <= 0 || moment === met) return;
  met = moment;
  unsaved.clear();
  try {
    if (localStorage.getItem(ERASED) === String(moment)) return;
    localStorage.removeItem(KEY);
    localStorage.setItem(ERASED, String(moment));
  } catch { /* this browser stores nothing */ }
}
