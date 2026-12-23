// חלון ה-CMD של Windows מציג עברית הפוכה. כאן הופכים את הסדר רק לתצוגה בחלון.
// קובץ היומן והודעות הטלגרם לא עוברים דרך הקובץ הזה ונשארים בעברית רגילה.
const HEB = /[\u0590-\u05FF]/;
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };
// רצף שנקרא משמאל לימין גם בתוך משפט בעברית: מילים באנגלית, מספרים, שעות, תאריכים וקישורים
const LTR = /[A-Za-z0-9](?:[A-Za-z0-9.,:/\\_%?=&#@+~'-]*[A-Za-z0-9/])?(?: +[A-Za-z](?:[A-Za-z0-9.,:/\\_%?=&#@+~'-]*[A-Za-z0-9/])?)*/g;

/** שורה אחת → הסדר שבו היא נראית נכון בחלון. שורה בלי עברית לא משתנה. */
export function visual(line) {
  if (!HEB.test(line)) return line;
  const flip = (s) => [...s].reverse().map((c) => MIRROR[c] || c).join('');
  const out = [];
  let at = 0;
  for (const m of line.matchAll(LTR)) {
    out.push(flip(line.slice(at, m.index)), m[0]);
    at = m.index + m[0].length;
  }
  out.push(flip(line.slice(at)));
  return out.reverse().join('');
}

/** טקסט שלם: שובר שורות ארוכות לפני ההיפוך, כדי שהקריאה תישאר מלמעלה למטה. */
export function forConsole(text, columns = 100) {
  const width = Math.max(40, columns - 1);
  return String(text)
    .split('\n')
    .flatMap((full) => {
      const stamp = full.match(/^\[[\d.,: ]+\] /)?.[0] || '';
      const body = full.slice(stamp.length);
      if (!HEB.test(body)) return [full];
      const rows = [''];
      for (const w of body.split(' ')) {
        const cur = rows[rows.length - 1];
        if (cur && stamp.length + cur.length + 1 + w.length > width) rows.push(w);
        else rows[rows.length - 1] = cur ? `${cur} ${w}` : w;
      }
      return rows.map((r, i) => (i ? ' '.repeat(stamp.length) : stamp) + visual(r));
    })
    .join('\n');
}

/** הדפסה לחלון: היפוך רק בחלון אמיתי ב-Windows (לא בשרת, לא בקובץ). */
export const say = (text) => console.log(process.platform === 'win32' && process.stdout.isTTY ? forConsole(text, process.stdout.columns) : text);
