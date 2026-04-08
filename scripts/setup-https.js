const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');
const certDir = path.join(projectRoot, 'certs');
const certPath = path.join(certDir, 'localhost.pem');
const keyPath = path.join(certDir, 'localhost-key.pem');
const rootKeyPath = path.join(certDir, 'rootCA-key.pem');
const rootCertPath = path.join(certDir, 'rootCA.pem');
const leafCsrPath = path.join(certDir, 'localhost.csr');
const rootConfigPath = path.join(certDir, 'root-openssl.cnf');
const leafConfigPath = path.join(certDir, 'localhost-openssl.cnf');

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    ...options
  });

  if (result.status !== 0) {
    const stderr = result.stderr || result.stdout || `Command failed: ${command}`;
    throw new Error(stderr.trim());
  }

  return result.stdout.trim();
}

function commandExists(command) {
  const result = spawnSync('where.exe', [command], {
    stdio: 'pipe',
    encoding: 'utf8'
  });

  return result.status === 0;
}

ensureDir(certDir);

if (commandExists('mkcert')) {
  console.log('Using mkcert to generate a trusted localhost certificate...');
  run('mkcert', ['-install']);
  run('mkcert', ['-cert-file', certPath, '-key-file', keyPath, 'localhost', '127.0.0.1', '::1']);
  console.log('Certificates created:');
  console.log(` - ${certPath}`);
  console.log(` - ${keyPath}`);
  process.exit(0);
}

const opensslCandidates = [
  'D:\\Git\\mingw64\\bin\\openssl.exe',
  'D:\\Git\\usr\\bin\\openssl.exe'
];

const opensslPath = opensslCandidates.find((candidate) => fs.existsSync(candidate));
if (!opensslPath) {
  throw new Error('Neither mkcert nor openssl was found. Install mkcert or Git for Windows.');
}

console.log('mkcert not found. Falling back to openssl + certutil...');

const rootConfig = `[ req ]
default_bits = 2048
prompt = no
default_md = sha256
x509_extensions = v3_ca
distinguished_name = dn

[ dn ]
CN = Notes App Local Root CA

[ v3_ca ]
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always,issuer
basicConstraints = critical, CA:true
keyUsage = critical, digitalSignature, cRLSign, keyCertSign
`;

const leafConfig = `[ req ]
default_bits = 2048
prompt = no
default_md = sha256
distinguished_name = dn
req_extensions = v3_req

[ dn ]
CN = localhost

[ v3_req ]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[ alt_names ]
DNS.1 = localhost
IP.1 = 127.0.0.1
IP.2 = ::1
`;

fs.writeFileSync(rootConfigPath, rootConfig, 'ascii');
fs.writeFileSync(leafConfigPath, leafConfig, 'ascii');

if (!fs.existsSync(rootKeyPath) || !fs.existsSync(rootCertPath)) {
  run(opensslPath, [
    'req',
    '-x509',
    '-nodes',
    '-days',
    '3650',
    '-newkey',
    'rsa:2048',
    '-keyout',
    rootKeyPath,
    '-out',
    rootCertPath,
    '-config',
    rootConfigPath
  ]);
}

run('certutil.exe', ['-user', '-f', '-addstore', 'Root', rootCertPath]);

run(opensslPath, [
  'req',
  '-nodes',
  '-newkey',
  'rsa:2048',
  '-keyout',
  keyPath,
  '-out',
  leafCsrPath,
  '-config',
  leafConfigPath
]);

run(opensslPath, [
  'x509',
  '-req',
  '-days',
  '825',
  '-in',
  leafCsrPath,
  '-CA',
  rootCertPath,
  '-CAkey',
  rootKeyPath,
  '-CAcreateserial',
  '-out',
  certPath,
  '-extensions',
  'v3_req',
  '-extfile',
  leafConfigPath
]);

console.log('Trusted localhost certificate created.');
console.log(` - ${certPath}`);
console.log(` - ${keyPath}`);
console.log('You can now run npm run dev:https');
