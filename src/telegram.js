// טלגרם: שליחה לכל המשתמשים המורשים + עיצוב ההתראות (HTML: הדגשות וקישורים).
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { describe, esc } from './check.js';
import { rowNum } from './seats.js';

export function chatIds(tg) {
  return [...(tg.chatIds || []), ...(tg.chatId ? [tg.chatId] : [])].map(String).filter((id) => id && !id.startsWith('PUT_'));
}

export function isConfigured(tg) {
  return tg?.botToken && !tg.botToken.startsWith('PUT_');
}

export async function api(tg, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${tg.botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description}`);
  return json.result;
}

const stripTags = (t) => t.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * שולח לכל האנשים שברשימה (או לאחד מסוים אם ניתן `to`). אם ה-HTML נשבר – שולח כטקסט רגיל.
 * buttons: [[{ text, data }]] – כפתורים מתחת להודעה (data עד 64 תווים).
 */
export async function sendTelegram(tg, text, to, { buttons } = {}) {
  if (!isConfigured(tg)) {
    console.log('[telegram לא מוגדר] ההודעה הייתה:\n' + stripTags(text));
    return;
  }
  const reply_markup = markup(buttons);
  for (const id of to ? [to] : chatIds(tg)) {
    try {
      await api(tg, 'sendMessage', { chat_id: id, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup });
    } catch (e) {
      if (!/parse entities/i.test(e.message)) throw e;
      await api(tg, 'sendMessage', { chat_id: id, text: stripTags(text), disable_web_page_preview: true, reply_markup });
    }
  }
}

const markup = (buttons) =>
  buttons?.length ? { inline_keyboard: buttons.map((row) => row.map((b) => (b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.data }))) } : undefined;

/** שולח צילום מסך (למשל של ההזמנה שהסוכן תפס) עם כיתוב וכפתורים. */
export async function sendPhoto(tg, png, caption, to, { buttons } = {}) {
  if (!isConfigured(tg)) {
    console.log('[telegram לא מוגדר] תמונה עם הכיתוב:\n' + stripTags(caption));
    return;
  }
  for (const id of to ? [to] : chatIds(tg)) {
    for (const html of [true, false]) {
      const fd = new FormData();
      fd.append('chat_id', id);
      fd.append('caption', (html ? caption : stripTags(caption)).slice(0, 1000));
      if (html) fd.append('parse_mode', 'HTML');
      if (buttons?.length) fd.append('reply_markup', JSON.stringify(markup(buttons)));
      fd.append('photo', new Blob([png], { type: 'image/png' }), 'order.png');
      const json = await (await fetch(`https://api.telegram.org/bot${tg.botToken}/sendPhoto`, { method: 'POST', body: fd })).json();
      if (json.ok) break;
      if (!html || !/parse entities/i.test(json.description)) throw new Error(`Telegram sendPhoto: ${json.description}`);
    }
  }
}

const byQuantity = (opts) => {
  const m = new Map();
  for (const o of opts) m.set(o.quantity, [...(m.get(o.quantity) || []), o]);
  return [...m].sort((a, b) => a[0] - b[0]);
};

const header = (event) => {
  const [title, ...rest] = event.name.split(': ');
  const name = rest.length ? rest.join(': ') : title;
  return [`🎟️ <b>${esc(name)}</b>`, ...(event.date ? [`📅 ${esc(event.date)}`] : [])];
};
const link = (url) => `🔗 <a href="${esc(url)}">לעמוד המופע</a>`;

/**
 * הודעה על אירוע: מה הכי קרוב שנמצא, לכל כמות ולכל אזור – גם אם זה רחוק משורה 4.
 * improvedOnly=true → רק מה שהשתפר מאז הפעם הקודמת.
 */
export function formatReport(event, options, { improvedOnly = false, targetRow = 4 } = {}) {
  if (!options.length) {
    return [...header(event), '', '😕 כרגע אין מקומות צמודים פנויים.', 'אבדוק שוב כל שעה ואודיע ברגע שיימצא משהו.', '', link(event.url)].join('\n');
  }
  const upgrade = improvedOnly && options.some((o) => o.previous);
  const lines = [...header(event), '', upgrade ? '⬆️ <b>נמצאו מקומות קרובים יותר!</b>' : '🏆 <b>המקומות הכי קרובים שמצאתי:</b>'];
  for (const [q, opts] of byQuantity(options)) {
    lines.push('', `👥 <b>${q} כרטיסים צמודים</b>`);
    for (const o of [...opts].sort((a, b) => rowNum(a.row) - rowNum(b.row))) {
      const mark = rowNum(o.row) <= targetRow ? '🎯' : '▫️';
      const was = o.previous ? ` <i>(היה שורה ${esc(o.previous.row)})</i>` : '';
      lines.push(`${mark} ${esc(describe(o))}${was}`);
    }
  }
  lines.push('', `🎯 = שורה 1–${targetRow}`, link(event.url));
  if (!upgrade) lines.push('', 'אמשיך לבדוק כל שעה ואודיע רק אם יימצא משהו קרוב יותר.');
  return lines.join('\n');
}

/** הודעה לאתר בלי מקומות מסומנים: זמינות ומחיר. */
export function formatAvail(event, a, change) {
  const money = (n) => (a.currency === '₪' || !a.currency ? `${n} ₪` : `${a.currency}${n}`);
  const range = a.minPrice ? (a.maxPrice && a.maxPrice !== a.minPrice ? `${money(a.minPrice)} – ${money(a.maxPrice)}` : money(a.minPrice)) : '';
  const head = {
    opened: '🟢 <b>נפתחו כרטיסים!</b>',
    cheaper: '⬇️ <b>המחיר ירד!</b>',
    closed: '🔴 <b>הכרטיסים אזלו</b>',
  }[change] || (a.available ? '✅ <b>יש כרטיסים למכירה</b>' : a.soldOut ? '🔴 <b>אזל כרגע</b>' : '❔ <b>לא מצאתי כרטיסים למכירה בעמוד</b>');
  return [
    ...header(event),
    '',
    head,
    ...(range ? [`💰 ${range}`] : []),
    '',
    '<i>באתר הזה אין מקומות מסומנים – אני עוקב אחרי זמינות ומחיר ואודיע כשמשהו משתנה.</i>',
    link(event.url),
  ].join('\n');
}

/** סיכום אחד לכל המופעים מהסריקה הכללית – רק מה שבשורות 1–targetRow. */
export function formatDigest(results, targetRow = 4) {
  const rows = results
    .map((r) => ({ r, good: r.improved.filter((o) => rowNum(o.row) <= targetRow) }))
    .filter((x) => x.good.length)
    .map((x) => {
      const best = new Map();
      for (const o of x.good) if (!best.has(o.quantity) || rowNum(o.row) < rowNum(best.get(o.quantity).row)) best.set(o.quantity, o);
      return { ...x, best: [...best].sort((a, b) => a[0] - b[0]), top: Math.min(...x.good.map((o) => rowNum(o.row))) };
    })
    .sort((a, b) => a.top - b.top);
  // מופע אחד = שורה אחת בהודעה: עד 2 התאריכים הכי טובים, והשאר נספרים
  const shows = new Map();
  for (const x of rows) shows.set(x.r.event.name, [...(shows.get(x.r.event.name) || []), x]);
  if (!rows.length) return null;
  const lines = [`📰 <b>סריקה כללית – ${shows.size} מופעים עם מקומות בשורות 1–${targetRow}</b>`];
  for (const [name, dates] of [...shows].slice(0, 12)) {
    // בשם מהאתר מופיעים גם תאריך ואולם של מופע אחד – כאן מספיק שם האמן
    const title = (name.split(': ').slice(1).join(': ') || name).split(/ · \d{1,2}\.\d{1,2} /)[0];
    lines.push('', `🎟️ <b>${esc(title)}</b>`);
    for (const { r, best } of dates.slice(0, 2)) {
      lines.push(`📅 <a href="${esc(r.event.url)}">${esc(r.event.date || 'לעמוד המופע')}</a>`, ...best.map(([q, o]) => `   👥 ${q}: ${esc(o.section)} · שורה ${esc(o.row)}`));
    }
    if (dates.length > 2) lines.push(`   ועוד ${dates.length - 2} תאריכים עם מקומות קרובים`);
  }
  if (shows.size > 12) lines.push('', `ועוד ${shows.size - 12} מופעים...`);
  lines.push('', '💡 למעקב צמוד אחרי מופע – שלח לי את הקישור שלו.');
  return lines.join('\n');
}

// הרצה ישירה: npm run telegram-test → שולח הודעת בדיקה לכולם
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig();
  await sendTelegram(cfg.telegram, '✅ <b>הסוכן מחובר לטלגרם ועובד</b>');
  console.log(`נשלחה הודעת בדיקה ל-${chatIds(cfg.telegram).length} אנשים`);
}
