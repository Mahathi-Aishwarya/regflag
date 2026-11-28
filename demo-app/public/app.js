'use strict';

// A tiny stand-in for a Flagsmith SDK, so the code reads like a real app.
// RegFlag's scanner finds these isEnabled('flag_name') calls.
const flagsmith = {
  flags: {},
  isEnabled(name) {
    return !!(this.flags[name] && this.flags[name].enabled);
  },
};

function showFlag(cardId, on) {
  const card = document.getElementById(cardId);
  card.classList.toggle('off', !on);
  card.querySelector('.badge').textContent = on ? 'ON' : 'OFF';
}

function render() {
  showFlag('ads', flagsmith.isEnabled('personalised_ads'));
  showFlag('face', flagsmith.isEnabled('face_filter'));
  showFlag('chat', flagsmith.isEnabled('ai_chat'));
}

function showError(message) {
  const box = document.getElementById('error');
  box.textContent = message;
  box.hidden = !message;
}

async function pick(id) {
  try {
    const res = await fetch('/api/flags?persona=' + encodeURIComponent(id));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');
    showError('');
    flagsmith.flags = data.flags;
    document.getElementById('traits').textContent =
      'Traits sent to Flagsmith: ' + Object.entries(data.persona.traits).map(([k, v]) => k + ' = ' + v).join(', ');
    document.querySelectorAll('.personas button').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
    render();
  } catch (e) {
    showError(e.message);
  }
}

async function start() {
  const res = await fetch('/api/personas');
  const personas = await res.json();
  const box = document.getElementById('personas');
  for (const p of personas) {
    const button = document.createElement('button');
    button.textContent = p.label;
    button.dataset.id = p.id;
    button.addEventListener('click', () => pick(p.id));
    box.appendChild(button);
  }
  pick(personas[0].id);
}

start();
