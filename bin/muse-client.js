'use strict';
// Shared config/endpoint resolution for the muse-memory CLI and the muse-mcp server, so the two
// read the same ~/.muse-memory.json the same way and can't drift. The request/response handling
// stays in each tool (the CLI exits on error; the MCP server must never exit), only the config and
// base/token/insecure resolution live here.
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG = process.env.MUSE_MEMORY_CONFIG || path.join(os.homedir(), '.muse-memory.json');

function readCfg() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  } catch {
    return {};
  }
}
const writeCfg = (c) => fs.writeFileSync(CONFIG, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });

// Resolve the server base URL, token and insecure flag: per-call flags > env > config file >
// default. Applies NODE_TLS_REJECT_UNAUTHORIZED when insecure so callers don't repeat it.
function resolve(flags = {}) {
  const cfg = readCfg();
  const base = flags.url || process.env.MUSE_MEMORY_URL || cfg.url || 'http://127.0.0.1:3939';
  const token = process.env.MUSE_MEMORY_TOKEN || cfg.token || '';
  const insecure = flags.insecure || process.env.MUSE_MEMORY_INSECURE === '1' || !!cfg.insecure;
  if (insecure) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  return { base, token, insecure, config: CONFIG, cfg };
}

module.exports = { CONFIG, readCfg, writeCfg, resolve };
