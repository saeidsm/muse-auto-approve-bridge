<div dir="rtl" align="right">

# Muse Review

**تصمیم اول:** این افزونه دقیقاً دو کار می‌کند و بس — روی دکمهٔ **Review** بنر «a task needs review» کلیک می‌کند، و روی **Allow** آن درخواستی کلیک می‌کند که سرویسش **GitHub** است و ریپویش از قبل در لیست مجاز تو آمده. هر چیز دیگری دست‌نخورده می‌ماند تا خودت دستی تأیید کنی.

بقیهٔ این متن توضیح می‌دهد چرا این طراحی امن است، چطور نصبش کنی، و چطور ایجنت‌های دیگر (Claude Desktop، ChatGPT) بتوانند به همان تب muse.ai کار بسپارند.

**مخزن و مستندات کامل:** <https://github.com/saeidsm/muse-auto-approve-bridge>

**انتشار در Chrome Web Store:** راهنمای گام‌به‌گام در [`store/SUBMIT.md`](store/SUBMIT.md).

</div>

<div dir="rtl" align="right">

## ۱. چه چیزی تأیید می‌شود و چه چیزی نه

| ورودی | رفتار افزونه |
| --- | --- |
| بنر «a task needs review» بالای باکس پیام | روی **Review** کلیک می‌کند. این کار فقط پنل را باز می‌کند و هیچ چیزی را تأیید نمی‌کند. |
| درخواست GitHub برای ریپوی موجود در لیست مجاز | روی **Allow** کلیک می‌کند و در لاگ ثبت می‌کند. |
| درخواست GitHub برای ریپوی خارج از لیست | دست نمی‌زند، در لاگ با دلیل `repo_not_whitelisted` ثبت می‌کند. |
| درخواست Gmail / Drive / Slack / … | دست نمی‌زند، با دلیل `service_not_allowed` ثبت می‌کند. |
| چیزی که پارس نشد | دست نمی‌زند، با دلیل `unparsed_prompt` ثبت می‌کند. |

نتیجهٔ عملی: اگر لیست مجاز خالی باشد، افزونه هیچ‌وقت روی هیچ Allow کلیک نمی‌کند. این عمدی است.

</div>

<div dir="rtl" align="right">

## ۲. چرا این طراحی امن است

پنج محافظ مستقل روی هم سوار شده‌اند، نه یکی:

**فیلتر سرویس.** متن پرامپت باید صراحتاً `GitHub` را نام ببرد. پرامپت Gmail هرگز تأیید نمی‌شود، حتی اگر کلمهٔ «Repository» جایی در آن باشد.

**لیست مجاز با مالکیت.** ورودی `owner/repo` فقط با همان مالک جور می‌شود؛ ورودی بدون اسلش (`raw-sam-memory`) با آن نام ریپو زیر هر مالکی جور می‌شود. اگر مالک در پنل خوانده نشود، ورودی `owner/repo` عمداً جور نمی‌شود — چون نمی‌توانیم مطمئن باشیم.

**ضد تکرار.** اثر انگشت هر درخواست (سرویس + ریپو + نام تسک + مسیر فایل) نگه داشته می‌شود؛ همان درخواست در بازهٔ خنک‌شدن دو بار تأیید نمی‌شود.

**سقف نرخ.** حداکثر ۱۲ تأیید در دقیقه (قابل تغییر). اگر چیزی وارد حلقه شود، اینجا متوقف می‌شود.

**Dry run.** همه‌چیز را تشخیص می‌دهد و در لاگ می‌نویسد، ولی هیچ کلیکی نمی‌کند. **اول این را روشن کن.**

هیچ داده‌ای جایی فرستاده نمی‌شود. نه آنالیتیکس، نه سرور، نه حساب کاربری.

</div>

<div dir="rtl" align="right">

## ۳. نصب

۱. پوشهٔ `muse-review` را روی دیسک داشته باش.
۲. در کروم برو به `chrome://extensions`.
۳. **Developer mode** را از بالا-راست روشن کن.
۴. **Load unpacked** را بزن و پوشهٔ `muse-review` را انتخاب کن.
۵. صفحهٔ تنظیمات خودش باز می‌شود. آیکون را در نوار ابزار pin کن.

بعد:

۶. یک تب `https://muse.ai/` باز کن و باز بگذار — بدون این تب، افزونه کاری نمی‌کند.
۷. **Settings → Allow-list** → ریپوهایی که می‌خواهی خودکار تأیید شوند را خط‌به‌خط بنویس و ذخیره کن.
۸. **Dry run** را روشن کن و یک روز بگذار کار کند.
۹. **Settings → Log** را باز کن و ببین آیا هر تصمیمش همان تصمیمی است که خودت می‌گرفتی.
۱۰. Dry run را خاموش کن.

اختیاری: برای اینکه پل محلی را از داخل صفحهٔ افزونه اجرا کنی، یک بار `native/setup.bat` را اجرا کن — توضیح در بخش ۷.

</div>

<div dir="rtl" align="right">

## ۴. چک‌لیست اولین اجرا

- [ ] تب muse.ai باز است.
- [ ] لیست مجاز حداقل یک ریپو دارد.
- [ ] Dry run به‌قدر کافی روشن بوده که کارت‌های واقعی در لاگ دیده شوند.
- [ ] پیل پایین-راست صفحه می‌گوید **Muse Review** (نه *paused*، نه *dry run*).
- [ ] در **Settings → Allow-list → Parser playground** برای یک کارت واقعی، پیام «Would click Allow» دیده می‌شود.

اگر playground برای متنی که از کارت واقعی کپی کرده‌ای می‌گوید «Could not read a permission prompt»، یعنی muse.ai جمله‌بندی‌اش را عوض کرده. دو راه داری: regex را در **Settings → Advanced** ویرایش کن، یا با دکمهٔ **Capture open review card** مارک‌آپ کارت را بردار و برای اصلاح دقیق بفرست.

</div>

<div dir="rtl" align="right">

## ۵. تشخیص چطور کار می‌کند (و چرا شکننده نیست)

muse.ai یک اپ React با کلاس‌های هش‌شده است. برای همین افزونه **هیچ اتکایی به سلکتور CSS ندارد** و از متن کار می‌کند:

۱. یک text node پیدا می‌کند که جملهٔ پرامپت را دارد.
۲. از آن بالا می‌رود تا نزدیک‌ترین والدی که هم دکمهٔ **Allow** و هم **Deny** را در خود دارد — آن والد یعنی «کارت».
۳. از متن رندرشده‌اش `Repository`، `Repository owner` و `File path` را می‌خواند.
۴. تصمیم می‌گیرد. فقط اگر ریپو در لیست مجاز باشد کلیک می‌کند.

یعنی تا وقتی **کلمات** عوض نشوند، تغییر ظاهر چیزی را نمی‌شکند. اگر کلمات عوض شوند، تنها جایی که باید دست بزنی تب **Advanced** است — نه کد.

</div>

<div dir="rtl" align="right">

## ۶. لاگ

در `chrome.storage.local` ذخیره می‌شود، پیش‌فرض حداکثر ۵۰۰۰ رکورد. هر رکورد: زمان، نوع رخداد، سرویس، ریپو، نام تسک، مسیر فایل و دلیل.

**Settings → Log** آن را با جست‌وجو و فیلتر نشان می‌دهد.

**Export .txt** یک فایل tab-separated می‌دهد که راحت در Excel یا `grep` باز می‌شود:

```
2026-12-04T08:35:12.418Z	APPROVED	github	saeidsm/raw-sam-memory	src=auto	file=agent-bus/...	task="Agent Bus Mailbox Watch"
```

**Export .json** رکوردهای کامل را می‌دهد.

</div>

<div dir="rtl" align="right">

## ۷. پل محلی — سپردن کار به تب از ایجنت‌های دیگر

اختیاری است و پیش‌فرض خاموش. کاری که می‌کند این است:

```
تب مرورگر (muse.ai)  ←→  افزونه  ←→  127.0.0.1:8787  ←→  MCP / HTTP
```

**گام ۱ — نصب یک‌باره (۳۰ ثانیه):**

افزونهٔ مرورگر نمی‌تواند خودش پورت باز کند، برای همین یک هِلپر کوچک باید یک بار در کروم ثبت شود. بعد از آن، دکمهٔ داخل افزونه سرور را روشن و خاموش می‌کند.

ویندوز — دوبار کلیک:

```
native\setup.bat
```

مک / لینوکس:

```bash
python3 native/install_native.py
```

بعد افزونه را از `chrome://extensions` یک بار reload کن.

در manifest فیلد `key` وجود ندارد، چون استور خودش کلید می‌دهد و کلید ناهمخوان باعث خطای آپلود می‌شود. یعنی شناسهٔ افزونه از سورس قابل استخراج نیست: آن را از `chrome://extensions` بردار و صریح بده.

نسخهٔ منتشرشده شناسهٔ جداگانه‌ای دارد، پس هر دو را ثبت کن:

```bash
python native/install_native.py --extension-id <store-id>,<unpacked-id>
```

**گام ۲ — از داخل خود افزونه روشنش کن:** آیکون افزونه در نوار ابزار را بزن و **Start** را فشار بده — یا Settings → Local bridge → **Start**. نقطهٔ وضعیت سبز می‌شود و URL و توکن خودشان پر می‌شوند. سرور detached اجرا می‌شود، پس با بستن کروم هم خاموش نمی‌شود. برای خاموش کردن **Stop** را بزن.

**گام ۳ — از ترمینال:**

```bash
python bridge/muse_bridge.py --status
python bridge/muse_bridge.py --call get_state
python bridge/muse_bridge.py --call approve --repo raw-sam-memory
python bridge/muse_bridge.py --call send_message --text "گزارش شبانه را اجرا کن"
```

**گام ۴ — Claude Desktop:** در `claude_desktop_config.json` اضافه کن:

```json
{
  "mcpServers": {
    "muse-review": {
      "command": "python",
      "args": ["C:/path/to/muse-review/bridge/mcp_server.py"]
    }
  }
}
```

بعد Claude Desktop ری‌استارت کن. نُه ابزار اضافه می‌شود: `muse_status`، `muse_pending_reviews`، `muse_open_review`، `muse_approve`، `muse_approve_next`، `muse_deny`، `muse_send_message`، `muse_transcript`، `muse_log`.

**گام ۵ — ChatGPT و هر چیز دیگری که HTTP می‌فهمد:**

```
POST http://127.0.0.1:8787/call
Authorization: Bearer <token>
{"cmd": "approve", "params": {"repo": "raw-sam-memory"}, "timeout": 30}
```

**نکتهٔ مهم:** به ایجنت‌ها `approve_next` بده، نه `approve`. `approve_next` فقط چیزی را تأیید می‌کند که از قبل در لیست مجاز تو بوده — یعنی ایجنت نمی‌تواند از خودش اختیار بسازد.

</div>

<div dir="rtl" align="right">

## ۸. دستورهای پل

| دستور | پارامتر | کار |
| --- | --- | --- |
| `get_state` | — | لیست درخواست‌های روی صفحه + وضعیت |
| `open_review` | — | کلیک روی Review بنر |
| `approve` | `repo?` | کلیک روی Allow کارت مطابق |
| `approve_next` | — | کلیک روی Allow اولین کارت مجاز |
| `deny` | `repo?` | کلیک روی Deny کارت مطابق |
| `send_message` | `text` | تایپ در کامپوزر Muse و ارسال |
| `get_transcript` | `limit?` | خواندن تقریبی مکالمه |
| `set_enabled` | `value` | توقف / ادامهٔ افزونه |

</div>

<div dir="rtl" align="right">

## ۹. دسترسی‌ها و دلیلشان

| دسترسی | چرا |
| --- | --- |
| `storage` | تنظیمات و لاگ. |
| `alarms` | پول کردن پل محلی وقتی service worker خواب است. |
| `nativeMessaging` | اجازهٔ روشن/خاموش کردن پل از خود صفحهٔ تنظیمات. هاست فقط برای همین شناسهٔ افزونه ثبت می‌شود. |
| `host_permissions: muse.ai` | افزونه فقط همان‌جا اجرا می‌شود. همین هم اجازه می‌دهد `chrome.tabs.query({url})` تب‌های muse.ai را پیدا کند، پس نیازی به دسترسی `tabs` نیست. |
| `host_permissions: 127.0.0.1` | پل محلی اختیاری. تا روشنش نکنی استفاده نمی‌شود. |

بدون `tabs`، بدون `webRequest`، بدون `cookies`، بدون `scripting`، بدون `activeTab`، بدون `localhost`، بدون `<all_urls>`. خواندن کارت با پیام به content scriptی انجام می‌شود که از قبل روی muse.ai در حال اجراست، نه با تزریق کد به صفحه.

</div>

<div dir="rtl" align="right">

## ۱۰. عیب‌یابی

**روی muse.ai هیچ اتفاقی نمی‌افتد.** پیل پایین-راست را ببین. اگر نیست، تب را reload کن. اگر نوشته *paused*، افزونه خاموش است.

**Review زده می‌شود ولی Allow هرگز.** یا ریپو در لیست مجاز نیست، یا `Repository` خوانده نشده. **Settings → Log** را باز کن و دنبال رخدادهای `skipped` با دلیل `repo_not_whitelisted` یا `unparsed_prompt` بگرد.

**نام ریپو اشتباه خوانده می‌شود.** متن کارت را در **Parser playground** بچسبان؛ همان پارسر واقعی صفحه اجرا می‌شود و همهٔ فیلدها را نشان می‌دهد.

**چیزی را تأیید کرد که نمی‌خواستی.** فوراً کلید اصلی را خاموش کن، بعد لیست مجاز را ببین. ورودی بدون اسلش (`my-repo`) با آن نام زیر **هر مالکی** جور می‌شود؛ برای قفل کردن مالک از `owner/my-repo` استفاده کن.

</div>

<div dir="rtl" align="right">

## ۱۱. ساختار پروژه

```
muse-review/
├── manifest.json
├── icons/
├── src/
│   ├── common/config.js               تنظیمات، تطبیق لیست مجاز، پارسر کارت
│   ├── content/content.js             تشخیص، کلیک، پیل روی صفحه
│   ├── background/service-worker.js   لاگ، badge، پول پل
│   ├── popup/                         رابط نوار ابزار
│   └── options/                       تنظیمات، لاگ، playground
├── bridge/
│   ├── muse_bridge.py                 سرور HTTP محلی (فقط stdlib)
│   └── mcp_server.py                  سرور MCP برای Claude Desktop (فقط stdlib)
└── native/
    ├── muse_host.py                   هاست Native Messaging (کنترل start/stop)
    ├── install_native.py              ثبت هاست در کروم
    └── setup.bat                      نصب یک‌کلیکی برای ویندوز
```

`src/common/config.js` هم پارسر را دارد هم تطبیق لیست مجاز را، و هر چهار مصرف‌کننده (content script، service worker، popup، options) همان را لود می‌کنند. این عمدی است: playground و صفحهٔ واقعی هرگز نمی‌توانند با هم اختلاف پیدا کنند.

هیچ مرحلهٔ build ندارد. ویرایش کن، افزونه را reload کن.

</div>

<div dir="rtl" align="right">

## ۱۲. مجوز

MIT. فایل `LICENSE` را ببین.

</div>
