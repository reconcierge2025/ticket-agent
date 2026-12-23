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
  // הודעה לא הולכת לאיבוד בגלל ניתוק רגעי: עד 5 ניסיונות (getUpdates ממילא חוזר לבד)
  const tries = method === 'getUpdates' ? 1 : 5;
  let json;
  for (let n = 1; ; n++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${tg.botToken}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      });
      json = await res.json();
    } catch (e) {
      if (n >= tries) throw e;
      await new Promise((r) => setTimeout(r, n * 3000));
      continue;
    }
    const wait = json.parameters?.retry_after; // טלגרם ביקשה להאט
    if (!wait || n >= tries) break;
    await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
  }
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description}`);
  return json.result;
}

const stripTags = (t) => t.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * שולח לכל האנשים שברשימה (או לאחד מסוים אם ניתן `to`). אם ה-HTML נשבר – שולח כטקסט רגיל.
 * buttons: [[{ text, data }]] – כפתורים מתחת להודעה (data עד 64 תווים).
 */
export async function sendTelegram(tg, text, to, { buttons, keyboard } = {}) {
  if (!isConfigured(tg)) {
    console.log('[telegram לא מוגדר] ההודעה הייתה:\n' + stripTags(text));
    return;
  }
  const parts = splitMessage(text);
  for (const id of to ? [to] : chatIds(tg)) for (const [i, text] of parts.entries()) {
    const reply_markup = i < parts.length - 1 ? undefined : markup(buttons) || (keyboard ? MENU : undefined);
    try {
      await api(tg, 'sendMessage', { chat_id: id, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup });
    } catch (e) {
      if (!/parse entities/i.test(e.message)) throw e;
      await api(tg, 'sendMessage', { chat_id: id, text: stripTags(text), disable_web_page_preview: true, reply_markup });
    }
  }
}

/** תפריט קבוע בתחתית הצ'אט – בלי צורך לזכור פקודות. */
export const MENU = {
  keyboard: [['📋 המעקב שלי', '⭐ האמנים שלי'], ['🆕 מה חדש', '🔄 סרוק עכשיו'], ['📊 מצב', '❓ עזרה']],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: 'שם של אמן או קישור למופע',
};

/** טלגרם מגביל הודעה ל-4096 תווים: מפצלים בין פסקאות, ואם צריך בין שורות. */
export function splitMessage(text, max = 3900) {
  const len = (s) => stripTags(s).length;
  if (len(text) <= max) return [text];
  const out = [''];
  for (const block of text.split('\n\n').flatMap((b) => (len(b) > max ? b.split('\n') : [b]))) {
    const cur = out[out.length - 1];
    if (cur && len(cur) + len(block) + 2 > max) out.push(block);
    else out[out.length - 1] = cur ? `${cur}\n\n${block}` : block;
  }
  return out;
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

/** [2,3,4,5] → "2–5" · [2,4] → "2, 4" */
const range = (qs) => {
  const s = [...new Set(qs)].sort((a, b) => a - b);
  return s.length > 1 && s[s.length - 1] - s[0] === s.length - 1 ? `${s[0]}–${s[s.length - 1]}` : s.join(', ');
};
/** אותה שורה באותו גוש לכמה כמויות = שורה אחת בהודעה. מחזיר [{ qs, o }] מהקרוב לרחוק. */
function compact(options) {
  const m = new Map();
  for (const o of [...options].sort((a, b) => a.quantity - b.quantity)) {
    const k = `${o.section}|${o.row}`;
    m.set(k, { qs: [...(m.get(k)?.qs || []), o.quantity], o: { ...o, previous: o.previous || m.get(k)?.o.previous } });
  }
  return [...m.values()].sort((a, b) => rowNum(a.o.row) - rowNum(b.o.row) || b.qs.length - a.qs.length);
}
const priceOf = (o) => {
  const p = o.prices?.find(Boolean);
  return p ? ` · ${o.currency && o.currency !== '₪' ? `${o.currency}${p}` : `${p} ₪`}` : '';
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
  for (const { qs, o } of compact(options)) {
    const mark = rowNum(o.row) <= targetRow ? '🎯' : '▫️';
    const was = o.previous ? ` <i>(היה שורה ${esc(o.previous.row)})</i>` : '';
    lines.push('', `${mark} <b>${esc(describe(o))}</b>${was}`, `     👥 ל-${range(qs)} כרטיסים צמודים`);
  }
  lines.push('', `🎯 = שורה 1–${targetRow}`, link(event.url));
  if (!upgrade) lines.push('', 'אמשיך לבדוק כל שעה ואודיע רק אם יימצא משהו קרוב יותר.');
  return lines.join('\n');
}

/** מופע עם הרבה תאריכים = הודעה אחת: התאריכים הטובים ביותר, מהשורה הקרובה לרחוקה. */
export function formatDates(name, parts, { targetRow = 4, improvedOnly = false, max = 10 } = {}) {
  const rows = parts
    .map((p) => ({ p, best: compact(improvedOnly ? p.improved : p.options)[0] }))
    .filter((x) => x.best)
    .sort((a, b) => rowNum(a.best.o.row) - rowNum(b.best.o.row));
  const head = [`🎟️ <b>${esc(name.split(': ').slice(1).join(': ') || name)}</b>`];
  if (!rows.length) return [...head, '', `😕 בדקתי ${parts.length} תאריכים, ואין כרגע מקומות צמודים פנויים.`, 'אבדוק שוב כל שעה ואודיע ברגע שיימצא משהו.'].join('\n');
  head.push(improvedOnly ? `⬆️ <b>מקומות חדשים או קרובים יותר ב-${rows.length} תאריכים</b>` : `📅 בדקתי ${parts.length} תאריכים. אלה הכי קרובים לבמה:`);
  for (const { p, best } of rows.slice(0, max)) {
    head.push('', `${rowNum(best.o.row) <= targetRow ? '🎯' : '▫️'} <a href="${esc(p.event.url)}">${esc(p.event.date || 'לעמוד המופע')}</a>`, `     שורה ${esc(best.o.row)} · ${esc(best.o.section)}${esc(priceOf(best.o))} · ל-${range(best.qs)} יחד`);
  }
  if (rows.length > max) head.push('', `ועוד ${rows.length - max} תאריכים עם מקומות רחוקים יותר.`);
  head.push('', `🎯 = שורה 1–${targetRow}. לחיצה על תאריך פותחת את מפת המושבים.`);
  return head.join('\n');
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
      lines.push(`📅 <a href="${esc(r.event.url)}">${esc(r.event.date || 'לעמוד המופע')}</a>`, ...compact(best.map(([, o]) => o)).slice(0, 2).map(({ qs, o }) => `     שורה ${esc(o.row)} · ${esc(o.section)}${esc(priceOf(o))} · ל-${range(qs)} יחד`));
    }
    if (dates.length > 2) lines.push(`   ועוד ${dates.length - 2} תאריכים עם מקומות קרובים`);
  }
  if (shows.size > 12) lines.push('', `ועוד ${shows.size - 12} מופעים...`);
  lines.push('', '💡 לחץ 👀 ואעקוב אחרי המופע בשבילך.');
  return lines.join('\n');
}

// הרצה ישירה: npm run telegram-test → שולח הודעת בדיקה לכולם
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig();
  await sendTelegram(cfg.telegram, '✅ <b>הסוכן מחובר לטלגרם ועובד</b>');
  console.log(`נשלחה הודעת בדיקה ל-${chatIds(cfg.telegram).length} אנשים`);
}
