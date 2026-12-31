/**
 * prepare-mobile.js
 * Builds the mobile-web/ bundle for Capacitor from the secured public/ assets.
 * Optionally injects window.MARKET_API_BASE when MARKET_API_BASE env var is set
 * (must be an https:// origin in production).
 */
const fs = require('fs');
const path = require('path');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const DEST_DIR = path.join(__dirname, '..', 'mobile-web');
const API_BASE = (process.env.MARKET_API_BASE || '').trim().replace(/\/+$/, '');

if (API_BASE && !API_BASE.startsWith('https://')) {
  throw new Error('MARKET_API_BASE must use https:// for mobile builds');
}

const ITEMS = [
  'index.html',
  'profile.html',
  'order-success.html',
  'manifest.webmanifest',
  'sw.js',
  'css',
  'js',
  'icons'
];

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

console.log('🔄 Syncing public assets to mobile-web/...');
fs.rmSync(DEST_DIR, { recursive: true, force: true });
fs.mkdirSync(DEST_DIR, { recursive: true });

for (const item of ITEMS) {
  const src = path.join(PUBLIC_DIR, item);
  if (fs.existsSync(src)) {
    copyRecursive(src, path.join(DEST_DIR, item));
  } else {
    console.warn('⚠️ Asset not found:', item);
  }
}

if (API_BASE) {
  const snippet = `<script>window.MARKET_API_BASE=${JSON.stringify(API_BASE)};</script>`;
  for (const page of ['index.html', 'profile.html', 'order-success.html']) {
    const filePath = path.join(DEST_DIR, page);
    if (fs.existsSync(filePath)) {
      let html = fs.readFileSync(filePath, 'utf8');
      if (html.includes('</head>')) {
        html = html.replace('</head>', `  ${snippet}\n</head>`);
        fs.writeFileSync(filePath, html, 'utf8');
      }
    }
  }
  console.log(`🔒 Injected MARKET_API_BASE=${API_BASE}`);
}

console.log('✅ mobile-web/ bundle successfully created and secured!');