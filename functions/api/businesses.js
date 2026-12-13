import { checkAdmin } from "./_shared/auth.js";
import { bondFlagFor } from "./company-bonds.js";
import { normalizePcat } from "./_shared/pcat.js";
import { applyBondPcatRows, syncBondFlagsFor } from "./_shared/bond-pcat.js";
import { triggerBondsBuild, affectsBondsList } from "./_shared/bonds-build.js";
import { syncAssocPcatFor, withAssocNote } from "./_shared/assoc-pcat.js";
// GET  /api/businesses        → list all (public)
// POST /api/businesses        → create new (admin only)

const isAuthed = (request, env) => checkAdmin(request, env);

export async function onRequestGet({ env }) {
  try {
    const result = await env.DB
      .prepare("SELECT * FROM businesses ORDER BY registrar_name, permit_name COLLATE NOCASE")
      .all();
    // "חברות מנפיקות אג"ח" בקטגוריה לרשימת השטרות: לפי has_agch_any - יש אג"ח כולל לא סחיר (ר' _shared/bond-pcat.js)
    return Response.json(applyBondPcatRows(result.results ?? []));
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}

export async function onRequestPost({ request, env }) {
  if (!(await isAuthed(request, env))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { id, chp_number, entity_type, registrar_name, permit_name, category, region, visibility, agch_approved, has_details } = body;
    let { notes, notes_scope } = body;

    if (!id) return Response.json({ error: "Missing id" }, { status: 400 });
    if (!registrar_name && !permit_name) {
      return Response.json({ error: "At least one name is required" }, { status: 400 });
    }

    {          // עמותה חדשה: הערה "עמותה - לא חברה בע"מ" אוטומטית. תת-שורה (כבר יש עסק עם אותו ח.פ.) - בלי
      const an = withAssocNote(notes, notes_scope, body);
      let isSub = false;
      if (an && String(chp_number || "").trim()) { try { isSub = !!(await env.DB.prepare("SELECT 1 FROM businesses WHERE chp_number = ? LIMIT 1").bind(String(chp_number).trim()).first()); } catch {} }
      if (an && !isSub) ({ notes, notes_scope } = an);
    }
    const vals = [
      id,
      chp_number     || "",
      entity_type    || "company",
      registrar_name || "",
      permit_name    || "",
      category       || "",
      region         || "",
      notes          || "",
      visibility     || "",
      agch_approved  || "",
      has_details    ? 1 : 0,
    ];
    try {
      await env.DB.prepare(
        `INSERT INTO businesses (id, chp_number, entity_type, registrar_name, permit_name, category, region, notes, visibility, agch_approved, has_details, notes_scope)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(...vals, notes_scope || "").run();
    } catch (e) {
      if (!/no such column: notes_scope|has no column named notes_scope/i.test(String(e.message))) throw e;
      await env.DB.prepare(     // העמודה notes_scope עדיין לא נוספה למסד (migrations/0004)
        `INSERT INTO businesses (id, chp_number, entity_type, registrar_name, permit_name, category, region, notes, visibility, agch_approved, has_details)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(...vals).run();
    }

    if (body.heb_name) {
      try { await env.DB.prepare("UPDATE businesses SET heb_name = ? WHERE id = ?").bind(String(body.heb_name).trim().slice(0, 200), id).run(); }
      catch (e) { if (!/no such column: heb_name/i.test(String(e.message))) throw e; }
    }
    {          // קטגוריה עבור רשימת השטרות (migrations/0019); עסק חדש בלי קטגוריה נכנס אוטומטית ל"שונות" (או "עיריות"); לפני המיגרציה מתעלמים
      try { await env.DB.prepare("UPDATE businesses SET permits_category = ? WHERE id = ?").bind(normalizePcat(body.permits_category), id).run(); }
      catch (e) { if (!/no such column: permits_category/i.test(String(e.message))) throw e; }
    }
    {          // דגל "יש אג"ח" מיידי (במקום לחכות לריצה הלילית); אם אי אפשר לבדוק נשאר ריק
      try { const f = await bondFlagFor(env, chp_number); if (f) await env.DB.prepare("UPDATE businesses SET tase_has_agch = ? WHERE id = ?").bind(f, id).run(); } catch {}
    }
    if (affectsBondsList(null, { agch_approved })) await triggerBondsBuild(env, chp_number);          // עסק מאושר חדש: רשימת האג"ח מתעדכנת מיד (בנייה מהירה)
    await syncBondFlagsFor(request, env, id);          // has_agch_any (יש אג"ח כולל לא סחיר) + הקטגוריה "חברות מנפיקות אג"ח" (_shared/bond-pcat.js)
    await syncAssocPcatFor(env, id);                   // "עמותות" לעמותה בלי קטגוריה, "חנויות ומוסדות" -> "עסקים" (_shared/assoc-pcat.js)
    return Response.json({ success: true });
  } catch (e) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
