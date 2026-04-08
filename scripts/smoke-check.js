const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');

const useHttps = process.argv.includes('--https');
const port = useHttps ? 3000 : 3001;
const protocol = useHttps ? 'https' : 'http';
const projectRoot = path.resolve(__dirname, '..');

function request(pathname) {
  const client = useHttps ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(
      {
        hostname: 'localhost',
        port,
        path: pathname,
        method: 'GET',
        rejectUnauthorized: false
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode, body: data });
        });
      }
    );

    req.on('error', reject);
    req.end();
  });
}

async function waitForServer(child) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Сервер не запустился вовремя.')), 15000);

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      process.stdout.write(text);
      if (text.includes('Сервер запущен:')) {
        clearTimeout(timeout);
        resolve();
      }
    });

    child.stderr.on('data', (chunk) => {
      process.stderr.write(chunk.toString());
    });

    child.on('exit', (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        reject(new Error(`Сервер завершился с кодом ${code}.`));
      }
    });
  });
}

async function main() {
  if (useHttps) {
    const certPath = path.join(projectRoot, 'certs', 'localhost.pem');
    const keyPath = path.join(projectRoot, 'certs', 'localhost-key.pem');
    if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
      throw new Error('HTTPS-сертификаты не найдены. Сначала выполните npm run setup:https.');
    }
  }

  const args = ['server.js'];
  if (useHttps) {
    args.push('--https');
  }

  const child = spawn(process.execPath, args, {
    cwd: projectRoot,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await waitForServer(child);

    const endpoints = ['/', '/manifest.json', '/api/config', '/content/home.html', '/sw.js'];
    for (const endpoint of endpoints) {
      const response = await request(endpoint);
      if (response.statusCode !== 200) {
        throw new Error(`Эндпоинт ${endpoint} вернул ${response.statusCode}.`);
      }
    }

    console.log(`Проверка ${protocol.toUpperCase()} завершена успешно.`);
  } finally {
    child.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
