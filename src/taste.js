// מה נכנס לסריקה הכללית: זמרים ולהקות – הכול. סטנדאפ – רק הטופ (STANDUP_TOP ב-artists.js).
// מי שעוקבים אחריו (/follow) נכנס תמיד, וקישור ששולחים לבוט נבדק תמיד, בלי קשר לסינון.
import { STANDUP_TOP, starFor } from './artists.js';
import { matchesArtist } from './translit.js';

const STANDUP_SITE = /^https?:\/\/tickets\.comy\.co\.il\//i; // COMY – אתר שכולו סטנדאפ
const STANDUP_NAME = /סטנד[\s-]?אפ|קומדי בר|קומדיה|stand[\s-]?up|comedy/i;
const NOT_MUSIC_NAME = /מחזמר|הצגה|הרצאה|סטנד[\s-]?אפ|קומדי בר|stand[\s-]?up/i;
const NOT_MUSIC_CATEGORY = /לכל המשפחה|ילדים|מחזות זמר|מחול|הרצאות|בידור|תיאטרון|הצגות|סטנד/;

const followed = (db, name) => (db.follows || []).some((f) => matchesArtist(f.kw, name));

/** האם מופע מהסריקה הכללית מעניין (לפי האתר והשם). */
export function wanted(ev, db = {}) {
  if (followed(db, ev.name) || starFor(ev.name, STANDUP_TOP)) return true;
  if (STANDUP_SITE.test(ev.url) || STANDUP_NAME.test(ev.name)) return false;
  return !NOT_MUSIC_NAME.test(ev.name);
}

/** אחרי שהעמוד נטען: האתר עצמו מסמן שזה לא מוזיקה (מחול, הרצאה, ילדים...). */
export const unwantedCategory = (ev, category, db = {}) =>
  !!ev.discovered && NOT_MUSIC_CATEGORY.test(category || '') && !followed(db, ev.name) && !starFor(ev.name, STANDUP_TOP);
