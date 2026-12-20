// ============================================================================
//  functions/api/_shared/stt-gemini.js — זיהוי דיבור (עברית) ב-Gemini: ההקלטה + רשימת השמות האפשריים במאגר
//
//  Gemini מקבל את ההקלטה יחד עם כל רשימת המועמדים (אין מגבלת 1000 כמו ב-keyterms), ומחזיר:
//    heard = מה שנאמר, בכתיב עברי;  match = השם מהרשימה שנאמר (בדיוק כמו ברשימה), או '' אם אף אחד.
//  env: GEMINI_API_KEY (סוד ב-Cloudflare). אופציונלי: GEMINI_MODEL (ברירת מחדל gemini-3.6-flash, כמו בריפו Revach),
//       GEMINI_THINKING (low / high; ברירת מחדל low - מהיר), GEMINI_TIMEOUT_MS (ברירת מחדל 30000).
//  תשובה: { heard, match, ms } או null (לא מוגדר / שגיאה - נרשם בלוג בלי תוכן).
// ============================================================================
const URL_GEN = 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent';
export const GEMINI_CANDIDATES_MAX = 5000;

export const geminiConfigured = (env) => !!String(env.GEMINI_API_KEY || '').trim();

const WHAT = {
  first: 'שם פרטי של אדם',
  last: 'שם משפחה של אדם',
  city: 'שם עיר או יישוב בישראל',
  street: 'שם רחוב',
};

function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function geminiTranscribe(env, wav, kind, candidates = [], ctx = '', opts = {}) {          // opts.thinking: low / high (במקום GEMINI_THINKING)
  if (!geminiConfigured(env)) return null;
  const model = String(env.GEMINI_MODEL || '').trim() || 'gemini-3.6-flash';
  const list = [...new Set((candidates || []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, GEMINI_CANDIDATES_MAX);
  const what = WHAT[kind] || 'שם';
  const sys = [
    `לפניך הקלטה טלפונית קצרה בעברית, שבה המתקשר אומר ${what}${ctx ? ` (${ctx})` : ''}.`,
    'החזר JSON בלבד:',
    'heard - מה שנאמר בהקלטה, בכתיב עברי מקובל, בלי ניקוד ובלי סימני פיסוק. אם לא נאמר דבר ברור - מחרוזת ריקה.',
    list.length
      ? 'match - השם מתוך הרשימה המצורפת שנאמר בהקלטה, מועתק בדיוק כפי שהוא ברשימה. אם השם שנאמר אינו ברשימה, או שאינך בטוח - מחרוזת ריקה. אל תבחר שם רק כי הוא דומה.'
      : 'match - מחרוזת ריקה.',
  ].join('\n');
  const parts = [{ inline_data: { mime_type: 'audio/wav', data: b64(wav) } }];
  if (list.length) parts.push({ text: `הרשימה (${list.length}):\n${list.join('\n')}` });
  const body = {
    system_instruction: { parts: [{ text: sys }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', properties: { heard: { type: 'STRING' }, match: { type: 'STRING' } }, required: ['heard', 'match'] },
      thinkingConfig: { thinkingLevel: opts.thinking || String(env.GEMINI_THINKING || '').trim() || 'low' },
    },
  };
  const t0 = Date.now();
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), Number(env.GEMINI_TIMEOUT_MS) || (opts.thinking === 'high' ? 60000 : 30000));
  try {
    const res = await fetch(URL_GEN.replace('{model}', encodeURIComponent(model)), {
      method: 'POST',
      headers: { 'x-goog-api-key': String(env.GEMINI_API_KEY).trim(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    clearTimeout(t);
    if (!res.ok) { console.log(`stt-gemini ${model}: HTTP ${res.status}`); return null; }
    const j = await res.json();
    const txt = (((j.candidates || [])[0] || {}).content || {}).parts?.map((p) => p.text || '').join('') || '';
    let o = {};
    try { o = JSON.parse(txt); } catch { console.log('stt-gemini: bad json'); return null; }
    const heard = String(o.heard || '').replace(/[.,!?״"]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const m = String(o.match || '').trim();
    return { heard, match: list.includes(m) ? m : '', ms: Date.now() - t0 };          // שם שאינו ברשימה = לא הותאם
  } catch (e) { clearTimeout(t); console.log(`stt-gemini: ${e && e.name}`); return null; }
}
