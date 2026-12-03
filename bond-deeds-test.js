/* חלון "שטרות הת"ע אג"ח" (admin_test.html): לכל חברה - כרטיסייה לכל אג"ח שלה, עם השטר הקיים במאגר (הצגה / הורדה) והעלאה / החלפה.
   למעלה: סטטוס אישור האג"ח של החברה (פרטי / כללי / פרטי + כללי / ללא אישור), או "בחירה שונה לכל אג"ח" (נשמר ב-approved-bonds).
   אג"ח עתידית (לפני הנפקה, בלי מספר נייר): כרטיסייה זמנית לפי שם הסדרה. השטר נשמר עם מזהה זמני F<ח.פ.>-<תאריך>-<אקראי>;
   כשהאג"ח מונפקת - אותה סדרה בדיוק: השטר עובר אליה אוטומטית; אחרת: שאלה בפתיחת הניהול ("האם מדובר באותו אג"ח?").
   תלוי ב-permit-docs-test.js (window.PD, PD._bd) ובגלובלים של דף הניהול: businesses, apiFetch, inlineUpdate, escHtml, displayName, render, isAdmin. */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const E = s => escHtml(s == null ? "" : String(s));
  const P = () => window.PD && PD._bd;
  const ROLE_HE = { private: "פרטי", general: "כללי" };
  const FUT_SYM = "עתידי";
  const isFut = id => /^F\d/.test(String(id || ""));
  const futDate = id => { const m = String(id).match(/^F\d+-(\d{4})(\d{2})(\d{2})-/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ""; };
  const futDeclined = link => String((link && link.symbol) || "").split("|").slice(1).filter(Boolean);
  const bizById = id => (typeof businesses !== "undefined" ? businesses : []).find(b => b.id === id);
  const bizName = b => (b ? String(b.registrar_name || b.permit_name || "").trim() : "");
  const digits = x => String(x || "").replace(/\D/g, "").replace(/^0+/, "");
  const AG_PICK = () => (typeof BOND_PICK !== "undefined" ? BOND_PICK : 'בחירת אג"ח מסוימים');
  const AG_BOTH = () => (typeof AGCH_BOTH !== "undefined" ? AGCH_BOTH : "פרטי + כללי");

  // ───────── סדרות: "אג"ח ט'" / "אג"ח י"א" / "אג"ח 12" ─────────
  const series = nm => { const m = String(nm || "").replace(/["'׳״`]/g, "").replace(/\s+/g, " ").trim().match(/אגח\s*([א-ת]{1,3}|\d{1,2})(?:[\s\-]|$)/); return m ? m[1] : ""; };          // כמו bondSeries, וגם "אגחג-רמ"
  const serFmt = k => /^\d/.test(k) ? k : k.length === 1 ? k + "'" : k.slice(0, -1) + '"' + k.slice(-1);
  const labelOf = x => { const k = series(x.name); return k ? 'אג"ח ' + serFmt(k) : (x.name || x.symbol || String(x.id || "")); };
  const GEM = { א: 1, ב: 2, ג: 3, ד: 4, ה: 5, ו: 6, ז: 7, ח: 8, ט: 9, י: 10, כ: 20, ך: 20, ל: 30, מ: 40, ם: 40, נ: 50, ן: 50, ס: 60, ע: 70, פ: 80, ף: 80, צ: 90, ץ: 90, ק: 100, ר: 200, ש: 300, ת: 400 };
  const rankOf = x => { const k = series(x.name); if (!k) return 1e6; if (/^\d/.test(k)) return +k; return [...k].reduce((s, c) => s + (GEM[c] || 0), 0); };
  const normName = s => String(s || "").replace(/["'׳״`]/g, "").replace(/\s+/g, " ").trim();
  // שם סדרה שהוקלד ("ט", "אג"ח ט'", "סדרה ט") -> שם לשמירה + הסדרה המנורמלת
  function futNameOf(typed) {
    const t = normName(typed).replace(/^(אג"?ח|אגח|סדרה)\s*/, "");
    const k = series("אגח " + t);
    return k ? { name: 'אג"ח ' + serFmt(k), ser: k } : { name: String(typed || "").trim(), ser: "" };
  }

  // ───────── נתוני אג"ח (קבצים סטטיים, נטענים פעם אחת) ─────────
  const cache = {};
  const getJson = (k, url) => cache[k] || (cache[k] = fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null));
  const maya = () => getJson("maya", "/data/bonds_list/maya_securities.json");
  const universe = () => getJson("uni", "/data/bonds_list/universe_seen.json");
  const offerings = () => getJson("off", "/data/bonds_list/offerings.json");
  const mayaOf = (snap, chp) => (snap ? ((snap.companies || {})[digits(chp)] || (snap.companies || {})[String(chp || "").trim()] || []) : []);

  // ───────── מסמכים: שיוך לאג"ח ותפקיד (פרטי / כללי) ─────────
  const docs = () => (window.PD && PD.state && PD.state.docs) || [];
  const linkOf = (d, sid) => (d.bonds || []).find(x => String(x.id) === String(sid));
  function rolesOf(d, sid) {          // כמו bondDocsOf: שיוך שטרם סווג - לפי סיווג המסמך
    const l = linkOf(d, sid); if (!l) return [];
    const rl = P().bRoles(l.slot);
    return rl.length ? rl : d.doc_type === "general" ? ["general"] : d.doc_type === "private" ? ["private"] : ["general", "private"];
  }
  const deedsOf = (sid, role) => docs().filter(d => d.doc_type !== "other" && linkOf(d, sid) && rolesOf(d, sid).includes(role));

  // ───────── סטטוס האישור ─────────
  // ערכי agch_approved: "פרטי + כללי" / "רק פרטי" / "רק כללי" / "לא" / "כן" (= כמו היתר החברה) / "בחירת אג"ח מסוימים"
  const STATUS = [["private", "פרטי"], ["general", "כללי"], ["both", "פרטי + כללי"], ["none", "ללא אישור"]];
  const AGCH_OF = { private: "רק פרטי", general: "רק כללי", both: null, none: "לא" };
  function compScope(b) {
    const a = (b && b.agch_approved) || "";
    if (a === AG_BOTH()) return "both";
    if (a === "רק פרטי") return "private";
    if (a === "רק כללי") return "general";
    if (a === "לא") return "none";
    if (a === "כן") { const v = b.visibility || ""; return v === "רק פרטי" ? "private" : v === "פרטי" ? "both" : "general"; }
    if (a === AG_PICK()) return "pick";
    return "";
  }
  const rolesFor = sc => (sc === "both" ? ["private", "general"] : sc === "private" ? ["private"] : sc === "general" ? ["general"] : []);
  const scopeOfRoles = rl => (rl.includes("private") && rl.includes("general") ? "both" : rl.includes("private") ? "private" : rl.includes("general") ? "general" : "");

  // ───────── מצב החלון ─────────
  let BD = null;          // { bid, rows: [{id, name, symbol, tag}], saved: Map(id -> scope), per: Map(id -> scope), fut: [{id, name}], ... }

  async function open(bid) {
    const b = bizById(bid); if (!b) return;
    BD = { bid, rows: [], saved: new Map(), per: new Map(), fut: [], busy: new Set(), loading: true, err: "", msg: "", addOpen: false };
    paint();
    const chp = String(b.chp_number || "").trim();
    if (!chp) { BD.loading = false; BD.err = "לחברה אין ח.פ."; return paint(); }
    try {
      if (window.PD && PD.state && !PD.state.loaded && PD.load) await PD.load();
      const [snap, saved, off] = await Promise.all([maya(), apiFetch("/approved-bonds?chp=" + encodeURIComponent(chp)).catch(e => { if (e.message === "Unauthorized") throw e; return { rows: [] }; }), offerings()]);
      const rows = mayaOf(snap, chp).map(m => ({ id: String(m.security_id), name: m.name, symbol: m.symbol || "" }));
      if (!rows.length) {          // חברה שעוד לא נכנסה לקובץ: בזמן אמת מהבורסה
        try { const live = await apiFetch("/company-bonds?chp=" + encodeURIComponent(chp)); if (live && live.ok) for (const m of live.rows || []) rows.push({ id: String(m.security_id), name: m.name, symbol: m.symbol || "" }); } catch (e) { if (e.message === "Unauthorized") throw e; }
      }
      const seen = new Set(rows.map(r => r.id));
      for (const r of saved.rows || []) {
        BD.saved.set(String(r.security_id), r.scope);
        if (!seen.has(String(r.security_id)) && Number(r.security_id) < 9e11) { seen.add(String(r.security_id)); rows.push({ id: String(r.security_id), name: r.bond_name || "", symbol: r.symbol || "", tag: "gone" }); }
      }
      for (const o of (off && off.open) || []) {          // בהנפקה עכשיו (יש כבר מספר נייר)
        if (digits(o.chp_number) !== digits(chp)) continue;
        for (const s of o.securities || []) { const id = s.security_id ? String(s.security_id) : ""; if (id && !seen.has(id)) { seen.add(id); rows.push({ id, name: String(s.security_name || "").replace(/\s+/g, " ").trim(), symbol: "", tag: "offer" }); } }
      }
      for (const d of docs()) {          // אג"ח שיש להן כבר שטר אצל החברה (גם אג"ח שנפדתה, וגם עתידית)
        if (!(d.business_ids || []).includes(bid)) continue;
        for (const x of d.bonds || []) {
          const id = String(x.id); if (seen.has(id)) continue;
          if (x.chp && digits(x.chp) !== digits(chp)) continue;
          seen.add(id); rows.push({ id, name: x.name || "", symbol: isFut(id) ? "" : x.symbol || "", tag: isFut(id) ? "fut" : "gone" });
        }
      }
      BD.rows = rows;
    } catch (e) { BD.err = e.message === "Unauthorized" ? "נדרשת התחברות" : "שגיאה בטעינה: " + e.message; }
    BD.loading = false;
    paint();
  }
  function close() { BD = null; $("bd-root")?.remove(); document.removeEventListener("keydown", onKey, true); }
  const onKey = e => { if (e.key === "Escape" && BD && !document.querySelector(".pd-ov") && !$("bd-ask")) close(); };          // שלב הלכידה: חלון אחר שפתוח מעליו (צפייה במסמך) נסגר לבד, וזה נשאר

  function cards() {
    const all = [...BD.rows, ...BD.fut.filter(f => !BD.rows.some(r => r.id === f.id)).map(f => ({ ...f, tag: "fut" }))];
    return all.sort((a, b) => (isFut(a.id) - isFut(b.id)) || rankOf(a) - rankOf(b) || String(a.id).localeCompare(String(b.id)));
  }
  function cardScope(c, b) {
    const cs = compScope(b);
    if (cs !== "pick") return cs;
    if (BD.per.has(c.id)) return BD.per.get(c.id);
    if (isFut(c.id)) return scopeOfRoles(["private", "general"].filter(t => deedsOf(c.id, t).length));
    return BD.saved.get(c.id) || "none";
  }

  // ───────── ציור ─────────
  function paint() {
    if (!BD) return;
    const b = bizById(BD.bid); if (!b) return close();
    let root = $("bd-root");
    const keep = root ? (root.querySelector(".bd-ov") || {}).scrollTop || 0 : 0;
    if (!root) { root = document.createElement("div"); root.id = "bd-root"; document.body.appendChild(root); document.addEventListener("keydown", onKey, true); }
    const cs = compScope(b), a = b.agch_approved || "";
    const stBtn = (v, l) => { const on = v === "pick" ? cs === "pick" : AGCH_OF[v] === null ? a === AG_BOTH() : a === AGCH_OF[v]; const like = !on && a === "כן" && cs === v;
      return `<button type="button" class="bd-sb ${on ? "on" : ""} ${like ? "like" : ""}" onclick="BD._comp('${v}')">${l}</button>`; };
    const head = `<div class="bd-head"><div><b>שטרות הת"ע אג"ח</b><div class="bd-sub">${E(bizName(b))}${b.chp_number ? ` · ${E(typeof chpLbl === "function" ? chpLbl(b.chp_number, b.biz_type) : "ח.פ.")} ${E(b.chp_number)}` : ""}</div></div><button type="button" class="bd-x" onclick="BD.close()" title="סגירה">✕</button></div>`;
    const status = `<div class="bd-status"><span class="bd-lbl">סטטוס אג"ח:</span>${STATUS.map(([v, l]) => stBtn(v, l)).join("")}<span class="bd-sep"></span>${stBtn("pick", 'בחירה שונה לכל אג"ח')}
      ${a === "כן" ? `<div class="bd-note">מוגדר כרגע "כמו החברה" (${E(b.visibility === "רק פרטי" ? "פרטי" : b.visibility === "פרטי" ? "פרטי + כללי" : "כללי")}, לפי היתר החברה). בחירה כאן תקבע סטטוס קבוע לאג"ח.</div>` : !a ? `<div class="bd-note warn">לא נבחר סטטוס אישור לאג"ח של החברה.</div>` : ""}</div>`;
    let body;
    if (BD.loading) body = `<div class="bd-empty">טוען…</div>`;
    else if (BD.err) body = `<div class="bd-empty bad">${E(BD.err)}</div>`;
    else {
      const cs2 = cards();
      body = `<div class="bd-grid">${cs2.map(c => cardHtml(c, b)).join("")}${addCardHtml()}</div>${!cs2.length ? `<div class="bd-empty">לחברה אין כרגע אג"ח בבורסה.</div>` : ""}`;
    }
    root.innerHTML = `<div class="bd-ov" onclick="if(event.target===this)BD.close()"><div class="bd-box" role="dialog" aria-label='שטרות הת"ע אג"ח'><div class="bd-top">${head}${status}</div><div class="bd-body">${body}</div><div class="bd-foot" id="bd-msg">${E(BD.msg)}</div></div></div>`;
    const nb = root.querySelector(".bd-ov"); if (nb) nb.scrollTop = keep;
    if (BD.addOpen) { const i = $("bd-fut-in"); if (i) i.focus(); }
  }

  function cardHtml(c, b) {
    const sc = cardScope(c, b), pick = compScope(b) === "pick", need = rolesFor(sc);
    const has = t => deedsOf(c.id, t).length > 0;
    const shown = [...need, ...["private", "general"].filter(t => !need.includes(t) && has(t))];
    const green = need.length ? need.every(has) : shown.some(has);
    const fut = isFut(c.id);
    const sub = fut ? `אג"ח עתידית · טרם הונפקה (כרטיסייה זמנית לפי שם הסדרה)` : `${c.name && normName(c.name) !== normName(labelOf(c)) ? E(c.name) + " · " : ""}נייר ${E(c.id)}`;
    const tag = c.tag === "offer" ? `<span class="bd-tag">בהנפקה</span>` : c.tag === "gone" ? `<span class="bd-tag warn">לא קיימת כרגע ברשימת הבורסה</span>` : "";
    const scBtns = pick ? `<div class="bd-cs">${STATUS.map(([v, l]) => `<button type="button" class="bd-sb sm ${sc === v ? "on" : ""}" onclick="BD._card('${c.id}','${v}')">${l}</button>`).join("")}</div>` : "";
    const secs = shown.length ? shown.map(t => secHtml(c, t, need.length === 1 && shown.length === 1, !need.includes(t))).join("")
      : `<div class="bd-sec"><div class="bd-st">${sc === "none" ? 'האג"ח לא מאושרת' : pick ? 'בחרו סטטוס לאג"ח כדי להעלות שטר' : 'בחרו סטטוס אישור למעלה כדי להעלות שטר'}</div></div>`;
    const rm = fut && !shown.some(has) ? `<button type="button" class="bd-link" onclick="BD._futDel('${c.id}')" title="הסרת הכרטיסייה הזמנית">✕ הסרה</button>` : "";
    return `<div class="bd-card ${green ? "ok" : ""} ${fut ? "fut" : ""}" data-bond="${E(c.id)}"><div class="bd-ch"><b>${E(labelOf(c))}</b>${tag}${rm}<div class="bd-sub">${sub}</div></div>${scBtns}${secs}</div>`;
  }
  function secHtml(c, t, single, extra) {
    const ds = deedsOf(c.id, t), d = ds[0], k = c.id + "|" + t, busy = BD.busy.has(k);
    const title = single ? `שטר הת"ע <span class="bd-sub">(${ROLE_HE[t]})</span>` : `שטר הת"ע ${ROLE_HE[t]}`;
    const shared = d && rolesOf(d, c.id).length > 1 ? `<span class="bd-sub"> · שטר משותף לפרטי ולכללי</span>` : "";
    return `<div class="bd-sec ${d ? "ok" : ""}"><div class="bd-st">${title}${extra ? ' <span class="bd-sub">(לא נדרש לפי הסטטוס)</span>' : ""}</div>
      ${d ? `<div class="bd-have">✓ קיים שטר במאגר${shared}</div><div class="bd-fn" title="${E(d.original_name || d.id)}">${E(d.original_name || d.id)}</div>${ds.length > 1 ? `<div class="bd-sub bad">⚠ ${ds.length} שטרות לאותה רשימה</div>` : ""}
        <div class="bd-acts"><button type="button" class="bd-mini" onclick="BD._view('${d.id}')">👁 הצגה</button><button type="button" class="bd-mini" onclick="BD._dl('${d.id}')">⬇ הורדה</button></div>`
        : `<div class="bd-none">אין שטר במאגר</div>`}
      <button type="button" class="bd-up" ${busy ? "disabled" : ""} onclick="BD._up('${c.id}','${t}')">${busy ? "מעלה…" : d ? '⬆ החלפת שטר הת"ע' : '⬆ העלאת שטר הת"ע'}</button></div>`;
  }
  function addCardHtml() {
    if (!BD.addOpen) return `<button type="button" class="bd-card bd-add" onclick="BD._futOpen(true)"><span>➕</span>הוספת אג"ח עתידי<small>לפני ההנפקה, לפי שם הסדרה</small></button>`;
    return `<div class="bd-card bd-add-form"><b>אג"ח עתידי</b><div class="bd-sub">שם / אות הסדרה (למשל: ט, או אג"ח י"א)</div>
      <input id="bd-fut-in" class="bd-in" autocomplete="off" onkeydown="if(event.key==='Enter')BD._futAdd()"><div class="bd-acts"><button type="button" class="bd-mini pri" onclick="BD._futAdd()">הוספה</button><button type="button" class="bd-mini" onclick="BD._futOpen(false)">ביטול</button></div></div>`;
  }
  function say(msg) { if (BD) { BD.msg = msg; const m = $("bd-msg"); if (m) m.textContent = msg; } }

  // ───────── סטטוס החברה ─────────
  async function setComp(v) {
    const b = bizById(BD.bid); if (!b) return;
    const val = v === "pick" ? AG_PICK() : v === "both" ? AG_BOTH() : AGCH_OF[v];
    if ((b.agch_approved || "") === val) return;
    if (v === "pick") {          // מעבר לבחירה שונה: כל אג"ח שעוד לא נבחרה מקבלת את הסטטוס הקודם של החברה (כדי שלא תיעלם מהרשימה עד הבחירה)
      const prev = compScope(b), items = [];
      if (["private", "general", "both"].includes(prev)) for (const c of BD.rows) if (!isFut(c.id) && c.tag !== "gone" && !BD.saved.has(c.id)) items.push({ security_id: Number(c.id), bond_name: c.name, symbol: c.symbol, scope: prev });
      if (items.length) {
        try { await apiFetch("/approved-bonds", { method: "PUT", body: JSON.stringify({ chp: String(b.chp_number).trim(), items, remove: [] }) }); for (const x of items) BD.saved.set(String(x.security_id), x.scope); }
        catch (e) { say("שגיאה בשמירת הבחירה: " + e.message); return; }
      }
    }
    say("שומר…");
    const ok = await inlineUpdate(BD.bid, "agch_approved", val);
    if (!ok) { say("השמירה נכשלה"); return; }
    if (v === "pick" && window.PD && PD.apprReload) await PD.apprReload();
    say("נשמר ✓");
    if (typeof render === "function") render();
    paint();
  }
  // בחירה שונה: שינוי סטטוס של אג"ח אחת. נשמר אוטומטית (כמה שינויים ברצף - בבקשה אחת)
  function setCard(id, v) {
    BD.per.set(id, v);
    if (!isFut(id)) { BD.dirty = BD.dirty || new Set(); BD.dirty.add(id); clearTimeout(BD.t); BD.t = setTimeout(saveCards, 1200); say("שומר…"); }
    paint();
  }
  async function saveCards() {
    const st = BD; if (!st || !st.dirty || !st.dirty.size) return;
    const b = bizById(st.bid), ids = [...st.dirty]; st.dirty.clear();
    const items = [], remove = [];
    for (const id of ids) {
      const v = st.per.get(id), c = st.rows.find(r => r.id === id) || { name: "", symbol: "" };
      if (v === "none") { if (st.saved.has(id)) remove.push(Number(id)); } else items.push({ security_id: Number(id), bond_name: c.name, symbol: c.symbol, scope: v });
    }
    if (!items.length && !remove.length) { say(""); return; }
    try {
      const r = await apiFetch("/approved-bonds", { method: "PUT", body: JSON.stringify({ chp: String(b.chp_number).trim(), items, remove }) });
      for (const x of items) st.saved.set(String(x.security_id), x.scope);
      for (const x of remove) st.saved.delete(String(x));
      if (BD === st) say(r && r.refresh && r.refresh.triggered ? 'נשמר ✓ רשימת האג"ח תתעדכן בעוד כדקה-שתיים' : "נשמר ✓");
      if (window.PD && PD.apprReload) PD.apprReload().then(() => { if (typeof render === "function") render(); });
    } catch (e) { if (BD === st) { say("שגיאה בשמירה: " + e.message); for (const id of ids) st.dirty.add(id); } }
  }

  // ───────── אג"ח עתידי ─────────
  function futAdd() {
    const b = bizById(BD.bid), raw = ($("bd-fut-in") || {}).value || "";
    if (!raw.trim()) return;
    const f = futNameOf(raw);
    const same = cards().find(c => f.ser ? series(c.name) === f.ser : normName(c.name) === normName(f.name));
    if (same) { alert(isFut(same.id) ? `כבר קיימת כרטיסייה ל${f.name}.` : `ל${f.name} כבר יש כרטיסייה (נייר ${same.id}). אפשר להעלות את השטר אליה.`); return; }
    const d = new Date(), ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
    BD.fut.push({ id: `F${digits(b.chp_number)}-${ymd}-${Math.random().toString(36).slice(2, 6)}`, name: f.name, symbol: "" });
    BD.addOpen = false;
    say(`נוספה כרטיסייה זמנית ל${f.name}. היא תישמר עם העלאת השטר.`);
    paint();
  }
  function futDel(id) { BD.fut = BD.fut.filter(f => f.id !== id); BD.rows = BD.rows.filter(r => r.id !== id); BD.per.delete(id); paint(); }

  // ───────── הצגה / הורדה ─────────
  function view(docId) { if (window.PD && PD.openDoc) PD.openDoc(docId, "", false); }
  async function download(docId) {
    const d = docs().find(x => x.id === docId); if (!d) return;
    say("מוריד…");
    try {
      const blob = await P().fetchPdf(docId, true), url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url; a.download = /\.pdf$/i.test(d.original_name || "") ? d.original_name : (d.original_name || "שטר") + ".pdf";
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      say("");
    } catch (e) { say("ההורדה נכשלה: " + e.message); }
  }

  // ───────── העלאה / החלפה ─────────
  function pickFile() {
    return new Promise(res => { const inp = document.createElement("input"); inp.type = "file"; inp.accept = "application/pdf,.pdf"; inp.onchange = () => res(inp.files && inp.files[0] || null); inp.click(); });
  }
  const putBonds = async (d, bonds) => { const r = await P().api("/permit-docs/" + d.id, "PUT", { bonds }); P().replaceDoc(r.doc); return r.doc; };
  function withRoles(d, sid, rl, base) {          // רשימת השיוכים של המסמך, אחרי קביעת התפקידים לאג"ח sid (ריק = ביטול השיוך)
    const cur = linkOf(d, sid);
    if (!rl.length) return (d.bonds || []).filter(x => String(x.id) !== String(sid));
    return cur ? d.bonds.map(x => (String(x.id) === String(sid) ? { ...x, slot: rl.join(",") } : x)) : [...(d.bonds || []), { ...base, slot: rl.join(",") }];
  }
  function askScope(c, role, file) {          // אחרי בחירת הקובץ: שטר לסיווג הזה בלבד, או שטר משותף לפרטי ולכללי
    return new Promise(res => {
      const el = document.createElement("div"); el.id = "bd-ask";
      const done = v => { el.remove(); document.removeEventListener("keydown", esc, true); res(v); };
      const esc = e => { if (e.key === "Escape") { e.stopPropagation(); done(""); } };
      el.innerHTML = `<div class="bd-ov" style="z-index:1090" onclick="if(event.target===this)this.parentNode.dispatchEvent(new CustomEvent('bdx'))"><div class="bd-box" style="max-width:480px"><div class="bd-head"><b>סיווג השטר</b></div>
        <div class="bd-q"><div class="bd-sub" style="margin-bottom:6px">${E(labelOf(c))} · ${E(file.name)}</div>האם השטר הזה הוא רק לשטר ה${ROLE_HE[role]}, או שטר משותף לפרטי ולכללי?</div>
        <div class="bd-acts" style="justify-content:center;margin:14px 0 6px"><button type="button" class="bd-mini pri" data-a="one">רק ${ROLE_HE[role]}</button><button type="button" class="bd-mini pri" data-a="both">שטר משותף לפרטי ולכללי</button><button type="button" class="bd-link" data-a="">ביטול</button></div></div></div>`;
      el.onclick = e => { const a = e.target.closest("[data-a]"); if (a) done(a.dataset.a); };
      el.addEventListener("bdx", () => done(""));
      document.addEventListener("keydown", esc, true);
      document.body.appendChild(el);
    });
  }
  async function upload(sid, role) {
    const st = BD, b = bizById(st.bid), c = cards().find(x => x.id === sid); if (!b || !c) return;
    const file = await pickFile(); if (!file || BD !== st) return;
    const ans = await askScope(c, role, file); if (!ans || BD !== st) return;
    const roles = ans === "both" ? ["general", "private"] : [role];
    const olds = [...new Map(roles.map(t => deedsOf(sid, t)[0]).filter(Boolean).map(d => [d.id, d])).values()];          // השטרות שיוחלפו (לכל סיווג שנבחר)
    if (olds.length && !confirm(olds.map(d => { const lose = rolesOf(d, sid).filter(t => roles.includes(t)), keep = rolesOf(d, sid).filter(t => !roles.includes(t));
        return `להחליף את השטר הקיים "${d.original_name || d.id}" (${lose.map(t => ROLE_HE[t]).join(" + ")})?\nהשטר הקודם יוסר מ${labelOf(c)}${keep.length ? ` ויישאר רק כשטר ה${ROLE_HE[keep[0]]}` : `. הקובץ עצמו נשאר במאגר, בניהול המסמכים של החברה`}.`; }).join("\n\n"))) return;
    const k = sid + "|" + role; st.busy.add(k); say("מעלה את " + file.name + "…"); paint();
    const freed = [];
    try {
      const buf = await file.arrayBuffer();
      if (new TextDecoder().decode(buf.slice(0, 5)) !== "%PDF-") throw new Error("רק קובצי PDF");
      const u8 = new Uint8Array(buf); let bin = "";
      for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      let doc;
      try { doc = (await P().api("/permit-docs", "POST", { file_b64: btoa(bin), name: file.name, doc_type: roles.length > 1 ? "both" : role, business_ids: [st.bid], note: `שטר הת"ע ל${labelOf(c)}` })).doc; }
      catch (e) { if (e.status === 409 && e.data && e.data.doc) doc = e.data.doc; else throw e; }          // קובץ זהה כבר במאגר: משתמשים בו
      P().replaceDoc(doc);
      if (!(doc.business_ids || []).includes(st.bid)) { const r = await P().api("/permit-docs/" + doc.id, "PUT", { business_ids: [...(doc.business_ids || []), st.bid] }); P().replaceDoc(r.doc); doc = r.doc; }
      for (const old of olds) {
        if (old.id === doc.id) continue;          // אותו קובץ: רק מוסיפים לו את הסיווג
        freed.push({ d: old, bonds: (old.bonds || []).map(x => ({ ...x })) });
        await putBonds(old, withRoles(old, sid, rolesOf(old, sid).filter(t => !roles.includes(t)), null));
      }
      const fresh = docs().find(x => x.id === doc.id) || doc, cur = linkOf(fresh, sid);
      const rl = [...new Set([...(cur ? P().bRoles(cur.slot) : []), ...roles])].sort();
      const base = { id: sid, name: isFut(sid) ? c.name : c.name || labelOf(c), symbol: isFut(sid) ? FUT_SYM : c.symbol || "", company: bizName(b), chp: String(b.chp_number || "").trim() };
      await putBonds(fresh, withRoles(fresh, sid, rl, base));
      if (isFut(sid)) { BD.fut = BD.fut.filter(f => f.id !== sid); if (!BD.rows.some(r => r.id === sid)) BD.rows.push({ id: sid, name: c.name, symbol: "", tag: "fut" }); }
      say(`✓ השטר נשמר${roles.length > 1 ? " (משותף לפרטי ולכללי)" : ""}: ${file.name}`);
    } catch (e) {
      for (const f of freed.reverse()) { try { await putBonds(docs().find(x => x.id === f.d.id) || f.d, f.bonds); } catch { /* שחזור לא הצליח */ } }
      say("ההעלאה נכשלה: " + e.message); alert("ההעלאה נכשלה: " + e.message);
    } finally {
      st.busy.delete(k);
      if (window.PD && PD.refresh) PD.refresh(); else if (typeof render === "function") render();
      paint();
    }
  }

  // ───────── כפתור בטבלת הניהול (עמודת "אג"ח בורסה") ─────────
  function btn(b) {
    if (!b || !String(b.chp_number || "").trim()) return "";
    let n = 0;
    if (window.PD && PD.state && PD.state.loaded) { const ids = new Set(); for (const d of docs()) if ((d.business_ids || []).includes(b.id) && d.doc_type !== "other") for (const x of d.bonds || []) ids.add(String(x.id)); n = ids.size; }
    return `<div style="margin-top:5px"><button type="button" class="bd-tbtn ${n ? "has" : ""}" onclick="BD.open('${b.id}')" title='שטרות הת"ע של האג"ח של החברה'>שטרות הת"ע אג"ח${n ? ` (${n})` : ""}</button></div>`;
  }

  // ───────── בפתיחת הניהול: שטרות של אג"ח עתידיות שכבר הונפקו ─────────
  let checked = false;
  function futGroups() {
    const g = new Map();
    for (const d of docs()) for (const x of d.bonds || []) {
      if (!isFut(x.id)) continue;
      const e = g.get(String(x.id)) || { id: String(x.id), name: x.name, chp: x.chp, docs: [], declined: new Set() };
      e.docs.push(d); futDeclined(x).forEach(i => e.declined.add(i));
      if (!e.bid) e.bid = (d.business_ids || []).find(id => { const bz = bizById(id); return bz && digits(bz.chp_number) === digits(x.chp); }) || "";
      g.set(e.id, e);
    }
    return [...g.values()];
  }
  async function checkFuture() {
    if (checked) return;
    const st = window.PD && PD.state;
    if (typeof isAdmin === "undefined" || !isAdmin || !st || !st.loaded || st.loading || st.stale || !P()) { setTimeout(checkFuture, 2000); return; }
    checked = true;
    const groups = futGroups(); if (!groups.length) return;
    const [snap, uni] = await Promise.all([maya(), universe()]);
    if (!snap) return;
    const linked = new Set(docs().flatMap(d => (d.bonds || []).map(x => String(x.id))));
    const auto = [], ask = [];
    for (const f of groups) {
      const all = mayaOf(snap, f.chp).map(m => ({ id: String(m.security_id), name: m.name, symbol: m.symbol || "" })).filter(m => !linked.has(m.id));
      const fs = series(f.name);
      const exact = all.filter(m => fs ? series(m.name) === fs : normName(m.name) === normName(f.name));
      if (exact.length === 1) { auto.push({ f, m: exact[0] }); linked.add(exact[0].id); continue; }
      const since = futDate(f.id), seen = (uni && uni.seen) || {};
      const fresh = all.filter(m => !f.declined.has(m.id) && (!seen[m.id] || !since || seen[m.id] >= since));
      if (fresh.length) ask.push({ f, list: fresh });
    }
    const done = [];
    for (const { f, m } of auto) { try { await relink(f, m); done.push(`${f.name} ← ${m.name} (נייר ${m.id})`); } catch (e) { ask.push({ f, list: [m] }); } }
    if (done.length && typeof showStatus === "function") showStatus(`שטרות של אג"ח עתידי עברו לאג"ח שהונפקה: ${done.join(" · ")}`);
    for (const q of ask) {
      for (const m of q.list) {
        if (linked.has(m.id)) continue;
        const ans = await askSame(q.f, m);
        if (ans === "later") break;
        if (ans === "yes") { try { await relink(q.f, m); linked.add(m.id); } catch (e) { alert("השיוך נכשל: " + e.message); } break; }
        try { await decline(q.f, m.id); } catch { /* ישאל שוב בפעם הבאה */ }
      }
    }
    if (window.PD && PD.refresh) PD.refresh();
  }
  function askSame(f, m) {
    return new Promise(res => {
      const b = bizById(f.bid), el = document.createElement("div"); el.id = "bd-ask";
      const done = v => { el.remove(); res(v); };
      el.innerHTML = `<div class="bd-ov" style="z-index:1090"><div class="bd-box" style="max-width:520px"><div class="bd-head"><b>אג"ח שהונפקה</b></div>
        <div class="bd-q">${b ? `<div class="bd-sub" style="margin-bottom:6px">${E(bizName(b))}</div>` : ""}בעבר, הוכנס שטר עבור <b>${E(f.name)}</b>, לפני הנפקת האג"ח. עכשיו הונפק אג"ח בשם <b>"${E(String(m.name || "").replace(/\s+/g, " ").trim())}"</b> (נייר ${E(m.id)}), האם מדובר באותו אג"ח?</div>
        <div class="bd-acts" style="justify-content:center;margin:14px 0 6px"><button type="button" class="bd-mini pri" data-a="yes">כן, אותו אג"ח</button><button type="button" class="bd-mini" data-a="no">לא</button><button type="button" class="bd-link" data-a="later">לשאול בפעם אחרת</button></div></div></div>`;
      el.onclick = e => { const a = e.target.closest("[data-a]"); if (a) done(a.dataset.a); };
      document.body.appendChild(el);
    });
  }
  async function relink(f, m) {          // מעבר השטרות מהמזהה הזמני לאג"ח שהונפקה (+ באישור "בחירה שונה": האג"ח נכנסת לבחירה לפי תפקידי השטרות)
    const roles = new Set();
    for (const d0 of f.docs) {
      const d = docs().find(x => x.id === d0.id) || d0, cur = linkOf(d, f.id); if (!cur) continue;
      rolesOf(d, f.id).forEach(t => roles.add(t));
      const other = linkOf(d, m.id);
      const next = other ? d.bonds.filter(x => String(x.id) !== f.id).map(x => (String(x.id) === m.id ? { ...x, slot: [...new Set([...P().bRoles(x.slot), ...P().bRoles(cur.slot)])].sort().join(",") } : x))
        : d.bonds.map(x => (String(x.id) === f.id ? { ...x, id: m.id, name: m.name, symbol: m.symbol || "" } : x));
      await putBonds(d, next);
    }
    const b = bizById(f.bid), sc = scopeOfRoles([...roles]);
    if (b && b.agch_approved === AG_PICK() && sc) {
      const saved = await apiFetch("/approved-bonds?chp=" + encodeURIComponent(String(b.chp_number).trim())).catch(() => ({ rows: [] }));
      if (!(saved.rows || []).some(r => String(r.security_id) === m.id)) {
        await apiFetch("/approved-bonds", { method: "PUT", body: JSON.stringify({ chp: String(b.chp_number).trim(), items: [{ security_id: Number(m.id), bond_name: m.name, symbol: m.symbol || "", scope: sc }], remove: [] }) });
        if (window.PD && PD.apprReload) await PD.apprReload();
      }
    }
  }
  async function decline(f, mid) {          // "לא": נזכר על השטר עצמו (בשדה הסימול של השיוך הזמני), כדי שלא נשאל שוב
    for (const d0 of f.docs) {
      const d = docs().find(x => x.id === d0.id) || d0, cur = linkOf(d, f.id); if (!cur) continue;
      let ids = [...new Set([...futDeclined(cur), mid])], sym = [FUT_SYM, ...ids].join("|");
      while (sym.length > 60 && ids.length > 1) { ids = ids.slice(1); sym = [FUT_SYM, ...ids].join("|"); }
      await putBonds(d, d.bonds.map(x => (String(x.id) === f.id ? { ...x, symbol: sym } : x)));
    }
    f.declined.add(mid);
  }

  // ───────── עיצוב ─────────
  const css = `
  .bd-tbtn{font-family:inherit;font-size:11.5px;line-height:1.3;padding:2px 5px;border-radius:6px;border:1px solid #b9c6cc;background:#f4f6f7;color:#33454d;cursor:pointer;white-space:normal;max-width:100%}
  .bd-tbtn.has{border-color:#7fbf95;background:#eaf6ee;color:#1e6b3a}
  .bd-tbtn:hover{filter:brightness(.96)}
  #bd-root .bd-ov,#bd-ask .bd-ov{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:1040;display:flex;justify-content:center;padding:12px;direction:rtl;overflow-y:auto}
  .bd-box{background:#fff;border-radius:12px;width:100%;max-width:980px;margin:auto;display:flex;flex-direction:column;box-shadow:0 10px 40px rgba(0,0,0,.3);color:#1f2d33;font-size:14px}
  .bd-top{position:sticky;top:0;z-index:2;background:#fff;border-radius:12px 12px 0 0}
  .bd-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:14px 16px 10px;border-bottom:1px solid #e3e8ea}
  .bd-head b{font-size:17px}
  .bd-x{border:none;background:none;font-size:20px;cursor:pointer;color:#667;line-height:1}
  .bd-sub{font-size:12px;color:#6b7a80}
  .bd-sub.bad,.bd-empty.bad{color:#c0392b}
  .bd-status{padding:10px 16px;border-bottom:1px solid #e3e8ea;display:flex;flex-wrap:wrap;gap:6px;align-items:center;background:#f8fafb}
  .bd-lbl{font-weight:600;font-size:13px;margin-left:4px}
  .bd-sep{width:1px;height:22px;background:#cfd8dc;margin:0 6px}
  .bd-sb{font-family:inherit;font-size:13px;padding:5px 12px;border-radius:7px;border:1px solid #b9c6cc;background:#fff;color:#1f2d33;cursor:pointer}
  .bd-sb.on{background:#274d5b;border-color:#274d5b;color:#fff}
  .bd-sb.like{border:2px dashed #274d5b}
  .bd-sb.sm{font-size:11.5px;padding:3px 8px}
  .bd-note{flex-basis:100%;font-size:12px;color:#6b7a80;margin-top:2px}
  .bd-note.warn{color:#b85c00}
  .bd-body{padding:14px 16px}
  .bd-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}
  .bd-card{border:2px solid #c9d1d4;background:#f1f3f4;border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;min-width:0}
  .bd-card.ok{border-color:#5fb27a;background:#eaf6ee}
  .bd-card.fut{border-style:dashed}
  .bd-ch b{font-size:15px}
  .bd-tag{display:inline-block;margin-inline-start:6px;font-size:11px;padding:1px 7px;border-radius:10px;background:#dfe9f5;color:#2b5687}
  .bd-tag.warn{background:#fff1dc;color:#8a5a00}
  .bd-cs{display:flex;flex-wrap:wrap;gap:4px;padding-bottom:6px;border-bottom:1px dashed #c9d1d4}
  .bd-sec{border:1px solid #d3dadd;background:#fafbfb;border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:5px}
  .bd-sec.ok{border-color:#9fd1af;background:#f6fcf8}
  .bd-st{font-weight:600;font-size:13px}
  .bd-have{color:#1e7e4a;font-weight:600;font-size:13px}
  .bd-none{color:#8a979c;font-size:12.5px}
  .bd-fn{font-size:12px;color:#33454d;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl}
  .bd-acts{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
  .bd-mini{font-family:inherit;font-size:12px;padding:3px 10px;border-radius:6px;border:1px solid #b9c6cc;background:#fff;cursor:pointer;color:#1f2d33}
  .bd-mini.pri{background:#274d5b;border-color:#274d5b;color:#fff}
  .bd-up{font-family:inherit;font-size:13px;padding:6px 10px;border-radius:7px;border:1px solid #274d5b;background:#fff;color:#274d5b;cursor:pointer;font-weight:600;margin-top:2px}
  .bd-up:disabled{opacity:.6;cursor:wait}
  .bd-link{border:none;background:none;color:#c0392b;cursor:pointer;font-size:12px;font-family:inherit;margin-inline-start:6px}
  .bd-add{border-style:dashed;align-items:center;justify-content:center;cursor:pointer;color:#274d5b;font-family:inherit;font-size:14px;font-weight:600;min-height:120px}
  .bd-add span{font-size:22px}
  .bd-add small{font-weight:400;color:#6b7a80;font-size:12px}
  .bd-add-form{border-style:dashed}
  .bd-in{font-family:inherit;font-size:14px;padding:6px 8px;border:1px solid #b9c6cc;border-radius:6px;width:100%;box-sizing:border-box}
  .bd-empty{padding:18px;text-align:center;color:#6b7a80}
  .bd-foot:empty{display:none}
  .bd-foot{padding:8px 16px;border-top:1px solid #e3e8ea;font-size:12.5px;color:#33454d;min-height:34px;position:sticky;bottom:0;background:#fff;border-radius:0 0 12px 12px}
  .bd-q{padding:14px 16px 0;font-size:15px;line-height:1.6}
  @media (max-height:820px){.bd-head{padding:9px 14px 7px}.bd-head b{font-size:15px}.bd-status{padding:7px 14px}.bd-body{padding:9px 14px}.bd-grid{gap:9px}.bd-card{padding:7px 9px;gap:5px}.bd-sec{padding:5px 8px;gap:3px}.bd-st{font-size:12.5px}.bd-up{padding:4px 8px;font-size:12px}.bd-foot{padding:5px 14px;min-height:26px}}
  @media (max-width:600px){.bd-grid{grid-template-columns:1fr}.bd-sep{display:none}}`;
  function addCss() { if ($("bd-css")) return; const s = document.createElement("style"); s.id = "bd-css"; s.textContent = css; document.head.appendChild(s); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { addCss(); checkFuture(); }); else { addCss(); checkFuture(); }

  window.BD = { open, close, btn, _comp: v => setComp(v), _card: setCard, _up: upload, _view: view, _dl: download,
    _futOpen: on => { BD.addOpen = on; paint(); }, _futAdd: futAdd, _futDel: futDel, _check: () => { checked = false; checkFuture(); } };
})();
