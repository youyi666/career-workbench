/**
 * @desc 轻量级本机 PID 文件锁：防止同一任务重复并发启动，自动清理已失效 PID 残留锁
 * @usage const { acquireRunLock, releaseRunLock } = require('./run_lock.cjs');
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { OUTPUT_DIR } = require('./config.cjs');

const LOCK_DIR = path.join(OUTPUT_DIR, 'locks');

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function lockFilePath(lockName) {
  const raw = String(lockName || 'default');
  if (path.isAbsolute(raw)) return raw;
  const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(LOCK_DIR, `${safe}.lock.json`);
}

function acquireRunLock(lockName, meta = {}) {
  const filePath = lockFilePath(lockName);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  if (fs.existsSync(filePath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (existing?.pid && isPidAlive(existing.pid)) {
        return {
          acquired: false,
          ok: false,
          lockPath: filePath,
          holder: existing,
          existing,
        };
      }
    } catch {
      // 损坏的锁文件直接覆盖
    }
  }

  const payload = {
    lockName,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    ...meta,
  };

  try {
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    return { acquired: false, ok: false, lockPath: filePath, error: err.message };
  }

  return {
    acquired: true,
    ok: true,
    lockPath: filePath,
    holder: payload,
  };
}

function releaseRunLock(lockOrName) {
  const filePath = typeof lockOrName === 'string'
    ? (path.isAbsolute(lockOrName) ? lockOrName : lockFilePath(lockOrName))
    : lockOrName?.lockPath;
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    const current = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (current?.pid && current.pid !== process.pid && isPidAlive(current.pid)) {
      return false;
    }
  } catch {
    // 若无法解析则允许删除
  }
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  LOCK_DIR,
  acquireRunLock,
  releaseRunLock,
};
