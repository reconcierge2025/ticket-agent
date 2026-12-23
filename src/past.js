// אירועים שעברו: הסוכן רושם לכל קישור את התאריך האחרון שלו (db.dates), ואחרי שהתאריך עובר
// המופע יורד לבד מהמעקב ומהרשימות. "עבר" = היום שאחרי (לפי שעון ישראל), כדי לא לגעת במופע של הערב.
// קישור שלא הצלחנו לקרוא ממנו תאריך לא נמחק לעולם.
import { israelNow } from './config.js';

const today = () => israelNow().date;
const pad = (n) => String(n).padStart(2, '0');

/** תאריך מתוך טקסט, רק כשהשנה כתובה: 2026-12-01 / 01.12.2026 / 1/12/26 → "2026-12-01". אחרת null. */
export function isoDate(text) {
  const s = String(text ?? '');
  const iso = s.match(/\b(20\d{2})-(\d{2})-(\d{2})(?!\d)/);
  if (iso) return iso[0];
  const m = s.match(/(?<![\d.\/])(\d{1,2})[./](\d{1,2})[./](20\d{2}|\d{2})(?![\d.\/])/);
  if (!m || +m[1] < 1 || +m[1] > 31 || +m[2] < 1 || +m[2] > 12) return null;
  return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad(m[2])}-${pad(m[1])}`;
}

/** יום וחודש בלי שנה → השנה שנותנת את התאריך הקרוב ביותר להיום. */
export function guessYear(day, month, now = today()) {
  const base = Date.parse(now);
  const y = Number(now.slice(0, 4));
  return [y - 1, y, y + 1]
    .map((yy) => `${yy}-${pad(month)}-${pad(day)}`)
    .sort((a, b) => Math.abs(Date.parse(a) - base) - Math.abs(Date.parse(b) - base))[0];
}

export const isPast = (iso, now = today()) => !!iso && iso.slice(0, 10) < now;

/** רושם את התאריך האחרון של הקישור (מחליף את הקודם – כך מופע שנדחה נשאר במעקב). */
export function noteDates(db, url, dates) {
  const last = dates.map(isoDate).filter(Boolean).sort().pop();
  if (last) (db.dates ||= {})[url] = last;
  return last || null;
}

export const isPastUrl = (db, url, now = today()) => isPast(db.dates?.[url], now);

/** מוריד מהמעקב מופעים שעברו ומנקה את הנתונים שלהם. מחזיר את הרשומות שהוסרו. */
export function purgePast(db, watches, now = today()) {
  const removed = watches.list().filter((w) => isPastUrl(db, w.url, now));
  for (const w of removed) watches.remove(w.id);
  for (const url of Object.keys(db.dates || {})) {
    if (!isPastUrl(db, url, now)) continue;
    for (const k of ['best', 'avail', 'subs']) if (db[k]) delete db[k][url];
  }
  for (const [id, s] of Object.entries(db.intl || {})) if (isPast(s.date, now)) delete db.intl[id];
  return removed;
}

/** תאריכים מנתוני האירוע המובנים בדף (schema.org), אם האתר מפרסם אותם. */
export async function pageDates(page) {
  const blocks = await page.$$eval('script[type="application/ld+json"]', (els) => els.map((e) => e.textContent)).catch(() => []);
  return ldDates(blocks);
}
export function ldDates(blocks) {
  const out = [];
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    if (/Event$|Festival$/.test([].concat(n['@type'] || '').join(' '))) out.push(n.endDate || n.startDate);
    Object.values(n).forEach(walk);
  };
  for (const b of blocks) {
    try {
      walk(JSON.parse(b));
    } catch {}
  }
  return out.filter(Boolean);
}
