const sample = {
  id: 'sample',
  title: 'A slow morning',
  passages: [
    'The kettle clicked off just as sunlight reached the kitchen floor. Outside, a bicycle rolled past the window, its bell ringing once at the corner. Maya poured her tea and opened the notebook she had left beside the stove. At the top of the page she wrote three things she wanted to notice before the day got busy.',
    'By the time Maya stepped outside, the pavement had dried. She stopped at the bakery and bought a small loaf still warm from the oven. The baker wrapped it in paper and asked if she was walking to the park. Maya had planned to go straight home, but the sky was clear and she had nowhere to be for another hour.',
    'At the park, she sat on the bench nearest the pond. Two ducks were making slow circles around a fallen branch. Maya tore a piece from the loaf and ate it while it was still warm. Later, in her notebook, she wrote down the sound of the bicycle bell, the smell of the bakery, and the line the ducks left across the water.'
  ]
};

const ui = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map(element => [element.id, element])
);
const fileLimits = new Map([
  ['txt', 2], ['epub', 25], ['pdf', 25]
]);
const passageSize = 520;
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;
const storagePrefix = 'keyleaf:';
const transientState = new Map();
const emptySession = () => ({ typed: '', attempts: 0, hits: 0, ms: 0, done: false });
let database;
let texts = [sample];
let active = sample;
let page = 0;
let target = [];
let typed = [];
let session = emptySession();
let startedAt = null;
let composing = false;
let shown = [];
let installPrompt;
let storageWarning = false;

function letters(value) {
  const normalized = value.normalize('NFC');
  return segmenter ? Array.from(segmenter.segment(normalized), part => part.segment) : Array.from(normalized);
}

function comparable(character) {
  return character?.replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"').replace(/[–—]/g, '-');
}

function same(entered, expected) {
  return comparable(entered) === comparable(expected);
}

function splitText(value) {
  const content = value.replace(/\r\n?|\u2028/g, '\n').replace(/\u2029/g, '\n\n')
    .replace(/[\p{Zs}\t]+/gu, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\u0001')
    .replace(/\n/g, ' ')
    .replace(/\u0001/g, '\n')
    .trim()
    .normalize('NFC');
  const passages = [];
  let start = 0;
  let graphemes;
  while (content.length - start > passageSize) {
    const limit = start + passageSize;
    const window = content.slice(start, limit + 1);
    const paragraphEnd = window.lastIndexOf('\n');
    const wordEnd = window.lastIndexOf(' ');
    const boundary = paragraphEnd >= passageSize / 2 ? paragraphEnd : wordEnd;
    let end = start + boundary;
    if (boundary <= 0 && segmenter) {
      graphemes ??= segmenter.segment(content);
      const crossing = graphemes.containing(limit);
      end = crossing.index > start ? crossing.index : start + crossing.segment.length;
    } else if (boundary <= 0) {
      // Keep a surrogate pair together when grapheme segmentation is unavailable.
      end = /[\uD800-\uDBFF]/.test(content[limit - 1]) ? limit - 1 : limit;
    }
    passages.push(content.slice(start, end).trim());
    start = end;
    while (start < content.length && /\s/.test(content[start])) start++;
  }
  if (start < content.length) passages.push(content.slice(start));
  return passages;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('keyleaf', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('texts', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function textStore(mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('texts', mode);
    const request = action(transaction.objectStore('texts'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error || request.error);
  });
}

function notice(message, working = false) {
  ui.message.classList.toggle('working', working);
  ui.message.textContent = message;
  ui.message.hidden = !message;
}

function readState(key, fallback) {
  if (transientState.has(key)) return transientState.get(key);
  try {
    return JSON.parse(localStorage.getItem(storagePrefix + key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeState(key, value) {
  try {
    localStorage.setItem(storagePrefix + key, JSON.stringify(value));
    transientState.delete(key);
  } catch {
    transientState.set(key, value);
    storageWarning = true;
    notice('Browser storage is unavailable or full. New progress may not be saved.');
  }
}

function sessionKey() {
  return `${active.id}:passage:${page}`;
}

function elapsed() {
  return session.ms + (startedAt === null ? 0 : performance.now() - startedAt);
}

function saveSession() {
  writeState(sessionKey(), { ...session, ms: Math.round(elapsed()) });
}

function pause() {
  if (startedAt === null) return;
  session.ms = elapsed();
  startedAt = null;
  saveSession();
  paintMetrics();
}

function paintMetrics() {
  const correct = typed.reduce((count, character, index) => count + Number(same(character, target[index])), 0);
  const milliseconds = elapsed();
  ui.speed.textContent = session.attempts && milliseconds >= 2000
    ? Math.round(correct * 12000 / milliseconds)
    : '—';
  ui.accuracy.textContent = session.attempts ? Math.round(session.hits / session.attempts * 100) + '%' : '—';
  ui.progress.textContent = Math.floor(correct / Math.max(target.length, 1) * 100) + '%';
}

function paintPassage(follow = false) {
  const cursor = typed.length >= target.length
    ? target.findIndex((character, index) => !same(typed[index], character))
    : typed.length;
  shown.forEach((element, index) => {
    const entered = typed[index];
    element.classList.toggle('correct', entered !== undefined && same(entered, target[index]));
    element.classList.toggle('incorrect', entered !== undefined && !same(entered, target[index]));
    element.classList.toggle('current', !session.done && index === cursor);
  });
  if (follow && shown[cursor]) {
    const reader = ui.reader.getBoundingClientRect();
    const marker = shown[cursor].getBoundingClientRect();
    if (marker.bottom > reader.bottom - 16 || marker.top < reader.top + 8) {
      ui.reader.scrollTop += marker.top - reader.top - Math.min(90, reader.height / 2);
    }
  }
  paintMetrics();
  ui.complete.textContent = session.done
    ? (page === active.passages.length - 1 ? 'Final passage complete' : 'Passage complete')
    : '';
  ui['typing-hint'].textContent = session.done
    ? (page < active.passages.length - 1 ? 'Select Next to keep practising.' : 'Restart this passage or choose another text.')
    : 'Use Backspace to correct mistakes. Press Enter for ↵.';
  ui.typing.readOnly = session.done;
}

function loadPassage() {
  target = letters(active.passages[page]);
  session = { ...emptySession(), ...readState(sessionKey(), {}) };
  typed = letters(session.typed);
  composing = false;
  ui.title.textContent = active.title;
  ui['page-label'].textContent = `Passage ${page + 1} of ${active.passages.length}`;
  ui.previous.disabled = page === 0;
  ui.next.disabled = page + 1 === active.passages.length;
  ui.typing.value = session.typed;
  ui.typing.setSelectionRange(session.typed.length, session.typed.length);
  shown = target.map(character => {
    const span = document.createElement('span');
    if (character === '\n') {
      span.classList.add('break');
      const marker = document.createElement('span');
      marker.setAttribute('aria-hidden', 'true');
      marker.textContent = '↵';
      span.append(marker, '\n');
    } else {
      span.textContent = character;
    }
    return span;
  });
  ui.passage.replaceChildren(...shown);
  ui.reader.scrollTop = 0;
  paintPassage(true);
}

function selectText(text) {
  pause();
  active = text;
  const rememberedPage = readState(`${text.id}:page`, 0);
  page = Number.isInteger(rememberedPage) && rememberedPage >= 0 && rememberedPage < text.passages.length
    ? rememberedPage : 0;
  writeState('active', active.id);
  loadPassage();
  renderTexts();
}

function movePage(offset) {
  const nextPage = page + offset;
  if (nextPage < 0 || nextPage >= active.passages.length) return;
  pause();
  page = nextPage;
  writeState(`${active.id}:page`, page);
  loadPassage();
  ui.typing.focus();
}

function renderTexts() {
  const existing = new Map([...ui.texts.children].map(item => [item.dataset.id, item]));
  const items = texts.map(text => {
    let row = existing.get(text.id);
    if (!row) {
      row = document.createElement('li');
      row.dataset.id = text.id;
      const choose = document.createElement('button');
      choose.type = 'button';
      choose.className = 'text-choice';
      const title = document.createElement('strong');
      title.textContent = text.title;
      const detail = document.createElement('small');
      const count = text.passages.length;
      detail.textContent = text.id === sample.id ? 'Sample text' : `${count} passage${count === 1 ? '' : 's'}`;
      choose.append(title, detail);
      choose.addEventListener('click', () => {
        selectText(text);
        choose.focus();
      });
      row.append(choose);
      if (text.id !== sample.id) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'remove';
        remove.setAttribute('aria-label', `Remove ${text.title}`);
        remove.textContent = '×';
        remove.addEventListener('click', () => confirmRemoval(text));
        row.append(remove);
      }
    }
    row.firstElementChild.setAttribute('aria-current', String(text.id === active.id));
    return row;
  });
  if (items.length !== existing.size || items.some((item, index) => item !== ui.texts.children[index])) {
    ui.texts.replaceChildren(...items);
  }
}

function confirmRemoval(text) {
  const dialog = ui['remove-dialog'];
  ui['remove-help'].textContent = `“${text.title}” and its saved practice progress will be removed from this browser.`;
  dialog.returnValue = '';
  dialog.addEventListener('close', async () => {
    if (dialog.returnValue !== 'remove') return;
    try {
      await textStore('readwrite', store => store.delete(text.id));
      texts = texts.filter(item => item.id !== text.id);
      if (text.id === active.id) selectText(sample);
      else renderTexts();
      for (const key of transientState.keys()) {
        if (key.startsWith(text.id + ':')) transientState.delete(key);
      }
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(`${storagePrefix}${text.id}:`)) localStorage.removeItem(key);
      }
    } catch {
      notice('The text or its practice progress could not be removed completely.');
    }
    ui.import.focus();
  }, { once: true });
  dialog.showModal();
}

function readPlainText(buffer) {
  const bytes = new Uint8Array(buffer);
  let encoding = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  return new TextDecoder(encoding, { fatal: true }).decode(buffer);
}

async function importFile(file) {
  if (!file) return;
  const format = /\.([a-z]+)$/i.exec(file.name)?.[1].toLowerCase();
  const limit = fileLimits.get(format);
  if (!limit) {
    notice('Choose a TXT, EPUB, or PDF file.');
    return;
  }
  if (file.size > limit * 1024 * 1024) {
    notice(`Choose a ${format.toUpperCase()} file up to ${limit} MB.`);
    return;
  }
  notice(`Reading “${file.name}”…`, true);
  ui.import.disabled = true;
  let ImportError;
  let saving = false;
  try {
    const buffer = await file.arrayBuffer();
    let value;
    if (format === 'txt') {
      try {
        value = readPlainText(buffer);
      } catch {
        notice('Save the file as UTF-8 and try again.');
        return;
      }
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) {
        notice('This file contains unsupported control characters. Choose a plain-text file.');
        return;
      }
    } else {
      const readers = await import('./document-import.mjs');
      ImportError = readers.ImportError;
      value = format === 'epub' ? await readers.readEpub(buffer)
        : await readers.readPdf(buffer, (pageNumber, total) => {
          if (pageNumber === 1 || pageNumber % 10 === 0 || pageNumber === total) {
            notice(`Reading PDF · Page ${pageNumber} of ${total}…`, true);
          }
        });
      // Discard invisible formatting that has no key equivalent.
      value = value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '');
    }
    const passages = splitText(value);
    if (!passages.length) {
      const messages = {
        txt: 'This file is empty. Choose a file containing text.',
        epub: 'No readable text was found. Choose a DRM-free EPUB containing text chapters.',
        pdf: 'No selectable text was found. For a scanned PDF, run OCR first and import the searchable copy.'
      };
      notice(messages[format]);
      return;
    }
    saving = true;
    const text = {
      id: crypto.randomUUID(),
      title: file.name.slice(0, -(format.length + 1)).trim() || 'Untitled text',
      passages,
      importedAt: Date.now()
    };
    if (!database) database = await openDatabase();
    await textStore('readwrite', store => store.add(text));
    texts.push(text);
    selectText(text);
    ui.typing.focus();
    notice(storageWarning ? 'Browser storage is unavailable or full. New progress may not be saved.' : '');
  } catch (error) {
    if (ImportError && error instanceof ImportError) {
      notice(error.message);
    } else if (saving) {
      notice('The text could not be saved. Check that browser storage is available and try again.');
    } else {
      notice(`This ${format.toUpperCase()} file could not be read. Try a different copy.`);
    }
  } finally {
    ui.import.disabled = false;
  }
}

function checkInput() {
  if (composing || session.done) return;
  const value = ui.typing.value.normalize('NFC');
  let incoming = letters(value);
  if (incoming.length > target.length) {
    incoming = incoming.slice(0, target.length);
    ui.typing.value = incoming.join('');
  }
  let prefix = 0;
  while (prefix < Math.min(typed.length, incoming.length) && typed[prefix] === incoming[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (suffix < Math.min(typed.length, incoming.length) - prefix &&
    typed[typed.length - 1 - suffix] === incoming[incoming.length - 1 - suffix]) {
    suffix++;
  }
  const addedEnd = incoming.length - suffix;
  if (addedEnd > prefix) {
    if (startedAt === null) startedAt = performance.now();
    for (let index = prefix; index < addedEnd; index++) {
      session.attempts++;
      if (same(incoming[index], target[index])) session.hits++;
    }
  }
  typed = incoming;
  session.typed = typed.join('');
  session.done = typed.length === target.length && typed.every((character, index) => same(character, target[index]));
  if (session.done) pause();
  saveSession();
  paintPassage(true);
}

ui.typing.addEventListener('input', checkInput);
ui.typing.addEventListener('compositionstart', () => { composing = true; });
ui.typing.addEventListener('compositionend', () => {
  composing = false;
  checkInput();
});
ui.typing.addEventListener('blur', pause);
ui.typing.addEventListener('paste', event => event.preventDefault());
ui.typing.addEventListener('drop', event => event.preventDefault());
ui.typing.addEventListener('beforeinput', event => {
  if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop') event.preventDefault();
});
ui.reader.addEventListener('click', () => {
  if (!window.getSelection()?.toString()) ui.typing.focus();
});
ui.previous.addEventListener('click', () => movePage(-1));
ui.next.addEventListener('click', () => movePage(1));
ui.restart.addEventListener('click', () => {
  pause();
  writeState(sessionKey(), emptySession());
  loadPassage();
  ui.typing.focus();
});
ui.import.addEventListener('click', () => ui.file.click());
ui.file.addEventListener('change', () => {
  const file = ui.file.files[0];
  ui.file.value = '';
  void importFile(file);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
});
window.addEventListener('pagehide', pause);
window.addEventListener('blur', pause);
window.setInterval(() => {
  if (startedAt !== null) paintMetrics();
}, 1000);

const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
ui.install.hidden = Boolean(standalone);
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener('appinstalled', () => { ui.install.hidden = true; });
ui.install.addEventListener('click', async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    await prompt.prompt();
    return;
  }
  ui['install-help'].textContent = window.isSecureContext
    ? 'Open your browser menu and look for Install app or Add to Home Screen. On iPhone or iPad, use Safari’s Share menu and choose Add to Home Screen.'
    : 'Open Keyleaf on an HTTPS website or localhost first, then use your browser’s install option.';
  ui['install-dialog'].showModal();
});

async function initialize() {
  ui.import.disabled = true;
  ui.practice.inert = true;
  loadPassage();
  const rememberedText = readState('active', sample.id);
  try {
    database = await openDatabase();
    const saved = await textStore('readonly', store => store.getAll());
    texts = [sample, ...saved.sort((left, right) => right.importedAt - left.importedAt)];
  } catch {
    notice('Saved texts are currently unavailable. You can still practise the sample.');
  } finally {
    selectText(texts.find(text => text.id === rememberedText) || sample);
    ui.practice.inert = false;
    ui.import.disabled = false;
  }
}

void initialize();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    if (!storageWarning) notice('Offline setup failed. You can still practise while online.');
  });
}
