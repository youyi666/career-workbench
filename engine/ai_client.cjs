/**
 * @desc 可选 OpenAI 兼容 LLM 客户端（基于 Node 原生 fetch，未配置 OPENAI_API_KEY 时优雅返回 null）
 * @usage const ai = require('./ai_client.cjs'); if (ai.isConfigured()) await ai.chat({ messages });
 */
'use strict';

require('./config.cjs');

function getConfig() {
  const apiKey = String(process.env.OPENAI_API_KEY || '').trim();
  const baseUrl = String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  const model = String(process.env.OPENAI_MODEL || 'gpt-4o-mini').trim();
  return { apiKey, baseUrl, model };
}

function isConfigured() {
  return Boolean(getConfig().apiKey);
}

async function chat({ messages, model, temperature = 0.3, timeoutMs = 15000 } = {}) {
  const cfg = getConfig();
  if (!cfg.apiKey) return null;
  if (!Array.isArray(messages) || !messages.length) {
    throw new Error('messages 必须为非空数组');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 15000));
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: model || cfg.model,
        messages,
        temperature,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`LLM 请求失败 (${res.status}): ${errText.slice(0, 180)}`);
    }
    const data = await res.json();
    const content = String(data?.choices?.[0]?.message?.content || '').trim();
    return {
      content,
      text: content,
      model: data?.model || model || cfg.model,
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  isConfigured,
  getConfig,
  chat,
};
