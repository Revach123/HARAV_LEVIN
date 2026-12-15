// functions/api/join.js
// קליטת טופס "רישום לקוח להיתר עיסקא פרטי" מהאתר (join.html) לרשימת המצטרפים שמוצגת במסך המנהל.
//   POST /api/join   Content-Type: application/json
//   גוף: { first, last, id, id_type ("id" = ת.ז. | "passport" = דרכון לתושבי חו"ל, ואז גם country), phone, phone2, email, fax, city, address (רחוב ומספר בית),
//          choice: "all"|"list", companies: [שם,...], consent: true,
//          agreement_sha256, agreement_version, form_date, t (אלפיות שנייה מטעינת הדף), website (honeypot, חייב להיות ריק) }
//   תשובה: { ok: true, ref } - מספר אסמכתא קצר, בלי שום פרט אישי.
// הפרטים האישיים מוצפנים כאן (AES-256-GCM, המפתח JOINERS_KEY) באותו פורמט של joiners_import.py, ונכתבים לטבלה joiners (migrations/0017).
// בלוגים לא נרשם שום פרט אישי.
import { sendConfirmation, buildConfirmation, markMailSent } from "./_shared/join-mail.js";
import { getAgreement } from "./_shared/agreement.js";
import { queueFaxConfirmation } from "./_shared/join-fax-confirm.js";
import { normFax } from "./_shared/ivr-fax.js";
import { importKeyForWrite, encryptPii, identHash } from "./_shared/joiners-crypto.js";
import { reply, normalizeId, normalizePassport, identKey, normalizePhone, normalizePhoneIntl, validEmail, clean, originOk, readJson, jerusalemNow, newRowId } from "./_shared/join-common.js";

const MAX_BODY = 40 * 1024, MAX_COMPANIES = 300, MIN_FILL_MS = 4000;

async function saveConfirmationFile(env, conf) {
  if (!env.JOINERS) return "";
  try {
    const ag = await getAgreement(env), html = buildConfirmation({ ...conf, agreement: ag.long, agreementTitle: ag.longTitle }).html, buf = new TextEncoder().encode(html);
    const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map(x => x.toString(16).padStart(2, "0")).join("");
    const key = `forms/site/${sha}.html`;
    await env.JOINERS.put(key, buf, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
    await env.DB.prepare("INSERT OR REPLACE INTO joiner_files (sha256, original_name, r2_key, size) VALUES (?, ?, ?, ?)").bind(sha, "אישור הצטרפות.html", key, buf.length).run();
    return sha;
  } catch { return ""; }
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (!originOk(request)) return reply({ ok: false, error: "הבקשה לא התקבלה" }, 403);
  const b = await readJson(request, MAX_BODY);
  if (!b) return reply({ ok: false, error: "הבקשה לא תקינה" }, 400);

  // בוטים: שדה מלכודת מלא, או טופס שנשלח מהר מדי. מחזירים "הצלחה" בלי לשמור, כדי לא לעזור להם ללמוד מה נדחה.
  if (clean(b.website, 50) || (Number(b.t) || 0) < MIN_FILL_MS) return reply({ ok: true, ref: "0" });

  const first = clean(b.first, 40), last = clean(b.last, 40), address = clean(b.address, 160), city = clean(b.city, 60);
  // תושב חו"ל: דרכון במקום ת.ז., מדינה, וטלפון גם בינלאומי (+...)
  const passport = b.id_type === "passport", country = passport ? clean(b.country, 60) : "", normPhone = passport ? normalizePhoneIntl : normalizePhone;
  const id = passport ? normalizePassport(b.id) : normalizeId(b.id), phone = normPhone(b.phone), phone2 = b.phone2 ? normPhone(b.phone2) : "";
  const email = clean(b.email, 120), fax = clean(b.fax, 30);
  const via = b.confirm_via === "fax" ? "fax" : b.confirm_via === "mail" || (b.confirm_via === undefined && email) ? "mail" : "";          // אופן קבלת האישור (לקוח ישן בלי השדה: מייל אם יש)
  const errors = {};
  if (first.length < 2) errors.first = "נא למלא שם פרטי";
  if (last.length < 2) errors.last = "נא למלא שם משפחה";
  if (!id) errors.id = passport ? "מספר הדרכון אינו תקין (אותיות באנגלית וספרות)" : "מספר תעודת הזהות אינו תקין";
  if (passport && country.length < 2) errors.country = "נא למלא את המדינה שהנפיקה את הדרכון";
  if (!phone) errors.phone = passport ? "מספר הטלפון אינו תקין (מספר בחו\"ל: עם קידומת המדינה, למשל +1 212 555 1234)" : "מספר הטלפון אינו תקין";
  if (clean(b.phone2, 30) && !phone2) errors.phone2 = "מספר הטלפון הנוסף אינו תקין";
  if (email && !validEmail(email)) errors.email = "כתובת הדוא\"ל אינה תקינה";
  if (fax && !normFax(fax)) errors.fax = "מספר הפקס אינו תקין";
  if (address.length < 3) errors.address = "נא למלא כתובת";
  if (b.city !== undefined && city.length < 2) errors.city = "נא למלא עיר";          // דף ישן במטמון (בלי שדה עיר) - נקלט בלי עיר
  if (b.consent !== true) errors.consent = "יש לאשר את תנאי שטר הרישום";
  const choice = b.choice === "all" ? "all" : b.choice === "list" ? "list" : "";
  if (!choice) errors.choice = "נא לבחור אחת משתי האפשרויות";
  let companies = [];
  if (choice === "list") {
    companies = Array.isArray(b.companies) ? [...new Set(b.companies.map(c => clean(c, 120)).filter(Boolean))].slice(0, MAX_COMPANIES) : [];
    if (!companies.length) errors.companies = "נא לבחור לפחות חברה אחת";
  }
  if (Object.keys(errors).length) return reply({ ok: false, errors }, 422);

  let key;
  try { key = await importKeyForWrite(env); } catch { return reply({ ok: false, error: "השירות אינו זמין כרגע. נא לנסות שוב מאוחר יותר." }, 503); }
  try {
    const ih = await identHash(env, identKey(id, passport ? "passport" : "id"));
    // הגנה מלחיצה כפולה: אותה ת.ז. שנשלחה ב-3 הדקות האחרונות לא נרשמת שוב (הגשות חוזרות מאוחר יותר כן נרשמות, והמנהל רואה "n הגשות")
    const recent = await env.DB.prepare("SELECT id FROM joiners WHERE ident_hash = ? AND submitted_at >= ? LIMIT 1").bind(ih, jerusalemNow(new Date(Date.now() - 3 * 60000))).first();
    if (recent) return reply({ ok: true, ref: recent.id.slice(-6).toUpperCase() });

    const rid = newRowId(), now = jerusalemNow();
    const extra = {};
    if (phone2) extra["טלפון נוסף"] = phone2;
    if (fax) extra["פקס"] = fax;
    if (passport) { extra["סוג מזהה"] = "דרכון (תושב חו\"ל)"; extra["מדינה"] = country; }
    extra["כתובת"] = address;
    if (city) extra["עיר"] = city;
    extra["תאריך בטופס"] = clean(b.form_date, 20);
    extra["גרסת שטר"] = clean(b.agreement_version, 40);
    extra["sha256 של נוסח השטר שהוצג"] = /^[0-9a-f]{64}$/.test(String(b.agreement_sha256 || "")) ? b.agreement_sha256 : "";
    extra["אושרו התנאים"] = "כן";
    extra["אישור יישלח ב"] = via === "mail" ? "מייל" : via === "fax" ? "פקס" : "לא נבחר";
    const payload = {
      first, last, phone, email, id, ...(passport ? { id_type: "passport", country } : {}),
      ip: request.headers.get("CF-Connecting-IP") || "",
      companies: companies.join(", "),
      all: choice === "all" ? "כן" : "",
      pdf: "", extra: JSON.stringify(extra), src: b.channel === "site" ? "site:embed" : "site:kehilot",          // site:embed = הטופס המוטמע באתר (וורדפרס)
    };
    // קובץ האישור נשמר (HTML, בדלי הפרטי) ומשויך למצטרף; נכשל ההעלאה - ההרשמה נשמרת בלי קובץ
    const conf = { first, last, id, idType: passport ? "passport" : "", date: now.slice(0, 10).split("-").reverse().join("/"), all: choice === "all", companies, origin: new URL(request.url).origin };
    const sha = await saveConfirmationFile(env, conf);
    await env.DB.prepare("INSERT INTO joiners (id, submitted_at, cancelled_at, file_sha256, ident_hash, pii) VALUES (?, ?, '', ?, ?, ?)")
      .bind(rid, now, sha, ih, await encryptPii(key, rid, payload)).run();
    if (email && via === "mail") {
      const task = sendConfirmation(env, email, conf).then(ok => (ok ? markMailSent(env, rid) : null));
      if (waitUntil) waitUntil(task); else await task;
    }
    // פקס: נבחר במפורש, או שאין מייל לשליחה (גם בדף ישן במטמון שבו הפקס עוד לא היה אפשרות)
    const faxNo = normFax(fax), faxQueued = !!faxNo && (via === "fax" || !email) && await queueFaxConfirmation(env, waitUntil, "site", faxNo, conf, rid);
    return reply({ ok: true, ref: rid.slice(-6).toUpperCase(), mail: !!(email && via === "mail" && env.WP_MAIL_URL && env.WP_MAIL_SECRET), fax: faxQueued });
  } catch {
    return reply({ ok: false, error: "אירעה שגיאה בשמירת הטופס. נא לנסות שוב." }, 500);
  }
}
