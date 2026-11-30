/**
 * Copies the runtime self-healer preload (plain CJS, not tsc-compiled) into
 * dist-electron so the packaged/hosted app can inject it via NODE_OPTIONS.
 * Source of truth: src/main/runtime/pwRuntimeHealer.cjs
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src', 'main', 'runtime', 'pwRuntimeHealer.cjs');
const DEST_DIR = path.join(__dirname, '..', 'dist-electron', 'main', 'runtime');
const DEST = path.join(DEST_DIR, 'pwRuntimeHealer.cjs');

fs.mkdirSync(DEST_DIR, { recursive: true });
fs.copyFileSync(SRC, DEST);
console.log(`[copy-runtime-healer] ${path.relative(process.cwd(), SRC)} → ${path.relative(process.cwd(), DEST)}`);
