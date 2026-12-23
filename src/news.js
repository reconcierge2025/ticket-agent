// "גוגל": הופעות חדשות שהוכרזו ברשת, גם כשהן עוד לא בקופות שהסוכן מכיר.
// שני ערוצים חינמיים של גוגל, בלי לגרד את דף החיפוש (גוגל חוסמת את זה):
//   1. Google News RSS – חיפושים קבועים על הכרזות + כל אמן שעוקבים אחריו + האמנים המובילים
//   2. Google Alerts – קישור RSS של התראה שיצרת, ששולחים לבוט (מכסה את כל הרשת)
import { STARS_IL, STANDUP_TOP, STARS_WORLD, starFor } from './artists.js';
import { isoDate, isPast } from './past.js';
import { matchesArtist } from './translit.js';
import { esc } from './check.js';
import { log } from './config.js';

const DAY = 24 * 3600 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const isAlertFeed = (url) => /^https:\/\/(www\.)?google\.[a-z.]+\/alerts\/feeds\/\d+\/\d+/.test(url || '');

const decode = (s) =>
  String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, '')
    .trim();
const tag = (x, t) => decode((x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1]);

/** RSS (News) או Atom (Alerts) → [{ title, link, source, at }] */
export function parseFeed(xml) {
  const out = [];
  for (const [, x] of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const source = tag(x, 'source');
    const title = tag(x, 'title');
    out.push({ title: source && title.endsWith(` - ${source}`) ? title.slice(0, -source.length - 3) : title, link: tag(x, 'link'), source, at: Date.parse(tag(x, 'pubDate')) || 0 });
  }
  for (const [, x] of String(xml).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    let link = decode((x.match(/<link[^>]*href="([^"]+)"/) || [])[1]);
    let source = '';
    try {
      link = new URL(link).searchParams.get('url') || link; // גוגל עוטפת את הקישור האמיתי
      source = new URL(link).hostname.replace(/^www\./, '');
    } catch {}
    out.push({ title: tag(x, 'title'), link, source, at: Date.parse(tag(x, 'published') || tag(x, 'updated')) || 0 });
  }
  return out.filter((i) => i.title && /^https?:\/\//.test(i.link));
}

const SHOW = /הופע(ה|ות|ת)|מופע|קונצרט|סיבוב הופעות|פסטיבל|על הבמה|היכל מנורה|פארק הירקון|בלומפילד|לייב פארק|אמפי|קיסריה|סולנ|להק(ה|ת)|זמר(ת)?\b|זמר |מחיר הכרטיס|\b(tour|concert|live)\b/i;
const ANNOUNCE = /מגיע|מגיעה|מגיעים|יגיע|תגיע|חוזר|חוזרת|חוזרים|יופיע|תופיע|יופיעו|נוספ|הוסיפ|מוסיפ|מכריז|הכריז|הוכרז|מופע חדש|הופעה חדשה|חד[- ]פעמי|כרטיסים|מכירה|מכירת|כרטיס|נחשף|ליינאפ|פרידה|מארח|התאריך|לקראת מופע|מופעים ב|בהופעה$|יוצא(ת|ים)? ל(סיבוב|הופעות)|announce|tickets/i;
const NOISE = /כדורגל|כדורסל|אירוויזיון|הכוכב הבא|בינה מלאכותית|סוכן ai|מוציא(ה)? אלבום|משחרר(ת)? אלבום|אלבום מ|באמצע (ה)?הופעה|ביטול|חגג|שיא חדש|מת בגיל|הלך לעולמו|הלכה לעולמה|נפטר|נהרג|נעצר|תאונ|חשוד|ביקורת|סיכום|ריאיון|ראיון|מחווה|tribute|הצגה|מחזמר|מחול|בלט|קרקס|הרצאה|בוט(ל|לה|לו)\b|vietnam|paris/i;

/** כותרת שמכריזה על הופעה (לא רכילות, לא ביקורת, לא מופע מחווה). */
export const isAnnouncement = (title) =>
  SHOW.test(title) && ANNOUNCE.test(title) && !NOISE.test(title) && !isPast(isoDate(title)) && (!/סטנד[\s-]?אפ/.test(title) || !!starFor(title, STANDUP_TOP));

const COMMON = /^(הופעה|הופעות|מופע|מופעים|ישראל|בישראל|לישראל|הארץ|לארץ|לראשונה|מגיע|מגיעה|מגיעים|חוזר|חוזרת|חדש|חדשה|כרטיסים|הכרטיסים|תגיע|יגיע|להופעה|להופעות|אביב|מנורה|היכל|פסטיבל|נוספת|השנה|אלבום|במופע|בהופעה|של|עם|על|את|לא|גם|הזמר|הזמרת|להקת|קיץ|2026|2027|tour|live|the|and)$/;
const tokens = (t) => new Set(String(t).toLowerCase().replace(/["'״׳]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !COMMON.test(w)));
/** אותה ידיעה בשני אתרים (לפחות שתי מילים ייחודיות משותפות). */
export function sameStory(a, b) {
  const A = tokens(a);
  const B = tokens(b);
  let n = 0;
  for (const w of A) if (B.has(w) || B.has(w.slice(1)) || [...B].some((x) => x.slice(1) === w)) n++;
  return n >= 2 || (n >= 1 && Math.min(A.size, B.size) <= 1);
}

const newsUrl = (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=he&gl=IL&ceid=IL:he`;
async function read(url, fetchFn) {
  const r = await fetchFn(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { busy: r.status === 429 || r.status === 503 });
  return parseFeed(await r.text());
}

const GENERAL = [
  'מגיע להופעה בישראל', 'מגיעה להופעה בישראל', 'להקה הופעה בישראל כרטיסים', 'זמר "מופע חדש" כרטיסים', '"הופעה נוספת" זמר',
  '"סיבוב הופעות" ישראל', 'הופעה "היכל מנורה"', 'הופעה "פארק הירקון"', 'הופעה "לייב פארק"', 'הופעה קיסריה זמר',
  '"מחיר הכרטיס" הופעה', '"מופע פרידה" להקה', 'מארח מופע אקספו תל אביב', 'מופעים היכל התרבות זמר', 'זמר בינלאומי הופעה בישראל 2027',
];
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** אילו חיפושים לעשות. for = מי ביקש (מעקב אישי), אחרת לכולם. */
export function queries(db) {
  const known = [...STARS_IL, ...STANDUP_TOP].map((s) => s.name);
  return [
    ...GENERAL.map((q) => ({ q })),
    ...chunk(known, 8).map((names) => ({ q: `(${names.map((n) => `"${n}"`).join(' OR ')}) (הופעה OR מופע OR כרטיסים)`, names })),
    ...chunk(STARS_WORLD.map((s) => s.he), 10).map((names) => ({ q: `(${names.map((n) => `"${n}"`).join(' OR ')}) הופעה ישראל`, names })),
    ...[...new Set((db.follows || []).map((f) => f.kw))].map((kw) => ({ q: `"${kw}" (הופעה OR מופע OR כרטיסים OR tour)`, names: [kw], follow: kw })),
  ];
}

const line = (i) => `📰 <a href="${esc(i.link)}">${esc(i.title.slice(0, 140))}</a>\n     <i>${esc(i.source || 'גוגל')}${i.at ? ` · ${new Date(i.at).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric' })}` : ''}</i>`;

/** ידיעות מהשבוע האחרון על אמן מסוים (לחיפוש לפי שם). */
export async function newsAbout(artist, { fetchFn = fetch } = {}) {
  const items = (await read(newsUrl(`"${artist}" (הופעה OR מופע OR כרטיסים) when:30d`), fetchFn)).filter((i) => matchesArtist(artist, i.title) && isAnnouncement(i.title));
  const uniq = [];
  for (const i of items) if (!uniq.some((u) => sameStory(u.title, i.title))) uniq.push(i);
  return uniq.slice(0, 4);
}
export const formatNews = (items) => items.map(line).join('\n');

/** סבב מלא בגוגל: שולח רק ידיעות שעוד לא נשלחו. מחזיר כמה חדשות נמצאו. */
export async function scanNews(db, notify, { fetchFn = fetch, now = Date.now(), pause = 4000 } = {}) {
  db.news = (db.news || []).filter((n) => now - n.foundAt < 30 * DAY);
  const general = [];
  const personal = new Map(); // מי → ידיעות
  let failed = 0;
  const jobs = [...queries(db).map((q) => ({ ...q, url: newsUrl(`${q.q} when:7d`) })), ...(db.feeds || []).map((f) => ({ url: f.url, feed: f }))];
  // מעקבים אישיים קודם, כדי שידיעה על אמן שלך תגיע אליך כהתראה אישית
  // והשאר ממשיכים מהמקום שבו גוגל עצרה אותנו בסבב הקודם
  const mine = jobs.filter((j) => j.follow || j.feed);
  const rest = jobs.filter((j) => !j.follow && !j.feed);
  const from = (db.newsNext || 0) % (rest.length || 1);
  const order = [...mine, ...rest.slice(from), ...rest.slice(0, from)];
  db.newsNext = 0;
  for (const j of order) {
    let items = [];
    try {
      items = await read(j.url, fetchFn);
    } catch (e) {
      failed++;
      // גוגל ביקשה להאט – עוצרים, וממשיכים בסבב הבא במקום להציק
      if (e.busy) {
        db.newsNext = Math.max(0, rest.indexOf(j));
        log('  [גוגל] עמוס כרגע, אמשיך מכאן בסבב הבא');
        break;
      }
      log(`  [גוגל] ${j.feed ? 'התראה' : j.q.slice(0, 40)}: ${e.message}`);
    }
    for (const i of items) {
      if (i.at && now - i.at > 7 * DAY) continue;
      // בהתראה שיצרת בעצמך אתה בחרת את החיפוש – לא מסננים לפי נושא
      if (!j.feed && !isAnnouncement(i.title)) continue;
      if (j.names && !j.names.some((n) => matchesArtist(n, i.title))) continue;
      if (db.news.some((n) => n.link === i.link || sameStory(n.title, i.title))) continue;
      db.news.push({ title: i.title, link: i.link, source: i.source, at: i.at, foundAt: now });
      const owners = j.follow ? (db.follows || []).filter((f) => f.kw === j.follow).map((f) => f.owner) : j.feed ? [j.feed.owner] : null;
      if (owners) for (const o of new Set(owners)) personal.set(o, [...(personal.get(o) || []), i]);
      else general.push(i);
    }
    if (pause) await sleep(pause);
  }
  for (const [owner, items] of personal) await notify(`⭐ <b>חדש ברשת על מה שאתה עוקב אחריו</b>\n\n${formatNews(items.slice(0, 10))}`, { to: owner, urgent: false });
  if (general.length) {
    general.sort((a, b) => b.at - a.at);
    await notify(
      `🌐 <b>מצאתי בגוגל: ${general.length === 1 ? 'הופעה חדשה' : `${general.length} הופעות חדשות`}</b>\n\n${formatNews(general.slice(0, 10))}${general.length > 10 ? `\n\nועוד ${general.length - 10} – לחץ 🆕 מה חדש` : ''}\n\n💡 כתוב לי שם של אמן ואבדוק אם כבר יש לו כרטיסים.`,
      { urgent: false }
    );
  }
  if (failed < jobs.length) db.newsAt = new Date(now).toISOString();
  log(`[גוגל] ${jobs.length} חיפושים, ${general.length + [...personal.values()].flat().length} חדשות${failed ? `, ${failed} נכשלו` : ''}`);
  return general.length + [...personal.values()].flat().length;
}
