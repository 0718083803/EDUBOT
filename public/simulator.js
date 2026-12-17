// EDUBOT simulator UI. Talks only to the /sim/* API; all bot logic runs on the server.
const $ = (id) => document.getElementById(id);
const phoneInput = $('phone');
const textInput = $('text');
const list = $('messages');
const errorBox = $('error');
const sendBtn = document.querySelector('#composer button');

const phone = () => phoneInput.value.replace(/[\s-]/g, '');

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `Request failed (${res.status})`);
  return data;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // textContent only — never innerHTML
  return node;
}

function choiceButton(id, title, description) {
  const btn = el('button', '', title);
  btn.type = 'button';
  if (description) btn.append(el('span', 'desc', description));
  btn.addEventListener('click', () => send({ replyId: id, replyTitle: title }));
  return btn;
}

function renderEntry(entry) {
  const li = el('li', `msg ${entry.direction}`);
  const m = entry.message;

  if (entry.direction === 'inbound') {
    li.append(el('div', '', m.type === 'text' ? m.text : `↩ ${m.replyTitle ?? m.replyId}`));
  } else if (m.type === 'text') {
    li.append(el('div', '', m.text));
  } else if (m.type === 'buttons') {
    li.append(el('div', '', m.body));
    const choices = el('div', 'choices');
    m.buttons.forEach((b) => choices.append(choiceButton(b.id, b.title)));
    li.append(choices);
  } else if (m.type === 'list') {
    li.append(el('div', '', m.body));
    const choices = el('div', 'choices');
    choices.append(el('div', 'section', `☰ ${m.buttonLabel}`));
    m.sections.forEach((s) => {
      if (s.title) choices.append(el('div', 'section', s.title));
      s.rows.forEach((r) => choices.append(choiceButton(r.id, r.title, r.description)));
    });
    li.append(choices);
  } else if (m.type === 'template') {
    li.append(el('div', 'tag', `Template: ${m.templateName} (${m.language})`));
    li.append(el('div', '', m.params.join(' · ')));
  }

  const time = el('time', '', new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  time.dateTime = entry.at;
  li.append(time);
  return li;
}

function render(transcript) {
  list.replaceChildren(...transcript.map(renderEntry));
  list.scrollTop = list.scrollHeight;
}

async function load() {
  showError('');
  try {
    const data = await api('GET', `/sim/conversations/${encodeURIComponent(phone())}`);
    render(data.transcript);
  } catch (e) {
    showError(e.message);
  }
}

async function send(payload) {
  showError('');
  sendBtn.disabled = true;
  try {
    const data = await api('POST', '/sim/send', { from: phone(), ...payload });
    render(data.transcript);
  } catch (e) {
    showError(e.message);
  } finally {
    sendBtn.disabled = false;
    textInput.focus();
  }
}

$('composer').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = textInput.value.trim();
  if (!text) return;
  textInput.value = '';
  send({ text });
});
$('load').addEventListener('click', load);
$('clear').addEventListener('click', async () => {
  try {
    await api('DELETE', `/sim/conversations/${encodeURIComponent(phone())}`);
    render([]);
  } catch (e) {
    showError(e.message);
  }
});

load();
