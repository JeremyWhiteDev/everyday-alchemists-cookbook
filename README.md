# The Everyday Alchemist's Cookbook

A daily journal you talk to. Tell the System AI about your day, and it asks nosy follow-up questions, writes the entry, then judges you: XP, levels, titles and freshly invented achievements for the specific, ridiculous things you did.

**Inspired by [*Dungeon Crawler Carl*](https://penguinrandomhouse.com/series/43C/dungeon-crawler-carl) by Matt Dinniman.** If you haven't read it, go do that first. No spoilers here.

## Why a cookbook?

A good cookbook is a list of "this worked" with "don't do this" scribbled in the margins. This is that, for your days.

![The Badges tab with made-up sample achievements](docs/badges.png)

## Run it

You need [Node.js](https://nodejs.org) 20 or later and a recent [Claude Code](https://code.claude.com/docs/en/setup). Run `claude` once and sign in. There is nothing to install.

```sh
npm run demo   # look around with made-up entries, deleted when you stop it
npm start      # your own journal
```

Then open http://localhost:4747. The demo's entries work without Claude, but talking to the System AI needs it.

## Where your entries go

Each entry is a JSON file in `data/`, which Git ignores. Copy that folder to back it up.

The server only listens on your own computer. Claude receives what you write, plus summaries of recent entries so that it can make callbacks. The page loads its fonts from Google, and in some browsers, including Chrome, the microphone button sends audio to the browser maker to transcribe.

## Settings

Set these as environment variables.

| Variable | Default | What it does |
| - | - | - |
| `JOURNAL_PORT` | `4747` | Port of the page |
| `JOURNAL_DATA` | `./data` | Folder for entries |
| `JOURNAL_CLAUDE` | `claude` | Path of the Claude CLI |
| `JOURNAL_CHAT_MODEL` | `sonnet` | Model for the conversation |
| `JOURNAL_JUDGE_MODEL` | `opus` | Model for judging the day and ruling on appeals |
| `JOURNAL_TIMEOUT_SECONDS` | `300` | How long to wait for an answer |
| `JOURNAL_AUTH` | | `api-key` uses `ANTHROPIC_API_KEY` instead of your Claude sign-in |

An `ANTHROPIC_API_KEY` in your shell is ignored unless you set `JOURNAL_AUTH=api-key`, so you don't get billed by surprise.

Claude Code plans to make `--bare` the default for `claude -p`, and that mode ignores your sign-in. If a Claude Code update brings sign-in errors, `claudeArgs` in `server.mjs` is the place to look, and an API key works in the meantime.

## How it works

One page, two backends:

- `web/index.html` is the whole app: screens, prompts and XP rules. It talks to its surroundings only through `window.claude`.
- **On claude.ai**, the page is an artifact, and claude.ai provides `window.claude`.
- **On your computer**, `web/local.js` provides the same `window.claude`, and `server.mjs` stores the files and runs `claude -p` with no tools.

To change the System AI's personality, edit `VOICE` in `web/index.html`. Run the tests with `npm test`; they use a stand-in for Claude.

### Run it on claude.ai

Give Claude `web/index.html` and ask it to publish the file unchanged as an artifact that declares these capabilities: `db`, `user`, `sample`, `dictation`, `tts` and `downloads`. Entries then stay in that artifact's private storage, separate from the ones on your computer.

## Credits

The idea owes a great deal to Matt Dinniman's *Dungeon Crawler Carl* series, especially its sense of humor. This is an unofficial fan project, not affiliated with or endorsed by the author or publisher. It contains no text from the books.
