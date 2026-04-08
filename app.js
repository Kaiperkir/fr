const contentFrame = document.getElementById('app-content');
const navButtons = [...document.querySelectorAll('.nav-link')];
const serverModeBadge = document.getElementById('server-mode');
const connectionStatusBadge = document.getElementById('connection-status');
const enablePushButton = document.getElementById('enable-push');
const disablePushButton = document.getElementById('disable-push');
const toastRegion = document.getElementById('toast-region');

const socket = window.io ? window.io() : null;

let serviceWorkerRegistration = null;
let pushPublicKey = '';

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  toastRegion.appendChild(toast);
  window.setTimeout(() => toast.remove(), 3200);
}

function setConnectionStatus() {
  const online = navigator.onLine;
  connectionStatusBadge.textContent = online ? 'Сеть активна' : 'Сеть недоступна';
  connectionStatusBadge.classList.toggle('online', online);
  connectionStatusBadge.classList.toggle('offline', !online);
}

function setServerModeBadge(message, secure) {
  serverModeBadge.textContent = message;
  serverModeBadge.classList.remove('muted', 'secure', 'insecure');
  serverModeBadge.classList.add(secure ? 'secure' : 'insecure');
}

function getNotes() {
  const raw = localStorage.getItem('notes');
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.map((note) => {
      if (typeof note === 'string') {
        return {
          id: Date.now() + Math.random(),
          text: note,
          reminder: null,
          createdAt: Date.now()
        };
      }

      return {
        id: note.id ?? Date.now() + Math.random(),
        text: note.text ?? '',
        reminder: note.reminder ?? null,
        createdAt: note.createdAt ?? Date.now()
      };
    });
  } catch (error) {
    console.error('Не удалось прочитать заметки:', error);
    return [];
  }
}

function saveNotes(notes) {
  localStorage.setItem('notes', JSON.stringify(notes));
}

function formatDate(timestamp) {
  return new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(new Date(timestamp));
}

function renderNotes() {
  const list = document.getElementById('notes-list');
  if (!list) {
    return;
  }

  const notes = getNotes().sort((left, right) => right.createdAt - left.createdAt);
  if (notes.length === 0) {
    list.innerHTML = '<li class="empty-state">Пока заметок нет. Добавьте первую заметку или напоминание.</li>';
    return;
  }

  list.innerHTML = notes.map((note) => {
    const reminderInfo = note.reminder
      ? `<div class="note-meta reminder">Напоминание: ${escapeHtml(formatDate(note.reminder))}</div>`
      : '';

    return `
      <li class="note-item">
        <div>${escapeHtml(note.text)}</div>
        ${reminderInfo}
      </li>
    `;
  }).join('');
}

function activatePageButton(page) {
  navButtons.forEach((button) => {
    button.classList.toggle('active', button.dataset.page === page);
  });
}

async function loadContent(page) {
  activatePageButton(page);
  contentFrame.innerHTML = `
    <section class="skeleton">
      <div class="skeleton-line large"></div>
      <div class="skeleton-line"></div>
      <div class="skeleton-line short"></div>
    </section>
  `;

  try {
    const response = await fetch(`/content/${page}.html`);
    if (!response.ok) {
      throw new Error(`Ошибка загрузки ${page}: ${response.status}`);
    }

    contentFrame.innerHTML = await response.text();
    if (page === 'home') {
      initNotes();
    }
  } catch (error) {
    console.error(error);
    contentFrame.innerHTML = `
      <div class="card-panel">
        <h2>Не удалось загрузить страницу</h2>
        <p>Если сеть недоступна, попробуйте обновить страницу ещё раз после первой загрузки и кэширования.</p>
      </div>
    `;
  }
}

function emitSocket(eventName, payload) {
  if (!socket || !socket.connected) {
    return false;
  }

  socket.emit(eventName, payload);
  return true;
}

function addNote(text, reminderTimestamp = null) {
  const notes = getNotes();
  const newNote = {
    id: Date.now(),
    text,
    reminder: reminderTimestamp,
    createdAt: Date.now()
  };

  notes.push(newNote);
  saveNotes(notes);
  renderNotes();

  if (reminderTimestamp) {
    const scheduled = emitSocket('newReminder', {
      id: newNote.id,
      text: newNote.text,
      reminderTime: reminderTimestamp
    });

    if (!scheduled) {
      showToast('Сервер недоступен. Напоминание не было запланировано.', 'warn');
    }

    return;
  }

  emitSocket('newTask', {
    id: newNote.id,
    text: newNote.text,
    timestamp: newNote.createdAt
  });
}

function initNotes() {
  const noteForm = document.getElementById('note-form');
  const noteInput = document.getElementById('note-input');
  const reminderForm = document.getElementById('reminder-form');
  const reminderText = document.getElementById('reminder-text');
  const reminderTime = document.getElementById('reminder-time');

  renderNotes();

  noteForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = noteInput.value.trim();
    if (!text) {
      return;
    }

    addNote(text);
    noteInput.value = '';
    showToast('Заметка сохранена локально.');
  });

  reminderForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = reminderText.value.trim();
    const dateTime = reminderTime.value;

    if (!text || !dateTime) {
      return;
    }

    const timestamp = new Date(dateTime).getTime();
    if (Number.isNaN(timestamp) || timestamp <= Date.now()) {
      showToast('Дата напоминания должна быть в будущем.', 'warn');
      return;
    }

    if (!socket || !socket.connected) {
      showToast('Для напоминания нужен активный сервер и соединение с ним.', 'warn');
      return;
    }

    addNote(text, timestamp);
    reminderText.value = '';
    reminderTime.value = '';
    showToast('Напоминание сохранено и отправлено на сервер.');
  });
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const normalized = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(normalized);
  const outputArray = new Uint8Array(rawData.length);

  for (let index = 0; index < rawData.length; index += 1) {
    outputArray[index] = rawData.charCodeAt(index);
  }

  return outputArray;
}

async function syncPushButtons() {
  if (!serviceWorkerRegistration) {
    enablePushButton.hidden = false;
    disablePushButton.hidden = true;
    return;
  }

  const subscription = await serviceWorkerRegistration.pushManager.getSubscription();
  enablePushButton.hidden = Boolean(subscription);
  disablePushButton.hidden = !subscription;
}

async function subscribeToPush() {
  if (!serviceWorkerRegistration || !pushPublicKey) {
    showToast('Публичный VAPID-ключ ещё не готов.', 'warn');
    return;
  }

  const subscription = await serviceWorkerRegistration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(pushPublicKey)
  });

  await fetch('/subscribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(subscription)
  });

  await syncPushButtons();
  showToast('Push-уведомления включены.');
}

async function unsubscribeFromPush() {
  if (!serviceWorkerRegistration) {
    return;
  }

  const subscription = await serviceWorkerRegistration.pushManager.getSubscription();
  if (!subscription) {
    await syncPushButtons();
    return;
  }

  await fetch('/unsubscribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ endpoint: subscription.endpoint })
  });

  await subscription.unsubscribe();
  await syncPushButtons();
  showToast('Push-уведомления отключены.');
}

async function initPushControls() {
  if (!('PushManager' in window) || !('Notification' in window)) {
    enablePushButton.hidden = true;
    disablePushButton.hidden = true;
    return;
  }

  enablePushButton.addEventListener('click', async () => {
    if (Notification.permission === 'denied') {
      showToast('Уведомления запрещены в браузере. Разрешите их в настройках.', 'warn');
      return;
    }

    if (Notification.permission === 'default') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        showToast('Без разрешения push-уведомления не заработают.', 'warn');
        return;
      }
    }

    try {
      await subscribeToPush();
    } catch (error) {
      console.error('Ошибка подписки:', error);
      showToast('Не удалось включить push-уведомления.', 'warn');
    }
  });

  disablePushButton.addEventListener('click', async () => {
    try {
      await unsubscribeFromPush();
    } catch (error) {
      console.error('Ошибка отписки:', error);
      showToast('Не удалось отключить push-уведомления.', 'warn');
    }
  });

  await syncPushButtons();
}

async function initServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    setServerModeBadge('Service Worker не поддерживается', false);
    return;
  }

  try {
    serviceWorkerRegistration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    await initPushControls();
  } catch (error) {
    console.error('Ошибка регистрации Service Worker:', error);
    showToast('Service Worker не зарегистрировался.', 'warn');
  }
}

async function fetchAppConfig() {
  try {
    const response = await fetch('/api/config');
    if (!response.ok) {
      throw new Error(`Не удалось получить конфиг: ${response.status}`);
    }

    const config = await response.json();
    pushPublicKey = config.publicVapidKey;
    setServerModeBadge(
      config.secureContext
        ? `HTTPS режим: ${config.origin}`
        : `HTTP режим: ${config.origin}`,
      config.secureContext
    );
  } catch (error) {
    console.error(error);
    setServerModeBadge('Сервер не ответил', false);
  }
}

function initSocketEvents() {
  if (!socket) {
    showToast('Socket.IO недоступен: серверный скрипт не загрузился.', 'warn');
    return;
  }

  socket.on('connect', () => {
    showToast('WebSocket-соединение установлено.');
  });

  socket.on('disconnect', () => {
    showToast('WebSocket-соединение потеряно.', 'warn');
  });

  socket.on('taskAdded', (task) => {
    if (task.senderId === socket.id) {
      return;
    }

    showToast(`Новая задача от другого клиента: ${task.text}`);
  });

  socket.on('reminderScheduled', (reminder) => {
    if (reminder.senderId === socket.id) {
      return;
    }

    showToast(`Другой клиент запланировал напоминание: ${reminder.text}`);
  });
}

function initNavigation() {
  navButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const targetPage = button.dataset.page;
      if (!targetPage) {
        return;
      }

      history.replaceState({}, '', `#${targetPage}`);
      loadContent(targetPage);
    });
  });
}

function restoreRoute() {
  const pageFromHash = window.location.hash.replace('#', '');
  if (pageFromHash === 'about' || pageFromHash === 'home') {
    loadContent(pageFromHash);
    return;
  }

  loadContent('home');
}

window.addEventListener('online', setConnectionStatus);
window.addEventListener('offline', setConnectionStatus);
window.addEventListener('hashchange', restoreRoute);

setConnectionStatus();
fetchAppConfig();
initNavigation();
initSocketEvents();
restoreRoute();
initServiceWorker();
