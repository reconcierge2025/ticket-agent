// מונע מ-Windows להיכנס לשינה כל עוד הסוכן פועל. לא משנה הגדרות: הבקשה נעלמת כשהסוכן נסגר.
// המסך עדיין יכול להיכבות. סגירת מכסה או לחיצה על "שינה" עדיין מרדימות את המחשב.
import { spawn } from 'node:child_process';

export function keepAwake(onResult = () => {}) {
  if (process.platform !== 'win32') return null;
  // 0x80000001 = ES_CONTINUOUS | ES_SYSTEM_REQUIRED. התהליך מחכה לסוכן ונסגר יחד איתו.
  const script = `
$ErrorActionPreference = 'Stop'
$t = Add-Type -Name Power -Namespace Agent -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
if ($t::SetThreadExecutionState([uint32]2147483649) -eq 0) { 'failed' } else { 'awake' }
try { Wait-Process -Id ${process.pid} } catch {}
`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let done = false; // מדווחים פעם אחת – הפלט יכול להגיע בכמה חלקים
  const report = (ok) => {
    if (done) return;
    done = true;
    onResult(ok);
  };
  child.stdout.on('data', (d) => /awake|failed/.test(d) && report(/awake/.test(d)));
  child.on('error', () => report(false));
  child.on('exit', () => report(false));
  child.unref();
  child.stdout.unref();
  return child;
}
