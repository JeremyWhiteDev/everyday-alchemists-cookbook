#!/usr/bin/env node
// The local version of the journal: serves the page, keeps entries as JSON files,
// and passes the page's questions to the Claude CLI. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 8 * 1024 * 1024;

export const settings = (env = process.env) => ({
  port: Number(env.JOURNAL_PORT ?? 4747),
  data: path.resolve(env.JOURNAL_DATA || path.join(here, 'data')),
  claude: env.JOURNAL_CLAUDE || 'claude',
  apiKey: env.JOURNAL_AUTH === 'api-key',
  chatModel: env.JOURNAL_CHAT_MODEL || 'sonnet',
  judgeModel: env.JOURNAL_JUDGE_MODEL || 'opus',
  timeout: Number(env.JOURNAL_TIMEOUT_SECONDS || 300) * 1000,
});

/* ---------- entries on disk ---------- */
const idOk = id => /^(draft|entry-[a-z0-9]+)$/.test(id);

export function store(folder) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = id => path.join(folder, id + '.json');
  const read = id => JSON.parse(fs.readFileSync(file(id), 'utf8'));
  // Swap in whole files, so a crash never leaves half an entry.
  const write = (id, data) => {
    fs.writeFileSync(file(id) + '.tmp', JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(file(id) + '.tmp', file(id));
  };
  return {
    list: () => fs.readdirSync(folder).filter(n => n.endsWith('.json') && idOk(n.slice(0, -5))).sort()
      .map(n => ({ id: n.slice(0, -5), data: read(n.slice(0, -5)) })),
    set: write,
    has: id => fs.existsSync(file(id)),
    update: (id, data) => write(id, { ...read(id), ...data }),
    delete: id => fs.rmSync(file(id), { force: true }),
  };
}

/* ---------- the Claude CLI ---------- */
class ClaudeError extends Error {
  constructor(code, help) { super(help ?? code); this.code = code; this.help = help; }
}

// The first message holds the page's instructions; the rest is the conversation so far.
export function promptFrom(messages) {
  const [first, ...turns] = messages;
  if (!turns.length) return first.content;
  const talk = turns.map(t => (t.role === 'user' ? 'PERSON: ' : 'YOU: ') + t.content).join('\n\n');
  return `${first.content}\n\n<conversation>\n${talk}\n</conversation>\n\nWrite only your next reply to the person, with no "YOU:" label in front.`;
}

export function claudeArgs(s, { modelTier, effort }) {
  return ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    // Claude only writes text here: no tools, no connectors, no saved session.
    '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands',
    // Ignore the user's own CLAUDE.md, hooks and plugins. --bare does the same but needs an API key.
    s.apiKey ? '--bare' : '--safe-mode',
    '--system-prompt', 'Follow the instructions in the message. Your whole output is shown to the person in an app.',
    '--model', modelTier === 'complex' ? s.judgeModel : s.chatModel,
    ...(['low', 'medium', 'high'].includes(effort) ? ['--effort', effort] : [])];
}

export function claudeEnv(s, env = process.env) {
  const out = { ...env };
  delete out.CLAUDECODE; // so it also works when started from inside Claude Code
  // The CLI prefers an API key over a sign-in. Without this, a key left in the shell would be billed silently.
  if (!s.apiKey) delete out.ANTHROPIC_API_KEY;
  return out;
}

function runClaude(s, prompt, options, onText, signal) {
  return new Promise((resolve, reject) => {
    // An empty working folder, so no project's files or settings reach the conversation.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'));
    const child = spawn(s.claude, claudeArgs(s, options), { cwd, env: claudeEnv(s), stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '', text = '', errors = '', result = null, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, s.timeout);
    const stop = () => child.kill();
    signal?.addEventListener('abort', stop, { once: true });
    const cleanUp = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      fs.rmSync(cwd, { recursive: true, force: true });
    };
    const onLine = line => {
      let e;
      try { e = JSON.parse(line); } catch { return; }
      if (e.type === 'stream_event' && e.event?.type === 'message_start') text = '';
      if (e.type === 'stream_event' && e.event?.delta?.type === 'text_delta') onText?.(text += e.event.delta.text);
      if (e.type === 'result') result = e;
    };
    child.stdout.setEncoding('utf8').on('data', d => {
      const lines = (buffer + d).split('\n');
      buffer = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.setEncoding('utf8').on('data', d => { errors = (errors + d).slice(-2000); });
    child.stdin.on('error', () => {}); // the CLI may exit before it has read everything
    child.on('error', e => {
      cleanUp();
      reject(new ClaudeError('unavailable', e.code === 'ENOENT'
        ? `Could not find the Claude CLI ("${s.claude}"). Install Claude Code, or set JOURNAL_CLAUDE to its path.`
        : `Could not start the Claude CLI: ${e.message}`));
    });
    child.on('close', () => {
      cleanUp();
      if (buffer) onLine(buffer);
      if (timedOut) return reject(new ClaudeError('failed', 'Claude took too long to answer. Try again.'));
      if (result && !result.is_error && typeof result.result === 'string' && result.result.trim()) return resolve(result.result.trim());
      const said = (typeof result?.result === 'string' && result.result) || errors.trim();
      reject(new ClaudeError('failed', said ? `The Claude CLI said: ${said}` : 'The Claude CLI stopped without an answer. Try again.'));
    });
    child.stdin.end(prompt);
  });
}

export function parseJson(text) {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  try { return JSON.parse(text.slice(start, end + 1)); } catch { throw new ClaudeError('invalid_json'); }
}

async function ask(s, { messages, modelTier, effort, json }, onText, signal) {
  const prompt = promptFrom(messages);
  if (!json) return runClaude(s, prompt, { modelTier, effort }, onText, signal);
  try {
    return parseJson(await runClaude(s, prompt, { modelTier, effort }, null, signal));
  } catch (e) {
    if (e.code !== 'invalid_json' || signal?.aborted) throw e;
    return parseJson(await runClaude(s, prompt + '\n\nOutput the JSON object and nothing else.', { modelTier, effort }, null, signal));
  }
}

/* ---------- http ---------- */
const readBody = req => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  req.on('data', c => { if ((size += c.length) <= MAX_BODY) chunks.push(c); });
  req.on('end', () => {
    if (size > MAX_BODY) return reject(Object.assign(new Error('That is too long to save.'), { status: 413 }));
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw 0;
      resolve(body);
    } catch { reject(Object.assign(new Error('Expected a JSON object.'), { status: 400 })); }
  });
  req.on('error', reject);
});

export function createServer(s) {
  const docs = store(s.data);
  const page = () => fs.readFileSync(path.join(here, 'web/index.html'), 'utf8').replace('</head>', '<script src="/local.js"></script></head>');
  const server = http.createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      // Other websites open in the same browser must not be able to read or change the journal.
      const { port } = server.address();
      const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
      const { origin } = req.headers;
      if (!hosts.includes(req.headers.host) || (origin && !hosts.some(h => origin === 'http://' + h))) return send(403, { error: 'This journal only answers its own page.' });
      const url = new URL(req.url, 'http://localhost');
      const route = req.method + ' ' + url.pathname;
      if (!['GET', 'HEAD'].includes(req.method) && !req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'Expected JSON.' });

      if (route === 'GET /') return send(200, page(), 'text/html');
      if (route === 'GET /local.js') return send(200, fs.readFileSync(path.join(here, 'web/local.js'), 'utf8'), 'text/javascript');
      if (route === 'GET /api/docs') return send(200, docs.list());

      if (url.pathname.startsWith('/api/docs/')) {
        const id = url.pathname.slice('/api/docs/'.length);
        if (!idOk(id)) return send(400, { error: 'Unknown document.' });
        const body = await readBody(req);
        if (req.method === 'PUT') docs.set(id, body);
        else if (req.method === 'PATCH') {
          if (!docs.has(id)) return send(404, { error: 'That entry no longer exists.' });
          docs.update(id, body);
        } else if (req.method === 'DELETE') docs.delete(id);
        else return send(405, { error: 'Not supported.' });
        return send(200, {});
      }

      if (route === 'POST /api/ask') {
        const body = await readBody(req);
        if (!Array.isArray(body.messages) || !body.messages.length || body.messages.some(m => typeof m?.content !== 'string')) return send(400, { error: 'Expected messages.' });
        const gone = new AbortController();
        res.on('close', () => gone.abort());
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
        const line = o => res.write(JSON.stringify(o) + '\n');
        try { line({ result: await ask(s, body, text => line({ text }), gone.signal) }); }
        catch (e) { line({ error: { code: e.code ?? 'failed', help: e.help } }); }
        return res.end();
      }
      send(404, { error: 'Not found.' });
    } catch (e) {
      if (!e.status) console.error(e);
      if (res.headersSent) res.end(); else send(e.status ?? 500, { error: e.status ? e.message : 'The journal server had a problem. Its terminal window has the details.' });
    }
  });
  return server;
}

/* ---------- demo ---------- */
// Fills a temporary folder with made-up entries, dated so that the newest one is yesterday.
export function demoData() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-demo-'));
  const docs = store(folder);
  for (const { id, daysAgo, ...entry } of JSON.parse(fs.readFileSync(path.join(here, 'sample/entries.json'), 'utf8'))) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    const date = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
    docs.set(id, { kind: 'entry', date, savedAt: d.getTime(), ...entry });
  }
  return folder;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = settings();
  const demo = process.argv.includes('--demo');
  if (demo) {
    s.data = demoData();
    process.on('exit', () => fs.rmSync(s.data, { recursive: true, force: true }));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit());
  }
  const server = createServer(s);
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${s.port} is busy. Is the journal already running? To use another port, set JOURNAL_PORT.` : e.message);
    process.exit(1);
  });
  server.listen(s.port, '127.0.0.1', () => console.log(
    `Your journal is open at http://localhost:${server.address().port}\n` +
    (demo ? 'This is the demo. Its entries are made up, and it deletes everything when it stops.' : `Entries are saved in ${s.data}`)));
}
