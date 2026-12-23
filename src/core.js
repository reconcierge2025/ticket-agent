// הלוגיקה המשותפת למחשב, לשרת ולענן: בדיקות, מעקב, בריאות האתרים, סיכום יומי, פקודות וכפתורים.
import { resolveEvent, log, israelNow } from './config.js';
import { save, once } from './storage.js';
import { formatReport, formatDigest, formatAvail, formatDates } from './telegram.js';
import { scanNews, newsAbout, formatNews } from './news.js';
import { matchesArtist } from './translit.js';
import { siteFor, sitesText, LEVELS } from './sites.js';
import { launchScanner } from './browser.js';
import { checkEvent, pickAdapter, targetRowOf, esc } from './check.js';
import { rowNum } from './seats.js';
import { announceNewShows, announceStars, probeNewSites, follow, unfollow, followsOf, linkFor, saveCatalog, existingShowsMessage, shortId } from './scout.js';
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
/** שם קריא למופע מהסריקה: בלי שם האתר ובלי "אחרונים"/"לרכישת כרטיסים". */
const cleanName = (n) => (n.split(': ').slice(1).join(': ') || n).replace(/^המופע של /, '').replace(/\s*(אחרונים|לרכישת כרטיסים)\s*$/, '').trim();
const onlyName = (n) => cleanName(n).split(/ · \d{1,2}\.\d{1,2} /)[0];
const isAddress = (n) => !n || /^[\w.-]+\.[a-z]{2,}\//i.test(n);
const SITE_NAMES = { kupat: 'קופת ת"א', ticketmaster: 'Ticketmaster', generic: 'אתר כללי' };

/** אירוע מתוך רשומת מעקב. */
export const watchEvent = (cfg, w) =>
  withQuantity(resolveEvent(cfg, { url: w.url, ...(w.name ? { name: w.name } : {}), watchId: w.id, owner: w.owner, hot: w.hot, autoGrab: w.autoGrab, ...(w.maxPrice ? { maxPrice: w.maxPrice } : {}) }), w.quantity);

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

  /** שומר ברשומת המעקב שם, מספר תאריכים והשורה הכי קרובה – כדי ש"המעקב שלי" יהיה קריא. */
  function describeWatch(ev, r) {
    if (!ev.watchId || !watches.get(ev.watchId)) return;
    const parts = flat(r);
    const name = [r.event?.name, parts[0]?.event?.name].find((n) => !isAddress(n));
    const rows = parts.flatMap((p) => p.options.map((o) => rowNum(o.row))).filter(Number.isFinite);
    if (!parts.length) return;
    watches.update(ev.watchId, { ...(name ? { name: onlyName(name) } : {}), dates: parts.length, bestRow: rows.length ? Math.min(...rows) : null });
  }

  async function reportImprovements(r) {
    // הרבה תאריכים שהשתפרו יחד = הודעה אחת
    const better = flat(r).filter((p) => p.improved?.length && !p.avail && !p.subs);
    const merged = better.length > 2;
    if (merged) {
      const ev = { ...r.event, watchId: r.event.watchId };
      db.stats.alerts++;
      await notify(formatDates(ev.name, better, { targetRow: target, improvedOnly: true }), { to: ev.owner, urgent: !!ev.hot || !!ev.autoGrab, buttons: buttonsFor(ev) });
    }
    // תפיסה אוטומטית: תאריך אחד בלבד – הקרוב ביותר לבמה
    const grab = better
      .filter((p) => p.event.autoGrab)
      .map((p) => ({ p, row: Math.min(...p.improved.map((o) => rowNum(o.row))) }))
      .filter((x) => x.row <= target)
      .sort((a, b) => a.row - b.row)[0];
    if (grab && onGrab) onGrab(grab.p.event);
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
      if (!part.improved.length || merged) continue;
      db.stats.alerts++;
      await notify(formatReport(part.event, part.improved, { improvedOnly: true, targetRow: target }), {
        to: part.event.owner,
        urgent: !!part.event.hot || !!part.event.autoGrab, // מעקב צפוף / תפיסה אוטומטית = דחוף גם בשעות השקט
        buttons: buttonsFor(part.event),
      });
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
      describeWatch(ev, r);
      const all = flat(r).filter((p) => p.status !== 'queue');
      const dated = all.filter((p) => !p.subs && !p.avail);
      const many = dated.length > 2;
      if (many) await notify(formatDates(r.event.name, dated, { targetRow: target }), { to: ev.owner, buttons: buttonsFor(ev) });
      const parts = many ? all.filter((p) => p.subs || p.avail) : all;
      if (!all.length && r.status !== 'queue') await notify(`😕 לא מצאתי תאריכים פתוחים למכירה ב:\n${esc(ev.url)}`, { to: ev.owner });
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
  let progress = null; // { done, total } בזמן סריקה כללית
  /** סבב מלא: המופעים במעקב (התראה כשמשהו השתפר) + סריקה כללית (הודעת סיכום אחת). */
  async function runCycle({ force = false } = {}) {
    if (running) return false;
    running = true;
    progress = null;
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
        const batch = discovered.splice(0);
        const digest = formatDigest(batch, target);
        sinceDigest = 0;
        if (digest) await notify(digest, { urgent: false, buttons: digestButtons(batch) });
      };
      let lastMine = Date.now();
      for (const [i, ev] of events.entries()) {
        progress = { done: i, total: events.length };
        // סריקה כללית ארוכה לא מעכבת את המופעים שבמעקב: הם נבדקים גם באמצע, כל שעה
        if (ev.discovered && Date.now() - lastMine >= (cfg.checkEveryMinutes ?? 60) * 60000) {
          lastMine = Date.now();
          await checkMine(browser);
        }
        try {
          const r = await checkTracked(browser, ev);
          describeWatch(ev, r);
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
      progress = null;
    }
  }

  async function checkMine(browser) {
    for (const w of watches.list()) {
      try {
        const ev = watchEvent(cfg, w);
        const r = await checkTracked(browser, ev);
        describeWatch(ev, r);
        await reportImprovements(r);
      } catch (e) {
        log(`  שגיאה ב-${w.url}: ${e.message.split('\n')[0]}`);
      }
    }
  }

  /** כפתורי 👀 למופעים שבהודעת הסריקה (עד 5, כל מופע פעם אחת). */
  function digestButtons(results) {
    const seen = new Map();
    const top = (r) => Math.min(...r.improved.map((o) => rowNum(o.row)));
    for (const r of results.filter((r) => r.improved.length && top(r) <= target).sort((a, b) => top(a) - top(b))) if (!seen.has(onlyName(r.event.name))) seen.set(onlyName(r.event.name), r.event.url);
    return [...seen].slice(0, 5).map(([name, url]) => [{ text: `👀 עקוב: ${name.slice(0, 30)}`, data: `w:${shortId(db, url)}` }]);
  }

  // ---------- גוגל ----------
  let newsRunning = false;
  /** כל newsEveryHours שעות (ברירת מחדל 2): הופעות חדשות שהוכרזו ברשת. */
  async function checkNews(force = false) {
    if (cfg.news === false || newsRunning) return;
    if (!force && db.newsAt && Date.now() - Date.parse(db.newsAt) < (cfg.newsEveryHours ?? 2) * 3600 * 1000 - 60000) return;
    newsRunning = true;
    try {
      await scanNews(db, notify);
    } finally {
      newsRunning = false;
      save(db);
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
          const ev = h.build();
          const r = await checkTracked(browser, ev);
          describeWatch(ev, r);
          await reportImprovements(r);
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
      `🎟️ במעקב: ${w.length === 1 ? 'מופע אחד' : `${w.length} מופעים`}${w.some((x) => x.hot) ? ` (🔥 ${w.filter((x) => x.hot).length} צפוף)` : ''}`,
      ...(running ? [`⏳ סריקה רצה עכשיו: ${progress ? `${progress.done} מתוך ${progress.total}` : 'אוסף את רשימת המופעים'}`] : []),
      `🌐 גוגל נבדק: ${db.newsAt ? new Date(db.newsAt).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }) : 'עוד לא'}`,
      `🔄 סבב מלא אחרון: ${db.lastCycle ? new Date(db.lastCycle).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }) : 'עוד לא'}`,
      `📈 מאז ${new Date(s.since).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' })}: ${s.cycles} סבבים · ${s.checks} בדיקות · ${s.alerts} התראות`,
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
    // סיכום קצר בשפה פשוטה; הפרטים הטכניים נמצאים ב-📊 מצב
    const w = watches.list().filter((x) => !isPastUrl(db, x.url));
    const news = (db.news || []).filter((n) => Date.now() - n.foundAt < 86400000).length;
    const lines = [
      w.length ? `🎟️ ${w.length === 1 ? 'מופע אחד' : `${w.length} מופעים`} במעקב שלך` : '🎟️ אין עדיין מופעים במעקב. כתוב לי שם של אמן כדי להתחיל.',
      `🏟️ ${(db.catalog?.events || []).filter((e) => wanted(e, db)).length} הופעות נסרקות בקופות`,
      ...(news ? [`🌐 ${news} הכרזות חדשות בגוגל ביממה האחרונה`] : []),
    ];
    await notify(`${now.hour < 12 ? '☀️ <b>בוקר טוב!</b>' : '👋 <b>הסיכום היומי</b>'}\n\n${lines.join('\n')}`, { urgent: true });
    db.stats = { since: new Date().toISOString(), cycles: 0, checks: 0, errors: 0, alerts: 0 };
    save(db);
  }

  // ---------- פקודות וכפתורים ----------
  const saleUnavailable = '🖥️ <b>מצב קנייה עובד רק במחשב</b>\nהוא צריך חלון דפדפן שבו אתה מחובר ומשלם.\nהפעל את הסוכן במחשב (npm start) ושלח שם /sale.';

  const handlers = (pending) => ({
    onWatch: (url, q, { from, maxPrice, name } = {}) => {
      const site = siteFor(url);
      if (site?.level === 'api') {
        return `🌍 <b>${esc(site.name)}</b> חוסם גלישה אוטומטית, אבל אני עוקב אחריו דרך הממשק הרשמי שלו.\nשלח: <code>/abroad שם האמן</code> או <code>עקוב אחרי שם האמן</code> – ואקבל תאריכים, מתי נפתחת המכירה ומחירים.${intlEnabled(cfg) ? '' : '\n\n⚠️ צריך קודם מפתח חינמי – ההסבר במדריך, סעיף "הופעות בחו"ל".'}`;
      }
      if (site && ['blocked', 'down', 'guide'].includes(site.level)) {
        const why = { blocked: 'חוסם סוכנים אוטומטיים, ואני לא עוקף הגנות כאלה', down: 'לא נגיש מהסוכן', guide: 'הוא מנוע חיפוש שמפנה לאתרים אחרים – שלח לי את הקישור לאתר המכירה עצמו' }[site.level];
        return `${LEVELS[site.level].icon} <b>${esc(site.name)}</b> ${why}.\n\nלרשימת האתרים שאני עובד איתם: /sites`;
      }
      const w = watches.add({ url, owner: from, ...(q ? { quantity: q } : {}), ...(maxPrice ? { maxPrice } : {}), ...(name ? { name } : {}) });
      pending.push(() => checkNow(watchEvent(cfg, w)));
      const what = q ? `${q} כרטיסים` : `${(cfg.defaults?.quantities || [2]).join('/')} כרטיסים`;
      return `✅ <b>${name ? `${esc(name)} נוסף` : 'נוסף'} למעקב</b> (#${w.id} · ${what}${maxPrice ? ` · עד ${maxPrice} ₪` : ''})\n\n🔍 בודק את כל התאריכים ושולח לך מה הכי קרוב שמצאתי.\nאחר כך אודיע רק כשיימצא משהו קרוב יותר.`;
    },
    onSale: (url, q, ctx) => (onSale ? onSale(url, q, ctx) : saleUnavailable),
    onList: (from) => {
      const w = watches.list(from).filter((x) => !isPastUrl(db, x.url));
      if (!w.length) return '📋 <b>אין לך עדיין מופעים במעקב</b>\n\nכתוב לי שם של אמן ולחץ 👀 על המופע שמעניין אותך, או שלח קישור למופע.';
      return {
        text:
          '📋 <b>המופעים שלך במעקב:</b>\n\n' +
          w
            .map((x) => `${x.hot ? '🔥' : '▫️'} <a href="${esc(x.url)}">${esc(x.name || short(x.url))}</a>${x.dates > 1 ? ` · ${x.dates} תאריכים` : ''}${x.bestRow ? ` · הכי קרוב: שורה ${x.bestRow}` : ''}${x.quantity ? ` · ${x.quantity} כרט'` : ''}${x.maxPrice ? ` · עד ${x.maxPrice} ₪` : ''}`)
            .join('\n') +
          '\n\nלחץ על מופע לבדיקה, מעקב צפוף, קנייה או הסרה:',
        buttons: w.slice(0, 30).map((x) => [{ text: `${x.hot ? '🔥 ' : ''}${(x.name || short(x.url)).slice(0, 40)}`, data: `open:${x.id}` }]),
      };
    },
    onRemove: (id, from) => {
      const r = watches.remove(id, from);
      return r ? `🔕 הוסר מהמעקב: <b>${esc(r.name || r.url)}</b>` : 'אין מספר כזה ברשימה שלך. שלח /list.';
    },
    onCheck: () => {
      if (running) return `⏳ סריקה כבר רצה${progress ? `: ${progress.done} מתוך ${progress.total} מופעים` : ''}. התוצאות נשלחות תוך כדי.`;
      // במחשב ובשרת הסריקה רצה ברקע, כדי שקישור או חיפוש ששולחים באמצע ייענו מיד
      const run = async () => {
        await checkNews(true).catch((e) => log(`שגיאה בגוגל: ${e.message}`));
        await runCycle({ force: true });
        await notify('✅ <b>הסריקה הסתיימה</b>\nאם לא קיבלת הודעות באמצע, לא נמצא משהו חדש או קרוב יותר.', { urgent: false });
      };
      pending.push(mode === 'cloud' ? run : async () => void run().catch((e) => log(`שגיאה בסריקה: ${e.message}`)));
      return '🔍 <b>סורק את כל הקופות ואת גוגל</b>\nזה לוקח בערך שעה. אשלח תוצאות תוך כדי, ובינתיים אפשר להמשיך לדבר איתי כרגיל.';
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
      return `⭐ <b>עוקב אחרי ${esc(kw)}</b>\nכשיעלה מופע חדש שלו באחד האתרים – אשלח לך הודעה מיד.\nאזהה אותו גם כשהשם כתוב באנגלית או בעברית (לפי הצליל).\n\n${existing ? '🔍 בודק אם יש לו הופעות קיימות...' : '🔍 סורק עכשיו את האתרים (כמה דקות)...'}${intlEnabled(cfg) ? '\n🌍 בודק גם הופעות בחו"ל (Ticketmaster / SeatGeek)...' : ''}`;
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
      const text = f.length ? '⭐ <b>אמנים שאתה עוקב אחריהם:</b>\n' + f.map((x) => `• ${esc(x.kw)}`).join('\n') + '\n\nלחיצה על שם מסירה אותו. להוספה: כתוב לי שם של אמן.' : '⭐ <b>אתה עוד לא עוקב אחרי אמן מסוים</b>\n\nכתוב לי שם, למשל <code>עומר אדם</code>, ולחץ ⭐.\nאחרי האמנים המובילים אני עוקב גם בלי זה: /stars';
      const buttons = f.slice(0, 30).map((x) => [{ text: `❌ ${x.kw.slice(0, 40)}`, data: `unf:${shortId(db, `@${x.kw}`)}` }]);
      save(db);
      return { text, buttons };
    },
    /** שם של אמן בטקסט חופשי: מה יש בקופות, מה כתוב בגוגל, וכפתור למעקב. */
    onSearch: (name, from) => {
      const events = (db.catalog?.events || []).filter((e) => !isPastUrl(db, e.url) && matchesArtist(name, e.name));
      const following = followsOf(db, from).some((f) => f.kw === name);
      const buttons = [
        ...events.slice(0, 6).map((e) => [{ text: `👀 מקומות: ${cleanName(e.name).slice(0, 34)}`, data: `w:${shortId(db, e.url)}` }]),
        ...(following ? [] : [[{ text: `⭐ הודע לי על כל הופעה של ${name.slice(0, 24)}`, data: `fol:${shortId(db, `@${name}`)}` }]]),
      ];
      save(db);
      pending.push(async () => {
        const items = await newsAbout(name).catch((e) => (log(`שגיאה בגוגל: ${e.message}`), null));
        if (!items?.length) await notify(items ? `🌐 בגוגל לא מצאתי הכרזות על הופעה של ${esc(name)} בחודש האחרון.` : '🌐 גוגל עמוס כרגע. נסה שוב בעוד כמה דקות.', { to: from });
        else await notify(`🌐 <b>${esc(name)} בגוגל, מהחודש האחרון:</b>\n\n${formatNews(items)}`, { to: from });
      });
      if (intlEnabled(cfg)) pending.push(() => abroadNow(name, from));
      const list = events.slice(0, 10).map((e) => `🎟️ <a href="${esc(e.url)}">${esc(cleanName(e.name))}</a>`).join('\n');
      const none = db.catalog?.events?.length ? 'לא מצאתי עכשיו הופעות שלו בקופות שאני סורק.' : 'עוד לא סיימתי את הסריקה הראשונה של הקופות, אז אין לי מה להשוות.';
      return { text: `🔍 <b>${esc(name)}</b>\n\n${list || none}\n\n${events.length ? 'לחץ 👀 ואמצא את המקומות הכי קרובים בכל התאריכים.' : following ? 'אתה כבר עוקב אחריו, ואודיע כשתעלה הופעה.' : 'לחץ ⭐ ואודיע לך ברגע שתעלה הופעה.'}\n🌐 בודק גם בגוגל...`, buttons };
    },
    onNew: () => {
      const week = Date.now() - 7 * 86400000;
      // מה שנמצא בסריקה הראשונה אי פעם הוא לא "חדש"
      const first = Math.min(...Object.values(db.known || {}).map((t) => Date.parse(t)), Date.now());
      const seed = Math.max(Date.parse(db.knownSeedAt || 0), first) + 60000;
      const shows = (db.catalog?.events || []).filter((e) => {
        const at = Date.parse(db.known?.[eventKey(e.url)] || 0);
        return at > week && at > seed && wanted(e, db) && !isPastUrl(db, e.url);
      });
      const news = (db.news || []).filter((n) => n.foundAt > week).sort((a, b) => b.at - a.at);
      const text = [
        '🆕 <b>מה חדש השבוע</b>',
        '',
        `<b>בקופות${shows.length ? ` (${shows.length})` : ''}</b>`,
        shows.length ? shows.slice(0, 15).map((e) => `🎟️ <a href="${esc(e.url)}">${esc(cleanName(e.name))}</a>`).join('\n') : 'לא עלו מופעים חדשים מאז הסריקה הראשונה.',
        '',
        `<b>בגוגל${news.length ? ` (${news.length})` : ''}</b>`,
        news.length ? formatNews(news.slice(0, 15)) : 'עוד לא מצאתי הכרזות.',
      ].join('\n');
      const buttons = shows.slice(0, 5).map((e) => [{ text: `👀 ${cleanName(e.name).slice(0, 36)}`, data: `w:${shortId(db, e.url)}` }]);
      return { text, buttons };
    },
    /** קישור RSS של Google Alerts → מקור קבוע נוסף. */
    onFeed: (url, from) => {
      db.feeds ||= [];
      if (db.feeds.some((f) => f.url === url)) return 'ההתראה הזאת כבר מחוברת.';
      db.feeds.push({ url, owner: from });
      save(db);
      pending.push(() => checkNews(true));
      return '🌐 <b>ההתראה מגוגל חוברה</b>\nכל תוצאה חדשה שגוגל תמצא תישלח אליך לכאן.';
    },
    onButton: (action, id, from) => {
      if (action === 'fol' || action === 'unf') {
        const name = linkFor(db, id)?.replace(/^@/, '');
        if (!name) return 'הכפתור ישן מדי. כתוב לי את שם האמן שוב.';
        return action === 'fol' ? handlers(pending).onFollow(name, from) : handlers(pending).onUnfollow(name, from);
      }
      if (action === 'cancel') return onCancel ? onCancel(id) : 'אין הזמנה פתוחה.';
      if (action === 'w') {
        const url = linkFor(db, id);
        const known = db.catalog?.events?.find((e) => e.url === url || eventKey(e.url) === eventKey(url));
        return url ? handlers(pending).onWatch(url, null, { from, name: known && !isAddress(known.name) ? onlyName(known.name) : undefined }) : 'הקישור כבר לא זמין – שלח אותו שוב.';
      }
      const w = watches.get(id);
      if (!w) return 'המופע הזה כבר לא במעקב.';
      if (action === 'open') {
        const info = [w.dates > 1 ? `📅 ${w.dates} תאריכים` : '', w.bestRow ? `🎯 הכי קרוב כרגע: שורה ${w.bestRow}` : '', w.hot ? '🔥 במעקב צפוף' : ''].filter(Boolean).join('\n');
        return { text: `🎟️ <b>${esc(w.name || short(w.url))}</b>${info ? `\n${info}` : ''}`, buttons: buttonsFor({ watchId: w.id, url: w.url }) };
      }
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

  return { checkNow, runCycle, checkHot, checkNews, heartbeat, statusText, handlers, isRunning: () => running };
}
