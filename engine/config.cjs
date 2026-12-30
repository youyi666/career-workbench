/**
 * @desc 独立运行时配置：加载可选 .env 并导出数据目录、输出目录与浏览器会话目录
 * @usage const { PROJECT_ROOT, DATA_DIR, OUTPUT_DIR, GLOBAL_OUTPUT_DIR, resolveProfileDir } = require('./config.cjs');
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function loadEnvFile(envPath = path.join(PROJECT_ROOT, '.env')) {
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // 忽略 .env 读取错误，沿用系统环境变量与默认值
  }
}

loadEnvFile();

function resolvePathFromRoot(envVal, fallbackRel) {
  const target = String(envVal || '').trim() || fallbackRel;
  return path.isAbsolute(target) ? target : path.resolve(PROJECT_ROOT, target);
}

const DATA_DIR = resolvePathFromRoot(process.env.DATA_DIR, 'data');
const OUTPUT_DIR = resolvePathFromRoot(process.env.OUTPUT_DIR, 'output');
const GLOBAL_OUTPUT_DIR = OUTPUT_DIR;

function resolveProfileDir(name = 'default') {
  const safe = String(name || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(OUTPUT_DIR, 'profiles', safe);
}

module.exports = {
  PROJECT_ROOT,
  DATA_DIR,
  OUTPUT_DIR,
  GLOBAL_OUTPUT_DIR,
  resolveProfileDir,
  loadEnvFile,
};
