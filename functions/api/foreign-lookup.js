// GET /api/foreign-lookup?number=XXX — חיפוש ראשוני של חברת חוץ (מספר שלא נמצא ברשם הישראלי), בלי מפתח API:
//   1. GLEIF (המרשם הבינלאומי של מזהי ישויות, LEI - api.gleif.org): מספר LEI (20 תווים), או מספר הרישום המקומי
//      של החברה בכל מדינה (entity.registeredAs - למשל מספר בדלאוור, Companies House בבריטניה, HRB בגרמניה).
//   2. SEC EDGAR (ארה"ב - data.sec.gov): מספר CIK (עד 10 ספרות) של חברה שמדווחת ל-SEC.
// אותם מקורות כמו ב-HARD_WORKER (scripts/company_ownership/gleif_to_packs.py, edgar_to_packs.py).
// תשובה: { ok, results: [{ source, id, name, country, jurisdiction, status, registered_as, url }] } - רשימה ריקה = לא נמצא.
// חברה שנמצאת כאן עדיין נשמרת רק עם סימון "חברת חוץ" בטופס הניהול (המספר לא נבדק ברשם הישראלי).

const GLEIF = "https://api.gleif.org/api/v1/";
const SEC_UA = "harav-levin admin registry lookup (https://harav-levin.pages.dev)";
const JSON_H = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=3600" };
const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: JSON_H });

async function getJson(url, headers, timeoutMs = 8000) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers, signal: ac.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; } finally { clearTimeout(t); }
}

export function gleifRow(rec) {
  const a = (rec && rec.attributes) || {}, e = a.entity || {};
  return {
    source: "GLEIF", id: rec.id || "", name: (e.legalName || {}).name || "",
    country: (e.legalAddress || {}).country || "", jurisdiction: e.jurisdiction || "",
    status: [e.status, (a.registration || {}).status].filter(Boolean).join(" / "),
    registered_as: e.registeredAs || "", url: rec.id ? `https://search.gleif.org/#/record/${rec.id}` : "",
  };
}
export function secRow(d, cik) {
  const biz = ((d && d.addresses) || {}).business || {};
  return {
    source: "SEC", id: String(cik), name: d.name || "", country: biz.stateOrCountryDescription || biz.stateOrCountry || "",
    jurisdiction: d.stateOfIncorporationDescription || d.stateOfIncorporation || "",
    status: (d.tickers || []).length ? "נסחרת: " + d.tickers.join(", ") : "", registered_as: d.ein ? "EIN " + d.ein : "",
    url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(cik)}`,
  };
}
// צורות כתיבה של המספר לחיפוש לפי registeredAs: כמו שהוקלד, באותיות גדולות, בלי רווחים / מקפים / נקודות
export function variants(raw) {
  const s = String(raw || "").trim(), up = s.toUpperCase(), bare = up.replace(/[\s\-./]/g, "");
  return [...new Set([s, up, bare].filter(x => x.length >= 3))];
}

export async function foreignLookup(number, fetchJson = getJson) {
  const raw = String(number || "").trim().slice(0, 40), results = [];
  if (raw.length < 3) return results;
  const bare = raw.toUpperCase().replace(/[\s\-./]/g, "");
  const gh = { Accept: "application/vnd.api+json" };
  if (/^[A-Z0-9]{18}\d{2}$/.test(bare)) {                                            // LEI
    const d = await fetchJson(GLEIF + "lei-records/" + bare, gh);
    if (d && d.data && d.data.id) results.push(gleifRow(d.data));
  }
  if (!results.length) {                                                             // מספר רישום מקומי בכל מדינה
    for (const v of variants(raw)) {
      const d = await fetchJson(GLEIF + "lei-records?filter[entity.registeredAs]=" + encodeURIComponent(v) + "&page[size]=10", gh);
      const recs = (d && Array.isArray(d.data)) ? d.data : [];
      if (recs.length) { results.push(...recs.map(gleifRow)); break; }
    }
  }
  if (/^\d{1,10}$/.test(bare)) {                                                     // ארה"ב: CIK ב-SEC
    const d = await fetchJson(`https://data.sec.gov/submissions/CIK${bare.padStart(10, "0")}.json`, { "User-Agent": SEC_UA, Accept: "application/json" });
    if (d && d.name) results.push(secRow(d, Number(bare)));
  }
  return results.slice(0, 12);
}

export async function onRequestGet({ request }) {
  const number = new URL(request.url).searchParams.get("number") || "";
  if (String(number).trim().length < 3) return reply({ ok: false, error: "מספר קצר מדי", results: [] }, 400);
  try { return reply({ ok: true, results: await foreignLookup(number) }); }
  catch { return reply({ ok: false, error: "שגיאה בחיפוש במרשמים בחו\"ל", results: [] }, 502); }
}
