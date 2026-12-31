#!/usr/bin/env node
// Stands in for the Claude CLI in tests. It answers in the CLI's stream-json format.
import fs from 'node:fs';
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const log = process.env.FAKE_CLAUDE_LOG;
const runs = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').length : 0;
if (log) fs.appendFileSync(log, JSON.stringify({ args: process.argv.slice(2), prompt, key: process.env.ANTHROPIC_API_KEY ?? null }) + '\n');
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
const mode = process.env.FAKE_CLAUDE_MODE;

if (mode === 'signed-out') {
  out({ type: 'result', subtype: 'success', is_error: true, result: 'Not signed in. Run claude and sign in.' });
  process.exit(1);
}
let text = 'You fought a kettle and lost. How did that feel?';
if (prompt.includes('is appealing your ruling')) text = JSON.stringify({ ruling: 'The kettle started it. Granted.', xp: 20, achievement: null });
else if (prompt.includes('Judge this day.')) text = '```json\n' + JSON.stringify({
  title: 'Lost a fight to a kettle', happened: ['I fought a kettle.'], thoughts: 'It hurt my pride.',
  achievements: [{ name: 'Kettle Bait', text: 'It was boiling. You were warned.', kind: 'ridiculous', icon: 'mug', loot: 'A lid' }],
  xp: [{ for: 'Kettle combat', xp: 120 }], rank: 'Steamed Squire', verdict: 'The kettle sends its regards.' }) + '\n```';
if (mode === 'bad-json-once' && !runs) text = 'Sure! Here is your ruling.';

out({ type: 'system', subtype: 'init' });
out({ type: 'stream_event', event: { type: 'message_start' } });
for (const word of text.split(/(?<= )/)) out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: word } } });
out({ type: 'result', subtype: 'success', is_error: false, result: text });
