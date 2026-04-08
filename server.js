const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { Server } = require('socket.io');
const webpush = require('web-push');

const ROOT_DIR = __dirname;
const CERT_DIR = path.join(ROOT_DIR, 'certs');
const CERT_PATH = path.join(CERT_DIR, 'localhost.pem');
const KEY_PATH = path.join(CERT_DIR, 'localhost-key.pem');
const VAPID_PATH = path.join(ROOT_DIR, 'vapid-keys.json');
const HTTP_PORT = Number(process.env.PORT) || 3001;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || 3000;
const PUSH_SUBJECT = process.env.PUSH_SUBJECT || 'mailto:student@example.com';

function ensureVapidKeys() {
  if (fs.existsSync(VAPID_PATH)) {
    return JSON.parse(fs.readFileSync(VAPID_PATH, 'utf8'));
  }

  const generated = webpush.generateVAPIDKeys();
  fs.writeFileSync(VAPID_PATH, `${JSON.stringify(generated, null, 2)}\n`, 'utf8');
  return generated;
}

const vapidKeys = ensureVapidKeys();

webpush.setVapidDetails(
  PUSH_SUBJECT,
  vapidKeys.publicKey,
  vapidKeys.privateKey
);

const app = express();
app.use(cors());
app.use(bodyParser.json());
app.use(express.static(ROOT_DIR));

const subscriptions = new Map();
const reminders = new Map();

async function sendPushToAll(payloadObject) {
  const payload = JSON.stringify(payloadObject);
  const staleEndpoints = [];

  await Promise.all(
    [...subscriptions.values()].map(async (subscription) => {
      try {
        await webpush.sendNotification(subscription, payload);
      } catch (error) {
        if (error?.statusCode === 404 || error?.statusCode === 410) {
          staleEndpoints.push(subscription.endpoint);
          return;
        }

        console.error('Push error:', error);
      }
    })
  );

  staleEndpoints.forEach((endpoint) => subscriptions.delete(endpoint));
}

function scheduleReminder(reminder) {
  const delay = reminder.reminderTime - Date.now();
  if (delay <= 0) {
    return false;
  }

  if (reminders.has(reminder.id)) {
    clearTimeout(reminders.get(reminder.id).timeoutId);
  }

  const timeoutId = setTimeout(async () => {
    await sendPushToAll({
      title: 'Напоминание',
      body: reminder.text,
      reminderId: reminder.id
    });
    reminders.delete(reminder.id);
  }, delay);

  reminders.set(reminder.id, {
    timeoutId,
    text: reminder.text,
    reminderTime: reminder.reminderTime
  });

  return true;
}

app.get('/api/config', (request, response) => {
  const secureContext = request.secure || request.protocol === 'https';
  response.json({
    publicVapidKey: vapidKeys.publicKey,
    secureContext,
    origin: `${secureContext ? 'https' : 'http'}://localhost:${secureContext ? HTTPS_PORT : HTTP_PORT}`
  });
});

app.post('/subscribe', (request, response) => {
  const subscription = request.body;
  if (!subscription?.endpoint) {
    response.status(400).json({ error: 'Некорректная push-подписка.' });
    return;
  }

  subscriptions.set(subscription.endpoint, subscription);
  response.status(201).json({ message: 'Подписка сохранена.' });
});

app.post('/unsubscribe', (request, response) => {
  const { endpoint } = request.body;
  if (!endpoint) {
    response.status(400).json({ error: 'Endpoint обязателен.' });
    return;
  }

  subscriptions.delete(endpoint);
  response.json({ message: 'Подписка удалена.' });
});

app.post('/snooze', (request, response) => {
  const reminderId = Number.parseInt(request.query.reminderId, 10);
  if (!reminderId || !reminders.has(reminderId)) {
    response.status(404).json({ error: 'Напоминание не найдено.' });
    return;
  }

  const reminder = reminders.get(reminderId);
  clearTimeout(reminder.timeoutId);

  const newDelay = 5 * 60 * 1000;
  const newReminderTime = Date.now() + newDelay;
  const timeoutId = setTimeout(async () => {
    await sendPushToAll({
      title: 'Напоминание отложено',
      body: reminder.text,
      reminderId
    });
    reminders.delete(reminderId);
  }, newDelay);

  reminders.set(reminderId, {
    timeoutId,
    text: reminder.text,
    reminderTime: newReminderTime
  });

  response.json({ message: 'Напоминание отложено на 5 минут.' });
});

function createServer(useHttps) {
  if (!useHttps) {
    return http.createServer(app);
  }

  if (!fs.existsSync(CERT_PATH) || !fs.existsSync(KEY_PATH)) {
    throw new Error('HTTPS-сертификаты не найдены. Сначала выполните npm run setup:https.');
  }

  return https.createServer(
    {
      cert: fs.readFileSync(CERT_PATH),
      key: fs.readFileSync(KEY_PATH)
    },
    app
  );
}

const useHttps = process.argv.includes('--https');
const port = useHttps ? HTTPS_PORT : HTTP_PORT;
const server = createServer(useHttps);

const io = new Server(server, {
  cors: {
    origin: true,
    methods: ['GET', 'POST']
  }
});

io.on('connection', (socket) => {
  console.log('Клиент подключён:', socket.id);

  socket.on('newTask', async (task) => {
    const normalizedTask = {
      id: task?.id ?? Date.now(),
      text: String(task?.text ?? '').trim(),
      timestamp: task?.timestamp ?? Date.now(),
      senderId: socket.id
    };

    if (!normalizedTask.text) {
      return;
    }

    io.emit('taskAdded', normalizedTask);
    await sendPushToAll({
      title: 'Новая задача',
      body: normalizedTask.text
    });
  });

  socket.on('newReminder', (reminder) => {
    const normalizedReminder = {
      id: Number(reminder?.id),
      text: String(reminder?.text ?? '').trim(),
      reminderTime: Number(reminder?.reminderTime)
    };

    if (!normalizedReminder.id || !normalizedReminder.text || !normalizedReminder.reminderTime) {
      return;
    }

    const scheduled = scheduleReminder(normalizedReminder);
    if (!scheduled) {
      return;
    }

    io.emit('reminderScheduled', {
      ...normalizedReminder,
      senderId: socket.id
    });
  });

  socket.on('disconnect', () => {
    console.log('Клиент отключён:', socket.id);
  });
});

server.listen(port, () => {
  const protocol = useHttps ? 'https' : 'http';
  console.log(`Сервер запущен: ${protocol}://localhost:${port}`);
  if (useHttps) {
    console.log('Для практики 15 откройте Security в DevTools и проверьте статус Secure.');
  } else {
    console.log('Этот режим удобно использовать для показа незащищённого сайта.');
  }
});
