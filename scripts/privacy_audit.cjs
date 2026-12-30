/**
 * @desc 开源发布前通用隐私与密钥扫描脚本：检测私钥、API Token、本机绝对路径、手机号与邮箱等敏感信息
 * @usage node scripts/privacy_audit.cjs
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'output', 'screenshots']);
const SKIP_FILES = new Set(['privacy_audit.cjs', 'package-lock.json']);
const TEXT_EXTS = new Set(['.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.json', '.md', '.yml', '.yaml', '.env', '.example', '.txt']);

const RULES = [
  { name: 'OpenAI/Anthropic-style API Key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'GitHub Token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { name: 'Private Key Block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: 'Mainland China Mobile Number', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { name: 'Windows Absolute User Path', re: /[A-Za-z]:\\Users\\[^\\\s"'`]+/g },
  { name: 'macOS Absolute User Path', re: /\/Users\/[^/\s"'`]+\//g },
  { name: 'Private Email Address', re: /\b[A-Za-z0-9._%+-]+@(?!example\.com\b|users\.noreply\.github\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      if (SKIP_FILES.has(entry.name)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (TEXT_EXTS.has(ext) || entry.name === '.gitignore' || entry.name === '.env.example') {
        out.push(full);
      }
    }
  }
  return out;
}

function main() {
  const files = walk(ROOT);
  const findings = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    for (const rule of RULES) {
      for (let i = 0; i < lines.length; i++) {
        rule.re.lastIndex = 0;
        const m = rule.re.exec(lines[i]);
        if (m) {
          findings.push({ file: rel, line: i + 1, rule: rule.name, match: m[0] });
        }
      }
    }
  }

  if (findings.length > 0) {
    console.error(`[privacy-audit] FAIL: 发现 ${findings.length} 处疑似敏感信息：`);
    for (const f of findings) {
      console.error(`  - ${f.file}:${f.line} [${f.rule}] ${f.match}`);
    }
    process.exit(1);
  }
  console.log(`[privacy-audit] PASS: 已扫描 ${files.length} 个文本文件，0 敏感信息命中。`);
}

main();
