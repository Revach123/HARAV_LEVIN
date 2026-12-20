// ============================================================================
//  functions/api/ivr-voice-lab.js — שלוחת ניסויים לזיהוי דיבור, בלי רישום הצטרפות
//
//  תפריט: 1 = שם פרטי, 2 = שם משפחה, 3 = כתובת (עיר ואחריה רחוב). אחרי הבחירה - הקלטה אחר הקלטה מאותו סוג, ברצף
//  (ביניהן רק "הבא" / "עיר" / "רחוב"), בלי להמתין לתוצאות; להחלפת סוג מנתקים ומתקשרים שוב. כל הקלטה נכנסת לתור (טבלה ivr_lab_jobs), והזיהוי רץ ברקע בכל המנועים המוגדרים במקביל:
//    eleven     ElevenLabs Scribe בלי הכוונה                         (ELEVENLABS_API_KEY)
//    eleven_kt  ElevenLabs עם keyterms (עד 1000 מונחים)             (ELEVENLABS_API_KEY)
//    ivrit      מודל ivrit.ai בשרת שלנו (stt-ivrit.js), בלי הכוונה    (IVRIT_URL + IVRIT_SECRET, ורק עם LAB_IVRIT=1 - איטי)
//    gemini     Gemini עם כל רשימת השמות (stt-gemini.js)              (GEMINI_API_KEY)
//    azure      Azure Speech he-IL, בלי הכוונה (stt-azure.js)          (AZURE_SPEECH_KEY)
//    + matched  השם ברשימה לפי ElevenLabs (עיר / רחוב), כמו בשלוחת ההצטרפות
//  רשימות: שם פרטי / משפחה - השמות הנפוצים במאגר (/api/name-keyterms); עיר - היישובים; רחוב - רחובות העיר שזוהתה.
//  התוצאות: הדף /voice-lab (כניסת מנהל) - GET ?log=1. הדף גם משלים עיבוד שלא הסתיים ברקע - POST ?process=1.
//  ext.ini:  type=api / api_link=https://harav-levin.pages.dev/api/ivr-voice-lab / api_add_0=sk=<IVR_SECRET_NEW> / api_add_1=bk=/
//  אופציונלי: api_add_2=rf=/3 (תיקיית ההקלטות בימות = תיקיית השלוחה; ברירת מחדל /9).
// ============================================================================
import { checkAdmin } from './_shared/auth.js';
import { folderParam, parseYemot, readRecord, readTap, secretOk } from './_shared/ivr-auth.js';
import { unit, ttsClean } from './_shared/ivr_phrases.js';
import MANIFEST from './_shared/ivr_audio_manifest.js';
import { elevenConfigured, elevenTranscribe, KEYTERMS_MAX } from './_shared/stt-eleven.js';
import { azureTranscribe, downloadRecording } from './_shared/stt-azure.js';
import { ivritConfigured, ivritTranscribe } from './_shared/stt-ivrit.js';
import { geminiConfigured, geminiTranscribe } from './_shared/stt-gemini.js';
import { loadNameKeyterms } from './_shared/name-keyterms.js';
import { canonName, likeliest, loadCities, loadCitiesTop, loadStreets } from './_shared/ivr-addr.js';

const EMPTY = 'NONE', REC_MIN = 1, REC_MAX = 10, MAX_ROUNDS = 60;
const STALE_MS = 120000;          // עבודה "בעיבוד" יותר מזה (הרקע נקטע) - חוזרת לתור
const T = (txt) => `t-${ttsClean(txt)}`;
// ערים עיקריות (לניסוי "Gemini - ערים עיקריות"): ערים וישובים שבהם גרים רוב הציבור החרדי, ועוד ערים גדולות
const MAIN_CITIES = ['בני ברק', 'ירושלים', 'בית שמש', 'מודיעין עילית', 'ביתר עילית', 'אלעד', 'אשדוד', 'טבריה', 'צפת', 'רכסים', 'חיפה', 'פתח תקווה',
  'נתניה', 'רחובות', 'ערד', 'קרית גת', 'נתיבות', 'אופקים', 'חריש', 'קרית יערים', 'עמנואל', 'תפרח', 'כפר חב"ד', 'קרית אתא', 'קרית מלאכי', 'גבעת זאב',
  'קוממיות', 'נוף הגליל', 'עפולה', 'חצור הגלילית', 'מגדל העמק', 'קרית ביאליק', 'באר שבע', 'אשקלון', 'דימונה', 'ירוחם', 'בית חלקיה', 'יד בנימין',
  'קרית ארבע', 'מעלה אדומים', 'תל אביב - יפו', 'רמת גן', 'חולון', 'בת ים', 'חדרה', 'זכרון יעקב', 'כוכב יעקב', 'תל ציון', 'קרית שמונה', 'מירון',
  'כרמיאל', 'עכו', 'נהריה', 'שדרות', 'קרית עקרון', 'גני תקווה', 'אור יהודה', 'בית שאן', 'יבנה', 'לוד', 'רמלה', 'גבעת שמואל', 'קרית אונו', 'כפר סבא',
  'רעננה', 'הרצליה', 'עתלית', 'אחיסמך', 'זרחיה', 'שלומי', 'קצרין', 'נווה דניאל', 'אפרת', 'נחליאל', 'טלמון', 'כפר גדעון', 'סאסא', 'בני דרום', 'חפץ חיים',
  'יסודות', 'מתתיהו', 'מבוא חורון', 'קרית נטפים', 'שעלבים', 'בית מאיר', 'אלקנה', 'אריאל', 'גבעת ישעיהו', 'שומריה', 'עזריאל', 'שבי ציון', 'נצרת', 'קדימה-צורן', 'חספין', 'ניר גלים', 'נוה צוף'];
const MENU = 'לשם פרטי הקישו 1. לשם משפחה הקישו 2. לכתובת הקישו 3';

export async function onRequest({ request, env, waitUntil }) {
  const url = new URL(request.url);
  if (url.searchParams.get('log')) return showLog(request, env);
  if (request.method === 'POST' && url.searchParams.get('process')) return processNext(request, env, url.origin);
  const v = await parseYemot(request);
  if (!secretOk(env, v.sk)) return text('id_list_message=t-שגיאת הרשאה&');
  if (v.hangup === 'yes') return text('');
  const mf = String(env.IVR_AUDIO_OFF || '') === '1' ? {} : MANIFEST;
  const P = (key) => unit(key, mf);
  const bk = folderParam(v, 'bk', env.IVR_BACK_FOLDER || '/');
  if (!engines(env).length) return text(`id_list_message=${P('v:off')}&go_to_folder=${bk}&`);
  const bg = (p) => { const q = p.catch((e) => console.log(`ivr-voice-lab bg: ${e && e.message}`)); if (typeof waitUntil === 'function') waitUntil(q); };
  try { return text(await step({ v, env, P, bk, origin: url.origin, bg })); }
  catch (e) { console.log(`ivr-voice-lab error: ${e && e.message}`); return text(`id_list_message=${P('join:error')}&go_to_folder=${bk}&`); }
}

// ivrit.ai כבוי כברירת מחדל: על השרת החינמי (2 ליבות) כל הקלטה לוקחת 17-30 שנ' והן עוברות אחת אחת, כך שכמה הקלטות ברצף
// מעכבות את כל התוצאות (גם של Gemini / ElevenLabs). להפעלה: LAB_IVRIT = "1" ב-wrangler.toml
const ivritOn = (env) => ivritConfigured(env) && String(env.LAB_IVRIT || '').trim() === '1';

/** המנועים שמוגדרים (לפי הסודות) */
export function engines(env) {
  return [
    ...(elevenConfigured(env) ? ['eleven', 'eleven_kt'] : []),
    ...(ivritOn(env) ? ['ivrit'] : []),
    ...(geminiConfigured(env) ? ['gemini'] : []),
    ...(String(env.AZURE_SPEECH_KEY || '').trim() ? ['azure'] : []),
  ];
}

async function step({ v, env, P, bk, origin, bg }) {
  const folder = folderParam(v, 'rf', '/9').replace(/\/$/, '');
  const call = String(v.ApiCallId || 'x').replace(/\W/g, '');
  const file = (key) => `lab${call}_${key}`;
  const rec = (msg, key) => readRecord(msg, key, folder, file(key), REC_MIN, REC_MAX);
  const menu = (k, pre = '') => readTap(pre + T(MENU), `m${k}`, null, { max: 1, min: 1, wait: 10, empty: EMPTY });
  const got = (k) => Object.prototype.hasOwnProperty.call(v, k) && v[k] && v[k] !== EMPTY;
  const paths = (key) => {
    const value = String(v[key] || '');
    return [...(/\.(wav|mp3|ogg)$/i.test(value) || /^\/.*\//.test(value) ? [value] : []), `${folder}/${file(key)}.wav`, `${folder}/${file(key)}`];
  };
  const queue = async (key, kind, parent = '') => {
    const id = `${call}_${key}`;
    await addJob(env, { id, kind, paths: paths(key), parent });
    bg(runJob(env, origin, id));          // מתחיל מיד ברקע; מה שלא יסתיים - הדף ישלים
    return id;
  };
  const BYE = `id_list_message=${T('תודה')}&go_to_folder=${bk}&`;

  // בחירה אחת בתפריט, ואחריה הקלטה אחר הקלטה מאותו סוג - בלי תפריט ובלי הקראה ביניהן (רק "הבא"). להחלפת סוג: ניתוק והתקשרות מחדש
  let c = '';
  for (let j = 0; j < 6 && !c; j++) {
    const m = `m${j}`;
    if (!got(m)) return menu(j, j ? '' : T('שלוחת ניסויים לזיהוי דיבור. התוצאות מוצגות באתר. אחרי הבחירה ההקלטות ימשיכו ברצף, ולהחלפת סוג יש לנתק ולהתקשר שוב') + '.');
    if (['1', '2', '3'].includes(v[m])) c = v[m];
  }
  if (!c) return BYE;
  if (c === '1' || c === '2') {
    let k = 0; while (got(`r${k}`)) k++;
    if (k > 0) await queue(`r${k - 1}`, c === '1' ? 'first' : 'last');          // ההקלטה שהסתיימה עכשיו
    if (k >= MAX_ROUNDS) return BYE;
    return rec(k ? T('הבא') : P(c === '1' ? 'join:askFirst' : 'join:askLast'), `r${k}`);
  }
  // 3 = כתובת: עיר ואחריה רחוב, שוב ושוב (הרחוב מזוהה מול רחובות העיר שזוהתה)
  let k = 0; while (got(`r${k}`) && got(`s${k}`)) k++;
  if (!got(`r${k}`)) {
    if (k > 0) await queue(`s${k - 1}`, 'street', `${call}_r${k - 1}`);
    if (k >= MAX_ROUNDS) return BYE;
    return rec(k ? T('עיר') : P('v:askCity'), `r${k}`);
  }
  await queue(`r${k}`, 'city');
  return rec(k ? T('רחוב') : P('v:askStreet'), `s${k}`);
}

const clean = (s) => String(s || '').replace(/[.,!?]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);

// ---- התור ----
const JOBS_TABLE = `CREATE TABLE IF NOT EXISTS ivr_lab_jobs (id TEXT PRIMARY KEY, at TEXT, kind TEXT, paths TEXT, parent TEXT,
  status TEXT, claimed INTEGER, res TEXT)`;
let tableReady = false;
async function table(env) { if (!tableReady) { await env.DB.prepare(JOBS_TABLE).run(); tableReady = true; } }

async function addJob(env, { id, kind, paths, parent }) {
  await table(env);
  await env.DB.prepare('INSERT OR IGNORE INTO ivr_lab_jobs (id, at, kind, paths, parent, status, claimed, res) VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
    .bind(id, new Date().toISOString(), kind, JSON.stringify(paths), parent || '', 'pending', '').run();
}

/** לוקח עבודה (אם היא בתור, או "בעיבוד" שנתקעה). true = נלקחה */
async function claim(env, id) {
  const now = Date.now();
  const r = await env.DB.prepare(`UPDATE ivr_lab_jobs SET status = 'running', claimed = ? WHERE id = ?
    AND (status = 'pending' OR (status = 'running' AND claimed < ?))`).bind(now, id, now - STALE_MS).run();
  return !!(r && r.meta && r.meta.changes);
}

/** מריץ עבודה אחת. 'done' / 'wait' (רחוב שהעיר שלו עוד לא זוהתה) / 'busy' (בעיבוד במקום אחר) */
export async function runJob(env, origin, id) {
  await table(env);
  if (!(await claim(env, id))) return 'busy';
  const job = await env.DB.prepare('SELECT * FROM ivr_lab_jobs WHERE id = ?').bind(id).first();
  try {
    let city = '';
    if (job.kind === 'street') {
      const p = job.parent ? await env.DB.prepare('SELECT status, res FROM ivr_lab_jobs WHERE id = ?').bind(job.parent).first() : null;
      if (p && p.status !== 'done') {          // העיר עוד בעיבוד - חוזרים לתור
        await env.DB.prepare("UPDATE ivr_lab_jobs SET status = 'pending', claimed = 0 WHERE id = ?").bind(id).run();
        return 'wait';
      }
      try { const pr = JSON.parse((p && p.res) || '{}'); city = pr.gemini_city || pr.matched || ''; } catch {}
    }
    const res = await transcribeAll(env, origin, job, city);
    await env.DB.prepare("UPDATE ivr_lab_jobs SET status = 'done', res = ? WHERE id = ?").bind(JSON.stringify(res), id).run();
    return 'done';
  } catch (e) {
    console.log(`ivr-voice-lab job: ${e && e.message}`);
    await env.DB.prepare("UPDATE ivr_lab_jobs SET status = 'error', res = ? WHERE id = ?").bind(JSON.stringify({ error: 'עיבוד נכשל' }), id).run();
    return 'done';
  }
}

/** כל המנועים במקביל על הקלטה אחת */
async function transcribeAll(env, origin, job, city) {
  const rec = await downloadRecording(env, JSON.parse(job.paths || '[]'));
  if (!rec) return { error: 'ההקלטה לא נמצאה בימות', city };
  const kind = job.kind;
  let terms = [], names = null, code = '';
  if (kind === 'first' || kind === 'last') { terms = await loadNameKeyterms(env, kind); names = terms; }
  else if (kind === 'city') {
    const cities = await loadCities(env, origin);
    names = cities ? cities.map((x) => x[1]) : null;
    terms = await loadCitiesTop(env, origin);
  } else if (kind === 'street' && city) {
    const cities = await loadCities(env, origin);
    code = (cities && (cities.find((x) => x[1] === city) || [])[0]) || '';
    names = code ? (await loadStreets(env, origin, code)) || [] : null;
    terms = names || [];
  }
  const out = { city: kind === 'street' ? city : '', n: Math.min(terms.length, KEYTERMS_MAX), list: names ? names.length : 0 };

  const elevenP = (async () => {
    if (!elevenConfigured(env)) return;
    const plain = clean(await elevenTranscribe(env, rec.bytes, 'he'));
    out.eleven = plain;
    if (!terms.length) return;
    const pick = terms.length > KEYTERMS_MAX ? (plain ? likeliest(terms, plain, KEYTERMS_MAX) : []) : terms;
    out.n = pick.length;
    out.eleven_kt = pick.length ? clean(await elevenTranscribe(env, rec.bytes, 'he', pick)) : '';
  })();
  const ivritP = (async () => {
    if (!ivritOn(env)) return;
    const t0 = Date.now();
    out.ivrit = clean(await ivritTranscribe(env, rec.bytes));
    out.ivrit_ms = Date.now() - t0;
  })();
  const geminiP = (async () => {
    if (!geminiConfigured(env)) return;
    const g = await geminiTranscribe(env, rec.bytes, kind, names || [], kind === 'street' && city ? `ברחובות ${city}` : '');
    out.gemini = g ? g.heard : '';
    out.gemini_match = g ? g.match : '';
    if (g) out.gemini_ms = g.ms;
    if (g && kind === 'city') out.gemini_city = g.match;
  })();
  // השוואות ל-Gemini: (1) בלי רשימה - תמלול נקי, וההתאמה לרשימה נעשית אצלנו; (2) עיר: רק רשימת הערים העיקריות; (3) חשיבה גבוהה עם כל הרשימה
  const gemNlP = (async () => {
    if (!geminiConfigured(env)) return;
    const g = await geminiTranscribe(env, rec.bytes, kind, [], kind === 'street' && city ? `רחוב ב${city}` : '');
    out.gemini_nl = g ? g.heard : '';
    if (g) out.gemini_nl_ms = g.ms;
    if (g && names) out.gemini_nl_match = canonName(names, g.heard) || '';
  })();
  const gemTopP = (async () => {
    if (!geminiConfigured(env) || kind !== 'city' || !names) return;
    const g = await geminiTranscribe(env, rec.bytes, kind, MAIN_CITIES.filter((c) => names.includes(c)));
    out.gemini_top = g ? g.match : '';
    if (g) out.gemini_top_ms = g.ms;
  })();
  const gemHiP = (async () => {
    if (!geminiConfigured(env)) return;
    const g = await geminiTranscribe(env, rec.bytes, kind, names || [], kind === 'street' && city ? `ברחובות ${city}` : '', { thinking: 'high' });
    out.gemini_hi = g ? (names ? g.match : g.heard) : '';
    if (g) { out.gemini_hi_heard = g.heard; out.gemini_hi_ms = g.ms; }
  })();
  const azureP = (async () => {
    if (!String(env.AZURE_SPEECH_KEY || '').trim()) return;
    out.azure = clean(await azureTranscribe(env, rec.bytes));
  })();
  await Promise.all([elevenP, ivritP, geminiP, gemNlP, gemTopP, gemHiP, azureP]);
  if (names && (kind === 'city' || kind === 'street')) {
    out.matched = canonName(names, out.eleven_kt || out.eleven) || canonName(names, out.eleven) || '';
  }
  return out;
}

// ---- דף התוצאות ----
async function showLog(request, env) {
  if (!(await checkAdmin(request, env))) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    await table(env);
    const rows = (await env.DB.prepare('SELECT id, at, kind, status, res FROM ivr_lab_jobs ORDER BY at DESC LIMIT 100').all()).results ?? [];
    const now = Date.now();
    const pending = rows.filter((r) => r.status === 'pending' || r.status === 'running').length;
    return Response.json({
      engines: engines(env), pending,
      rows: rows.map((r) => { let res = {}; try { res = JSON.parse(r.res || '{}'); } catch {} return { id: r.id, at: r.at, kind: r.kind, status: r.status, ...res }; }),
      now,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return Response.json({ error: String(e.message || e) }, { status: 500 }); }
}

/** הדף מבקש: עבד עבודה אחת שממתינה (הישנה ביותר). { ran, pending } */
async function processNext(request, env, origin) {
  if (!(await checkAdmin(request, env))) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  await table(env);
  const cand = (await env.DB.prepare(`SELECT id FROM ivr_lab_jobs WHERE status = 'pending' OR (status = 'running' AND claimed < ?)
    ORDER BY at LIMIT 5`).bind(Date.now() - STALE_MS).all()).results ?? [];
  let ran = '';
  for (const c of cand) { if ((await runJob(env, origin, c.id)) === 'done') { ran = c.id; break; } }
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM ivr_lab_jobs WHERE status IN ('pending', 'running')").first();
  return Response.json({ ran, pending: (left && left.n) || 0 }, { headers: { 'Cache-Control': 'no-store' } });
}

const text = (body) => new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
