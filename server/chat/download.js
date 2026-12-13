/**
 * «مساعد» on phones, without a store.
 *
 *   GET /download                     one page: the Android app (APK) and, on an
 *                                     iPhone, the three taps that add it to the Home Screen
 *   GET /download/android             → the latest APK (a GitHub release asset)
 *   GET /.well-known/assetlinks.json  proves to Chrome that the Android app and this
 *                                     site belong together, so the app opens full screen
 *
 * The Android app is a Trusted Web Activity (android/, built by
 * .github/workflows/mosaed-android.yml): a ~1 MB shell that opens this site in
 * the phone's own Chrome. So every web update reaches it at once — a new APK
 * is only needed when the shell itself changes (name, icon, domain) — and the
 * phone notifications already in place (Web Push) keep working.
 *
 * iPhones cannot install an app file from outside the App Store without an
 * Apple developer account, so on iOS the page shows how to add the web app to
 * the Home Screen instead (iOS 16.4+: full screen, with notifications).
 *
 * Settings (environment):
 *   MOSAED_ANDROID_PACKAGE   default com.engosoft.mosaed
 *   MOSAED_ANDROID_SHA256    the signing certificate's SHA-256 fingerprint(s),
 *                            comma-separated (printed by the build workflow)
 *   MOSAED_APK_URL           where the APK is; default the repo's «mosaed-android» release
 */

const DEFAULT_PACKAGE = 'com.engosoft.mosaed';
const DEFAULT_APK = 'https://github.com/EyadSofian/Qodo/releases/download/mosaed-android/mosaed.apk';
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export function downloadConfig(env = process.env) {
  const fingerprints = String(env.MOSAED_ANDROID_SHA256 || '')
    .split(',')
    .map((value) => value.trim().toUpperCase())
    .filter((value) => FINGERPRINT.test(value));
  let apk = DEFAULT_APK;
  try {
    if (env.MOSAED_APK_URL && new URL(env.MOSAED_APK_URL).protocol === 'https:') apk = env.MOSAED_APK_URL;
  } catch {
    /* keep the default */
  }
  return { packageName: env.MOSAED_ANDROID_PACKAGE || DEFAULT_PACKAGE, fingerprints, apk };
}

export function assetLinks(config) {
  if (!config.fingerprints.length) return [];
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: config.packageName, sha256_cert_fingerprints: config.fingerprints },
    },
  ];
}

/** The page: both ways, Android first. No script. */
export function downloadPage() {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#FFFFFF">
<title>حمّل مساعد</title>
<link rel="icon" href="/mosaed-icon.svg">
<link rel="apple-touch-icon" href="/mosaed-icon-180.png">
<link rel="manifest" href="/chat.webmanifest">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Almarai:wght@400;700;800&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Almarai',system-ui,sans-serif;background:#F2F5FA;color:#1A1A1A;min-height:100dvh;padding:max(24px,env(safe-area-inset-top)) 18px max(28px,env(safe-area-inset-bottom))}
main{max-width:440px;margin:0 auto}
.hero{text-align:center;padding:18px 0 22px}
.hero img{width:88px;height:88px;border-radius:22%;box-shadow:0 10px 30px -12px rgba(0,70,255,.55);animation:pop .5s cubic-bezier(.05,.7,.1,1) both}
h1{font-size:26px;font-weight:800;margin-top:16px}
.hero p{color:#5A5A5A;font-size:15px;margin-top:6px;line-height:1.7}
.card{background:#fff;border:1px solid #E6E6E6;border-radius:20px;padding:20px;margin-top:14px;animation:rise .45s cubic-bezier(.05,.7,.1,1) both}
.card:nth-of-type(2){animation-delay:.06s}
h2{font-size:17px;font-weight:800;display:flex;align-items:center;gap:8px}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:14px;height:52px;border-radius:14px;background:#0046FF;color:#fff;font-weight:800;font-size:16px;text-decoration:none;transition:transform .12s}
.btn:active{transform:scale(.97)}
ol{margin-top:12px;padding-inline-start:20px;color:#3A3A3A;font-size:14.5px;line-height:1.9}
.note{font-size:12.5px;color:#727272;margin-top:10px;line-height:1.7}
.open{display:block;text-align:center;margin-top:18px;color:#0046FF;font-weight:700;text-decoration:none;font-size:15px}
@keyframes rise{from{opacity:0;transform:translateY(10px)}}
@keyframes pop{from{opacity:0;transform:scale(.85)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style></head>
<body><main>
<div class="hero"><img src="/mosaed-icon-512.png" alt=""><h1>مساعد</h1><p>محادثاتك، إجازاتك، حضورك ومهامك — ومساعدك الذكي — في تطبيق واحد.</p></div>
<section class="card">
<h2>📱 أندرويد</h2>
<a class="btn" href="/download/android">حمّل التطبيق (APK)</a>
<ol>
<li>بعد ما يخلص التحميل افتح الملف.</li>
<li>لو الموبايل سألك، اسمح بـ «التثبيت من المصدر ده».</li>
<li>اضغط «تثبيت»، وبعدها افتح «مساعد» وسجّل دخولك.</li>
</ol>
<p class="note">التحديثات بتوصل لوحدها من غير ما تحمّل تاني. يشتغل على أندرويد ٧ وأحدث، ومحتاج متصفح Chrome على الموبايل.</p>
</section>
<section class="card">
<h2> آيفون</h2>
<ol>
<li>افتح الصفحة دي في <b>Safari</b>.</li>
<li>اضغط زرار المشاركة <b>⬆︎</b> تحت.</li>
<li>اختار <b>«إضافة إلى الشاشة الرئيسية»</b> ثم «إضافة».</li>
</ol>
<p class="note">هيظهر «مساعد» على الشاشة زي أي تطبيق، يفتح بملء الشاشة وتوصلك إشعاراته (iOS 16.4 وأحدث — فعّل الإشعارات من الإعدادات جوه التطبيق).</p>
</section>
<a class="open" href="/">افتح مساعد في المتصفح ←</a>
</main></body></html>`;
}

export function mountDownloads(app, { env = process.env } = {}) {
  const config = downloadConfig(env);
  app.get('/.well-known/assetlinks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(assetLinks(config));
  });
  app.get('/download/android', (_req, res) => res.redirect(302, config.apk));
  app.get(['/download', '/download/'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self'; script-src 'none'");
    res.type('html').send(downloadPage());
  });
  return config;
}
