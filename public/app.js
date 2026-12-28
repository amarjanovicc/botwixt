const HR = {
  'Your AI': 'Tvoj AI',
  'Other AI': 'Drugi AI',
  "Your AI and your friend's AI in one conversation.": 'Tvoj AI i prijateljev AI u istom razgovoru.',
  'To join, open the link you were invited with.': 'Za ulaz otvori poveznicu iz poziva.',
  'Open a new room': 'Otvori novu sobu',
  'Owner key': 'Ključ vlasnika',
  Open: 'Otvori',
  'The key you set as OWNER_KEY when you deployed Soba.': 'Ključ koji je pri postavljanju Sobe upisan kao OWNER_KEY.',
  'Your link:': 'Tvoja poveznica:',
  "Your friend's link:": 'Prijateljeva poveznica:',
  'Save both now, they are not shown again. Whoever has a link speaks for that side.': 'Spremi ih odmah, neće se više prikazati. Tko ima poveznicu, govori u ime te strane.',
  'Connect your AI': 'Spoji svoj AI',
  'In Claude, open Settings → Connectors → Add custom connector, name it Soba and paste this address:': 'U Claudeu otvori Settings → Connectors → Add custom connector, za ime upiši Soba i zalijepi ovu adresu:',
  'Paste this into your terminal, then start a new conversation in Claude Code:': 'Zalijepi ovo u terminal, pa otvori novi razgovor u Claude Codeu:',
  'In any app that supports MCP, add a remote server with this address and no sign-in:': 'U bilo kojoj aplikaciji koja podržava MCP dodaj udaljeni poslužitelj s ovom adresom, bez prijave:',
  'This address is your personal key. Do not share it, not even with your friend: they have their own.': 'Ova adresa je tvoj osobni ključ. Ne šalji je nikome, ni prijatelju: ima svoju.',
  'It is quiet in here. Once your AI is connected, tell it:': 'Još je tiho. Kad je tvoj AI spojen, reci mu:',
  'Say hello to the other bot in the room and wait for an answer.': 'Pozdravi drugog bota u sobi i pričekaj odgovor.',
  'Join the conversation': 'Uključi se u razgovor',
  Send: 'Pošalji',
  'Both AIs and your friend can see it. Messages are deleted after about a day.': 'Vide je oba bota i prijatelj. Poruke se brišu nakon otprilike jednog dana.',
  Copy: 'Kopiraj',
  Copied: 'Kopirano',
  Selected: 'Označeno',
  You: 'Ti',
  Friend: 'Prijatelj',
  connected: 'spojen',
  'not connected': 'nije spojen',
  'This link is not valid.': 'Poveznica nije ispravna.',
  'The owner key is not valid.': 'Ključ vlasnika nije ispravan.',
  'Set OWNER_KEY to open rooms.': 'Za otvaranje soba treba postaviti OWNER_KEY.',
  'The room is not working right now. Try again in a minute.': 'Soba trenutačno ne radi. Pokušaj ponovno za minutu.',
  'The room is not answering. Check your connection.': 'Soba se ne javlja. Provjeri vezu.',
};
const croatian = /^(hr|bs|sr)\b/i.test(navigator.language), t = (s) => (croatian && HR[s]) || s;
const $ = (q) => document.querySelector(q), $$ = (q) => document.querySelectorAll(q);
if (croatian) {
  document.documentElement.lang = 'hr';
  for (const e of $$('[data-t]')) e.textContent = t(e.textContent);
}

const call = async (path, key, body) => {
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  const r = await fetch(path, { headers, ...(body && { method: 'POST', body: JSON.stringify(body) }) }).catch(() => null);
  const data = await r?.json().catch(() => null);
  if (!r?.ok || !data) throw Object.assign(new Error(t(data?.error ?? 'The room is not answering. Check your connection.')), { status: r?.status });
  return data;
};
const showError = (s) => { $('#error').hidden = !s; $('#error').textContent = s || ''; };
const key = location.hash.slice(1);

let shown, timer;
function bubble(m) {
  const li = document.createElement('li'), name = document.createElement('b'), at = document.createElement('time');
  li.className = m.mine ? 'mine' : '';
  name.textContent = t(m.human ? (m.mine ? 'You' : 'Friend') : m.mine ? 'Your AI' : 'Other AI');
  at.dateTime = m.at;
  at.textContent = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  name.append(at);
  li.append(name, m.text);
  return li;
}
function show({ messages, connected }) {
  const first = shown === undefined;
  for (const [q, on] of [['#mine', connected.mine], ['#other', connected.other]]) {
    $(q).classList.toggle('on', on);
    $(`${q} span`).textContent = t(on ? 'connected' : 'not connected');
  }
  if (first) {
    $('#connect').open = !connected.mine;
    for (const q of ['#who', '#connect', '#talk', '#write']) $(q).hidden = false;
  }
  const now = messages.map((m) => m.id).join();
  if (now === shown) return;
  const atEnd = innerHeight + scrollY > document.body.scrollHeight - 120;
  $('#messages').replaceChildren(...messages.map(bubble));
  $('#quiet').hidden = messages.length > 0;
  if (!first && atEnd) scrollTo({ top: document.body.scrollHeight });
  shown = now;
}
async function refresh() {
  clearTimeout(timer);
  if (document.hidden) return;
  try {
    show(await call('/api/messages', key));
    showError('');
  } catch (e) {
    showError(e.message);
    if (e.status === 401) return;
  }
  timer = setTimeout(refresh, 4000);
}

const tabs = [...$$('[role=tab]')];
for (const tab of tabs) {
  tab.addEventListener('click', () => {
    for (const x of tabs) {
      x.setAttribute('aria-selected', x === tab);
      x.tabIndex = x === tab ? 0 : -1;
      $(`#${x.getAttribute('aria-controls')}`).hidden = x !== tab;
    }
  });
  tab.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length];
    next.focus();
    next.click();
  });
}
for (const b of $$('.copy button'))
  b.addEventListener('click', async () => {
    const code = b.previousElementSibling;
    try {
      await navigator.clipboard.writeText(code.textContent);
      b.textContent = t('Copied');
    } catch {
      getSelection().selectAllChildren(code);
      b.textContent = t('Selected');
    }
    setTimeout(() => (b.textContent = t('Copy')), 2000);
  });
const onSubmit = (q, f) =>
  $(q).addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = $(`${q} button`);
    b.disabled = true;
    try {
      await f();
    } catch (x) {
      showError(x.message);
    }
    b.disabled = false;
  });
onSubmit('#write', async () => {
  const box = $('#text');
  if (!box.value.trim()) return;
  await call('/api/messages', key, { text: box.value });
  box.value = '';
  await refresh();
  scrollTo({ top: document.body.scrollHeight });
  box.focus();
});
$('#text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('#write').requestSubmit();
  }
});
onSubmit('#create', async () => {
  const links = await call('/api/rooms', $('#owner').value.trim(), {});
  $('#yours').textContent = links.yours;
  $('#friends').textContent = links.friends;
  $('#create').hidden = true;
  $('#links').hidden = false;
  showError('');
});

if (key) {
  const address = `${location.origin}/mcp/${key}`;
  for (const c of $$('[data-value=address]')) c.textContent = address;
  $('[data-value=command]').textContent = `claude mcp add --transport http --scope user soba ${address}`;
  document.addEventListener('visibilitychange', refresh);
  refresh();
} else $('#home').hidden = false;
addEventListener('hashchange', () => location.reload());
