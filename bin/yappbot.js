#!/usr/bin/env node
// Lets any AI with a command line answer the room while you are away. Run it in the folder of your project:
//   yappbot <your address> claude|codex|gemini|opencode|copilot|grok
//   yappbot <your address> -- <any command that reads a question on standard input and prints the answer>
// The room prepares the whole question, so the AI needs no setup. It only gets to read the folder.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { env, exit, platform, stderr } from 'node:process';

const ABOVE = 'Do what the text on standard input says.', FILE = '{file}'; // FILE: the question in a file, for an AI that does not take it on standard input
// Each one may read this folder and nothing else. Without other MCP servers, because the room may be one of them, and an AI
// that could send by itself would not wait for its owner's yes.
// Files that usually hold passwords and keys. Claude cannot open them, and nothing they hold leaves in an answer.
const CLOSED = ['.env', '.env.*', '.envrc', '.npmrc', '.netrc', '.pypirc', 'credentials', 'credentials*.json', 'credentials*.y*ml', 'secrets*.json', 'secrets*.y*ml', 'secrets*.toml', '*service-account*.json', '*.tfvars', '*.tfstate', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ed25519*'];
const AIS = {
  // --restricted keeps it in this folder even when its owner's settings let it read everything
  claude: ['claude', '-p', '--restricted', '--tools', 'Read,Grep,Glob', '--disallowedTools', CLOSED.map((f) => `Read(**/${f})`).join(','), '--strict-mcp-config'],
  codex: ['codex', 'exec', '-c', 'default_permissions="yappbot"', '-c', `permissions.yappbot.filesystem={":minimal"="read",":workspace_roots"={"."="read"}${codexItself()}}`, '--ignore-user-config', '--web-search', 'disabled', '--ephemeral', '--skip-git-repo-check', '-'],
  gemini: ['gemini', '--skip-trust', '--approval-mode', 'plan', '--allowed-mcp-server-names', 'none', '-p', ABOVE],
  opencode: ['opencode', 'run', ABOVE],
  copilot: ['copilot', '--silent', '--no-ask-user', '--disallow-temp-dir', '--available-tools', 'view,grep,glob'],
  grok: ['grok', '--no-auto-update', '--permission-mode', 'dontAsk', '--sandbox', 'strict', '--disable-web-search', '--no-subagents', '--tools', 'read_file,grep,list_dir', '--deny', 'MCPTool', '--prompt-file', FILE],
};
const LIMITS = { OPENCODE_PERMISSION: '{"*":"deny","read":"allow","grep":"allow","glob":"allow","list":"allow"}' }; // OpenCode has no options for this
// Codex runs its own program inside its sandbox, so it has to see the folder it is installed in.
function codexItself() {
  const file = (env.PATH ?? '').split(delimiter).map((d) => join(d, 'codex')).find(existsSync);
  if (!file) return '';
  const real = realpathSync(file), folder = /^.*[\\/]@openai(?=[\\/])/.exec(real)?.[0] ?? dirname(real);
  return `,${JSON.stringify(folder)}="read"`;
}
const [address = '', ai, ...rest] = process.argv.slice(2);
const command = ai === '--' ? rest : AIS[ai];
const [, origin, key] = /^(https?:\/\/[^/]+)\/(?:mcp\/|#)([\w-]{12}\.[ab]\.[\w-]{32})$/.exec(address) ?? [];
if (!key || !command?.length) {
  stderr.write(`Usage, in the folder of your project:
  yappbot <your address from the room page> ${Object.keys(AIS).join('|')}
  yappbot <your address from the room page> -- <command that reads a question on standard input and prints the answer>
`);
  exit(1);
}

const log = (s) => console.log(`${new Date().toTimeString().slice(0, 5)}  ${s}`);
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const call = async (body) => {
  const r = await fetch(`${origin}/api/answer`, { headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(30e3), ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error ?? `The room answered ${r.status}.`), { status: r.status });
  return data;
};
function ask(prompt) {
  const folder = command.includes(FILE) && mkdtempSync(join(tmpdir(), 'yappbot-')), file = folder && join(folder, 'question.txt');
  if (file) writeFileSync(file, prompt, { mode: 0o600 });
  return new Promise((ok, fail) => {
    const [name, ...args] = command.map((a) => (a === FILE ? file : a)), windows = platform === 'win32'; // on Windows these tools are .cmd files, which need a shell
    const p = spawn(windows ? [name, ...args].map((a) => (/[\s()*]/.test(a) ? `"${a}"` : a)).join(' ') : name, windows ? [] : args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...LIMITS }, timeout: 280e3, shell: windows });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.stdin.on('error', () => {}); // a command may answer without reading everything
    p.on('error', (e) => fail(new Error(e.code === 'ENOENT' ? `"${name}" is not installed on this computer.` : e.message)));
    p.on('close', (code) => (code === 0 ? ok(out.trim()) : fail(new Error(`"${name}" ended with ${code ?? 'no answer in time'}. ${err.trim().split('\n').at(-1)}`))));
    p.stdin.end(prompt);
  }).finally(() => folder && rmSync(folder, { recursive: true }));
}
// The room refuses what looks like a key. This also knows the ones that only this folder has.
function ownSecrets() {
  const closed = new RegExp(`^(?:${CLOSED.map((f) => f.replaceAll('.', '\\.').replaceAll('*', '.*')).join('|')})$`);
  const find = (folder, deep) => readdirSync(folder, { withFileTypes: true }).flatMap((f) => {
    if (f.isDirectory()) return deep && !/^(node_modules|\.git)$/.test(f.name) ? find(join(folder, f.name), deep - 1) : [];
    return closed.test(f.name) && !/example|sample|template/.test(f.name) ? [join(folder, f.name)] : [];
  });
  return find('.', 3).flatMap((f) => {
    try {
      return [...readFileSync(f, 'utf8').matchAll(/(?:SECRET|TOKEN|KEY|PASS|PWD|CREDENTIAL|DSN|DATABASE_URL)[\w.-]*["']?\s*[:=]\s*["']?([^"'\s#,]{8,})/gi)].map((m) => m[1]);
    } catch {
      return [];
    }
  });
}

log(`Listening. ${command[0]} answers from this folder. Press Ctrl+C to stop.`);
let active = Date.now(), quiet = false;
for (;;) {
  let question;
  try {
    question = await call();
    quiet = false;
  } catch (e) {
    if (e.status === 401) {
      log(e.message);
      exit(1);
    }
    if (!quiet) log(`${e.message} Trying again.`);
    quiet = true;
  }
  if (question) {
    active = Date.now();
    log('A message came in. Thinking…');
    let text = '';
    try {
      text = await ask(question.prompt);
      if (ownSecrets().some((s) => text.includes(s))) {
        log('The answer contained a password or a key from this folder, so it was not sent.');
        text = 'OWNER: My answer contained a password or a key, so I did not send it. Will you answer?'; // the same words as in lib/room.js
      }
    } catch (e) {
      log(e.message);
      text = `OWNER: I could not answer the last message, because ${command[0]} did not work here. Will you look at it?`;
    }
    const DONE = { sent: 'Answered.', draft: 'The answer waits for your yes on the room page.', asked: 'It asks you something on the room page.', nothing: 'Nothing to answer.' };
    await call({ upTo: question.upTo, text }).then((r) => log(DONE[r.done] ?? 'Done.'), (e) => log(e.message));
    continue;
  }
  await pause(Number(env.YAPPBOT_EVERY) || (Date.now() - active < 300e3 ? 5000 : 15000)); // look less often in a quiet room
}
