// Optional "Read aloud" for the lessons. Only a voice installed on this device is used, so no text leaves it.
// Without such a voice for the page's language (often the case for Georgian) the button stays hidden.
export function localVoice(voices, lang) {
  return voices.find((v) => v.localService === true && String(v.lang).toLowerCase().split(/[-_]/)[0] === lang) || null;
}

export function setupSpeak(t, lang) {
  const button = document.getElementById('readAloud');
  const synth = globalThis.speechSynthesis;
  let panel = null, speaking = null;
  const voice = () => (synth ? localVoice(synth.getVoices(), lang) : null);
  function stop() {
    speaking = null;
    synth?.cancel();
    button.textContent = t('readAloud');
  }
  const refresh = () => { button.hidden = !panel || !voice(); };
  button.addEventListener('click', () => {
    if (speaking) return stop();
    const chosen = voice();
    if (!chosen || !panel) return;
    synth.cancel();
    const words = new SpeechSynthesisUtterance(panel.innerText);
    words.voice = chosen;
    words.lang = chosen.lang;
    words.onend = words.onerror = () => { if (speaking === words) stop(); };
    speaking = words;
    button.textContent = t('stopReading');
    synth.speak(words);
  });
  synth?.addEventListener?.('voiceschanged', refresh);
  const lesson = document.getElementById('lesson');
  // Any other button changes the lesson: never go on reading words that are no longer on the page.
  lesson.addEventListener('click', (e) => {
    const other = e.target.closest?.('button');
    if (speaking && other && other !== button) stop();
  });
  lesson.addEventListener('input', (e) => { if (speaking && e.target.type === 'range') stop(); }); // the lever moved
  lesson.addEventListener('close', () => { panel = null; stop(); });
  return (section) => { stop(); panel = section; refresh(); };
}
