// הלוגיקה המשותפת למחשב, לשרת ולענן: בדיקות, מעקב, בריאות האתרים, סיכום יומי, פקודות וכפתורים.
import { resolveEvent, log, israelNow } from './config.js';
import { save, once } from './storage.js';
import { formatReport, formatDigest, formatAvail } from './telegram.js';
import { siteFor, sitesText, LEVELS } from './sites.js';
import { launchScanner } from './browser.js';
import { checkEvent, pickAdapter, targetRowOf, esc } from './check.js';
import { rowNum } from './seats.js';
import { announceNewShows, announceStars, probeNewSites, follow, unfollow, followsOf, linkFor, saveCatalog, existingShowsMessage } from './scout.js';
import { starsText, STARS } from './artists.js';
import { intlEnabled, searchArtistAbroad, diffShows, formatChanges, formatExisting } from './intl.js';
import { formatSubChanges, formatSubList } from './adapters/tickchak.js';
import { wanted } from './taste.js';
import { discover, eventKey, explainEmpty } from './discover.js';
import * as watches from './watches.js';
import { purgePast, isPastUrl } from './past.js';

/** כמות ספציפית אם ביקשת, אחרת כל הטווח (ברירת מחדל 2–5). */
export const withQuantity = (ev, q) => (q ? { ...ev, quantity: q, quantities: [q] } : ev);
/** מפרק תוצאה של אירוע עם כמה תאריכים לתוצאות נפרדות. */
const flat = (r) => (r.parts ? r.parts.flatMap(flat) : [r]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (url) => url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 45);
const SITE_NAMES = { kupat: 'קופת ת"א', ticketmaster: 'Ticketmaster', generic: 'אתר כללי' };

/** אירוע מתוך רשומת מעקב. */
export const watchEvent = (cfg, w) =>
  withQuantity(resolveEvent(cfg, { url: w.url, watchId: w.id, owner: w.owner, hot: w.hot, autoGrab: w.autoGrab, ...(w.maxPrice ? { maxPrice: w.maxPrice } : {}) }), w.quantity);

/**
 * notify(text, { to, urgent, buttons }) – מגיע מ-messenger.js
 * onSale(url, qty, ctx) – מצב קנייה (רק במחשב); בלעדיו הכפתור והפקודה מסבירים שזה במחשב בלבד.
 */
export function createAgent({ cfg, db, notify, onSale, onGrab, onCancel, mode = 'pc' }) {
  const target = targetRowOf(cfg.defaults || {});
  db.health ||= {};
  db.stats ||= { since: new Date().toISOString(), cycles: 0, checks: 0, errors: 0, alerts: 0 };

  const buttonsFor = (event) => {
    if (!event.watchId) return [[{ text: '🔗 לעמוד המופע', url: event.url }]];
    const w = watches.get(event.watchId);
    return [
      [
        { text: '🔄 בדוק עכשיו', data: `chk:${event.watchId}` },
        { text: w?.hot ? '🐢 מעקב רגיל' : '🔥 מעקב צפוף', data: `hot:${event.watchId}` },
      ],
      [
        { text: w?.autoGrab ? '🤖 תפיסה אוטומטית: פועלת' : '🤖 תפוס לי אוטומטית', data: `grab:${event.watchId}` },
        { text: '🛒 מצב קנייה עכשיו', data: `sale:${event.watchId}` },
      ],
      [{ text: '🔕 הפסק מעקב', data: `stop:${event.watchId}` }],
      [{ text: '🔗 לעמוד המופע', url: event.url }],
    ];
  };

  // ---------- בריאות האתרים ----------
  function track(site, ok, error) {
    const h = (db.health[site] ||= { fails: 0 });
    if (ok) {
      if (h.alerted && cfg.healthAlerts === true) notify(`✅ <b>${esc(SITE_NAMES[site] || site)} חזר לעבוד</b>`);
      h.alerted = false;
      Object.assign(h, { fails: 0, lastOk: new Date().toISOString() });
    } else {
      h.fails++;
      h.lastError = String(error || 'לא נמצאו מושבים').split('\n')[0].slice(0, 200);
      h.lastErrorAt = new Date().toISOString();
      db.stats.errors++;
    }
  }
  /**
   * תקלות באתרים לא נשלחות לטלגרם (ברירת מחדל): הן נרשמות ב-/status ובלוג,
   * ורוטינת התיקון הלילית מתקנת אותן לבד. להחזרת ההתראות: "healthAlerts": true ב-config.
   */
  async function healthAlerts() {
    if (cfg.healthAlerts !== true) {
      for (const [site, h] of Object.entries(db.health)) if (h.fails >= (cfg.healthFailThreshold ?? 3)) log(`[בריאות] ${site}: ${h.fails} כשלונות – ${h.lastError}`);
      return;
    }
    for (const [site, h] of Object.entries(db.health)) {
      if (h.fails >= (cfg.healthFailThreshold ?? 3) && once(db, `health|${site}|${israelNow().date}`)) {
        h.alerted = true;
        await notify(
          `⚠️ <b>בעיה ב-${esc(SITE_NAMES[site] || site)}</b>\n${h.fails} בדיקות רצופות נכשלו.\nשגיאה אחרונה: <i>${esc(h.lastError)}</i>\n\nכנראה שהאתר שינה מבנה או חוסם. ייתכן שצריך לעדכן את הסוכן.`
        );
      }
    }
  }

  /** אתר שלא היה במאגר ועבד – נזכר בו (מופיע ב-/sites כ"🧠 למדתי לבד"). */
  function learn(url, level, adapter) {
    if (siteFor(url)) return;
    let host;
    try {
      host = new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return;
    }
    db.learned ||= {};
    const isNew = !db.learned[host];
    db.learned[host] = { level: db.learned[host]?.level === 'seats' ? 'seats' : level, adapter, lastOk: new Date().toISOString() };
    if (isNew) notify(`🧠 <b>למדתי לעבוד עם אתר חדש:</b> ${esc(host)}\n${level === 'seats' ? 'מצאתי בו מפת מושבים – אני יודע להביא את השורות הכי קרובות.' : 'אין בו מקומות מסומנים – אני עוקב אחרי זמינות ומחיר.'}`, { urgent: false });
  }

  /** אירועים שעברו נעלמים מהמעקב לבד, בלי הודעה (נרשם בלוג). */
  function dropPast() {
    for (const w of purgePast(db, watches)) log(`האירוע עבר – ירד מהמעקב: #${w.id} ${w.url}`);
  }
  const configEvents = () => (cfg.events || []).filter((e) => !isPastUrl(db, e.url));

  /** בדיקה של אירוע עם ניסיון חוזר, מעקב בריאות והפסקה מנומסת בין בקשות. */
  async function checkTracked(browser, ev) {
    const site = (await pickAdapter(ev)).name;
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await checkEvent(browser, ev, { cfg, db, notify });
        db.stats.checks++;
        const parts = flat(r);
        const seats = parts.reduce((n, p) => n + (p.seats?.length || 0), 0);
        const readOk = seats > 0 || parts.some((p) => p.avail?.checked || p.subs?.length);
        // תור או אין תאריכים פתוחים = לא תקלה
        if (r.status !== 'queue' && parts.length) track(site, readOk, readOk ? null : 'האתר החזיר 0 מושבים');
        if (readOk) learn(ev.url, seats > 0 ? 'seats' : 'avail', site);
        return r;
      } catch (e) {
        if (attempt >= 2) {
          track(site, false, e.message);
          // תיקון עצמי: השיטה הרגילה נכשלה → מנסים שיטה חלופית (זמינות ומחיר / מפת vivenu)
          if (site !== 'avail') {
            try {
              const r = await checkEvent(browser, { ...ev, site: 'avail' }, { cfg, db, notify });
              log(`  [תיקון עצמי] ${ev.name}: השיטה של ${site} נכשלה, עברתי לזמינות ומחיר`);
              return r;
            } catch {}
          }
          throw e;
        }
        await sleep(5000);
      } finally {
        await sleep(cfg.politeDelayMs ?? 1500);
      }
    }
  }

  async function reportImprovements(r) {
    for (const part of flat(r)) {
      // עמוד עם כמה מופעים (טיקצ'אק): התראה על מופע שנפתח למכירה או שנוסף
      if (part.subChanges?.length) {
        db.stats.alerts++;
        const opened = part.subChanges.some((c) => c.kind === 'opened');
        await notify(formatSubChanges(part.event.name, part.subChanges), {
          to: part.event.owner,
          urgent: opened || !!part.event.hot,
          buttons: buttonsFor(part.event),
        });
        continue;
      }
      if (part.avail && ['opened', 'cheaper'].includes(part.availChange)) {
        db.stats.alerts++;
        await notify(formatAvail(part.event, part.avail, part.availChange), { to: part.event.owner, urgent: true, buttons: buttonsFor(part.event) });
        continue;
      }
      if (!part.improved.length) continue;
      db.stats.alerts++;
      await notify(formatReport(part.event, part.improved, { improvedOnly: true, targetRow: target }), {
        to: part.event.owner,
        urgent: !!part.event.hot || !!part.event.autoGrab, // מעקב צפוף / תפיסה אוטומטית = דחוף גם בשעות השקט
        buttons: buttonsFor(part.event),
      });
      // תפיסה אוטומטית: רק במופעים שסימנת, ורק כשנמצא משהו בשורות היעד
      if (part.event.autoGrab && onGrab && part.improved.some((o) => rowNum(o.row) <= target)) onGrab(part.event);
    }
  }

  /** בדיקה מיידית של מופע שביקשת – תמיד שולח מה הכי קרוב שנמצא (גם אם רחוק משורה 4). */
  async function checkNow(ev) {
    const browser = await launchScanner(cfg);
    try {
      const r = await checkTracked(browser, ev);
      if (isPastUrl(db, ev.url)) {
        dropPast();
        await notify(`📅 <b>האירוע הזה כבר עבר</b>, אז הוא לא במעקב.\n${esc(ev.url)}`, { to: ev.owner });
        return;
      }
      const parts = flat(r).filter((p) => p.status !== 'queue');
      if (!parts.length && r.status !== 'queue') await notify(`😕 לא מצאתי תאריכים פתוחים למכירה ב:\n${esc(ev.url)}`, { to: ev.owner });
      for (const part of parts) {
        const text = part.subs
          ? formatSubList(part.event.name, part.subs)
          : part.avail
            ? formatAvail(part.event, part.avail)
            : formatReport(part.event, part.options, { targetRow: target });
        await notify(text, { to: ev.owner, buttons: buttonsFor(part.event) });
      }
    } catch (e) {
      await notify(`❌ לא הצלחתי לבדוק את המופע\n${esc(ev.url)}\n<i>${esc(e.message.split('\n')[0])}</i>`, { to: ev.owner });
    } finally {
      save(db);
      await browser.close();
    }
  }

  let running = false;
  /** סבב מלא: המופעים במעקב (התראה כשמשהו השתפר) + סריקה כללית (הודעת סיכום אחת). */
  async function runCycle({ force = false } = {}) {
    if (running) return false;
    running = true;
    const mine = [...configEvents().map((e) => withQuantity(resolveEvent(cfg, e), e.quantity)), ...watches.list().map((w) => watchEvent(cfg, w))];
    // חיסכון: המופעים במעקב נבדקים בכל סבב, הסריקה הכללית (הכבדה) רק כל discoverEveryHours שעות
    const discoverDue = force || !db.lastDiscovery || Date.now() - Date.parse(db.lastDiscovery) >= (cfg.discoverEveryHours ?? 12) * 3600 * 1000;
    // אין מה לבדוק בדפדפן – לא מפעילים אותו בכלל
    const browser = mine.length || discoverDue ? await launchScanner(cfg) : null;
    try {
      const all = discoverDue ? await discover(browser, cfg) : [];
      const found = all.filter((e) => wanted(e, db)); // זמרים + טופ הסטנדאפ
      if (all.length > found.length) log(`סוננו ${all.length - found.length} מופעים (סטנדאפ שלא בטופ, הצגות וכדומה)`);
      if (discoverDue) {
        for (const site of (cfg.sites || []).filter((s) => s.listUrl && s.enabled !== false && !s.scoutOnly)) {
          const n = all.filter((e) => e.name.startsWith(`${site.name}:`)).length;
          track(`סריקה: ${site.name}`, n > 0, n ? null : explainEmpty(site.listUrl));
        }
        saveCatalog(db, all); // הקטלוג מלא, כדי ש-/follow ימצא כל אחד
        db.lastDiscovery = new Date().toISOString();
        // אמנים מובילים (גם הופעות קיימות) – ואז "מופעים חדשים" בלי מה שכבר דווח כאן
        const starShows = await announceStars(db, cfg, found, notify).catch((e) => (log(`שגיאה באמנים מובילים: ${e.message}`), []));
        const starKeys = new Set(starShows.map((e) => eventKey(e.url)));
        await announceNewShows(db, cfg, found, notify, starKeys).catch((e) => log(`שגיאה במופעים חדשים: ${e.message}`));
      }
      const myKeys = new Set(mine.map((e) => eventKey(e.url)));
      const events = [...mine, ...found.filter((e) => !myKeys.has(eventKey(e.url)))];
      log(`סבב בדיקה: ${mine.length} במעקב + ${events.length - mine.length} מהסריקה הכללית`);

      // הסריקה הכללית ארוכה: שולחים מה שנמצא כל כמה מופעים, לא רק בסוף
      const discovered = [];
      let sinceDigest = 0;
      const sendDigest = async () => {
        const digest = formatDigest(discovered.splice(0), target);
        sinceDigest = 0;
        if (digest) await notify(digest, { urgent: false });
      };
      for (const ev of events) {
        try {
          const r = await checkTracked(browser, ev);
          log(`  ${ev.name}: ${r.status}, ${r.options.length} אפשרויות, ${r.improved.length} שיפורים`);
          if (ev.discovered) discovered.push(...flat(r));
          else await reportImprovements(r);
        } catch (e) {
          log(`  שגיאה ב-${ev.name}: ${e.message.split('\n')[0]}`);
        }
        if (ev.discovered && ++sinceDigest >= (cfg.digestEvery ?? 10)) await sendDigest();
        save(db);
      }
      await sendDigest();
      dropPast();
      if (discoverDue && cfg.discoverNewSites !== false) await probeNewSites(browser, db, notify).catch((e) => log(`שגיאה בסייר: ${e.message}`));
      await scanAbroad().catch((e) => log(`שגיאה בחו"ל: ${e.message}`));
      db.lastCycle = new Date().toISOString();
      db.stats.cycles++;
      await healthAlerts();
      return true;
    } finally {
      save(db);
      await browser?.close();
      running = false;
    }
  }

  // ---------- הופעות בחו"ל (ממשקים רשמיים) ----------
  /** כל כמה שעות: אמנים שעוקבים אחריהם + אמנים מובילים מהעולם → הופעות חדשות, מכירה בקרוב, מחיר יורד. */
  async function scanAbroad(force = false) {
    if (!intlEnabled(cfg)) return;
    const every = (cfg.intl?.everyHours ?? 4) * 3600 * 1000;
    if (!force && db.intlLastScan && Date.now() - Date.parse(db.intlLastScan) < every) return;
    db.intlLastScan = new Date().toISOString();
    db.intlSeen ||= {};
    const followers = new Map(); // אמן → מי עוקב
    for (const f of db.follows || []) followers.set(f.kw, [...(followers.get(f.kw) || []), f.owner]);
    const starList = cfg.stars === false ? [] : STARS.filter((s) => s.region === 'world' || cfg.intl?.israeliStars).map((s) => s.name);
    const artists = [...new Set([...followers.keys(), ...starList])];
    log(`[חו"ל] בודק ${artists.length} אמנים`);
    for (const artist of artists) {
      const shows = await searchArtistAbroad(cfg, artist);
      const firstRun = !db.intlSeen[artist];
      db.intlSeen[artist] = new Date().toISOString();
      const changes = diffShows(db, shows, { firstRun });
      if (!changes.length) continue;
      const urgent = changes.some((c) => ['onsale', 'presale'].includes(c.kind));
      const text = formatChanges(artist, changes);
      const to = followers.get(artist);
      if (to) for (const owner of new Set(to)) await notify(text, { to: owner, urgent });
      else await notify(text, { urgent });
      save(db);
    }
  }

  /** חיפוש מיידי בחו"ל לאמן (ל-/follow ול-/abroad). */
  async function abroadNow(artist, to) {
    const shows = await searchArtistAbroad(cfg, artist);
    db.intlSeen ||= {};
    db.intlSeen[artist] = new Date().toISOString();
    diffShows(db, shows, { firstRun: true }); // מכאן והלאה – רק שינויים
    save(db);
    await notify(formatExisting(artist, shows), { to });
  }

  let hotRunning = false;
  /** מעקב צפוף: רק המופעים שסימנת 🔥 (נקרא כל כמה דקות). */
  async function checkHot() {
    // מופעים צמודים: מה שסומן 🔥 בטלגרם, וגם מה שמוגדר ב-config עם "hot": true
    const hot = [
      ...watches.list().filter((w) => w.hot).map((w) => ({ url: w.url, build: () => watchEvent(cfg, w) })),
      ...configEvents().filter((e) => e.hot).map((e) => ({ url: e.url, build: () => resolveEvent(cfg, e) })),
    ];
    if (hotRunning || !hot.length) return;
    hotRunning = true;
    const browser = await launchScanner(cfg);
    try {
      for (const h of hot) {
        try {
          await reportImprovements(await checkTracked(browser, h.build()));
        } catch (e) {
          log(`  [hot] שגיאה ב-${h.url}: ${e.message.split('\n')[0]}`);
        }
      }
      dropPast();
      await healthAlerts();
    } finally {
      save(db);
      await browser.close();
      hotRunning = false;
    }
  }

  // ---------- סיכום יומי ----------
  function statusText() {
    const s = db.stats;
    const w = watches.list().filter((x) => !isPastUrl(db, x.url));
    const lines = [
      `📊 <b>מצב הסוכן</b> (${mode === 'server' ? 'שרת' : mode === 'cloud' ? 'GitHub' : 'מחשב'})`,
      '',
      `🎟️ במעקב: ${w.length} מופעים${w.some((x) => x.hot) ? ` (🔥 ${w.filter((x) => x.hot).length} צפוף)` : ''}`,
      `🔄 סבב מלא אחרון: ${db.lastCycle ? new Date(db.lastCycle).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }) : 'עוד לא'}`,
      `📈 מאז ${new Date(s.since).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' })}: ${s.cycles} סבבים · ${s.checks} בדיקות · ${s.alerts} התראות · ${s.errors} שגיאות`,
      '',
      '<b>האתרים:</b>',
      ...Object.entries(db.health).map(([site, h]) => `${h.fails ? '⚠️' : '✅'} ${esc(SITE_NAMES[site] || site)}${h.fails ? ` – ${h.fails} כשלונות: <i>${esc(h.lastError)}</i>` : ''}`),
    ];
    if (!Object.keys(db.health).length) lines.push('עוד לא נבדקו');
    return lines.join('\n');
  }
  async function heartbeat() {
    const now = israelNow();
    if (now.hour < (cfg.heartbeatHour ?? 9) || !once(db, `heartbeat|${now.date}`)) return;
    // סיכום הבוקר בלי שורות של תקלות באתרים (הן מטופלות לבד; מופיעות רק ב-/status)
    const summary = statusText()
      .split('\n')
      .slice(2)
      .filter((l) => !l.startsWith('⚠️') && l !== '<b>האתרים:</b>' && !l.startsWith('✅'));
    await notify(`☀️ <b>בוקר טוב – הסוכן פועל</b>\n\n${summary.join('\n').trim()}`, { urgent: true });
    db.stats = { since: new Date().toISOString(), cycles: 0, checks: 0, errors: 0, alerts: 0 };
    save(db);
  }

  // ---------- פקודות וכפתורים ----------
  const saleUnavailable = '🖥️ <b>מצב קנייה עובד רק במחשב</b>\nהוא צריך חלון דפדפן שבו אתה מחובר ומשלם.\nהפעל את הסוכן במחשב (npm start) ושלח שם /sale.';

  const handlers = (pending) => ({
    onWatch: (url, q, { from, maxPrice } = {}) => {
      const site = siteFor(url);
      if (site?.level === 'api') {
        return `🌍 <b>${esc(site.name)}</b> חוסם גלישה אוטומטית, אבל אני עוקב אחריו דרך הממשק הרשמי שלו.\nשלח: <code>/abroad שם האמן</code> או <code>עקוב אחרי שם האמן</code> – ואקבל תאריכים, מתי נפתחת המכירה ומחירים.${intlEnabled(cfg) ? '' : '\n\n⚠️ צריך קודם מפתח חינמי – ההסבר במדריך, סעיף "הופעות בחו"ל".'}`;
      }
      if (site && ['blocked', 'down', 'guide'].includes(site.level)) {
        const why = { blocked: 'חוסם סוכנים אוטומטיים, ואני לא עוקף הגנות כאלה', down: 'לא נגיש מהסוכן', guide: 'הוא מנוע חיפוש שמפנה לאתרים אחרים – שלח לי את הקישור לאתר המכירה עצמו' }[site.level];
        return `${LEVELS[site.level].icon} <b>${esc(site.name)}</b> ${why}.\n\nלרשימת האתרים שאני עובד איתם: /sites`;
      }
      const w = watches.add({ url, owner: from, ...(q ? { quantity: q } : {}), ...(maxPrice ? { maxPrice } : {}) });
      pending.push(() => checkNow(watchEvent(cfg, w)));
      const what = q ? `${q} כרטיסים` : `${(cfg.defaults?.quantities || [2]).join('/')} כרטיסים`;
      return `✅ <b>נוסף למעקב</b> (#${w.id} · ${what}${maxPrice ? ` · עד ${maxPrice} ₪` : ''})\n\n🔍 בודק את כל התאריכים ושולח לך מה הכי קרוב שמצאתי.\nאחר כך אודיע רק כשיימצא משהו קרוב יותר.`;
    },
    onSale: (url, q, ctx) => (onSale ? onSale(url, q, ctx) : saleUnavailable),
    onList: (from) => {
      const w = watches.list(from).filter((x) => !isPastUrl(db, x.url));
      if (!w.length) return '📋 אין לך מופעים במעקב.\nשלח לי קישור למופע כדי להתחיל.';
      return {
        text:
          '📋 <b>המופעים שלך במעקב:</b>\n\n' +
          w
            .map((x) => `${x.hot ? '🔥' : '▫️'} <b>#${x.id}</b> <a href="${esc(x.url)}">${esc(short(x.url))}</a>${x.quantity ? ` · ${x.quantity} כרט'` : ''}${x.maxPrice ? ` · עד ${x.maxPrice} ₪` : ''}`)
            .join('\n'),
        buttons: w.slice(0, 8).map((x) => [
          { text: `🔄 #${x.id}`, data: `chk:${x.id}` },
          { text: x.hot ? `🐢 #${x.id}` : `🔥 #${x.id}`, data: `hot:${x.id}` },
          { text: `🔕 #${x.id}`, data: `stop:${x.id}` },
        ]),
      };
    },
    onRemove: (id, from) => {
      const r = watches.remove(id, from);
      return r ? `🔕 הוסר מהמעקב (#${r.id}):\n${esc(r.url)}` : 'אין מספר כזה ברשימה שלך. שלח /list.';
    },
    onCheck: () => {
      if (running) return '⏳ סבב בדיקה כבר רץ.';
      pending.push(() => runCycle({ force: true }));
      return '🔍 בודק את כל המופעים עכשיו...';
    },
    onStatus: () => statusText(),
    onSites: () => sitesText(db, cfg),
    onStars: () => starsText(),
    onFollow: (kw, from) => {
      if (!kw) return 'כתוב את שם האמן אחרי הפקודה, למשל:\n<code>/follow שלמה ארצי</code>';
      follow(db, from, kw);
      save(db);
      // חיפוש מיידי של הופעות קיימות: מהקטלוג, ואם אין עדיין קטלוג – סריקה עכשיו
      const existing = existingShowsMessage(db, kw);
      if (existing) pending.push(() => notify(existing.text, { to: from, buttons: existing.buttons }));
      else
        pending.push(async () => {
          const browser = await launchScanner(cfg);
          try {
            saveCatalog(db, await discover(browser, cfg));
            save(db);
          } finally {
            await browser.close();
          }
          const m = existingShowsMessage(db, kw);
          if (m) await notify(m.text, { to: from, buttons: m.buttons });
        });
      if (intlEnabled(cfg)) pending.push(() => abroadNow(kw, from));
      return `⭐ <b>עוקב אחרי ${esc(kw)}</b>\nכשיעלה מופע חדש שלו באחד האתרים – אשלח לך הודעה מיד.\nאזהה אותו גם כשהשם כתוב באנגלית או בעברית (לפי הצליל).\n\n🔍 ${existing ? 'בודק אם יש לו הופעות קיימות...' : 'סורק עכשיו את האתרים לחפש הופעות קיימות (כמה דקות)...'}${intlEnabled(cfg) ? '\n🌍 בודק גם הופעות בחו"ל (Ticketmaster / SeatGeek)...' : ''}\n\nהרשימה שלך: /follows`;
    },
    onAbroad: (artist, from) => {
      if (!artist) return 'כתוב שם אמן, למשל: <code>/abroad Coldplay</code>';
      if (!intlEnabled(cfg)) return `🌍 <b>חיפוש בחו"ל עוד לא מחובר</b>\nצריך מפתח חינמי של Ticketmaster ו/או SeatGeek – ההסבר במדריך (README) בסעיף "הופעות בחו"ל".`;
      pending.push(() => abroadNow(artist, from));
      return `🌍 מחפש את ${esc(artist)} בחו"ל...`;
    },
    onUnfollow: (kw, from) => (unfollow(db, from, kw) ? (save(db), `הפסקתי לעקוב אחרי ${esc(kw)}.`) : 'לא מצאתי את זה ברשימה שלך. שלח /follows.'),
    onFollows: (from) => {
      const f = followsOf(db, from);
      return f.length ? '⭐ <b>אמנים שאתה עוקב אחריהם:</b>\n' + f.map((x) => `• ${esc(x.kw)}`).join('\n') + '\n\nלהסרה: <code>/unfollow שם</code>' : 'אתה לא עוקב אחרי אף אמן.\nלדוגמה: <code>/follow עומר אדם</code>';
    },
    onButton: (action, id, from) => {
      if (action === 'cancel') return onCancel ? onCancel(id) : 'אין הזמנה פתוחה.';
      if (action === 'w') {
        const url = linkFor(db, id);
        return url ? handlers(pending).onWatch(url, null, { from }) : 'הקישור כבר לא זמין – שלח אותו שוב.';
      }
      const w = watches.get(id);
      if (!w) return 'המופע הזה כבר לא במעקב.';
      if (action === 'stop') return handlers(pending).onRemove(id, from);
      if (action === 'chk') {
        pending.push(() => checkNow(watchEvent(cfg, w)));
        return `🔄 בודק עכשיו את #${w.id}...`;
      }
      if (action === 'hot') {
        const on = !w.hot;
        watches.update(id, { hot: on });
        const every = cfg.hotEveryMinutes ?? 3;
        return on
          ? `🔥 <b>מעקב צפוף הופעל</b> ל-#${w.id}\nאבדוק כל ${every} דקות${mode === 'cloud' ? ' (ב-GitHub: כל חצי שעה – לבדיקה כל כמה דקות צריך את השרת)' : ''}, והתראות יגיעו גם בשעות השקט.`
          : `🐢 #${w.id} חזר למעקב רגיל (כל שעה).`;
      }
      if (action === 'sale') return onSale ? onSale(w.url, w.quantity, { from }) : saleUnavailable;
      if (action === 'grab') {
        if (!onGrab) return `🤖 <b>תפיסה אוטומטית עובדת רק במחשב</b>\nהיא צריכה את חלון הדפדפן שבו אתה מחובר ומשלם.\nהפעל את הסוכן במחשב (npm start) ולחץ שם על הכפתור.`;
        const on = !w.autoGrab;
        watches.update(id, { autoGrab: on });
        const q = w.quantity || cfg.defaults?.quantity || 2;
        return on
          ? `🤖 <b>תפיסה אוטומטית הופעלה</b> ל-#${w.id} · ${q} כרטיסים\n\nכשאמצא מקומות בשורות 1–${target}:\n1. אפתח חלון במחשב (שבו אתה מחובר)\n2. אתפוס את המקומות – ב-Ticketmaster עד עמוד התשלום, בשאר האתרים אפתח את המפה ואגיד על מה ללחוץ\n3. אשלח לך צילום מסך + כפתור ❌ ביטול\n\nאם לא תשלם – ההזמנה מתבטלת לבד אחרי כמה דקות. לשינוי הכמות שלח את הקישור שוב עם כמות.`
          : `🤖 תפיסה אוטומטית כבויה ל-#${w.id}. אמשיך רק להתריע.`;
      }
      return null;
    },
  });

  return { checkNow, runCycle, checkHot, heartbeat, statusText, handlers, isRunning: () => running };
}
