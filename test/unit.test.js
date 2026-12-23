import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findBestPerZone, findBestOptions, rowNum } from '../src/seats.js';
import { inQuietHours } from '../src/messenger.js';
import { israelNow } from '../src/config.js';
import { siteFor, SITES, sitesText } from '../src/sites.js';
import { readAvailability } from '../src/adapters/avail.js';
import { parseListings } from '../src/adapters/ticketnetwork.js';
import { announceNewShows, follow, unfollow } from '../src/scout.js';
import { matchesArtist } from '../src/translit.js';
import { STARS, starFor } from '../src/artists.js';
import { artistOfPage } from '../src/discover.js';
import { saveCatalog, existingShowsMessage } from '../src/scout.js';
import { parseTicketmaster, parseSeatgeek, parseSkiddle, diffShows, formatChanges } from '../src/intl.js';
import { parseCommand } from '../src/bot.js';
import { parseQueueText } from '../src/queue.js';

const S = (section, row, seat, available = true) => ({ section, row, seat, available });

test('שורות בעברית/אנגלית/מספרים', () => {
  assert.equal(rowNum('2'), 2);
  assert.equal(rowNum('ב'), 2);
  assert.equal(rowNum('B'), 2);
  assert.equal(rowNum('???'), Infinity);
});

test('המקומות הטובים בכל אזור: שורה קרובה, מרכז השורה, עד maxRow', () => {
  const seats = [];
  for (let n = 1; n <= 10; n++) seats.push(S('VIP', 1, n, [1, 2, 3, 5, 6].includes(n)));
  for (let n = 1; n <= 10; n++) seats.push(S('אולם', 2, n, [4, 5].includes(n)));
  for (let n = 1; n <= 10; n++) seats.push(S('יציע', 4, n, true)); // שורה 4 – מעבר ל-maxRow
  const zones = [
    { name: 'VIP', match: ['VIP'], maxRow: 3 },
    { name: 'אולם', match: ['אולם'], maxRow: 3 },
    { name: 'יציע', match: ['יציע'], maxRow: 3 },
  ];
  const r = findBestPerZone(seats, { zones, quantity: 2 });
  assert.deepEqual(
    r.map((b) => [b.zone, b.row, b.seats]),
    [
      ['VIP', 1, [5, 6]], // הכי קרוב למרכז
      ['VIP', 1, [2, 3]],
      ['אולם', 2, [4, 5]],
    ]
  );
});

test('פירוק פקודות טלגרם: כמות, מחיר ושעה', () => {
  const s1 = parseCommand('/sale https://t.co/e/123 4');
  assert.deepEqual([s1.cmd, s1.url, s1.quantity, s1.maxPrice, s1.time], ['sale', 'https://t.co/e/123', 4, null, null]);
  const s2 = parseCommand('/sale https://t.co/e/123 2 10:00');
  assert.deepEqual([s2.quantity, s2.time], [2, '10:00']);
  assert.equal(parseCommand('/follow שלמה ארצי').rest, 'שלמה ארצי');
  assert.deepEqual([parseCommand('עקוב אחרי נועה קירל').cmd, parseCommand('עקוב אחרי נועה קירל').rest], ['follow', 'נועה קירל']);
  assert.equal(parseCommand('הפסק לעקוב אחרי נועה קירל').cmd, 'unfollow');
  const w = parseCommand('https://t.co/e/9 3 עד 300');
  assert.equal(w.cmd, 'watch');
  assert.equal(w.quantity, 3);
  assert.equal(w.maxPrice, 300);
  assert.equal(parseCommand('https://t.co/e/9 250₪').maxPrice, 250);
  assert.equal(parseCommand('/hot 7').arg, 7);
  assert.equal(parseCommand('https://t.co/e/99').cmd, 'watch');
  assert.equal(parseCommand('https://t.co/e/99').quantity, null);
  assert.equal(parseCommand('/remove 2').arg, 2);
  assert.equal(parseCommand('שלום'), null);
});

test('שעות שקט (גם מעבר לחצות)', () => {
  const q = { from: 23, to: 8 };
  assert.equal(inQuietHours(q, 23), true);
  assert.equal(inQuietHours(q, 3), true);
  assert.equal(inQuietHours(q, 8), false);
  assert.equal(inQuietHours(q, 15), false);
  assert.equal(inQuietHours(undefined, 3), false);
});

test('מחיר מקסימלי מסנן מקומות יקרים', () => {
  const seats = [1, 2, 3, 4].map((n) => ({ section: 'אולם', row: 1, seat: n, available: true, price: 500 }))
    .concat([1, 2].map((n) => ({ section: 'אולם', row: 3, seat: n, available: true, price: 200 })));
  const r = findBestOptions(seats, { quantities: [2], maxPrice: 300, zones: [{ name: 'אולם', match: ['אולם'] }] });
  assert.equal(r[0].row, 3);
});

test('תאריך ושעה לפי שעון ישראל', () => {
  const n = israelNow(new Date('2026-11-06T22:30:00Z')); // 00:30 בישראל (חורף, UTC+2)
  assert.equal(n.date, '2026-11-07');
  assert.equal(n.hour, 0);
});

test('מאגר האתרים: זיהוי לפי דומיין ורמות', () => {
  assert.equal(siteFor('https://www.bravo.org.il/announce/1').adapter, 'bravo');
  assert.equal(siteFor('https://tickets.comy.co.il/booking/features/1?prsntId=2').adapter, 'kupat');
  assert.equal(siteFor('https://www.stubhub.com/x').level, 'blocked');
  assert.equal(siteFor('https://example.com/x'), null);
  assert.ok(SITES.length >= 50);
  assert.match(sitesText(), /האתרים שאני מכיר/);
});

test('זמינות: מחירים, אזל, אפשר לקנות', () => {
  const a = readAvailability('כרטיס רגיל 120 ₪\nVIP 350 ₪\nלרכישה');
  assert.deepEqual([a.available, a.minPrice, a.maxPrice, a.currency], [true, 120, 350, '₪']);
  const b = readAvailability('Early bird SOLD OUT · $45');
  assert.equal(b.available, false);
  assert.equal(b.soldOut, true);
});

test('TicketNetwork: פירוק מודעות', () => {
  const text = 'Section 400 Level 402\n400 Level 402\nRow 4\n2 Tickets available\n • 2 Tickets\nTicket US$277 + Fee\nUS$319 each\nContinue';
  assert.deepEqual(parseListings(text), [{ section: '400 Level 402', row: '4', count: 2, price: 319 }]);
});

test('מופעים חדשים: לומד בפעם הראשונה, מתריע לעוקבים אחר כך', async () => {
  const db = {};
  const sent = [];
  const notify = async (text, opts = {}) => sent.push({ text, ...opts });
  const ev = (name, url) => ({ name: `קופת ת"א: ${name}`, url });
  await announceNewShows(db, {}, [ev('שלמה ארצי', 'https://a.co/booking/features/1?prsntId=1')], notify);
  assert.equal(sent.length, 0, 'בפעם הראשונה רק לומד');
  follow(db, '111', 'עומר אדם');
  await announceNewShows(db, {}, [ev('שלמה ארצי', 'https://a.co/booking/features/1?prsntId=1'), ev('עומר אדם', 'https://a.co/booking/features/2?prsntId=5')], notify);
  const personal = sent.find((m) => m.to === '111');
  assert.match(personal.text, /עומר אדם/);
  assert.ok(personal.buttons[0][0].data.startsWith('w:'));
  assert.match(sent.find((m) => !m.to).text, /עלו 1 מופעים חדשים/);
  // מופע עם השם באנגלית – עדיין מגיע לעוקב בעברית
  sent.length = 0;
  await announceNewShows(db, {}, [ev('Omer Adam Live', 'https://a.co/booking/features/3?prsntId=9')], notify);
  assert.match(sent.find((m) => m.to === '111')?.text || '', /Omer Adam/);
  assert.equal(unfollow(db, '111', 'עומר אדם'), true);
});

test('שם אמן בעברית ↔ אנגלית לפי צליל', () => {
  const yes = [
    ['שלמה ארצי', 'Shlomo Artzi - Live in Menora'],
    ['Shlomo Artzi', 'שלמה ארצי בהיכל התרבות'],
    ['עומר אדם', 'OMER ADAM | Tel Aviv'],
    ['נועה קירל', 'Noa Kirel World Tour'],
    ['עדן חסון', 'Eden Hason'],
    ['ישי ריבו', 'Ishay Ribo Live'],
    ['קולדפליי', 'Coldplay: Music of the Spheres'],
    ['הדג נחש', 'Hadag Nahash'],
    ['ארצי', 'שלמה ארצי - מופע חדש'],
  ];
  for (const [a, e] of yes) assert.equal(matchesArtist(a, e), true, `${a} ↔ ${e}`);
  const no = [
    ['שלמה ארצי', 'Shalom Hanoch'],
    ['עומר אדם', 'Eden Ben Zaken'],
    ['נועה קירל', 'Noa'],
    ['Coldplay', 'Cold War Kids'],
  ];
  for (const [a, e] of no) assert.equal(matchesArtist(a, e), false, `${a} ≠ ${e}`);
});

test('אמנים מובילים: זיהוי בשתי השפות בלי התאמות שגויות', () => {
  assert.ok(STARS.length >= 100);
  assert.equal(starFor('ביונסה - Renaissance Tour')?.name, 'Beyoncé');
  assert.equal(starFor('Ed Sheeran: Mathematics Tour')?.name, 'Ed Sheeran');
  assert.equal(starFor('אד שירן בפארק הירקון')?.name, 'Ed Sheeran');
  assert.equal(starFor('Coldplay')?.name, 'Coldplay');
  assert.equal(starFor('עומר אדם · 31.12 21:00 היכל מנורה')?.name, 'עומר אדם');
  assert.equal(starFor('Omer Adam Live')?.name, 'עומר אדם');
  assert.equal(starFor('אודיה בקיסריה')?.name, 'אודיה');
  assert.equal(starFor('Lana Del Rey')?.name, 'Lana Del Rey'); // לא Adele
  assert.equal(starFor('ערב שירי ארץ ישראל'), null);
  assert.equal(starFor('ECHOES PINK FLOYD - GREATEST HITS'), null);
  assert.equal(starFor('DIRTY POP - מופע מחווה לסצינת הפופ'), null);
  assert.equal(starFor('Pink - Summer Carnival')?.name, 'Pink');
  assert.equal(starFor('פסטיבל הפסנתר'), null);
});

test('שם אמן מעמוד אמן', () => {
  assert.equal(artistOfPage('שלמה ארצי', 'שלמה ארצי הופעות - הזמנת כרטיסים'), 'שלמה ארצי');
  assert.equal(artistOfPage('', 'שלמה ארצי הופעות - הזמנת כרטיסים באתר הרשמי'), 'שלמה ארצי');
});

test('הופעות קיימות כשמוסיפים אמן', () => {
  const db = {};
  saveCatalog(db, [{ name: 'קופת ת"א: שלמה ארצי · 31.12 היכל מנורה', url: 'https://a.co/booking/features/441?prsntId=1' }, { name: 'Ticketmaster: ברי סחרוף', url: 'https://tm/event/X' }]);
  const m = existingShowsMessage(db, 'Shlomo Artzi');
  assert.match(m.text, /מצאתי הופעה קיימת/);
  assert.ok(m.buttons[0][0].data.startsWith('w:'));
  assert.match(existingShowsMessage(db, 'עומר אדם').text, /אין הופעות/);
  assert.equal(existingShowsMessage({}, 'x'), null);
});

test('חו"ל: Ticketmaster + SeatGeek, שינויים והודעות', () => {
  const tmJson = {
    _embedded: {
      events: [
        {
          id: 'G5v', name: 'Coldplay: Music of the Spheres World Tour', url: 'https://www.ticketmaster.co.uk/x',
          dates: { start: { localDate: '2027-06-12', localTime: '19:30:00' }, status: { code: 'onsale' } },
          sales: { public: { startDateTime: '2026-11-07T09:00:00Z' }, presales: [{ name: 'Artist Presale', startDateTime: '2026-11-06T20:00:00Z' }] },
          priceRanges: [{ min: 85, max: 250, currency: 'GBP' }],
          _embedded: { venues: [{ name: 'Wembley Stadium', city: { name: 'London' }, country: { countryCode: 'GB' } }], attractions: [{ name: 'Coldplay' }] },
        },
        { id: 'X', name: 'Coldplay Tribute Night', url: 'u', dates: { start: { localDate: '2027-01-01' } }, _embedded: { venues: [{}], attractions: [{ name: 'Viva la Vida Band' }] } },
      ],
    },
  };
  const tm = parseTicketmaster(tmJson, 'Coldplay');
  assert.equal(tm.length, 1, 'מופע מחווה מסונן')
  assert.deepEqual([tm[0].city, tm[0].country, tm[0].minPrice, tm[0].currency], ['London', 'GB', 85, 'GBP']);
  const sg = parseSeatgeek({ events: [{ id: 1, title: 'Coldplay', datetime_local: '2027-07-01T20:00:00', url: 'https://seatgeek.com/x', venue: { name: 'MetLife Stadium', city: 'East Rutherford', country: 'US' }, stats: { lowest_price: 120, highest_price: 900, listing_count: 340 }, performers: [{ name: 'Coldplay' }] }] }, 'קולדפליי');
  assert.equal(sg.length, 1, 'שם בעברית מוצא את Coldplay');
  assert.equal(sg[0].listings, 340);

  const db = {};
  const now = Date.parse('2026-11-06T12:00:00Z');
  assert.equal(diffShows(db, [tm[0]], { firstRun: true, now: now - 2 * 86400000 }).length, 0, 'פעם ראשונה – רק לומד');
  const ch = diffShows(db, [{ ...tm[0], minPrice: 70 }, sg[0]], { now });
  const kinds = ch.map((c) => c.kind).sort();
  assert.deepEqual(kinds, ['cheaper', 'new', 'onsale', 'presale']);
  const text = formatChanges('Coldplay', ch);
  assert.match(text, /המכירה נפתחת בקרוב/);
  assert.match(text, /Wembley Stadium, London/);
  assert.match(text, /🇬🇧/);
  assert.equal(diffShows(db, [{ ...tm[0], minPrice: 70 }], { now }).length, 0, 'לא מזכיר פעמיים');
});

test('Skiddle: קריאה גמישה של התוצאות', () => {
  const json = {
    error: 0,
    results: [
      { id: '123', eventname: 'Tom Odell', venue: { name: 'O2 Academy Brixton', town: 'London' }, date: '2027-03-04', startdate: '2027-03-04T19:00:00+00:00', link: 'https://www.skiddle.com/x', entryprice: '£35.50', tickets: true, artists: [{ name: 'Tom Odell' }] },
      { id: '124', eventname: 'Tom Odell Tribute Night', venue: { name: 'Pub', town: 'Leeds' }, date: '2027-01-01', link: 'u' },
      { id: '125', name: 'טום אודל', venue: { name: 'Albert Hall', town: 'Manchester' }, startdate: '2027-05-01T20:00:00', ticketpricing: { minPrice: 40, maxPrice: 60 }, url: 'u2' },
    ],
  };
  const s = parseSkiddle(json, 'Tom Odell');
  assert.equal(s.length, 2, 'מחווה מסוננת; שם בעברית נתפס');
  assert.deepEqual([s[0].city, s[0].time, s[0].minPrice, s[0].currency, s[0].country], ['London', '19:00', 35.5, 'GBP', 'GB']);
  assert.deepEqual([s[1].minPrice, s[1].maxPrice, s[1].date], [40, 60, '2027-05-01']);
});

test('קריאת מיקום בתור', () => {
  assert.deepEqual(parseQueueText('מקומך בתור: 1,234 · זמן משוער 12 דקות'), { position: 1234, etaMinutes: 12 });
  assert.equal(parseQueueText('Your number in line: 87').position, 87);
});

test('אירועים שעברו: זיהוי תאריך, ניקוי מהמעקב, מופע שנדחה', async () => {
  const { isoDate, guessYear, isPast, noteDates, purgePast, ldDates } = await import('../src/past.js');
  assert.equal(isoDate('יום ד 01.12.2026 · 20:30'), '2026-12-01');
  assert.equal(isoDate('2026-12-01T20:30:00'), '2026-12-01');
  assert.equal(isoDate('5/1/27'), '2027-01-05');
  assert.equal(isoDate("יום ה' 13.5 21:00"), null); // בלי שנה – לא מנחשים
  assert.equal(guessYear(5, 1, '2026-12-23'), '2027-01-05');
  assert.equal(guessYear(1, 12, '2026-12-23'), '2026-12-01');
  assert.equal(isPast('2026-12-23', '2026-12-23'), false); // מופע של הערב נשאר
  assert.equal(isPast(null, '2026-12-23'), false);
  assert.deepEqual(ldDates(['{"@graph":[{"@type":"MusicEvent","startDate":"2027-01-02"}]}', 'לא JSON']), ['2027-01-02']);

  let items = [{ id: 1, url: 'past' }, { id: 2, url: 'future' }, { id: 3, url: 'unknown' }];
  const watches = { list: () => items, remove: (id) => (items = items.filter((w) => w.id !== id)) };
  const db = { best: { past: {}, future: {} }, intl: { a: { date: '2026-01-01' }, b: { date: '2027-01-01' } } };
  noteDates(db, 'past', ['2026-11-24', '2026-12-01']);
  noteDates(db, 'future', ['2026-12-01', '2027-02-01']);
  assert.deepEqual(purgePast(db, watches, '2026-12-23').map((w) => w.url), ['past']);
  assert.deepEqual(items.map((w) => w.url), ['future', 'unknown']);
  assert.deepEqual(Object.keys(db.best), ['future']);
  assert.deepEqual(Object.keys(db.intl), ['b']);
  noteDates(db, 'past', ['2027-03-01']); // נדחה לתאריך חדש
  assert.deepEqual(purgePast(db, { list: () => [{ id: 9, url: 'past' }], remove() {} }, '2026-12-23'), []);
});

test('עברית בחלון CMD: הופכים רק לתצוגה, מספרים ואנגלית נשארים', async () => {
  const { visual, forConsole } = await import('../src/console-rtl.js');
  assert.equal(visual('שלום'), 'םולש');
  assert.equal(visual('נמצאו 25 מופעים'), 'םיעפומ 25 ואצמנ');
  assert.equal(visual('שורה 4 (Red Hot) 20:30'), '20:30 (Red Hot) 4 הרוש');
  assert.equal(visual('only english 12'), 'only english 12');
  assert.equal(forConsole('[23.12.2026, 15:26:42] הבוט פעיל'), '[23.12.2026, 15:26:42] ליעפ טובה');
  assert.equal(forConsole(`${'אבג '.repeat(30)}סוף`, 60).split('\n')[0].includes('ףוס'), false); // ההתחלה בשורה הראשונה
});

test('סינון: זמרים כן, סטנדאפ רק הטופ, ומי שעוקבים אחריו תמיד', async () => {
  const { wanted, unwantedCategory } = await import('../src/taste.js');
  const comy = (name) => ({ name: `קופת ת"א: המופע של ${name}`, url: 'https://tickets.comy.co.il/booking/features/1', discovered: true });
  for (const n of ['בן בן ברוך', 'אורי חזקיה', 'שחר חסון', 'אודי כגן']) assert.equal(wanted(comy(n)), true, n);
  for (const n of ['דניאל חן', 'במה פתוחה בהנחיית דניאל כהן - קומדי בר', 'חן מזרחי', 'גיתית פישר', 'ארז בירנבוים']) assert.equal(wanted(comy(n)), false, n);
  assert.equal(wanted(comy('דניאל חן'), { follows: [{ kw: 'דניאל חן' }] }), true);
  const kupat = (name) => ({ name: `קופת ת"א: ${name}`, url: 'https://tickets.kupat.co.il/booking/features/2', discovered: true });
  for (const n of ['שלמה ארצי', 'אדיר גץ', 'כנסיית השכל', 'Robbie Williams']) assert.equal(wanted(kupat(n)), true, n);
  assert.equal(wanted(kupat('היומן - מחזמר')), false);
  assert.equal(unwantedCategory(kupat('Grand Hotel Victoria'), 'מחול'), true);
  assert.equal(unwantedCategory(kupat('שלמה ארצי'), 'מיינסטרים'), false);
  assert.equal(unwantedCategory({ ...kupat('x'), discovered: false }, 'מחול'), false); // קישור שנשלח לבוט
});

test('הודעת סריקה: מופע עם הרבה תאריכים תופס מקום אחד', async () => {
  const { formatDigest } = await import('../src/telegram.js');
  const r = (name, i) => ({ event: { name, url: `https://x/${name}/${i}`, date: `תאריך ${i}` }, improved: [{ quantity: 2, zone: 'אולם', section: 'אולם', row: '2', seats: [1, 2], prices: [100] }] });
  const t = formatDigest([...Array.from({ length: 41 }, (_, i) => r('א: אודי', i)), r('א: שלמה ארצי · 31.12 חמישי 21:00 היכל', 1)], 4);
  assert.match(t, /2 מופעים/);
  assert.match(t, /ועוד 39 תאריכים/);
  assert.match(t, /<b>שלמה ארצי<\/b>/);
  assert.ok(t.length < 4000);
});

test('גוגל: פירוק RSS ו-Alerts, הכרזות בלבד, בלי כפילויות ובלי ידיעה פעמיים', async () => {
  const { parseFeed, isAnnouncement, sameStory, scanNews, isAlertFeed } = await import('../src/news.js');
  const now = Date.now();
  const item = (t, s, ago = 1) => `<item><title>${t} - ${s}</title><link>https://news.google.com/x/${encodeURIComponent(t)}</link><pubDate>${new Date(now - ago * 86400000).toUTCString()}</pubDate><source url="https://a">${s}</source></item>`;
  assert.deepEqual(parseFeed(item('ג׳ני תגיע להופעה', 'כאן 11'))[0].title, 'ג׳ני תגיע להופעה');
  const atom = '<entry><title type="html">&lt;b&gt;מופע&lt;/b&gt; חדש</title><link href="https://www.google.com/url?rct=j&amp;url=https://site.co.il/a&amp;ct=ga"/><published>2026-12-20T10:00:00Z</published></entry>';
  assert.deepEqual([parseFeed(atom)[0].title, parseFeed(atom)[0].link, parseFeed(atom)[0].source], ['מופע חדש', 'https://site.co.il/a', 'site.co.il']);
  for (const t of ['סולנית אייס אוף בייס תגיע להופעה אחת בישראל', 'ויני ויצ׳י מארחים את עידן רייכל למופע אחד', 'הארנבות של ד"ר קספר נפרדים: מופע פרידה']) assert.equal(isAnnouncement(t), true, t);
  for (const t of ['מיוז של מטא מגיע לישראל: מה הסוכן AI עושה', 'אקס מכבי תל אביב חוזר לישראל', 'מעולם לא הופיעו בישראל: המחווה לפליטווד מק מגיעה לארץ']) assert.equal(isAnnouncement(t), false, t);
  assert.equal(sameStory('ג׳ני ברגרן מאייס אוף בייס מגיעה', 'הסולנית ג׳ני ברגרן תגיע להופעה'), true);
  assert.equal(sameStory('ריטה במופע חדש בקיסריה', 'שלמה ארצי במופע חדש'), false);
  assert.equal(isAlertFeed('https://www.google.com/alerts/feeds/0123/456'), true);
  const db = { follows: [{ kw: 'ריטה', owner: '7' }] };
  const sent = [];
  const xml = item('ריטה תגיע להופעה חדשה בקיסריה', 'ynet') + item('ישן: להקה מגיעה להופעה', 'ynet', 20);
  const opts = { fetchFn: async () => ({ ok: true, text: async () => xml }), pause: 0, now };
  assert.equal(await scanNews(db, async (t, o) => sent.push(o.to), opts), 1);
  assert.deepEqual(sent, ['7']); // אישית למי שעוקב
  assert.equal(await scanNews(db, async () => sent.push('שוב'), opts), 0);
});

test('נוחות: כפתורי תפריט, שם אמן חופשי, הודעות ארוכות והרבה תאריכים', async () => {
  const { isName } = await import('../src/bot.js');
  const { splitMessage, formatDates, formatReport } = await import('../src/telegram.js');
  assert.equal(parseCommand('📋 המעקב שלי').cmd, 'list');
  assert.equal(parseCommand('חפש לי עומר אדם').rest, 'עומר אדם');
  assert.equal(isName('שלמה ארצי'), true);
  for (const t of ['תודה', 'שלום!', 'מה קורה?', '/x', '12']) assert.equal(isName(t), false, t);
  const parts = splitMessage(Array.from({ length: 300 }, (_, i) => `<b>שורה ${i}</b> טקסט ארוך`).join('\n\n'));
  assert.ok(parts.length > 1 && parts.every((p) => p.replace(/<[^>]+>/g, '').length <= 3900));
  const o = (q, row) => ({ quantity: q, zone: 'אולם', section: 'אולם', row, seats: Array.from({ length: q }, (_, i) => i + 1), prices: [179] });
  const dates = Array.from({ length: 41 }, (_, i) => ({ event: { url: `https://x/${i}`, date: `תאריך ${i}` }, options: [o(2, String(i + 1)), o(3, String(i + 1))], improved: [] }));
  const t = formatDates('א: אודי', dates);
  assert.match(t, /בדקתי 41 תאריכים/);
  assert.match(t, /שורה 1 · אולם · 179 ₪ · ל-2–3 יחד/);
  assert.match(t, /ועוד 31 תאריכים/);
  assert.equal((formatReport({ name: 'א: ב', url: 'https://x' }, [o(2, '3'), o(3, '3')]).match(/שורה 3/g) || []).length, 1);
});

test('גוגל עמוס: עוצרים, וממשיכים מאותו מקום בסבב הבא', async () => {
  const { scanNews } = await import('../src/news.js');
  const db = {};
  let n = 0;
  const urls = [];
  const fetchFn = async (u) => (urls.push(u), ++n === 5 ? { ok: false, status: 429 } : { ok: true, text: async () => '' });
  await scanNews(db, async () => {}, { fetchFn, pause: 0 });
  assert.equal(n, 5);
  assert.equal(db.newsNext, 4);
  await scanNews(db, async () => {}, { fetchFn, pause: 0 });
  assert.equal(urls[5], urls[4]); // מתחילים מהחיפוש שנעצר
  assert.equal(db.newsNext, 0);
});
