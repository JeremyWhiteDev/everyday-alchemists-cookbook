import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, settings, promptFrom, claudeArgs, claudeEnv, demoData } from '../server.mjs';

const fake = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));

async function start(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-test-'));
  const log = path.join(dir, 'log');
  Object.assign(process.env, { FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: '', ...env });
  const server = createServer(settings({ JOURNAL_CLAUDE: fake, JOURNAL_DATA: path.join(dir, 'data'), ...env }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = 'http://localhost:' + server.address().port;
  const send = (method, url, body, headers = {}) => fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const ask = async body => (await (await send('POST', '/api/ask', body)).text()).trim().split('\n').map(l => JSON.parse(l));
  const runs = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return { base, port: server.address().port, data: path.join(dir, 'data'), send, ask, runs };
}
const hello = { messages: [{ role: 'user', content: 'rules' }, { role: 'user', content: 'I fought a kettle' }] };

test('the page is served with the local backend added', async t => {
  const { base } = await start(t);
  const html = await (await fetch(base + '/')).text();
  assert.match(html, /<script src="\/local\.js"><\/script><\/head>/);
  assert.equal((await fetch(base + '/local.js')).status, 200);
});

test('documents can be saved, changed, listed and deleted', async t => {
  const { base, data, send } = await start(t);
  const list = async () => (await fetch(base + '/api/docs')).json();
  await send('PUT', '/api/docs/entry-abc1', { kind: 'entry', title: 'One', xp: null });
  await send('PATCH', '/api/docs/entry-abc1', { xp: 50 });
  assert.deepEqual(await list(), [{ id: 'entry-abc1', data: { kind: 'entry', title: 'One', xp: 50 } }]);
  assert.deepEqual(fs.readdirSync(data), ['entry-abc1.json']);
  await send('DELETE', '/api/docs/entry-abc1', {});
  assert.deepEqual(await list(), []);
  assert.equal((await send('PATCH', '/api/docs/entry-abc1', { xp: 1 })).status, 404);
});

test('ids cannot leave the data folder', async t => {
  const { send } = await start(t);
  for (const id of ['..%2Fx', 'entry-..%2F..%2Fx', 'package']) assert.equal((await send('PUT', '/api/docs/' + id, {})).status, 400);
});

test('other websites are turned away', async t => {
  const { base, port, send } = await start(t);
  assert.equal((await send('PUT', '/api/docs/draft', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(base + '/api/docs/draft', { method: 'PUT', body: '{}' })).status, 415);
  const status = await new Promise(r => http.get({ port, host: '127.0.0.1', path: '/api/docs', headers: { host: 'evil.example' } }, res => { res.resume(); r(res.statusCode); }));
  assert.equal(status, 403);
});

test('a chat reply streams, then ends with the whole text', async t => {
  const { ask, runs } = await start(t);
  const lines = await ask({ ...hello, effort: 'low' });
  assert.ok(lines.length > 3);
  assert.equal(lines.at(-1).result, 'You fought a kettle and lost. How did that feel?');
  assert.equal(lines.at(-2).text, lines.at(-1).result);
  assert.match(runs()[0].prompt, /^rules[^]*PERSON: I fought a kettle/);
});

test('JSON answers are unwrapped, and an unreadable one is asked for again', async t => {
  const { ask, runs } = await start(t, { FAKE_CLAUDE_MODE: 'bad-json-once' });
  const lines = await ask({ messages: [{ role: 'user', content: 'Judge this day.' }], modelTier: 'complex', json: true });
  assert.equal(lines.at(-1).result.title, 'Lost a fight to a kettle');
  assert.equal(runs().length, 2);
});

test('problems with the CLI reach the page in words', async t => {
  const out = await (await start(t, { FAKE_CLAUDE_MODE: 'signed-out' })).ask(hello);
  assert.match(out.at(-1).error.help, /Not signed in/);
  const none = await (await start(t, { JOURNAL_CLAUDE: '/nowhere/claude' })).ask(hello);
  assert.match(none.at(-1).error.help, /Could not find the Claude CLI/);
});

test('an API key is used only when asked for', () => {
  const env = { ANTHROPIC_API_KEY: 'k' };
  const login = settings({}), key = settings({ JOURNAL_AUTH: 'api-key' });
  assert.equal(claudeEnv(login, env).ANTHROPIC_API_KEY, undefined);
  assert.equal(claudeEnv(key, env).ANTHROPIC_API_KEY, 'k');
  assert.ok(!claudeArgs(login, {}).includes('--bare'));
  assert.ok(claudeArgs(key, {}).includes('--bare'));
});

test('a single message is passed on as it is', () => {
  assert.equal(promptFrom([{ role: 'user', content: 'x' }]), 'x');
});

test('the sample entries add up', t => {
  const folder = demoData();
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const entries = fs.readdirSync(folder).map(n => JSON.parse(fs.readFileSync(path.join(folder, n), 'utf8')));
  assert.equal(entries.length, 3);
  for (const e of entries) assert.equal(e.xpLines.reduce((n, x) => n + x.xp, 0), e.xp);
});
