/**
 * Voice messages to Qodo Assistant: the recording is transcribed with OpenAI
 * (gpt-transcribe by default; AGENT_TRANSCRIBE_MODEL changes it) and the words
 * are sent as the person's message, so the agent acts on them like typed text
 * — and its actions run at once, as for a typed message.
 *
 * The audio is not kept: only the transcript is stored, as the message.
 */

import { agentConfig } from './model.js';

export const VOICE_LIMITS = Object.freeze({ bytes: 10 * 1024 * 1024, seconds: 180 });

/** Words the model should spell as the company does. */
const VOCABULARY =
  'رسالة صوتية لمساعد شركة إنجوسوفت (Engosoft) بالعامية المصرية، مكتوبة زي ما اتقالت بالظبط من غير تحويل للفصحى: ' +
  'عايز، ابعتلي، بتاع، بتاعي، كمان، النهارده، بكرة، إمبارح، فين، إزاي، كام. ' +
  'كلمات متكررة: تاسك، تاسكات، ليد، ليدز، Lost، Won، تارجت، تحصيل، أوردر، كورس، PMP، CFM، BIM، CMRP، PMI، ' +
  'Insights Hub، مبدع، BiBo، Qodo، CRM، Odoo، سيلز، ماركتينج، حملة، كرييتف، أورجانيك، ريتش، إجازة، بصمة.';

export function transcriptionConfig(env = process.env) {
  const agent = agentConfig(env);
  // The agent's own key first: it is the one kept funded. OPENAI_API_KEY ran out
  // of credit (HTTP 429 insufficient_quota) and every voice message failed with
  // it while the agent kept answering. AGENT_TRANSCRIBE_API_KEY overrides both.
  const apiKey = env.AGENT_TRANSCRIBE_API_KEY || (agent.provider === 'openai' ? agent.apiKey : '') || env.OPENAI_API_KEY || '';
  return {
    enabled: Boolean(apiKey),
    apiKey,
    model: String(env.AGENT_TRANSCRIBE_MODEL || 'gpt-transcribe').trim(),
    baseURL: String(env.AGENT_TRANSCRIBE_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  };
}

const EXTENSIONS = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };

/** `{ text }` for one recording. Throws with a short code on failure. */
export async function transcribeAudio(buffer, mimeType, { fetchImpl = fetch, config = transcriptionConfig() } = {}) {
  if (!config.enabled) throw Object.assign(new Error('voice_not_configured'), { code: 'voice_not_configured' });
  if (!buffer?.length) throw Object.assign(new Error('empty_recording'), { code: 'empty_recording' });
  if (buffer.length > VOICE_LIMITS.bytes) throw Object.assign(new Error('recording_too_long'), { code: 'recording_too_long' });
  const type = String(mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  const form = new FormData();
  form.append('file', new Blob([buffer], { type }), `voice.${EXTENSIONS[type] ?? 'webm'}`);
  form.append('model', config.model);
  form.append('prompt', VOCABULARY);
  // One more try on a dropped connection or a 5xx: the person spoke once, and
  // a blip on the way to OpenAI (seen in testing) must not lose what they said.
  let response;
  for (let attempt = 1; ; attempt++) {
    try {
      response = await fetchImpl(`${config.baseURL}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}` },
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
      if (response.status < 500 || attempt >= 2) break;
    } catch (error) {
      if (attempt >= 2 || error?.name === 'TimeoutError') throw Object.assign(new Error(`transcription_failed: ${error?.message}`), { code: 'transcription_failed' });
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw Object.assign(new Error(`transcription_failed: HTTP ${response.status} ${detail.slice(0, 200)}`), { code: 'transcription_failed' });
  }
  const data = await response.json();
  const text = String(data?.text ?? '').trim();
  if (!text) throw Object.assign(new Error('nothing_heard'), { code: 'nothing_heard' });
  return { text };
}
