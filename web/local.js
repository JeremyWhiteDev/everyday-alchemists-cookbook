// The local backend. server.mjs adds this script to index.html, and it provides the parts of
// claude.ai's window.claude that the page uses. On claude.ai this file is not loaded.
{
const NOT_RUNNING = 'The journal server is not answering. Start it again with "npm start", then try again.';

async function call(path, options) {
  let res;
  try { res = await fetch(path, options); } catch { throw { code: 'unavailable', help: NOT_RUNNING }; }
  if (!res.ok) throw { code: 'failed', help: (await res.json().catch(() => ({}))).error };
  return res;
}
const sendJson = (method, path, body) => call(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });

/* ---------- db: one JSON file per document, kept by the server ---------- */
const listeners = new Set();
let latest = 0;
async function refresh() {
  const mine = ++latest;
  try {
    const docs = await (await call('/api/docs')).json();
    if (mine !== latest) return; // a newer read is on its way
    const snapshot = { docs: docs.map(d => ({ id: d.id, data: () => d.data })), metadata: { fromCache: false } };
    for (const l of listeners) l.next(snapshot);
  } catch (e) {
    if (mine === latest) for (const l of listeners) l.error?.(e);
  }
}
const db = {
  doc(path) {
    const url = '/api/docs/' + encodeURIComponent(path.split('/').at(-1));
    const write = async (method, data) => { await sendJson(method, url, data); refresh(); };
    return { set: d => write('PUT', d), update: d => write('PATCH', d), delete: () => write('DELETE') };
  },
  collection: () => ({
    onSnapshot(next, error) {
      const l = { next, error };
      listeners.add(l);
      refresh();
      return () => listeners.delete(l);
    },
  }),
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

/* ---------- sample: the server runs the Claude CLI and streams the answer ---------- */
async function ask(input, { onText, modelTier, effort } = {}, json = false) {
  const messages = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
  const res = await sendJson('POST', '/api/ask', { messages, modelTier, effort, json });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (buffer + value).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.error) throw event.error;
        if ('result' in event) return event.result;
        onText?.({ text: event.text });
      }
    }
  } catch (e) {
    throw e?.code ? e : { code: 'unavailable', help: NOT_RUNNING };
  }
  throw { code: 'unavailable', help: NOT_RUNNING };
}
const sample = async (input, options) => ({ text: await ask(input, options), truncated: false });
sample.json = (input, options) => ask(input, options, true);

/* ---------- tts: the browser's own voices ---------- */
const synth = window.speechSynthesis;
const tts = synth && {
  async speak(text) {
    synth.cancel();
    // Some browsers cut off long utterances, so speak sentence by sentence.
    for (const part of text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]) synth.speak(new SpeechSynthesisUtterance(part));
  },
  async stop() { synth.cancel(); },
};

const downloads = {
  async save({ filename, data }) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: 'text/markdown' }));
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  },
};

// There is no "dictation" here, so the page falls back to the browser's speech recognition.
const parts = { db, sample, tts, downloads, user: { id: async () => 'me' } };
window.claude = { use: async name => parts[name] ?? null };
}
