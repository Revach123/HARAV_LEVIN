// ============================================================================
//  functions/api/_shared/stt-ivrit.js — זיהוי דיבור (עברית) בשרת ivrit.ai שלנו (Oracle Cloud חינמי, scripts/ivrit_server)
//
//  POST <IVRIT_URL>/transcribe?hw=<מונחים מופרדים ב-|>   גוף = wav,  Authorization: Bearer <IVRIT_SECRET>
//  env: IVRIT_URL (למשל https://1-2-3-4.sslip.io) ו-IVRIT_SECRET (סוד ב-Cloudflare). בלי שניהם - ivritConfigured() = false.
//  אופציונלי: IVRIT_TIMEOUT_MS (ברירת מחדל 15000; השרת רץ על מעבד, הקלטה קצרה לוקחת כמה שניות).
//  hotwords: עד IVRIT_TERMS_MAX מונחים (whisper מקבל הכוונה קצרה בלבד) - לרשימה ארוכה שולחים את הדומים ביותר.
// ============================================================================
export const IVRIT_TERMS_MAX = 40;

export const ivritConfigured = (env) => !!(String(env.IVRIT_URL || '').trim() && String(env.IVRIT_SECRET || '').trim());

/** wav -> טקסט. '' אם לא זוהה / שגיאה / השרת לא זמין (נרשם בלוג בלי תוכן). */
export async function ivritTranscribe(env, wav, terms = []) {
  if (!ivritConfigured(env)) return '';
  const base = String(env.IVRIT_URL).trim().replace(/\/+$/, '');
  const hw = [...new Set((terms || []).map((x) => String(x || '').replace(/\|/g, ' ').trim()).filter(Boolean))].slice(0, IVRIT_TERMS_MAX);
  const url = `${base}/transcribe${hw.length ? `?hw=${encodeURIComponent(hw.join('|'))}` : ''}`;
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), Number(env.IVRIT_TIMEOUT_MS) || 15000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${String(env.IVRIT_SECRET).trim()}`, 'Content-Type': 'audio/wav' },
      body: wav,
      signal: ctl.signal,
    });
    clearTimeout(t);
    if (!res.ok) { console.log(`stt-ivrit: HTTP ${res.status}`); return ''; }
    const j = await res.json();
    return String((j && j.text) || '').replace(/\s+/g, ' ').trim();
  } catch (e) { clearTimeout(t); console.log(`stt-ivrit: ${e && e.name}`); return ''; }
}
