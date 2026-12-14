/* ==========================================================================
   مرسى | MARSA — online data layer (Supabase, STAGING)  →  window.MarsaApi
   --------------------------------------------------------------------------
   Load order:  config.js → i18n.js → main.js → supa.js → [assets/i18n/<page>.js] → <page>.js
                (plain <script defer>)

   * Online  when window.MARSA_CONFIG has supabaseUrl + supabaseAnonKey:
     supabase-js v2 (UMD, pinned 2.45.4) is injected on demand from assets/vendor/ (same origin, SRI).
   * Demo    otherwise: nothing is loaded from the network; the public calls
     fall back to the existing localStorage behaviour (marsa_requests,
     marsa_messages) and every staff/portal call returns MRS_DEMO_MODE
     (except the OCR extractions, which fall back to marsa_extractions).

   EVERY method returns a Promise of { data, error } and never throws.
   error = { code: 'MRS_…' | pg code, field, message (Arabic), raw }.
   User-facing strings live in MarsaApi.i18n.ar; when MarsaI18n carries
   'err.<CODE>' for the current language that text is preferred.
   Idempotent calls (G2.13) retry with the same key and may end with
   MRS_UNKNOWN_RESULT (see idemRpc); their result also carries idemKey.
   ========================================================================== */
(function () {
  'use strict';

  // supabase-js 2.45.4 UMD, hosted with the site (PDPL: no third-party CDN on every page). Copied unchanged
  // from the npm tarball (registry integrity sha512-E5p8/zOLaQ3a…); 591.supabase.js is its lazy ws chunk.
  // Resolved next to this file so any page depth works; the hash is checked by the browser (SRI).
  var SUPABASE_UMD = (function () {
    var me = document.currentScript && document.currentScript.src;
    return (me ? me.replace(/assets\/js\/supa\.js(?:[?#].*)?$/, '') : '') + 'assets/vendor/supabase-js-2.45.4/supabase.js';
  })();
  var SUPABASE_UMD_SRI = 'sha384-0w2KAL2YHP6wKOkUDzkCDGgVvfmHnj02DHeQ6XcHOgTfFsGyonKOpShMH1x6nk9o';
  var cfg = window.MARSA_CONFIG || {};
  var M = window.Marsa || {};

  /* ------------------------------------------------------------------
     Strings (Arabic MSA). Keep all user-facing text here.
     ------------------------------------------------------------------ */
  var AR = {
    errors: {
      MRS_INVALID: 'قيمة غير صحيحة في حقل «{f}».',
      MRS_REQUIRED: 'حقل «{f}» مطلوب.',
      MRS_TOO_LONG: 'النص في حقل «{f}» أطول من المسموح.',
      MRS_RATE_LIMITED: 'وصلنا عدد كبير من الطلبات خلال وقت قصير. حاول مرة أخرى بعد ساعة.',
      MRS_NOT_FOUND: 'لم نعثر على بيانات مطابقة. تحقّق من الرقم المرجعي ورمز التتبع.',
      MRS_FORBIDDEN: 'لا تملك صلاحية تنفيذ هذا الإجراء.',
      MRS_AUTH_REQUIRED: 'يلزم تسجيل الدخول أولًا.',
      MRS_INTAKE_CLOSED: 'استقبال الطلبات متوقف مؤقتًا. تواصل معنا هاتفيًا.',
      MRS_BAD_TRANSITION: 'لا يمكن تغيير الحالة بهذا الشكل.',
      MRS_NOTE_REQUIRED: 'اكتب سبب الإجراء (مطلوب للتصحيح أو الرفض).',
      MRS_NEXT_ACTION_REQUIRED: 'هذا التنبيه لا يُغلق يدويًا: سجّل الإجراء التالي (ماذا، ومن، ومتى) فيُغلق وحده.',
      MRS_CONTAINERS_NOT_RETURNED: 'لا يمكن إنهاء المعاملة تشغيليًا قبل توثيق إرجاع كل الحاويات (المتبقي: {f}).',
      MRS_EVIDENCE_INVALID: 'إثبات الإرجاع يجب أن يكون «إيصال استلام فارغ» مؤكّدًا من الموظف ومرفوعًا على المعاملة نفسها.',
      MRS_APPEND_ONLY: 'هذا السجل لا يقبل التعديل أو الحذف؛ أضف تصحيحًا جديدًا بدلًا من ذلك.',
      MRS_IMMUTABLE: 'الحقل «{f}» لا يمكن تعديله مباشرة.',
      MRS_ALREADY_CONVERTED: 'تم تحويل هذا الطلب إلى معاملة من قبل.',
      MRS_BRANCH_REQUIRED: 'اختر الفرع قبل تحويل الطلب إلى معاملة.',
      MRS_BATCH_NOT_DRAFT: 'هذه الدفعة اعتُمدت أو أُلغيت ولا يمكن تعديلها.',
      MRS_DEMO_MODE: 'هذه الميزة تعمل في النسخة المتصلة فقط. الموقع الآن في وضع نسخة العرض التجريبية (بيانات محلية على جهازك).',
      MRS_NETWORK: 'تعذّر الاتصال بالخادم. تحقّق من اتصالك بالإنترنت ثم حاول مرة أخرى.',
      MRS_CONFIG: 'إعدادات الاتصال غير صحيحة. راجع ملف assets/js/config.js.',
      MRS_LOCAL_SAVE: 'تعذّر الحفظ على هذا الجهاز. فعّل التخزين المحلي ثم حاول مرة أخرى.',
      MRS_UPLOAD: 'تعذّر رفع الملف. حاول مرة أخرى.',
      MRS_FILE_TOO_LARGE: 'حجم الملف أكبر من 25 ميغابايت.',
      // organisation logo (20261202000100): PNG / JPEG / WEBP, 1 MB at most
      MRS_LOGO_TYPE: 'صيغة الشعار غير مدعومة. استخدم صورة PNG أو JPG أو WEBP.',
      MRS_LOGO_TOO_LARGE: 'حجم الشعار أكبر من 1 ميغابايت.',
      // the 12-hour session cap (MARSA_CONFIG.sessionMaxHours)
      MRS_SESSION_EXPIRED: 'انتهت مدة الجلسة. سجّل الدخول مرة أخرى.',
      MRS_EXTRACTION_DUPLICATE: 'هذا الملف محفوظ من قبل في المستندات المقروءة (للمعاملة نفسها). افتحه من «السجل» بدلًا من حفظه مرة أخرى.',
      MRS_EXTRACTION_VOIDED: 'هذا السجل مُلغى ولا يمكن تعديله.',
      MRS_EXTRACTION_ATTACHED: 'ربط السجل بمعاملة أو بمستند لا يمكن تغييره بعد تعيينه.',
      // AI document reading (20261114000100 + Edge Function ai-extract)
      MRS_AI_DISABLED: 'القراءة بالذكاء الاصطناعي غير مفعّلة لهذه المؤسسة. يفعّلها مدير المؤسسة من «المؤسسة» في لوحة الموظفين.',
      MRS_AI_DAILY_CAP: 'وصلت المؤسسة إلى الحد اليومي للقراءة بالذكاء الاصطناعي. حاول غدًا أو اطلب من مدير المؤسسة رفع الحد.',
      MRS_AI_BUDGET: 'بلغت تكلفة القراءة بالذكاء الاصطناعي ميزانية هذا الشهر. اطلب من مدير المؤسسة رفع الميزانية.',
      MRS_AI_REFUSED: 'رفض نموذج الذكاء الاصطناعي قراءة هذا المستند. استخدم القراءة داخل المتصفح (Tesseract) بدلًا منه.',
      MRS_AI_TRUNCATED: 'المستند أطول من أن يُقرأ كاملًا في طلب واحد. قسّم ملف PDF أو ارفع الصفحات المهمة فقط.',
      MRS_AI_TOO_LARGE: 'الملف أكبر من حد القراءة بالذكاء الاصطناعي: 5 ميغابايت للصورة و10 ميغابايت لملف PDF.',
      MRS_AI_UNSUPPORTED: 'صيغة الملف غير مدعومة للقراءة بالذكاء الاصطناعي. استخدم JPG أو PNG أو WEBP أو GIF أو PDF.',
      MRS_AI_UNAVAILABLE: 'خدمة القراءة بالذكاء الاصطناعي غير متاحة الآن. حاول لاحقًا أو استخدم القراءة داخل المتصفح.',
      MRS_AI_FAILED: 'تعذّرت القراءة بالذكاء الاصطناعي. حاول مرة أخرى أو استخدم القراءة داخل المتصفح.',
      MRS_AI_KEY_REJECTED: 'مفتاح الذكاء الاصطناعي مرفوض من الشركة المزوّدة. أبلغ مدير المنصة ليستبدله من «مفاتيح الذكاء الاصطناعي»، واستخدم القراءة داخل المتصفح الآن.',
      // document matching (20261116000100): invoice ↔ B/L ↔ customs declaration
      MRS_MATCH_DOC_KIND: 'المستند المحفوظ في خانة «{f}» ليس من النوع المطلوب (فاتورة تجارية، بوليصة شحن، بيان جمركي، بيان التعبئة). تحقّق من نوع المستند ثم أعد القراءة.',
      MRS_MATCH_DOC_VOIDED: 'قراءة «{f}» مُلغاة، فلا يمكن حفظ المطابقة عليها. اقرأ المستند من جديد ثم احفظ.',
      MRS_MATCH_VOIDED: 'هذه المطابقة مُلغاة ولا يمكن مراجعتها أو تعديلها.',
      MRS_EXPIRED: 'انتهت صلاحية هذا الرابط أو الدعوة. اطلب دعوة جديدة.',
      MRS_EMAIL_MISMATCH: 'هذه الدعوة موجّهة إلى بريد إلكتروني آخر. سجّل الدخول بالبريد المدعو نفسه.',
      MRS_EMAIL_UNCONFIRMED: 'يلزم تأكيد بريدك الإلكتروني أولًا من الرسالة المرسلة إليك، ثم أعد المحاولة.',
      MRS_IDEMPOTENCY_CONFLICT: 'تعذّر تكرار العملية بالمفتاح نفسه لأن البيانات تغيّرت أو انتهت مهلته. حدّث الصفحة وتحقّق مما حُفظ قبل المحاولة من جديد.',
      MRS_IN_PROGRESS: 'العملية نفسها ما زالت قيد التنفيذ. انتظر قليلًا ثم تحقّق من النتيجة.',
      MRS_UNKNOWN_RESULT: 'لم نتمكن من تأكيد نتيجة العملية بسبب انقطاع الاتصال. إعادة المحاولة آمنة ولن تُنشئ نسخة مكرّرة.',
      MRS_TIMEOUT: 'استغرق الخادم وقتًا أطول من المعتاد. حاول مرة أخرى.',
      MRS_DOCS_MISSING: 'لا يمكن الانتقال إلى هذه المرحلة قبل استكمال المستندات المطلوبة لها ({f}). ارفعها وصنّفها، أو تجاوز القاعدة بصلاحية مدير مع ذكر السبب.',
      // legacy step 2 (20261118000100): duplicate transaction / appointment guards
      MRS_DUPLICATE_TX: 'توجد معاملة مسجلة مسبقًا بنفس رقم البوليصة ونفس الوحدة (حاوية أو شاسيه). افتح المعاملة الموجودة بدلًا من تكرارها.',
      MRS_DUPLICATE_APPOINTMENT: 'يوجد موعد مطابق مسجل مسبقًا لنفس الحاوية ورقم الموعد وتاريخ/وقت الموعد.',
      // legacy step 3 (20261119000100): shipment document batches
      MRS_DOC_WRONG_SLOT: 'المستند مرفوع في الخانة الخطأ: محتواه لا يطابق نوع الخانة ({f}). اختر الخانة الصحيحة ثم أعد القراءة.',
      MRS_DOC_IN_OTHER_BATCH: 'هذا المستند المقروء مضاف إلى حزمة مستندات أخرى مفتوحة أو معتمدة. افتح تلك الحزمة أو أزله منها أولًا.',
      MRS_DOC_BATCH_STATE: 'حالة حزمة المستندات لا تسمح بهذا الإجراء ({f}). المعتمدة لا تُعدَّل ولا تُحذف، والمتجاهلة أو المؤرشفة لا تُعتمد.',
      MRS_DOC_BATCH_STALE: 'عدّل شخص آخر هذه المسودة بعد فتحك لها. أعد تحميلها ثم راجع التغييرات قبل الحفظ أو الاعتماد.',
      MRS_CLIENT_ALIAS_CONFLICT: 'هذا الاسم معتمد مسبقًا كاسم بديل لعميل آخر. اختر ذلك العميل، أو راجع الأسماء البديلة في دليل العملاء.',
      // legacy step 4 (20261120000100): customs declaration approval
      MRS_DECL_STALE: 'تغيّرت المعاملة أو قراءة البيان بعد فتحك للمراجعة. أعد تحميل المراجعة ثم تحقق من القيم قبل الاعتماد.',
      MRS_DECL_BL_MISMATCH: 'رقم البوليصة في البيان لا يطابق بوليصة المعاملة. راجع الرقم، أو أكد صراحةً أن البيان يخص هذه المعاملة (يبقى رقم البوليصة الأصلي دون تغيير).',
      MRS_DECL_NUMBER_CONFLICT: 'للمعاملة بيان جمركي نشط برقم آخر. ألغِ البيان الحالي أو استبدله أولًا ثم اعتمد القراءة.',
      // 20261127000100: draft transaction + approval
      MRS_TX_NOT_DRAFT: 'هذه المعاملة ليست مسودة (اعتُمدت من قبل أو أُنشئت معاملةً عادية)، فلا تحتاج إلى اعتماد.',
      MRS_TX_MATCH_MISMATCH: 'نتيجة المطابقة فيها اختلافات أو بيانات ناقصة ({f}). راجعها، ثم أكّد الاعتماد واكتب ملاحظة تشرح السبب.',
      // 20261128000100: empty-return extension request to the shipping agent
      MRS_RX_EXISTS: 'يوجد طلب تمديد مفتوح (جاهز أو مُرسَل) لهذا الوكيل أو لإحدى هذه الحاويات. افتحه وأكمله أو ألغِه بدل إنشاء طلب جديد.',
      MRS_DECL_ALREADY_APPROVED: 'اعتُمدت قراءة البيان هذه من قبل. لتعديل البيان استخدم «تصحيح البيان» في المعاملة.',
      // legacy step 5 (20261121000100): appointment card drafts, empty-return proofs, TASTO carrier order
      MRS_APPT_DRAFT_EXISTS: 'للمعاملة مسودة بطاقات مواعيد مفتوحة. افتحها واستكملها بدل إنشاء مسودة جديدة (لا حاجة لإعادة القراءة).',
      MRS_APPT_DRAFT_CLOSED: 'مسودة المواعيد مغلقة ({f}) ولا تقبل التعديل أو الاعتماد.',
      MRS_APPT_DRAFT_APPROVED: 'اعتُمدت بطاقات من هذه المسودة، فلا يمكن إلغاؤها أو نقلها إلى معاملة أخرى.',
      MRS_APPT_DRAFT_STALE: 'عدّل شخص آخر مسودة المواعيد بعد فتحك لها. أعد تحميلها ثم راجع التعديلات.',
      MRS_APPT_DRAFT_LIMIT: 'تجاوزت حد المسودة ({f}): 20 بطاقة و25 ميغابايت لكل معاملة كحد أقصى.',
      MRS_APPT_CARD_DUPLICATE: 'بطاقة الموعد هذه مقروءة من قبل ({f}): معتمدة في حركة قائمة، أو بانتظار الاعتماد في مسودة معاملة أخرى (يمكن نقل تلك المسودة إلى هنا).',
      MRS_APPT_CONTAINER_NOT_IN_TX: 'رقم الحاوية في البطاقة ليس من حاويات هذه المعاملة ({f}). اختر حاوية المعاملة أو أضفها قبل الاعتماد.',
      MRS_STORAGE_UNPAID: 'لا يُحجز الموعد قبل سداد فاتورة الأرضيات للحاوية {f}. سجّل السداد في قسم «الأرضيات» بصفحة المعاملة، أو اطلب موافقة المسؤول.',
      MRS_APPT_PARTY_REQUIRED: 'حدد جهة النقل للبطاقة (مورد أو شركة نقل أو مباشر) واسمها قبل الاعتماد.',
      MRS_DATETIME_REQUIRED: 'أدخل التاريخ والوقت معًا ({f}): التاريخ وحده لا يكفي.',
      MRS_EMPTY_RETURN_CLOSED: 'إثبات إعادة الفارغ هذا مغلق ({f}): المعتمد لا يُعتمد مرة أخرى، والملغى لا يُعدَّل.',
      MRS_EMPTY_RETURN_LOCKED: 'لا يمكن إلغاء آخر إثبات إعادة للحاوية بعد انتهاء المعاملة تشغيليًا ({f}). صحّح المرحلة أولًا.',
      MRS_EMPTY_RETURN_FILE: 'ملف إثبات إعادة الفارغ غير مقبول ({f}): صورة أو PDF بحد أقصى 8 ميغابايت.',
      MRS_TASTO_INVALID: 'رقم أمر النقل يجب أن يبدأ بـ TASTO ثم أرقام فقط، مثل TASTO2026111000001.',
      MRS_TASTO_TAKEN: 'رقم أمر النقل مسجل مسبقًا في معاملة أخرى ({f}).',
      MRS_TASTO_STAGE: 'لا يمكن تسجيل أمر نقل لشركة قبل انتهاء المعاملة جمركيًا (المرحلة الحالية: {f}).',
      MRS_AI_WRONG_DOCUMENT: 'المستند المرفوع ليس من النوع المطلوب ({f}). إن كان فاتورة موعد فارفع بطاقة الموعد نفسها، وإن لم يكن إيصال استلام الحاوية الفارغة في الساحة (EIR الإرجاع) فارفع هذا الإيصال.',
      // legacy step 6 (20261122000100): the payment register and the client custody
      MRS_PAY_REF_TAKEN: 'المرجع ({f}) مسجل سابقًا في سداد آخر ({x}). راجع السداد السابق قبل المتابعة.',
      MRS_PAY_REF_METHOD: 'الحقل ({f}) لا يخص طريقة السداد المختارة. امسحه أو غيّر طريقة السداد.',
      MRS_PAY_REFERENCE: 'صيغة ({f}) غير صحيحة: رقم السداد أرقام فقط، والمرجع البنكي حروف إنجليزية وأرقام وشرطة بين الأجزاء، ورقم الإيصال حتى 100 حرف.',
      MRS_PAY_FUNDING: 'مصدر التمويل لا يتوافق مع طريقة السداد ({f}).',
      MRS_PAY_ALLOCATION: 'توزيع السداد غير صحيح ({f}).',
      MRS_PAY_DOCUMENT: 'مرفقات السداد غير مقبولة ({f}).',
      MRS_PAY_INVOICE_TAKEN: 'الفاتورة نفسها من الجهة نفسها مسجلة في سداد آخر ({x}). لا يمكن حفظ الفاتورة مرتين.',
      MRS_CONFIRM_INVOICE_REUSE: 'رقم الفاتورة مستخدم سابقًا لجهة أخرى ({x}). إن كانت هذه الفاتورة صادرة فعلًا من جهة مختلفة فأكّد المتابعة.',
      MRS_PAY_LOCKED: 'لا يمكن إلغاء هذا السداد أو تعديله ({f}).',
      // 20261218000100: the fee invoices of a transaction
      MRS_FEE_INVOICE_TAKEN: 'فاتورة السداد نفسها من الجهة نفسها مسجلة في معاملة أخرى ({x}). لا تُسجَّل الفاتورة مرتين.',
      MRS_FEE_LINKED: 'فاتورة السداد مرتبطة بسداد محفوظ في «السدادات والمصروفات». ألغِ ذلك السداد أولًا إن كان خطأ.',
      MRS_STALE: 'عدّل شخص آخر هذه البيانات بعد فتحك لها. أعد تحميلها ثم راجع التغييرات قبل الحفظ.',
      MRS_CUSTODY_NEGATIVE: 'لا يمكن أن يصبح رصيد عهدة العميل سالبًا. الرصيد الحالي {x} ريال.',
      MRS_CUSTODY_LINK: 'ربط حركة العهدة غير صحيح ({f}).',
      // legacy step 7 (20261123000100): Daftra alignment
      MRS_DAFTRA_ACCOUNT_NOT_KSA: 'حساب دفترة ليس حسابًا سعوديًا ({f}): يجب أن تكون العملة الريال السعودي والدولة السعودية وضريبة 15 % مفعّلة. لم يُرسل شيء؛ يحوّل المالك الحساب ثم يعيد فحص الاتصال.',
      MRS_DAFTRA_UNMAPPED: 'بنود خدمة بلا كود صنف دفترة معتمد: {x}. اضبط كود الصنف وطابقه وأكّده في «الربط المحاسبي» ({brand} لا ينشئ أصنافًا في دفترة).',
      MRS_DAFTRA_CUSTOM_REQUIRED: 'حقول دفترة الإضافية المطلوبة ناقصة في المعاملة: {x}. أكمل البيانات ثم أعد المحاولة؛ لم يُرسل شيء.',
      MRS_DAFTRA_DRAFT_LOCKED: 'مسودة دفترة لهذه الفاتورة موجودة، وتعديل المسودات القائمة غير مسموح. نفّذ التغييرات يدويًا في دفترة كما في بند «تعديل يدوي مطلوب»، ثم أكّد التنفيذ.',
      MRS_DAFTRA_CLIENT_CONFLICT: 'عميل فاتورة دفترة يختلف عن عميل المعاملة المربوط بدفترة؛ الربط مرفوض.',
      MRS_DAFTRA_PURCHASE_DISABLED: 'مسودات فواتير المشتريات للنقلات غير مفعّلة لهذه المؤسسة.',
      MRS_DAFTRA_CONFIRM_MISMATCH: 'رقم الفاتورة المُدخل للتأكيد لا يطابق رقم فاتورة دفترة المعروضة. تحقق من الرقم ثم أعد الإدخال.',
      MRS_DAFTRA_IMPORT: 'بيانات الاستيراد غير مقبولة ({f}).',
      // legacy step 9 (20261125000100): the legacy data import
      MRS_LI_STATE: 'لا يمكن تنفيذ هذا الإجراء في حالة دفعة الاستيراد الحالية ({f}).',
      MRS_LI_LIMIT: 'تجاوز حدود الاستيراد ({f}): حتى 20 ملفًا بحجم 10 م.ب لكل ملف، و500 صف في كل إرسال، و50000 صف في الدفعة.',
      MRS_LI_BUSY: 'عملية أخرى على دفعة الاستيراد هذه قيد التنفيذ. انتظر قليلًا ثم أعد المحاولة؛ لا يتكرر شيء.',
      MRS_LI_VOID_BLOCKED: 'لا يمكن إلغاء دفعة الاستيراد: بعض ما أنشأته عُدِّل أو استُخدم بعدها. راجع القائمة المعروضة.',
      MRS_LI_PARENT: 'الصف الأب لم يُرحَّل ({f}).',
      // G4 (docs/online/G4_SPEC.md)
      MRS_OVER_ALLOCATED: 'مجموع التوزيع يتجاوز صافي البند؛ التوزيع لا يضاعف الفاتورة (المتبقي القابل للتوزيع: {f}).',
      MRS_OVERPAID: 'المبلغ يتجاوز المتبقي من الإجمالي (المتبقي: {f}).',
      // G6a (client-side only: the export checks of assets/js/rpt/export.js)
      MRS_EXPORT: 'تعذّر إنشاء ملف التصدير. أعد المحاولة.',
      // G7 subscriptions & plan limits (docs/online/G7_SPEC.md §Errors); {f} = AR.planLabels label, never the raw key
      MRS_PLAN_LIMIT: 'وصلت المؤسسة إلى حد الباقة ({f}). لم يُحفظ شيء. تواصل مع إدارة المنصة لترقية الباقة.',
      MRS_PLAN_INACTIVE: 'اشتراك المؤسسة غير نشط ({f}). يمكنك الاطلاع على البيانات، ولا يمكن إنشاء سجلات جديدة.',
      DUPLICATE: 'هذا السجل موجود من قبل (تكرار). إن كان ملفًا فقد رُفع سابقًا.',
      FK: 'مرجع غير صالح أو لا يخص مؤسستك.',
      CHECK: 'بعض القيم غير صحيحة.',
      RLS: 'لا تملك صلاحية تنفيذ هذا الإجراء.',
      AUTH_INVALID: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
      AUTH_UNCONFIRMED: 'يلزم تأكيد البريد الإلكتروني أولًا من الرسالة المرسلة إليك.',
      AUTH_EXISTS: 'هذا البريد الإلكتروني مسجّل من قبل.',
      AUTH_WEAK: 'كلمة المرور ضعيفة. استخدم 8 أحرف على الأقل تجمع حروفًا وأرقامًا.',
      AUTH_RATE: 'محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.',
      AUTH_OTP_INVALID: 'الرمز غير صحيح أو انتهت صلاحيته.',
      // MFA (docs/online/MFA_SPEC.md §6)
      MRS_MFA_REQUIRED: 'هذا الإجراء يتطلب التحقق بخطوتين. أكمل التحقق ثم حاول مرة أخرى.',
      MFA_INVALID_CODE: 'الرمز غير صحيح أو انتهت صلاحيته. أدخل الرمز الحالي من التطبيق.',
      MFA_AAL2_REQUIRED: 'أدخل رمز التحقق أولًا.',
      UNKNOWN: 'حدث خطأ غير متوقع. حاول مرة أخرى.'
    },
    fields: {
      // legacy step 6 (20261122000100): the payment register and the custody
      sadad_number: 'رقم السداد', bank_reference: 'الرقم المرجعي البنكي', receipt_no: 'رقم الإيصال / السند / العملية',
      paying_account: 'البنك / الحساب المسدد منه', payer_name: 'الجهة الدافعة', beneficiary_party_id: 'الجهة المستفيدة (مصدرة الفاتورة)',
      funding_source: 'مصدر التمويل', service_item: 'بند الخدمة', paid_amount: 'مبلغ السداد', claim_no: 'رقم الفاتورة أو المطالبة',
      internal_invoice_no: 'الرقم الداخلي للفاتورة', payment_proof: 'إثبات السداد', payment_reference: 'مرجع السداد أو ملف إثباته',
      movement_type: 'نوع الحركة المالية', pattern: 'نمط السداد', allocations: 'التوزيعات', entry_date: 'تاريخ الحركة',
      disbursement_id: 'السداد المرتبط', charge_client: 'تحميل المبلغ على العميل', invoice_vat_amount: 'ضريبة الفاتورة',
      invoice_total: 'إجمالي الفاتورة', expected_amount: 'المبلغ المطلوب', payment: 'السداد', custody_entry: 'حركة العهدة',
      payment_document: 'مرفق السداد', invoice_number_dup: 'رقم الفاتورة',
      // document matching (20261116000100)
      invoice_extraction_id: 'الفاتورة التجارية', bl_extraction_id: 'بوليصة الشحن', declaration_extraction_id: 'البيان الجمركي',
      packing_extraction_id: 'بيان التعبئة',
      reviewed_rows: 'الحقول المراجَعة', engine_version: 'إصدار المطابقة', overall: 'النتيجة العامة', counts: 'عدد النتائج',
      rows: 'حقول المطابقة', document_match: 'المطابقة',
      fullName: 'الاسم الكامل', company: 'اسم الشركة', phone: 'رقم الجوال', email: 'البريد الإلكتروني',
      clientType: 'نوع العميل', taxId: 'الرقم الضريبي', crNumber: 'السجل التجاري', contactPref: 'طريقة التواصل',
      direction: 'نوع العملية', service: 'الخدمة', mode: 'وسيلة الشحن', country: 'البلد', port: 'المنفذ',
      goods: 'وصف البضاعة', hsCode: 'رمز HS', declarationNo: 'رقم البيان', currency: 'العملة', value: 'القيمة',
      weight: 'الوزن', containerType: 'نوع الحاوية', containerNumbers: 'أرقام الحاويات', count: 'العدد',
      blNumber: 'رقم البوليصة', shippingLine: 'الخط الملاحي', eta: 'تاريخ الوصول', documents: 'المستندات',
      calc: 'التقدير', terms: 'الإقرار والشروط', payload: 'البيانات', name: 'الاسم', subject: 'الموضوع',
      message: 'الرسالة', preferred: 'طريقة التواصل المفضلة', consent: 'الموافقة', reference: 'الرقم المرجعي',
      note: 'الملاحظة', status: 'الحالة', branch: 'الفرع', client: 'العميل', role: 'الصلاحية',
      supersedes_id: 'النسخة السابقة', evidence_document_id: 'مستند الإثبات',
      empty_return_receipt_required: 'إيصال استلام الفارغ', operational_status: 'الحالة التشغيلية',
      financial_status: 'الحالة المالية', raw: 'القيمة الأصلية', row_status: 'حالة الصف', same_status: 'الحالة',
      raw_text: 'النص المستخرج', extracted_fields: 'البيانات المستخرجة', reviewed_fields: 'البيانات بعد المراجعة',
      line_items: 'البنود', review_status: 'حالة المراجعة', review_note: 'ملاحظة المراجعة', doc_type: 'نوع المستند',
      source_name: 'اسم الملف', source_sha256: 'بصمة الملف', transaction_id: 'المعاملة', document_id: 'المستند الأصلي',
      void_reason: 'سبب الإلغاء',
      // 20261128000100: extension request
      container_ids: 'الحاويات', return_deadline: 'موعد إرجاع الفارغ', bl_id: 'البوليصة (لأكثر من وكيل ملاحي)', agent_party_id: 'الوكيل الملاحي',
      to_address: 'بريد الوكيل الملاحي', requested_days: 'عدد أيام التمديد', requested_until: 'تاريخ التمديد المطلوب', decided_until: 'تاريخ المهلة الجديد',
      outcome: 'النتيجة', placeholder: 'متغير في نص الرسالة', empty_return_rule: 'قاعدة مهلة الإرجاع', msg_thread_id: 'محادثة البريد',
      slug: 'المعرّف المختصر', name_ar: 'الاسم بالعربية', name_en: 'الاسم بالإنجليزية', ref_prefix: 'بادئة الأرقام المرجعية',
      default_locale: 'اللغة الافتراضية', admin_email: 'بريد مدير المؤسسة', code: 'رمز الفرع', city: 'المدينة',
      is_active: 'التفعيل', public_intake_enabled: 'استقبال الطلبات العامة', brand_color: 'لون الهوية',
      contact_phone: 'هاتف التواصل', contact_email: 'بريد التواصل', address_ar: 'العنوان بالعربية',
      address_en: 'العنوان بالإنجليزية', logo_path: 'الشعار', whatsapp: 'الواتساب', hours_ar: 'مواعيد العمل بالعربية', hours_en: 'مواعيد العمل بالإنجليزية', about_ar: 'نبذة المكتب بالعربية', about_en: 'نبذة المكتب بالإنجليزية', settings: 'الإعدادات', organization: 'المؤسسة',
      branch_id: 'الفرع', client_id: 'العميل', invitation: 'الدعوة', token: 'رمز الدعوة', last_branch: 'آخر فرع مفعّل',
      slug_taken: 'المعرّف المختصر (مستخدم لمؤسسة أخرى)', membership: 'العضوية', filters: 'عوامل التصفية', locale: 'اللغة', idempotencyKey: 'مفتاح العملية',
      // G3 detail codes / fields
      declaration_no: 'رقم البيان الجمركي', declaration_type: 'نوع البيان', declaration_date: 'تاريخ البيان',
      declaration_no_taken: 'رقم البيان (مسجّل لمعاملة أخرى في المؤسسة)', declaration_no_cancelled: 'رقم البيان (ملغى؛ يُستخدم فقط كبديل صريح)',
      bl_number: 'رقم البوليصة', bl_number_taken: 'رقم البوليصة (مسجّل من قبل بالنوع نفسه)', bl_type: 'نوع البوليصة', bl: 'البوليصة',
      alias: 'الاسم البديل', alias_taken: 'الاسم البديل (مستخدم لعميل آخر)', carrier_id: 'الناقل', shipping_agent_id: 'الوكيل الملاحي',
      driver_name: 'اسم السائق', driver_phone: 'رقم جوال السائق', truck_plate: 'رقم الشاحنة', movement_status: 'حالة الموعد والنقل',
      destination: 'وجهة التسليم', cost_amount: 'قيمة النقل', sell_amount: 'عائد المؤسسة', delivered_at: 'وقت التسليم',
      appointment_id: 'الموعد', appointment: 'الموعد', trip: 'حركة النقل', appointment_status: 'حالة الموعد', cargo_unit_type: 'نوع وحدة الشحن',
      chassis_no: 'رقم الشاسيه', port_code: 'المنفذ الجمركي',
      terminal_party_id: 'المحطة', return_yard_party_id: 'ساحة الإرجاع', return_instruction_document_id: 'تعليمات الإرجاع', driver_id: 'السائق',
      truck_id: 'الشاحنة', container_id: 'الحاوية', container_no: 'رقم الحاوية', appointment_at: 'وقت الموعد', window_minutes: 'مدة نافذة الموعد',
      appointment_no: 'رقم الموعد', occurred_at: 'تاريخ الحدوث', at: 'وقت الحالة', leg_no: 'رقم المرحلة',
      cost: 'التكلفة وسعر البيع (لصلاحيات المالية والإدارة فقط)', cost_basis: 'أساس التكلفة', waiver: 'الإعفاء (لصلاحية مدير)',
      document_or_amount: 'مستند أو مبلغ (مطلوب لهذا النوع)', kind: 'النوع', source: 'المصدر', source_document_id: 'المستند المصدر',
      replacement: 'البيان البديل', replaces_id: 'البيان المستبدَل', use_cancel_declaration: 'الإلغاء (استخدم «إلغاء البيان»)',
      use_reschedule_appointment: 'تغيير الموعد (استخدم «إعادة الجدولة»)', no_change: 'لا يوجد تغيير', backward: 'الرجوع إلى حالة سابقة',
      cancelled: 'سجل ملغى', resolved: 'استثناء مغلق', link: 'ربط البوليصة', reason: 'السبب', severity: 'الأهمية', packages: 'عدد الطرود',
      plate_no: 'رقم اللوحة', national_id_last4: 'آخر 4 أرقام من الهوية', ids: 'المعرّفات', transaction: 'المعاملة', org_id: 'المؤسسة',
      // G4 fields / detail codes
      supplier_id: 'المورد', invoice_number: 'رقم الفاتورة', invoice_date: 'تاريخ الفاتورة', due_date: 'تاريخ الاستحقاق',
      subtotal: 'الإجمالي قبل الضريبة', vat_amount: 'مبلغ الضريبة', total_amount: 'الإجمالي', net_amount: 'الصافي', vat_rate: 'نسبة الضريبة',
      quantity: 'الكمية', unit_price: 'سعر الوحدة', description: 'الوصف', service_code: 'الخدمة', line_id: 'البند', lines: 'بنود الفاتورة',
      supplier_invoice_id: 'فاتورة المورد', finance_document_id: 'المستند المالي', adjusts_invoice_id: 'الفاتورة الأصلية للإشعار',
      supplier_vat_number: 'الرقم الضريبي للمورد', amount: 'المبلغ', share_pct: 'نسبة التوزيع', trip_id: 'الرحلة', accrual_id: 'التكلفة المتوقعة',
      demurrage_case_id: 'ملف الأرضيات / الغرامات', cost_allocation_id: 'توزيع التكلفة', charge_id: 'المبلغ المحمّل على العميل',
      markup_pct: 'نسبة الإضافة', paid_at: 'تاريخ الدفع', collected_at: 'تاريخ التحصيل', method: 'طريقة الدفع', payer: 'الدافع',
      operator_id: 'المشغّل', exception_id: 'الاستثناء التشغيلي', free_until: 'نهاية المهلة المجانية', charged_until: 'محسوب حتى',
      estimated_amount: 'المبلغ التقديري', related_invoice_id: 'الفاتورة الأصلية', iban_last4: 'آخر 4 أرقام من الآيبان', bank_name: 'البنك',
      payment_terms_days: 'مدة السداد (أيام)', default_currency: 'العملة الافتراضية', group_by: 'التجميع حسب', size_bytes: 'حجم الملف',
      storage_path: 'مسار الملف', decision: 'القرار', basis: 'أساس التقدير', line_excluded: 'بند مستبعد', line_overhead: 'بند مصروف عام',
      line_pending_review: 'بند بانتظار المراجعة', line_disputed: 'بند متنازع عليه', share_total: 'مجموع النسب (أكثر من 100%)',
      stage_skip: 'تخطي مرحلة', unknown_key: 'حقل غير معروف', operational_state: 'الحالة التشغيلية للحاوية', gross_weight_kg: 'الوزن الإجمالي',
      // G5 fields
      purpose: 'غرض الفوترة', item_key: 'الصنف', external_id: 'رقم العميل في دفترة', external_product_id: 'رقم المنتج في دفترة',
      subdomain: 'النطاق الفرعي لدفترة', mode: 'وضع الاتصال', allowed_vat_rates: 'نسب الضريبة المسموحة',
      default_service_vat_rate: 'نسبة ضريبة الخدمات', reimbursable_tax_code: 'تصنيف ضريبة المبالغ المستردة', tax_code: 'التصنيف الضريبي',
      invoice_notes: 'ملاحظات الفاتورة', intent_id: 'غرض الفوترة', charge_ids: 'المبالغ', link_id: 'ربط العميل', job_id: 'مهمة المزامنة',
      name_ar: 'الاسم بالعربية', name_en: 'الاسم بالإنجليزية', default_vat_rate: 'نسبة الضريبة الافتراضية',
      intent: 'غرض الفوترة', external_invoice_id: 'رقم الفاتورة في دفترة',
      // G6a search / reports / export (docs/online/G6A_SPEC.md §6)
      q: 'نص البحث', date_field: 'نوع التاريخ', sort: 'الترتيب', return_status: 'حالة إرجاع الحاوية', trip_status: 'حالة الرحلة',
      report: 'نوع التقرير', format: 'صيغة التصدير',
      // G6b messaging (docs/online/G6B_SPEC.md)
      thread: 'المحادثة', reply: 'الرد', contact: 'جهة الاتصال', channel: 'القناة', channel_id: 'القناة', channel_kind: 'نوع القناة',
      recipient: 'المستلم', owner: 'المسؤول', owner_id: 'المسؤول', category: 'التصنيف', template_key: 'القالب', extraction: 'المرجع المستخرج',
      body_text: 'نص الرسالة', lang: 'اللغة', address: 'العنوان أو الرقم', display_name: 'اسم جهة الاتصال', entity_type: 'نوع الجهة',
      party_id: 'الجهة', role_label: 'الدور لدى الجهة', verification_method: 'طريقة التوثيق', scope_type: 'نطاق التفويض',
      may_receive_kinds: 'المستندات المسموح باستلامها', may_discuss: 'المواضيع المسموح بها', valid_from: 'ساري من', valid_until: 'ساري حتى',
      due_at: 'موعد المتابعة', priority: 'الأولوية', match_status: 'حالة الربط', ai_provider: 'مزود المعالجة الآلية',
      ai_monthly_budget_usd: 'الميزانية الشهرية للمعالجة الآلية', retention_days: 'مدة الاحتفاظ (أيام)', violation_repeat_days: 'نافذة تكرار المخالفة (أيام)',
      default_lang: 'اللغة الافتراضية', signature_ar: 'التوقيع بالعربية', signature_en: 'التوقيع بالإنجليزية', instruction_key: 'مفتاح التعليمة',
      params: 'إعدادات التعليمة', placeholders: 'متغيرات القالب', party_kinds: 'أنواع الجهات', operation: 'نوع العملية',
      subject_tpl: 'قالب الموضوع', body_tpl: 'قالب النص', conditions: 'الشروط', allowed_categories: 'التصنيفات المسموحة',
      provider_terms_ack: 'إقرار شروط مزود الخدمة', ingest_enabled: 'الاستقبال', send_enabled: 'الإرسال', default_branch_id: 'الفرع الافتراضي',
      box: 'الصندوق', document_ids: 'مرفقات الرد', version_id: 'نسخة الرد', outbound_id: 'عملية الإرسال', summary_id: 'الملخص',
      message_id: 'الرسالة', reply_to_message_id: 'الرسالة المردود عليها', signed_url: 'رابط التنزيل'
    },
    // G4 detail-specific messages (error.field = the detail code); they replace the code's generic text
    details: {
      invoice_number_taken: 'رقم الفاتورة مسجّل من قبل لهذا المورد (بعد توحيد الصيغة). افتح الفاتورة الموجودة بدلًا من إدخالها مرة أخرى.',
      file_duplicate: 'هذا الملف مرفوع من قبل كمستند مالي. افتح السجل الموجود بدلًا من رفعه مرة أخرى.',
      duplicate_ref: 'يوجد سجل مطابق من قبل (رقم أو ملف مكرر). افتح السجل الموجود بدلًا من إنشاء نسخة جديدة.',
      self_approval: 'لا يمكنك اعتماد سجل أنشأته بنفسك (مبدأ الأربعة أعين). يعتمده مسؤول آخر.',
      paid_by_client: 'هذه التكلفة دفعها العميل للمورد مباشرة، فلا تُحمَّل عليه كمبلغ مسترد مرة أخرى.',
      charged_to_client: 'هذه التكلفة محمّلة على العميل كمبلغ مسترد. ألغِ المبلغ المحمّل أولًا قبل تسجيل أن العميل دفعها مباشرة.',
      g5_only: 'حالة «مفوترة» تُضبط من الفوترة (المرحلة القادمة) فقط.',
      lines_pending_review: 'لا يمكن اعتماد الفاتورة وفيها بنود بانتظار المراجعة أو متنازع عليها.',
      lines_unallocated: 'لا يمكن اعتماد الفاتورة قبل توزيع كل بنودها المقبولة بتوزيعات معتمدة ({x}).',
      original_file: 'أرفق أصل الفاتورة (ملف) قبل اعتمادها.',
      late_cost: 'هذه تكلفة متأخرة على معاملة في مرحلة الفوترة أو مغلقة؛ اكتب سبب الاعتماد.',
      discrepancy: 'إجماليات رأس الفاتورة لا تطابق مجموع البنود؛ اكتب ملاحظة تشرح الفرق قبل الاعتماد.',
      party_finance: 'البيانات المالية للجهة (البنك والآيبان وشروط الدفع والعملة) تُحفظ من «البيانات المالية» فقط.',
      finance: 'هذه البيانات المالية متاحة لصلاحيات المالية فقط.',
      invoice_locked: 'الفاتورة معتمدة أو ملغاة ولا تقبل التعديل. حوّلها إلى «متنازع عليها» أولًا.',
      invoice_approved: 'لا يمكن عكس توزيع على فاتورة معتمدة. حوّل الفاتورة إلى «متنازع عليها» أولًا.',
      has_payments: 'على الفاتورة دفعات مسجّلة؛ ألغِ الدفعات أولًا.',
      has_approved_allocations: 'على الفاتورة توزيعات معتمدة؛ اعكسها أولًا.',
      in_use: 'المستند هو أصل فاتورة قائمة ولا يمكن إلغاؤه.',
      allocated: 'البند موزّع على معاملات؛ اعكس توزيعاته أو ارفضها قبل تعديله.',
      cost_charged: 'هذه التكلفة (أو تكلفتها المتوقعة المرتبطة) محمّلة على العميل من قبل؛ لا تُحمَّل مرتين.',
      trip_charged: 'رحلة النقل هذه محمّلة على العميل من قبل (بسعرها أو بتكلفتها)؛ لا تُحمَّل مرتين.',
      credit_exceeds_invoice: 'الإشعار الدائن أكبر مما تبقى من الفاتورة الأصلية بعد الإشعارات السابقة (المتبقي: {x}).',
      credit_target: 'بند الإشعار الدائن يخفّض فقط معاملة تحمل تكلفة الفاتورة الأصلية، ولا ينزل بها تحت الصفر (المتبقي: {x}).',
      credit_note_link: 'الإشعار الدائن لا يُطابق رحلة أو أرضيات أو تكلفة متوقعة؛ خصّصه على المعاملة فقط.',
      credit_allocated: 'إشعار دائن يخفّض هذه المعاملة؛ اعكس توزيع الإشعار أولًا.',
      currency_in_use: 'لا تُغيَّر عملة الملف وعليه توزيعات أو مبالغ محمّلة.',
      no_accrual: '«بلا مطابقة» لا يجتمع مع رحلة أو ملف أرضيات.',
      // G5 billing & Daftra (docs/online/G5_SPEC.md)
      service_only: 'هذا الإجراء خاص بعامل المزامنة على الخادم ولا يُستدعى من حساب موظف.',
      not_connected: 'الاتصال بدفترة غير جاهز (غير متصل أو المزامنة موقوفة). افحص الاتصال من «الربط المحاسبي» أولًا.',
      capability: 'إمكانات دفترة اللازمة للإرسال غير مثبتة على هذا الحساب ({x}). أعد «فحص الاتصال» من «الربط المحاسبي».',
      intent_issued: 'الفاتورة صادرة في دفترة ومجمّدة؛ لا تُعدَّل من {brand}. المبالغ اللاحقة تذهب إلى فاتورة إضافية.',
      in_invoice: 'هذا المبلغ على بند فاتورة قائمة؛ احذفه من الفاتورة أولًا قبل تغيير حالته.',
      sync_in_flight: 'عملية مزامنة مع دفترة قيد التنفيذ أو نتيجتها غير معروفة بعد؛ انتظر المطابقة ثم أعد المحاولة.',
      conflict_open: 'يوجد تعارض مفتوح مع دفترة (عُدّلت المسودة هناك)؛ عالج التعارض أولًا.',
      remote_draft_exists: 'توجد مسودة لهذه الفاتورة في دفترة؛ لا يُلغى الغرض مباشرة.',
      no_issued_final: 'الفاتورة الإضافية تتطلب فاتورة نهائية صادرة للمعاملة نفسها والعملة نفسها.',
      final_issued: 'صدرت الفاتورة النهائية؛ لا تُنشأ فاتورة مرحلية بعدها. استخدم فاتورة إضافية.',
      intent_taken: 'يوجد غرض فوترة قائم لهذه المعاملة والعملة والغرض. افتحه بدلًا من إنشاء نسخة ثانية.',
      external_id_taken: 'عميل دفترة هذا مربوط بعميل آخر في {brand}؛ لا يُربط عميل دفترة واحد بعميلين.',
      not_eligible: 'أحد المبالغ غير مؤهل للفوترة (غير معتمد، أو بعملة أخرى، أو على فاتورة أخرى، أو من معاملة أخرى).',
      tax_rate_unmapped: 'نسبة الضريبة لبعض البنود غير مسموحة في الربط المحاسبي ({x}).',
      client_review: 'ربط العميل بدفترة يحتاج مراجعة (وُجد أكثر من عميل محتمل). اختر العميل الصحيح من «الربط المحاسبي».',
      item_review: 'بعض الأصناف تحتاج مراجعة في دفترة (منتج بالاسم نفسه برمز آخر). اربطها يدويًا من «الربط المحاسبي».',
      client_in_use: 'لا يُفك ربط العميل وله فاتورة قائمة في دفترة.',
      mock_version: 'تغيّرت بيانات الحساب أثناء الحفظ؛ أعد المحاولة.',
      link_exists: 'هذا العميل مربوط بدفترة من قبل؛ افتح الربط القائم بدلًا من إنشاء ربط ثانٍ.',
      no_conflict: 'لا يوجد تعارض مفتوح على هذه الفاتورة؛ حدّث الصفحة.',
      conflict_reason: 'هذا القرار لا يناسب نوع التعارض ({x}).',
      unlinked: 'ربط العميل مفكوك؛ اربطه من جديد من «الربط المحاسبي».',
      unreconciled_remote: 'قد يكون إنشاء الفاتورة وصل إلى دفترة دون تأكيد؛ أعد محاولة المزامنة لتتم المطابقة بالمرجع قبل الإلغاء أو الحذف.',
      subdomain_taken: 'حساب دفترة هذا مربوط بمؤسسة أخرى؛ لكل مؤسسة حساب دفترة خاص بها.',
      // G6a search / reports / export (docs/online/G6A_SPEC.md §6)
      search_query_short: 'اكتب حرفين على الأقل للبحث.',
      date_range: 'نطاق التاريخ غير صحيح: «من» يجب أن يسبق «إلى»، والمدة لا تتجاوز ثلاث سنوات (1096 يومًا).',
      export_rows: 'عدد الصفوف أكبر من المسموح للتصدير (Excel / CSV حتى 10٬000 صف، الطباعة حتى 2٬000). ضيّق الفلاتر.',
      totals_mismatch: 'تغيّرت البيانات أثناء التصدير، أعد المحاولة.',
      data_changed: 'تغيّرت البيانات أثناء التصدير، أعد المحاولة.',
      too_many_rows: 'عدد الصفوف أكبر من المسموح للتصدير. ضيّق الفلاتر.',
      audit_failed: 'تعذّر تسجيل عملية التصدير في السجل، فلم يُنشأ الملف. أعد المحاولة.',
      no_rows: 'لا توجد صفوف للتصدير بهذه الفلاتر.',
      // G6b messaging (docs/online/G6B_SPEC.md) — detail words used only by the msg_* RPCs
      recipient_not_authorized: 'المستلم غير موثق أو غير مفوض لهذا المستند. يُرفق المستند فقط لعنوان موثق لديه تفويض ساري يشمل نوعه.',
      sensitive_ack: 'الرد يحمل مستندًا حساسًا: أكّد الاطلاع على حساسيته واكتب ملاحظة قبل الاعتماد.',
      address_taken: 'هذا العنوان أو الرقم مستخدم من قبل (قناة مسجّلة أو جهة اتصال نشطة أخرى).',
      reply_exists: 'يوجد رد قائم لهذه المحادثة (مسودة أو بانتظار الاعتماد أو الإرسال)؛ افتحه بدلًا من إنشاء رد ثانٍ.',
      span: 'موضع النص المستخرج لا يطابق النص الأصلي للرسالة.',
      placeholder: 'القالب يحتوي متغيرًا غير مسموح. استخدم المتغيرات المعروضة في القائمة فقط.',
      provider_terms: 'سجّل أولًا أن الحساب رسمي مملوك للمؤسسة وفق شروط مزود الخدمة قبل تفعيل الاستقبال أو الإرسال.',
      not_approved: 'لا يمكن الإرسال قبل الاعتماد.',
      approval_stale: 'تغيّر النص بعد الاعتماد — يلزم اعتماد جديد.',
      four_eyes: 'لا يجوز أن يعتمد كاتب الرد رده (ولا من قدّمه للاعتماد). يعتمده مسؤول آخر.',
      already_sent: 'أُرسل هذا الرد من قبل؛ لا يُرسل مرة ثانية.',
      send_unknown: 'نتيجة إرسال سابق غير معروفة؛ لا يُعاد الإرسال قبل حسمها بالمطابقة أو بقرار مسؤول.',
      not_retryable: 'لا تُعاد هذه المحاولة: ربما استلم المزود الطلب، أو أن الخطأ نهائي.',
      wa_window_closed: 'انتهت نافذة الـ 24 ساعة في واتساب منذ آخر رسالة من هذا الرقم؛ لا يُرسل رد حر.',
      channel_not_connected: 'القناة غير متصلة. افحص القناة من «القنوات والإعدادات» أولًا.',
      channel_disabled: 'الإرسال موقوف على هذه القناة.',
      auto_reply_disabled_v1: 'الردود الآلية غير مفعلة في الإصدار الأول.',
      reply_locked: 'الرد قيد الإرسال أو أُرسل؛ لا يُعدّل.',
      not_draft: 'هذا الإجراء متاح للمسودات فقط.',
      ai_budget: 'تجاوز التقدير الشهري لتكلفة المعالجة الآلية الميزانية المحددة.',
      not_configured: 'الحساب الحقيقي غير مُعدّ بعد.',
      attachment_not_stored: 'المرفق لم يُحفظ في التخزين بعد، فلا يمكن تنزيله.'
    },
    // G6b: messages for a detail word under one code only ('CODE:detail'); checked before details / the code text
    codeDetails: {
      // legacy step 9 (20261125000100): the legacy data import
      'MRS_LI_STATE:open_run': 'توجد دفعة استيراد مفتوحة لهذه المؤسسة. أكمل ترحيلها أو ألغِها قبل فتح دفعة جديدة.',
      'MRS_LI_STATE:draft': 'ارفع صفوف الملفات أولًا.',
      'MRS_LI_STATE:staged': 'افحص الصفوف أولًا (لم يكتمل الفحص بعد آخر تغيير).',
      'MRS_LI_STATE:validated': 'رحّل الدفعة أولًا.',
      'MRS_LI_STATE:committing': 'الترحيل جارٍ؛ أكمله أولًا، ثم ألغِ الدفعة إن لزم.',
      'MRS_LI_STATE:committed': 'الدفعة مُرحّلة ولا تُعدَّل؛ يمكن إلغاؤها فقط.',
      'MRS_LI_STATE:voiding': 'إلغاء الدفعة جارٍ؛ أكمله بـ«تابع الإلغاء» أولًا.',
      'MRS_LI_STATE:voided': 'دفعة الاستيراد ملغاة.',
      'MRS_LI_LIMIT:files': 'الحد الأقصى 20 ملفًا في دفعة الاستيراد.',
      'MRS_LI_LIMIT:file_bytes': 'حجم الملف أكبر من 10 م.ب.',
      'MRS_LI_LIMIT:rows_per_call': 'الحد الأقصى 500 صف في كل إرسال.',
      'MRS_LI_LIMIT:rows_per_run': 'الحد الأقصى 50000 صف في دفعة الاستيراد.',
      'MRS_LI_LIMIT:row_bytes': 'الصف أكبر من 16 ك.ب.',
      'MRS_LI_LIMIT:call_bytes': 'الإرسال أكبر من 2 م.ب؛ أرسل صفوفًا أقل في المرة.',
      'MRS_INVALID:mapping_port': 'منفذ غير معتمد في الربط اليدوي ({x}).',
      'MRS_INVALID:mapping_service_item': 'بند خدمة غير موجود في الربط اليدوي ({x}).',
      'MRS_INVALID:mapping_client': 'العميل المختار في الربط اليدوي ليس من عملاء المؤسسة ({x}).',
      'MRS_INVALID:mapping_branch': 'الفرع المختار في الربط اليدوي ليس من فروع المؤسسة ({x}).',
      'MRS_INVALID:default_funding_source': 'مصدر التمويل الافتراضي غير صحيح.',
      'MRS_INVALID:daftra_invoice_prefix': 'بادئة فواتير دفترة القديمة غير صحيحة (حروف وأرقام، مثل RHK-).',
      'MRS_REQUIRED:confirm': 'أكّد الترحيل أولًا.',
      // legacy step 8 (20261124000100): reports, attention, aging rules, Fasah reconciliation, audit trail
      'MRS_INVALID:aging_rule': 'قاعدة التأخير غير صحيحة: الساعات أعداد صحيحة من 1 إلى 2160، وساعات التنبيه أقل من ساعات التأخير الحرج.',
      'MRS_INVALID:attention': 'فلتر المتابعة غير صحيح (الكل أو متابعة أو متأخرة).',
      'MRS_INVALID:daftra_state': 'حالة دفترة غير صحيحة في الفلتر.',
      'MRS_INVALID:port_code': 'رمز المنفذ غير معروف.',
      'MRS_INVALID:containers_range': 'نطاق عدد الوحدات غير صحيح (الحد الأدنى أكبر من الأعلى).',
      'MRS_INVALID:value_range': 'نطاق قيمة النقل غير صحيح.',
      'MRS_INVALID:revenue_range': 'نطاق عائد المؤسسة غير صحيح.',
      'MRS_INVALID:return_scope': 'نطاق إعادة الفارغ غير صحيح (متأخرة، لم تُعد، أُعيدت).',
      'MRS_INVALID:movement_status': 'حالة الحركة غير صحيحة.',
      'MRS_INVALID:party_type': 'نوع جهة النقل غير صحيح.',
      'MRS_INVALID:scopes': 'نطاق المطابقة غير صحيح: منفذ معتمد وشهر بصيغة YYYY-MM، وبحد أقصى 100 نطاق.',
      'MRS_TOO_LONG:nos': 'أرقام البيانات المرسلة للمطابقة كثيرة جدًا (الحد 20000 رقم، 40 حرفًا لكل رقم).',
      'MRS_FORBIDDEN:role': 'سجل العمليات لمدير النظام والمشرف فقط.',
      // legacy step 6 (20261122000100): the funding source × method matrix (app.fin_funding_check rules)
      'MRS_PAY_FUNDING:fasah_wallet_source': 'طريقة السداد «محفظة فسح» تتطلب أن يكون مصدر التمويل «محفظة فسح».',
      'MRS_PAY_FUNDING:fasah_wallet_method': 'عند اختيار «محفظة فسح» مصدرًا للتمويل يجب أن تكون طريقة السداد «محفظة فسح».',
      'MRS_PAY_FUNDING:cash_box_method': 'عند اختيار «الصندوق / النقدية» مصدرًا للتمويل يجب أن تكون طريقة السداد «نقدي».',
      'MRS_PAY_FUNDING:dry_port_wallet_source': 'طريقة السداد «محفظة الميناء الجاف» تتطلب مصدر تمويل خاصًا بمحفظة الميناء الجاف.',
      'MRS_PAY_FUNDING:dry_port_wallet_method': 'مصدر تمويل محفظة الميناء الجاف يجب أن يستخدم طريقة السداد «محفظة الميناء الجاف».',
      'MRS_PAY_FUNDING:payer_name': 'أدخل اسم الشخص الذي سدد من حسابه الشخصي.',
      'MRS_PAY_FUNDING:paying_account': 'أدخل البنك / الحساب المسدد منه لهذه العملية (سداد، مدى، تحويل بنكي).',
      'MRS_PAY_FUNDING:wallet_no_account': 'لا تسجل بنكًا على السداد من المحفظة؛ البنك يُسجل في حركة تغذية المحفظة المنفصلة.',
      'MRS_PAY_FUNDING:funding_source': 'حدد مصدر تمويل السداد الفعلي.',
      'MRS_PAY_FUNDING:payment_method': 'اختر طريقة سداد صحيحة.',
      'MRS_PAY_ALLOCATION:count': 'السداد المشترك يحتاج توزيعين على الأقل، والفردي توزيعًا واحدًا.',
      'MRS_PAY_ALLOCATION:sum': 'مجموع التوزيعات يجب أن يساوي إجمالي السداد (الفرق: {x} ريال).',
      'MRS_PAY_ALLOCATION:amount': 'المبلغ المخصص في كل توزيع يجب أن يكون أكبر من صفر.',
      'MRS_PAY_ALLOCATION:duplicate': 'لا يمكن تكرار المعاملة ورقم الفاتورة نفسيهما داخل السداد المشترك.',
      'MRS_PAY_ALLOCATION:branch': 'معاملات السداد الواحد يجب أن تكون من الفرع نفسه.',
      'MRS_PAY_ALLOCATION:client': 'هذا النوع من السداد يخص عميلًا واحدًا: اختر معاملات العميل نفسه.',
      'MRS_PAY_ALLOCATION:not_allowed': 'السداد الفردي لا يقبل توزيعات، والمشترك تُحدَّد معاملاته وفواتيره في التوزيعات فقط.',
      'MRS_PAY_DOCUMENT:count': 'يمكن إضافة 8 مرفقات كحد أقصى في عملية حفظ واحدة.',
      'MRS_PAY_DOCUMENT:size': 'حجم المرفق «{x}» يتجاوز 4 ميغابايت.',
      'MRS_PAY_DOCUMENT:total': 'إجمالي المرفقات الجديدة يتجاوز 12 ميغابايت. قسّم الرفع على عمليتي حفظ.',
      'MRS_PAY_DOCUMENT:type': 'المرفق «{x}» يجب أن يكون PDF أو صورة.',
      'MRS_PAY_DOCUMENT:branch': 'المرفق مسجل لفرع آخر غير فرع السداد.',
      'MRS_PAY_DOCUMENT:in_use': 'المرفق «{x}» مرتبط بسداد آخر.',
      'MRS_PAY_DOCUMENT:allocation': 'اربط كل فاتورة في السداد المشترك بالتوزيع الخاص بها، ولا تربط مرفقًا بتوزيع في السداد الفردي.',
      'MRS_PAY_DOCUMENT:role': 'نوع المرفق غير صحيح (فاتورة الجهة، إثبات السداد، مرفق إضافي).',
      'MRS_PAY_LOCKED:daftra': 'هذا السداد مرتبط بدفترة، فلا يُلغى ولا يُعدَّل من {brand}.',
      'MRS_PAY_LOCKED:invoiced': 'المبلغ المسترد من هذا السداد مفوتر على العميل، فلا يُلغى السداد ولا يُعدَّل.',
      'MRS_PAY_LOCKED:custody': 'هذا السداد مخصوم من عهدة العميل. ألغِ حركة الخصم أولًا.',
      'MRS_CUSTODY_LINK:transaction_required': 'خصم العهدة يجب أن يكون مرتبطًا بمعاملة.',
      'MRS_CUSTODY_LINK:payment_required': 'خصم العهدة يجب أن يكون مرتبطًا بسداد محفوظ.',
      'MRS_CUSTODY_LINK:client_mismatch': 'المعاملة المختارة لا تخص العميل المحدد في العهدة.',
      'MRS_CUSTODY_LINK:payment_not_in_transaction': 'السداد المختار غير مرتبط بالمعاملة المحددة.',
      'MRS_CUSTODY_LINK:exceeds_payment': 'مبلغ الخصم أكبر من مبلغ السداد المرتبط بهذه المعاملة. الحد الأعلى {x} ريال.',
      'MRS_CUSTODY_LINK:duplicate_deduction': 'هذا السداد خُصم مسبقًا من عهدة العميل لهذه المعاملة.',
      'MRS_CUSTODY_LINK:payment_void': 'السداد المختار ملغى.',
      // legacy step 7 (20261123000100)
      'MRS_FORBIDDEN:owner_only': 'هذا الإجراء للمالك فقط (مدير النظام على مستوى المؤسسة بجلسة مؤكدة).',
      'MRS_BAD_TRANSITION:daftra_invoice_issued': 'للمعاملة فاتورة صادرة (معتمدة) في دفترة؛ لا يمكن إلغاء المعاملة.',
      'MRS_BAD_TRANSITION:daftra_sync_in_flight': 'مزامنة دفترة قيد التنفيذ أو نتيجتها غير مؤكدة لهذه المعاملة؛ انتظر اكتمالها ثم أعد المحاولة.',
      'MRS_BAD_TRANSITION:daftra_purchase': 'لإحدى نقلات المعاملة مسودة مشتريات في دفترة؛ لا يمكن إلغاء المعاملة.',
      'MRS_BAD_TRANSITION:opening_disabled': 'فتح مسودة دفترة عند اعتماد البيان غير مفعّل لهذه المؤسسة.',
      'MRS_BAD_TRANSITION:review_required': 'وُجدت أكثر من فاتورة مطابقة؛ اختر الفاتورة الصحيحة صراحة مع ملاحظة.',
      'MRS_BAD_TRANSITION:client_inactive': 'العميل غير نشط؛ لا تُنشأ له مسودة في دفترة.',
      'MRS_BAD_TRANSITION:party_type': 'مسودة المشتريات لنقلة جهة نقلها مورد أو شركة نقل فقط.',
      'MRS_BAD_TRANSITION:trip_cancelled': 'النقلة ملغاة.',
      'MRS_BAD_TRANSITION:custody_open': 'الحاوية ما زالت في ساحة مؤقتة: سجّل خروجها من الساحة أولًا ثم اعتمد الإرجاع.',
      'MRS_INVALID:not_backup': 'لهذه الحاوية مسؤول أو بديل: تُسلَّم لأحدهما فقط.',
      'MRS_BAD_TRANSITION:partial': 'هذه فاتورة بتطابق جزئي للاطلاع فقط؛ تحقق منها ثم اربطها بالبحث بالرقم.',
      'MRS_REQUIRED:supplier_link': 'جهة النقل غير مربوطة بمورد في دفترة. ابحث عنها في موردي دفترة أولًا.',
      'MRS_REQUIRED:cost_accruals': 'لا توجد تكلفة مسجلة للنقلة.',
      'MRS_REQUIRED:remote_product_code': 'اضبط كود صنف دفترة للبند أولًا.',
      'MRS_REQUIRED:client_link': 'اربط عميل المعاملة بعميل دفترة أولًا.',
      'MRS_INVALID:not_a_candidate': 'الصنف المختار ليس من نتائج المطابقة الأخيرة. أعد المطابقة.',
      'MRS_INVALID:code_mismatch': 'كود الصنف في دفترة ({x}) لا يطابق الكود المضبوط.',
      'MRS_INVALID:code_taken': 'كود الصنف مضبوط لبند آخر ({x}).',
      'MRS_INVALID:field_key_taken': 'مفتاح الحقل الإضافي ({x}) مستخدم لحقل آخر.',
      'MRS_INVALID:draft_update_disabled': 'رفض النظام نتيجة مزامنة عدّلت مسودة دفترة قائمة؛ التعديل غير مسموح.',
      'MRS_INVALID:product_create_disabled': 'رفض النظام نتيجة مزامنة أنشأت صنفًا في دفترة؛ الإنشاء غير مسموح.',
      'MRS_DAFTRA_IMPORT:empty': 'الملف لا يحتوي صفوفًا.',
      'MRS_DAFTRA_IMPORT:too_many_rows': 'الحد الأقصى 2000 صف في الاستيراد الواحد.',
      'MRS_DAFTRA_ACCOUNT_NOT_KSA:not_checked': 'لم يُفحص حساب دفترة بعد. شغّل «فحص الاتصال» أولًا.',
      'MRS_CUSTODY_NEGATIVE:void_deposit': 'لا يمكن إلغاء هذا الإيداع لأن رصيد العهدة سيصبح سالبًا (الرصيد الحالي {x} ريال). ألغِ حركات الخصم أو الإرجاع التي استخدمته أولًا.',
      'MRS_CUSTODY_NEGATIVE:deduction': 'رصيد عهدة العميل لا يكفي لهذا الخصم (الرصيد الحالي {x} ريال). الرصيد لا يصبح سالبًا أبدًا.',
      'MRS_CUSTODY_NEGATIVE:refund': 'رصيد عهدة العميل لا يكفي لهذا الإرجاع (الرصيد الحالي {x} ريال). الرصيد لا يصبح سالبًا أبدًا.',
      'MRS_PAY_INVOICE_TAKEN:internal_invoice_no': 'الرقم الداخلي للفاتورة ({x}) مستخدم في فاتورة أو سداد آخر.',
      'MRS_INVALID:movement_type': 'نوع السداد لا يطابق من سدّد الفاتورة: المكتب ← «دفعت المؤسسة عن العميل»، والعميل ← «دفع العميل للجهة مباشرة».',
      'MRS_BAD_TRANSITION:not_paid': 'فاتورة السداد غير مسددة بعد (أو لم يُحدَّد من سدّدها)، فلا تُسجَّل في السدادات.',
      // 20261219000100: the transport statement «كشف حركة النقل»
      'MRS_BAD_TRANSITION:transaction_cancelled': 'المعاملة المختارة ملغاة؛ اختر معاملة قائمة.',
      'MRS_BAD_TRANSITION:appointment_status': 'الموعد ملغى أو أُعيدت جدولته، فلا تُختار له معاملة في الكشف.',
      'MRS_INVALID:claim_no_fp': 'رسوم المواعيد: رقم المطالبة هو الرقم المرجعي (Reference No) في فاتورة فسح، وليس الرقم الداخلي FP…. ضع رقم FP في حقل الرقم الداخلي.',
      'MRS_INVALID:internal_invoice_mismatch': 'هذه الفاتورة مسجلة سابقًا برقم داخلي آخر ({x}). صحّح الرقم الداخلي أو اتركه فارغًا.',
      'MRS_BAD_TRANSITION:approved_documents': 'هذا السداد معتمد، فلا تُضاف مرفقاته ولا تُحذف. لتغيير المستندات صحّح السداد ليعود إلى المراجعة.',
      'MRS_AI_WRONG_DOCUMENT:not_fee_invoice': 'المستند ليس فاتورة سداد (فاتورة ميناء أو تفريغ أو تمديد أو إذن تسليم). ارفع فاتورة السداد نفسها.',
      'MRS_AI_WRONG_DOCUMENT:not_payment_proof': 'المستند ليس إثبات سداد (يبدو فاتورة أو مستندًا آخر). ارفعه في خانة فاتورة الجهة أو اختر إثبات السداد.',
      'MRS_AI_WRONG_DOCUMENT:not_entity_invoice': 'المستند ليس فاتورة جهة (يبدو إثبات سداد أو مستندًا آخر). ارفعه في خانة إثبات السداد أو اختر الفاتورة.',
      // public anti-spam (20261113000100): one generic refusal for the per-IP limits and the form signals
      'MRS_RATE_LIMITED:try_later': 'عدد كبير من الطلبات، حاول بعد قليل.',
      // G7 subscriptions (platform RPCs)
      'MRS_BAD_TRANSITION:subscription_suspended': 'الاشتراك موقوف: أعد التفعيل من إدارة الاشتراكات.',
      'MRS_BAD_TRANSITION:use_suspend': 'لتعليق الاشتراك أو إلغائه استخدم «تعليق» بدلًا من تغيير الباقة.',
      'MRS_BAD_TRANSITION:org_suspended': 'اشتراك المؤسسة موقوف أو ملغى: أعد تفعيله أولًا ثم غيّر الباقة.',
      'MRS_BAD_TRANSITION:pilot_required': '«الباقة الافتراضية (بلا حدود)» لا يمكن إيقافها؛ هي الباقة الافتراضية للمؤسسات.',
      'MRS_INVALID:plan_inactive': 'الباقة المختارة غير مفعّلة. فعّلها من «الباقات» أو اختر باقة أخرى.',
      'MRS_INVALID:period': 'فترة الاشتراك غير صحيحة: تاريخ النهاية يجب ألا يسبق البداية، وهو مطلوب للاشتراك محدد المدة.',
      'MRS_INVALID:limit_overrides': 'قيم الحدود الخاصة غير صحيحة (أعداد صحيحة غير سالبة فقط).',
      'MRS_INVALID:months': 'عدد الأشهر غير صحيح (من 1 إلى 24).',
      'MRS_NOT_FOUND:plan': 'الباقة غير موجودة.',
      'MRS_NOT_FOUND:thread': 'المحادثة غير موجودة أو لا تملك صلاحية عرضها (المراسلات مفصولة حسب المؤسسة والفرع).',
      'MRS_NOT_FOUND:message': 'الرسالة غير موجودة أو لا تملك صلاحية عرضها.',
      'MRS_NOT_FOUND:reply': 'الرد غير موجود أو لا تملك صلاحية عرضه.',
      'MRS_NOT_FOUND:contact': 'جهة الاتصال غير موجودة في دليل مؤسستك.',
      'MRS_NOT_FOUND:channel': 'القناة غير موجودة أو لا تخص مؤسستك.',
      'MRS_NOT_FOUND:document': 'المستند غير موجود أو لا تملك صلاحية عرضه.',
      'MRS_INVALID:recipient': 'المستلم ليس عنوانًا نشطًا في دليل جهات الاتصال ولا مشاركًا في المحادثة. أضفه إلى الدليل أولًا.',
      'MRS_REQUIRED:recipient': 'حدّد مستلمًا واحدًا على الأقل للرد.',
      'MRS_INVALID:address': 'العنوان أو الرقم غير صحيح (بريد إلكتروني، أو رقم جوال دولي مثل ‎+9665XXXXXXXX).',
      'MRS_INVALID:owner': 'المسؤول المختار لا يملك صلاحية المتابعة في فرع المحادثة.',
      'MRS_INVALID:document': 'المستند لا يخص المعاملة المربوطة بالمحادثة أو أنه ملغى.',
      'MRS_INVALID:extraction': 'القيمة لا تطابق صيغة هذا النوع من المراجع.',
      'MRS_REQUIRED:transaction': 'اربط المحادثة بمعاملة أولًا.',
      'MRS_REQUIRED:body': 'اكتب نص الرد.',
      // document matching (20261116000100)
      'MRS_NOT_FOUND:document_match': 'المطابقة غير موجودة أو لا تملك صلاحية عرضها.',
      'MRS_NOT_FOUND:invoice_extraction_id': 'قراءة الفاتورة التجارية غير موجودة أو لا تملك صلاحية عرضها.',
      'MRS_NOT_FOUND:bl_extraction_id': 'قراءة بوليصة الشحن غير موجودة أو لا تملك صلاحية عرضها.',
      'MRS_NOT_FOUND:declaration_extraction_id': 'قراءة البيان الجمركي غير موجودة أو لا تملك صلاحية عرضها.',
      'MRS_NOT_FOUND:packing_extraction_id': 'قراءة بيان التعبئة غير موجودة أو لا تملك صلاحية عرضها.',
      'MRS_REQUIRED:packing_extraction_id': 'مطابقة الإصدار match-v2 تحتاج قراءة بيان التعبئة. أعد المطابقة ثم احفظ.',
      'MRS_INVALID:overall': 'النتيجة العامة لا تتفق مع نتائج الحقول (اختلاف في حقل أساسي يعني «يوجد اختلاف»). أعد المطابقة ثم احفظ.',
      'MRS_INVALID:transaction_id': 'المستندات المقروءة مرتبطة بمعاملة أخرى. اختر المعاملة نفسها أو احفظ بدون معاملة.',
      'MRS_REQUIRED:reviewed_rows': 'علّم حقلًا واحدًا على الأقل بأنه «تمت مراجعته» قبل اعتماد المراجعة.',
      // legacy step 2 (20261118000100)
      'MRS_DUPLICATE_TX:container': 'توجد معاملة مسجلة مسبقًا بنفس رقم البوليصة وإحدى الحاويات.',
      'MRS_DUPLICATE_TX:chassis': 'توجد معاملة Ro-Ro مسجلة مسبقًا بنفس رقم البوليصة ورقم الشاسيه.',
      'MRS_BAD_TRANSITION:cancelled': 'هذا السجل ملغى ولا يقبل التعديل.',
      'MRS_BAD_TRANSITION:delivered': 'تم النقل لهذه الحركة؛ لا تُعدَّل بياناتها التشغيلية ولا تُلغى.',
      'MRS_FORBIDDEN:cost': 'قيمة النقل وعائد المؤسسة متاحان لصلاحيات المالية ومدير العمليات فقط.',
      'MRS_STORAGE_UNPAID:transaction': 'لا يُحجز الموعد قبل سداد فواتير الأرضيات لحاويات هذه المعاملة، أو موافقة المسؤول.',
      'MRS_FORBIDDEN:storage_override': 'الموافقة على حجز الموعد قبل سداد الأرضيات لمدير العمليات أو مدير الفرع أو المشرف أو مدير المؤسسة فقط.',
      'MRS_CONFLICT:storage_override': 'توجد موافقة سابقة على حجز الموعد لهذه المعاملة.',
      'MRS_BAD_TRANSITION:same_status': 'المعاملة في هذه المرحلة بالفعل (ربما تقدّمت تلقائيًا). حدّث الصفحة.',
      // legacy step 3 (20261119000100)
      'MRS_NOT_FOUND:doc_batch': 'حزمة المستندات غير موجودة أو لا تملك صلاحية عرضها (المسودات مفصولة حسب الفرع).',
      'MRS_NOT_FOUND:extraction': 'المستند المقروء غير موجود أو لا تملك صلاحية عرضه.',
      'MRS_INVALID:slot_full': 'الخانة ممتلئة: بوليصة واحدة وبيان جمركي واحد، وحتى 10 فواتير و10 بيانات تعبئة.',
      'MRS_INVALID:duplicate_file': 'الملف نفسه مضاف إلى هذه الحزمة من قبل.',
      'MRS_INVALID:containers_roro': 'معاملة Ro-Ro لا تقبل حاويات. احذف الحاويات من المسودة أو اختر معاملة حاويات.',
      'MRS_REQUIRED:documents': 'أضف مستندًا مقروءًا واحدًا على الأقل إلى الحزمة قبل الاعتماد.',
      'MRS_REQUIRED:draft': 'احفظ المسودة بعد مراجعتها قبل الاعتماد.',
      'MRS_REQUIRED:client_id': 'اختر العميل (المستورد) قبل إنشاء معاملة جديدة من المسودة.',
      'MRS_REQUIRED:branch_id': 'اختر الفرع الذي تتبع له حزمة المستندات.',
      // 20261127000100: draft transaction + approval
      'MRS_REQUIRED:bl_number': 'رقم البوليصة مطلوب لإنشاء معاملة بحرية أو جوية. صحّحه في التقرير أو أعد قراءة البوليصة.',
      'MRS_REQUIRED:containers': 'المعاملة البحرية تحتاج حاوية واحدة على الأقل من البوليصة. أضف أرقام الحاويات أو اختر Ro-Ro.',
      'MRS_REQUIRED:declaration_approval': 'اعتمد قراءة البيان الجمركي أولًا، ثم طابقه مع الفاتورة والبوليصة قبل اعتماد المعاملة.',
      'MRS_REQUIRED:match_id': 'احفظ مطابقة البيان مع الفاتورة والبوليصة أولًا، ثم اعتمد المعاملة.',
      'MRS_INVALID:match_id': 'المطابقة المختارة لا تصلح للاعتماد: يجب أن تكون مطابقة ثلاثية محفوظة لهذه المعاملة على قراءة البيان المعتمدة، وغير ملغاة.',
      // 20261201000100: legacy gaps (client category / Daftra code, follow-up employee)
      'MRS_INVALID:daftra_client_code': 'كود العميل في دفترة غير صحيح: حروف إنجليزية وأرقام فقط (ويُسمح بـ - _ . /)، حتى 40 خانة، ويبدأ بحرف أو رقم.',
      'MRS_INVALID:daftra_client_code_taken': 'كود العميل في دفترة مستخدم لعميل آخر في مؤسستك. افتح ذلك العميل أو استخدم كودًا آخر.',
      'MRS_INVALID:port_category': 'تصنيف العميل غير صحيح: اختر مطار أو ميناء أو مشترك.',
      'MRS_INVALID:responsible_user_id': 'موظف المتابعة المختار ليس موظفًا نشطًا في مؤسستك.',
      'MRS_NOT_FOUND:client': 'العميل غير موجود أو لا تملك صلاحية عرضه.',
      'MRS_FORBIDDEN:client_edit': 'تعديل بيانات العميل متاح لموظفي التخليص ومديري العمليات والفروع والمشرفين ومدير النظام فقط.'
    },
    banner: {
      staging: 'بيئة تجريبية (Staging) — البيانات للاختبار فقط'
    },
    // G7: the {f} of MRS_PLAN_LIMIT (metric key) / MRS_PLAN_INACTIVE (status detail); English: err.plan_metric_<key> / err.plan_inactive_<detail>
    planLabels: {
      metric_users: 'عدد المستخدمين', metric_branches: 'عدد الفروع', metric_transactions_month: 'المعاملات في الشهر',
      metric_storage_mb: 'مساحة التخزين', metric_storage_bytes: 'مساحة التخزين', metric_messages_month: 'الرسائل في الشهر',
      metric_ai_runs_month: 'عمليات المعالجة الآلية في الشهر',
      inactive_trial_expired: 'انتهت مدة الاشتراك', inactive_suspended: 'الاشتراك موقوف', inactive_cancelled: 'الاشتراك ملغى'
    }
  };

  // G4 English strings (the shared 'err' / 'field' namespaces of i18n.js; Arabic stays in AR above)
  (function () {
    var I = window.MarsaI18n;
    if (!I || typeof I.register !== 'function') return;
    try {
      I.register('err', { en: {
        MRS_OVER_ALLOCATED: 'The allocations exceed the line net; an allocation never doubles the invoice (remaining: {f}).',
        MRS_OVERPAID: 'The amount exceeds what remains of the total (remaining: {f}).',
        MRS_EXPORT: 'The export file could not be created. Try again.',
        // 20261218000100: the fee invoices of a transaction
        MRS_FEE_INVOICE_TAKEN: 'The same fee invoice of the same issuer is already recorded on another transaction ({x}). An invoice is never recorded twice.',
        MRS_FEE_LINKED: 'This fee invoice is linked to a saved payment in "Payments & expenses". Void that payment first if it is wrong.',
        MRS_STALE: 'Someone else changed this data after you opened it. Reload it and review the changes before saving.',
        'cdetail_MRS_INVALID_movement_type': 'The payment type does not match who paid the invoice: office → "the organization paid for the client", client → "the client paid the entity directly".',
        'cdetail_MRS_AI_WRONG_DOCUMENT_not_fee_invoice': 'The document is not a fee invoice (port, discharge, extension or delivery order invoice). Upload the fee invoice itself.',
        'cdetail_MRS_BAD_TRANSITION_not_paid': 'The fee invoice is not paid yet (or who paid it is not set), so it cannot be recorded in the payments.',
        // 20261219000100: the transport statement
        'cdetail_MRS_BAD_TRANSITION_transaction_cancelled': 'The chosen transaction is cancelled; choose a live transaction.',
        'cdetail_MRS_BAD_TRANSITION_appointment_status': 'The appointment is cancelled or rescheduled, so no transaction is chosen for it in the statement.',
        // organisation logo (20261202000100) + the session cap
        MRS_LOGO_TYPE: 'This logo format is not supported. Use a PNG, JPG or WEBP image.',
        MRS_LOGO_TOO_LARGE: 'The logo is larger than 1 MB.',
        MRS_SESSION_EXPIRED: 'Your session has ended. Sign in again.',
        // MFA (docs/online/MFA_SPEC.md §6)
        MRS_MFA_REQUIRED: 'This action requires two-step verification. Complete it and try again.',
        MFA_INVALID_CODE: 'The code is wrong or expired. Enter the current code from the app.',
        MFA_AAL2_REQUIRED: 'Enter a verification code first.',
        // G7 subscriptions & plan limits
        MRS_PLAN_LIMIT: 'Your organization reached its plan limit ({f}). Nothing was saved. Contact the platform team to upgrade.',
        MRS_PLAN_INACTIVE: 'The organization\'s subscription is not active ({f}). You can view data but cannot create new records.',
        // AI document reading (20261114000100)
        MRS_AI_DISABLED: 'AI reading is not enabled for this organization. An organization admin enables it under “Organization” in the staff dashboard.',
        MRS_AI_DAILY_CAP: 'The organization reached today\'s AI reading limit. Try tomorrow or ask an organization admin to raise it.',
        MRS_AI_BUDGET: 'AI reading reached this month\'s budget. Ask an organization admin to raise it.',
        MRS_AI_REFUSED: 'The AI model declined to read this document. Use in-browser reading (Tesseract) instead.',
        MRS_AI_TRUNCATED: 'The document is too long to read in one request. Split the PDF or upload the important pages only.',
        MRS_AI_TOO_LARGE: 'The file is over the AI reading limit: 5 MB for an image, 10 MB for a PDF.',
        MRS_AI_UNSUPPORTED: 'This file type is not supported for AI reading. Use JPG, PNG, WEBP, GIF or PDF.',
        MRS_AI_UNAVAILABLE: 'The AI reading service is not available right now. Try later or use in-browser reading.',
        MRS_AI_FAILED: 'AI reading failed. Try again or use in-browser reading.',
        MRS_AI_KEY_REJECTED: 'The AI provider rejected the key. Ask the platform admin to replace it under «AI keys»; use in-browser reading for now.',
        MRS_AI_WRONG_DOCUMENT: 'The uploaded document is not of the expected type ({f}). For an appointment invoice upload the appointment card itself; otherwise upload the empty-container receipt from the yard (return EIR).',
        // document matching (20261116000100)
        MRS_MATCH_DOC_KIND: 'The document saved as “{f}” is not of the expected type (commercial invoice, bill of lading, customs declaration, packing list). Check the document type and read it again.',
        MRS_MATCH_DOC_VOIDED: 'The “{f}” reading is void, so the match cannot be saved on it. Read the document again, then save.',
        MRS_MATCH_VOIDED: 'This match is void and cannot be reviewed or changed.',
        'cdetail_MRS_NOT_FOUND_document_match': 'The match does not exist or you may not view it.',
        'cdetail_MRS_NOT_FOUND_invoice_extraction_id': 'The commercial invoice reading does not exist or you may not view it.',
        'cdetail_MRS_NOT_FOUND_bl_extraction_id': 'The bill of lading reading does not exist or you may not view it.',
        'cdetail_MRS_NOT_FOUND_declaration_extraction_id': 'The customs declaration reading does not exist or you may not view it.',
        'cdetail_MRS_NOT_FOUND_packing_extraction_id': 'The packing list reading does not exist or you may not view it.',
        'cdetail_MRS_REQUIRED_packing_extraction_id': 'A match-v2 match needs the packing list reading. Match again, then save.',
        'cdetail_MRS_INVALID_overall': 'The overall result contradicts the field results (a difference in a key field means “differences found”). Match again, then save.',
        'cdetail_MRS_INVALID_transaction_id': 'The documents read are linked to another transaction. Choose that transaction or save without one.',
        'cdetail_MRS_REQUIRED_reviewed_rows': 'Tick at least one field as “reviewed” before approving the review.',
        plan_metric_users: 'users', plan_metric_branches: 'branches', plan_metric_transactions_month: 'transactions per month',
        plan_metric_storage_mb: 'storage', plan_metric_storage_bytes: 'storage', plan_metric_messages_month: 'messages per month',
        plan_metric_ai_runs_month: 'automated-processing runs per month',
        plan_inactive_trial_expired: 'subscription term ended', plan_inactive_suspended: 'subscription suspended', plan_inactive_cancelled: 'subscription cancelled',
        'cdetail_MRS_BAD_TRANSITION_subscription_suspended': 'The subscription is suspended: reactivate it from subscription management.',
        'cdetail_MRS_BAD_TRANSITION_use_suspend': 'To suspend or cancel a subscription use "Suspend" instead of changing the plan.',
        'cdetail_MRS_BAD_TRANSITION_org_suspended': 'The organization\'s subscription is suspended or cancelled: reactivate it first, then change the plan.',
        'cdetail_MRS_BAD_TRANSITION_pilot_required': 'The "Default (unlimited)" plan cannot be deactivated; it is the default plan for organizations.',
        'cdetail_MRS_INVALID_plan_inactive': 'The selected plan is not active. Activate it under "Plans" or choose another plan.',
        'cdetail_MRS_INVALID_period': 'Invalid subscription period: the end date must not be before the start, and it is required for a fixed-term subscription.',
        'cdetail_MRS_INVALID_limit_overrides': 'Invalid custom limits (non-negative whole numbers only).',
        'cdetail_MRS_INVALID_months': 'Invalid number of months (1 to 24).',
        'cdetail_MRS_NOT_FOUND_plan': 'The plan does not exist.',
        detail_search_query_short: 'Type at least 2 characters to search.',
        detail_date_range: 'Invalid date range: "from" must not be after "to", and the range is at most three years (1096 days).',
        detail_export_rows: 'Too many rows to export (Excel / CSV up to 10,000 rows, print up to 2,000). Narrow the filters.',
        detail_totals_mismatch: 'The data changed during the export; try again.',
        detail_data_changed: 'The data changed during the export; try again.',
        detail_too_many_rows: 'Too many rows to export. Narrow the filters.',
        detail_audit_failed: 'The export could not be recorded in the log, so no file was created. Try again.',
        detail_no_rows: 'There are no rows to export for these filters.',
        detail_invoice_number_taken: 'This invoice number is already registered for this supplier (after normalization). Open the existing invoice instead of entering it again.',
        detail_file_duplicate: 'This file is already registered as a finance document. Open the existing record instead of uploading it again.',
        detail_duplicate_ref: 'A matching record already exists (duplicate number or file). Open it instead of creating a copy.',
        detail_self_approval: 'You cannot approve a record you created yourself (four-eyes rule). Another approver must do it.',
        detail_paid_by_client: 'The client paid this cost to the supplier directly, so it cannot be charged to the client as a disbursement again.',
        detail_charged_to_client: 'This cost is already charged to the client as a disbursement. Void that charge before recording a direct client payment.',
        detail_g5_only: 'The "invoiced" status is set by billing (the next stage) only.',
        detail_lines_pending_review: 'The invoice cannot be approved while lines are pending review or disputed.',
        detail_lines_unallocated: 'The invoice cannot be approved before every accepted line is fully allocated with approved allocations ({x}).',
        detail_original_file: 'Attach the original invoice file before approving it.',
        detail_late_cost: 'This is a late cost on a transaction in billing or closed; give a reason for the approval.',
        detail_discrepancy: 'The invoice header totals do not match the sum of the lines; add a note explaining the difference before approving.',
        detail_party_finance: 'Party finance data (bank, IBAN, payment terms, currency) is saved from "Finance data" only.',
        detail_finance: 'These finance figures are available to finance roles only.',
        detail_invoice_locked: 'The invoice is approved or void and cannot be edited. Mark it disputed first.',
        detail_invoice_approved: 'An allocation on an approved invoice cannot be reversed. Mark the invoice disputed first.',
        detail_has_payments: 'The invoice has recorded payments; void them first.',
        detail_has_approved_allocations: 'The invoice has approved allocations; reverse them first.',
        detail_in_use: 'This document is the original of an active invoice and cannot be voided.',
        detail_allocated: 'The line is allocated to transactions; reverse or reject its allocations before editing it.',
        detail_cost_charged: 'This cost (or its linked expected cost) is already charged to the client; it is never charged twice.',
        detail_trip_charged: 'This transport trip is already charged to the client (by its price or its cost); it is never charged twice.',
        detail_credit_exceeds_invoice: 'The credit note is larger than what is left of the original invoice after earlier notes (remaining: {x}).',
        detail_credit_target: 'A credit-note line only reduces a transaction that carries the original invoice cost, never below zero (remaining: {x}).',
        detail_credit_note_link: 'A credit note is not matched to a trip, storage case or expected cost; allocate it to the transaction only.',
        detail_credit_allocated: 'A credit note reduces this transaction; reverse the credit allocation first.',
        detail_currency_in_use: 'The case currency cannot change while allocations or charges are linked to it.',
        detail_no_accrual: '"No match" cannot be combined with a trip or storage case.',
        // G5 billing & Daftra
        detail_service_only: 'This action belongs to the server-side sync worker and cannot be called from a staff account.',
        detail_not_connected: 'The Daftra connection is not ready (not connected or sync disabled). Check the connection in "Accounting link" first.',
        detail_capability: 'The Daftra capabilities needed to push are not proven on this account ({x}). Re-run the capability check in "Accounting link".',
        detail_intent_issued: 'The invoice is issued in Daftra and frozen; {brand} never edits it. Later charges go to a supplementary invoice.',
        detail_in_invoice: 'This charge is on an invoice line; remove it from the invoice before changing its status.',
        detail_sync_in_flight: 'A Daftra sync is running or its result is still unknown; wait for reconciliation and try again.',
        detail_conflict_open: 'There is an open conflict with Daftra (the draft was edited there); resolve it first.',
        detail_remote_draft_exists: 'A draft of this invoice exists in Daftra; the intent cannot be cancelled directly.',
        detail_no_issued_final: 'A supplementary invoice needs an issued final invoice for the same transaction and currency.',
        detail_final_issued: 'The final invoice is issued; no interim invoice after it. Use a supplementary invoice.',
        detail_intent_taken: 'A billing intent already exists for this transaction, currency and purpose. Open it instead of creating a second one.',
        detail_external_id_taken: 'This Daftra client is linked to another {brand} client; one Daftra client never maps to two.',
        detail_not_eligible: 'A charge is not eligible for billing (not approved, another currency, already on an invoice, or another transaction).',
        detail_tax_rate_unmapped: 'Some lines have a VAT rate that is not allowed in the accounting link settings ({x}).',
        detail_client_review: 'The Daftra client link needs review (several possible clients were found). Choose the right one in "Accounting link".',
        detail_item_review: 'Some items need review in Daftra (a product with the same name and another code). Map them manually in "Accounting link".',
        detail_client_in_use: 'The client cannot be unlinked while it has an invoice in Daftra.',
        detail_mock_version: 'The account data changed while saving; try again.',
        detail_link_exists: 'This client is already linked to Daftra; open the existing link instead of creating a second one.',
        detail_no_conflict: 'There is no open conflict on this invoice; refresh the page.',
        detail_conflict_reason: 'This decision does not fit the conflict type ({x}).',
        detail_unlinked: 'The client link is unlinked; link the client again in "Accounting link".',
        detail_unreconciled_remote: 'The invoice create may have reached Daftra without confirmation; retry the sync so it is reconciled by reference before cancelling or removing.',
        detail_subdomain_taken: 'This Daftra account is linked to another organisation; each organisation has its own Daftra account.',
        // G6b messaging
        detail_recipient_not_authorized: 'The recipient is not verified or not authorized for this document. A document is attached only for a verified address holding a valid authorization that covers its kind.',
        detail_sensitive_ack: 'The reply carries a sensitive document: acknowledge its sensitivity and write a note before approving.',
        detail_address_taken: 'This address or number is already in use (a registered channel or another active contact).',
        detail_reply_exists: 'This conversation already has a live reply (draft, pending approval or sending); open it instead of starting a second one.',
        detail_span: 'The position of the extracted text does not match the original message text.',
        detail_placeholder: 'The template uses a placeholder that is not allowed. Use only the placeholders in the list.',
        detail_provider_terms: 'First record that the account is the organisation\'s own official account under the provider\'s terms before enabling receiving or sending.',
        detail_not_approved: 'A reply cannot be sent before it is approved.',
        detail_approval_stale: 'The text changed after approval — a new approval is required.',
        detail_four_eyes: 'The author of a reply (or the user who submitted it) cannot approve it. Another approver must do it.',
        detail_already_sent: 'This reply was already sent; it is never sent twice.',
        detail_send_unknown: 'The result of an earlier send is unknown; nothing is re-sent until it is settled by reconciliation or by a manager decision.',
        detail_not_retryable: 'This attempt cannot be retried: the provider may have received it, or the error is final.',
        detail_wa_window_closed: 'The WhatsApp 24-hour window since the last message from this number has closed; a free-form reply cannot be sent.',
        detail_channel_not_connected: 'The channel is not connected. Check it in "Channels & settings" first.',
        detail_channel_disabled: 'Sending is disabled on this channel.',
        detail_auto_reply_disabled_v1: 'Automatic replies are not enabled in the first release.',
        detail_reply_locked: 'The reply is being sent or was sent; it cannot be edited.',
        detail_not_draft: 'This action is available for drafts only.',
        detail_ai_budget: 'The month\'s estimated automated-processing cost would exceed the set budget.',
        detail_not_configured: 'The real account is not configured yet.',
        detail_attachment_not_stored: 'The attachment is not stored yet, so it cannot be downloaded.',
        'cdetail_MRS_NOT_FOUND_thread': 'The conversation does not exist or you may not view it (messaging is separated by organisation and branch).',
        'cdetail_MRS_NOT_FOUND_message': 'The message does not exist or you may not view it.',
        'cdetail_MRS_NOT_FOUND_reply': 'The reply does not exist or you may not view it.',
        'cdetail_MRS_NOT_FOUND_contact': 'The contact is not in your organisation\'s directory.',
        'cdetail_MRS_NOT_FOUND_channel': 'The channel does not exist or does not belong to your organisation.',
        'cdetail_MRS_NOT_FOUND_document': 'The document does not exist or you may not view it.',
        'cdetail_MRS_INVALID_recipient': 'The recipient is neither an active address in the contacts directory nor a participant of the conversation. Add it to the directory first.',
        'cdetail_MRS_REQUIRED_recipient': 'Choose at least one recipient for the reply.',
        'cdetail_MRS_INVALID_address': 'Invalid address or number (an e-mail address, or an international mobile number such as +9665XXXXXXXX).',
        'cdetail_MRS_INVALID_owner': 'The chosen owner has no follow-up access at the conversation\'s branch.',
        'cdetail_MRS_INVALID_document': 'The document does not belong to the transaction linked to the conversation, or it is void.',
        'cdetail_MRS_INVALID_extraction': 'The value does not match the format of this reference kind.',
        'cdetail_MRS_REQUIRED_transaction': 'Link the conversation to a transaction first.',
        'cdetail_MRS_REQUIRED_body': 'Write the reply text.',
        // 20261201000100: legacy gaps (client category / Daftra code, follow-up employee)
        'cdetail_MRS_INVALID_daftra_client_code': 'Invalid Daftra client code: Latin letters and digits only (- _ . / allowed), up to 40 characters, starting with a letter or digit.',
        'cdetail_MRS_INVALID_daftra_client_code_taken': 'This Daftra client code belongs to another client of your organisation. Open that client or use another code.',
        'cdetail_MRS_INVALID_port_category': 'Invalid client category: choose airport, port or shared.',
        'cdetail_MRS_INVALID_responsible_user_id': 'The chosen follow-up employee is not an active staff member of your organisation.',
        'cdetail_MRS_NOT_FOUND_client': 'The client does not exist or you may not view it.',
        'cdetail_MRS_FORBIDDEN_client_edit': 'Editing client data is available to clearance staff, operations / branch managers, supervisors and the admin only.'
      } });
      I.register('field', { en: {
        // document matching (20261116000100)
        invoice_extraction_id: 'Commercial invoice', bl_extraction_id: 'Bill of lading', declaration_extraction_id: 'Customs declaration',
        packing_extraction_id: 'Packing list',
        reviewed_rows: 'Reviewed fields', engine_version: 'Match version', overall: 'Overall result', counts: 'Result counts',
        rows: 'Match fields', document_match: 'Match',
        supplier_id: 'Supplier', invoice_number: 'Invoice number', invoice_date: 'Invoice date', due_date: 'Due date',
        subtotal: 'Subtotal (excl. VAT)', vat_amount: 'VAT amount', total_amount: 'Total', net_amount: 'Net', vat_rate: 'VAT rate',
        quantity: 'Quantity', unit_price: 'Unit price', description: 'Description', service_code: 'Service', line_id: 'Line', lines: 'Invoice lines',
        supplier_invoice_id: 'Supplier invoice', finance_document_id: 'Finance document', adjusts_invoice_id: 'Original invoice of the note',
        supplier_vat_number: 'Supplier VAT number', amount: 'Amount', share_pct: 'Allocation share', trip_id: 'Trip', accrual_id: 'Expected cost',
        demurrage_case_id: 'Storage / demurrage case', cost_allocation_id: 'Cost allocation', charge_id: 'Client charge',
        markup_pct: 'Markup %', paid_at: 'Payment date', collected_at: 'Collection date', method: 'Payment method', payer: 'Payer',
        operator_id: 'Operator', exception_id: 'Operational exception', free_until: 'Free time ends', charged_until: 'Charged until',
        estimated_amount: 'Estimated amount', related_invoice_id: 'Original invoice', iban_last4: 'IBAN last 4 digits', bank_name: 'Bank',
        payment_terms_days: 'Payment terms (days)', default_currency: 'Default currency', group_by: 'Group by', size_bytes: 'File size',
        storage_path: 'File path', decision: 'Decision', basis: 'Estimate basis', line_excluded: 'Excluded line', line_overhead: 'Overhead line',
        line_pending_review: 'Line pending review', line_disputed: 'Disputed line', share_total: 'Share total (over 100%)',
        // G5
        purpose: 'Billing purpose', item_key: 'Item', external_id: 'Daftra client id', external_product_id: 'Daftra product id',
        subdomain: 'Daftra subdomain', mode: 'Connection mode', allowed_vat_rates: 'Allowed VAT rates',
        default_service_vat_rate: 'Service VAT rate', reimbursable_tax_code: 'Reimbursable tax code', tax_code: 'Tax code',
        invoice_notes: 'Invoice notes', intent_id: 'Billing intent', charge_ids: 'Charges', link_id: 'Client link', job_id: 'Sync job',
        name_ar: 'Arabic name', name_en: 'English name', default_vat_rate: 'Default VAT rate',
        intent: 'Billing intent', external_invoice_id: 'Daftra invoice id',
        // G6a
        q: 'Search text', date_field: 'Date type', sort: 'Sort order', return_status: 'Container return status', trip_status: 'Trip status',
        report: 'Report type', format: 'Export format',
        // G6b
        thread: 'Conversation', reply: 'Reply', contact: 'Contact', channel: 'Channel', channel_id: 'Channel', channel_kind: 'Channel kind',
        recipient: 'Recipient', owner: 'Owner', owner_id: 'Owner', category: 'Category', template_key: 'Template', extraction: 'Extracted reference',
        body_text: 'Message text', lang: 'Language', address: 'Address or number', display_name: 'Contact name', entity_type: 'Entity type',
        party_id: 'Party', role_label: 'Role at the party', verification_method: 'Verification method', scope_type: 'Authorization scope',
        may_receive_kinds: 'Documents it may receive', may_discuss: 'Topics it may discuss', valid_from: 'Valid from', valid_until: 'Valid until',
        due_at: 'Follow-up date', priority: 'Priority', match_status: 'Link status', ai_provider: 'Automated-processing provider',
        ai_monthly_budget_usd: 'Monthly automated-processing budget', retention_days: 'Retention (days)', violation_repeat_days: 'Repeated-violation window (days)',
        default_lang: 'Default language', signature_ar: 'Arabic signature', signature_en: 'English signature', instruction_key: 'Instruction key',
        params: 'Instruction settings', placeholders: 'Template placeholders', party_kinds: 'Party kinds', operation: 'Operation',
        subject_tpl: 'Subject template', body_tpl: 'Body template', conditions: 'Conditions', allowed_categories: 'Allowed categories',
        provider_terms_ack: 'Provider terms acknowledgement', ingest_enabled: 'Receiving', send_enabled: 'Sending', default_branch_id: 'Default branch',
        box: 'Box', document_ids: 'Reply attachments', version_id: 'Reply version', outbound_id: 'Send', summary_id: 'Summary',
        message_id: 'Message', reply_to_message_id: 'Message replied to', signed_url: 'Download link'
      } });
    } catch (e) { /* Arabic messages stay */ }
  })();

  /* ------------------------------------------------------------------
     Mode detection (never crash; refuse secret keys)
     ------------------------------------------------------------------ */
  function looksSecret(key) {
    if (!key) return false;
    if (/^sb_secret_/i.test(key)) return true;
    var parts = String(key).split('.');
    if (parts.length !== 3) return false;
    try {
      var json = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      return json && json.role === 'service_role';
    } catch (e) { return false; }
  }
  var configured = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  var misconfigured = false;
  if (configured && looksSecret(cfg.supabaseAnonKey)) {
    configured = false; misconfigured = true;
    if (window.console) console.error('[Marsa] service_role/secret key detected in config.js — refusing to connect. Use the anon/publishable key.');
  }
  if (configured && !/^https:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(cfg.supabaseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(cfg.supabaseUrl)) {
    configured = false; misconfigured = true;
    if (window.console) console.error('[Marsa] supabaseUrl looks invalid — staying in demo mode.');
  }
  var ORG_SLUG = cfg.orgSlug || 'blue-sea';

  /* ------------------------------------------------------------------
     Result / error helpers
     ------------------------------------------------------------------ */
  // MarsaI18n (i18n.js) may carry 'err.<CODE>' / 'field.<f>' for the current language;
  // t() returns the key itself when a string is missing.
  function i18nStr(key) {
    var I = window.MarsaI18n;
    if (!I || typeof I.t !== 'function') return null;
    try { var s = I.t(key); return (s && s !== key) ? String(s) : null; } catch (e) { return null; }
  }
  function fieldLabel(f) {
    if (!f) return '';
    return i18nStr('field.' + f) || AR.fields[f] || f;
  }
  function fmt(tpl, f) {
    var label = fieldLabel(f);
    return String(tpl).replace(/\{f\}|\{field\}/g, label);
  }
  // G7: MRS_PLAN_LIMIT detail = metric key, MRS_PLAN_INACTIVE detail = trial_expired | suspended | cancelled
  var PLAN_CODES = { MRS_PLAN_LIMIT: 'metric_', MRS_PLAN_INACTIVE: 'inactive_' };
  function planLabel(code, f) {
    if (!f) return '';
    var k = PLAN_CODES[code] + f;
    if (!Object.prototype.hasOwnProperty.call(AR.planLabels, k)) return '';   // unknown detail: no raw key in the message
    return i18nStr('err.plan_' + k) || AR.planLabels[k];
  }
  function mkErr(code, field, raw, extra) {
    var tpl = null;
    // G6b: a detail word with its own message under this code only (MRS_NOT_FOUND 'thread', MRS_INVALID 'recipient', …)
    if (field && Object.prototype.hasOwnProperty.call(AR.codeDetails, code + ':' + field)) tpl = i18nStr('err.cdetail_' + code + '_' + field) || AR.codeDetails[code + ':' + field];
    // G4: a detail code with its own message ({x} = the extra part, e.g. line numbers)
    if (!tpl && field && Object.prototype.hasOwnProperty.call(AR.details, field)) tpl = i18nStr('err.detail_' + field) || AR.details[field];
    if (!tpl) tpl = i18nStr('err.' + code) || AR.errors[code] || i18nStr('err.UNKNOWN') || AR.errors.UNKNOWN;
    var msg = (PLAN_CODES[code] ? String(tpl).replace(/\{f\}|\{field\}/g, planLabel(code, field)) : fmt(tpl, field))
      .replace(/\{x\}/g, extra == null ? '' : String(extra)).replace(/\s*\(\)/g, '')
      .replace(/\{brand\}/g, window.MarsaI18n && typeof window.MarsaI18n.brand === 'function' ? window.MarsaI18n.brand() : 'Blue Sea');
    return { code: code, field: field || null, message: msg, raw: raw || null };
  }
  // G4 details may carry a reference after the code ('invoice_number_taken:<uuid>', 'lines_unallocated:1,3'),
  // a bare id (the existing duplicate) or a number (the remaining amount of MRS_OVER_ALLOCATED / MRS_OVERPAID)
  var UUID_DETAIL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function splitDetail(code, det) {
    var out = { field: det || null, ref: null, extra: null, remaining: null };
    if (!det) return out;
    var m = /^([a-z][a-z0-9_]*)\s*[:=\s]\s*(.+)$/.exec(det);
    if (m && (Object.prototype.hasOwnProperty.call(AR.details, m[1]) || Object.prototype.hasOwnProperty.call(AR.fields, m[1])
        || Object.prototype.hasOwnProperty.call(AR.codeDetails, code + ':' + m[1]))) {
      out.field = m[1];
      var rest = m[2].trim();
      if (UUID_DETAIL.test(rest)) out.ref = rest; else out.extra = rest.replace(/^\{|\}$/g, '');
      return out;
    }
    if (UUID_DETAIL.test(det)) { out.ref = det; out.field = code === 'MRS_INVALID' ? 'duplicate_ref' : null; return out; }
    if ((code === 'MRS_OVER_ALLOCATED' || code === 'MRS_OVERPAID') && /^-?[0-9]+(\.[0-9]+)?$/.test(det)) out.remaining = +det;
    return out;
  }
  function normalizeError(e) {
    if (!e) return mkErr('UNKNOWN');
    if (e.code && /^MRS_/.test(e.code) && e.message && e.raw !== undefined) return e; // already ours
    var msg = String(e.message || e.error_description || e.msg || '');
    var det = e.details != null ? String(e.details) : (e.detail != null ? String(e.detail) : '');
    // G4 puts the existing row id / line numbers / remaining amount in the Postgres HINT (DETAIL keeps the code word)
    var hint = e.hint != null ? String(e.hint).trim() : '';
    if (/^MRS_[A-Z_]+$/.test(msg)) {
      var sd = splitDetail(msg, det);
      if (hint) {
        if (!sd.ref && UUID_DETAIL.test(hint)) sd.ref = hint;
        else if (sd.extra == null && !UUID_DETAIL.test(hint)) sd.extra = hint;
      }
      var out = mkErr(msg, sd.field, e, sd.extra);
      if (sd.ref) out.refId = sd.ref;
      if (sd.extra != null) out.extra = sd.extra;
      // the remaining amount fills the message's {f}; it is not a field name
      if (sd.remaining != null) { out.remaining = sd.remaining; out.field = null; }
      return out;
    }
    var pg = e.code || '';
    if (pg === '23505') return mkErr('DUPLICATE', null, e);
    if (pg === '23503') return mkErr('FK', null, e);
    if (pg === '23514' || pg === '22P02' || pg === '22007' || pg === '22008') return mkErr('CHECK', null, e);
    if (pg === '42501' || /row-level security|permission denied/i.test(msg)) return mkErr('RLS', null, e);
    // GoTrue MFA (TOTP) messages
    if (/invalid totp code|invalid code|mfa_verification_failed|challenge.*expired/i.test(msg) || e.code === 'mfa_verification_failed'
        || e.code === 'mfa_challenge_expired') return mkErr('MFA_INVALID_CODE', null, e);
    if (/aal2 required|AAL2/i.test(msg) || e.code === 'insufficient_aal') return mkErr('MFA_AAL2_REQUIRED', null, e);
    // supabase-js / GoTrue: no usable session any more (expired, revoked, signed out elsewhere) → sign in again
    if (e.name === 'AuthSessionMissingError' || e.code === 'session_not_found' || e.code === 'refresh_token_not_found'
        || /auth session missing|session.*not found|invalid refresh token|refresh token not found/i.test(msg)) return mkErr('MRS_AUTH_REQUIRED', null, e);
    if (/invalid login credentials/i.test(msg)) return mkErr('AUTH_INVALID', null, e);
    if (/email not confirmed/i.test(msg)) return mkErr('AUTH_UNCONFIRMED', null, e);
    if (/already registered|already been registered|user already exists/i.test(msg)) return mkErr('AUTH_EXISTS', null, e);
    if (/password/i.test(msg) && /(weak|short|least|characters)/i.test(msg)) return mkErr('AUTH_WEAK', null, e);
    if (e.status === 429 || /rate limit|too many/i.test(msg)) return mkErr('AUTH_RATE', null, e);
    if (/failed to fetch|networkerror|load failed|network/i.test(msg)) return mkErr('MRS_NETWORK', null, e);
    return mkErr('UNKNOWN', null, e);
  }
  function ok(data) { return { data: data == null ? null : data, error: null }; }
  function fail(code, field, raw) { return { data: null, error: mkErr(code, field, raw) }; }
  function wrap(p) {
    return Promise.resolve(p).then(function (res) {
      if (res && res.error) return { data: null, error: normalizeError(res.error), count: res.count };
      return { data: res ? (res.data === undefined ? null : res.data) : null, error: null, count: res ? res.count : undefined };
    }, function (e) { return { data: null, error: normalizeError(e) }; });
  }
  function demoOnly() { return Promise.resolve(fail(misconfigured ? 'MRS_CONFIG' : 'MRS_DEMO_MODE')); }

  /* ------------------------------------------------------------------
     Lazy client
     ------------------------------------------------------------------ */
  var client = null;
  var readyPromise = null;
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      if (window.supabase && window.supabase.createClient) return resolve();
      var s = document.createElement('script');
      s.src = src; s.async = true; s.integrity = SUPABASE_UMD_SRI;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Failed to fetch supabase-js')); };
      document.head.appendChild(s);
    });
  }
  function ready() {
    if (!configured) return Promise.resolve(null);
    if (!readyPromise) {
      readyPromise = loadScript(SUPABASE_UMD).then(function () {
        client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
          auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'marsa_auth' }
        });
        api.client = client;
        return client;
      }).catch(function (e) {
        readyPromise = null;  // allow retry on next call
        throw e;
      });
    }
    return readyPromise;
  }
  // run fn(client) when online; demoFn() (or MRS_DEMO_MODE) otherwise
  function online(fn, demoFn) {
    if (!configured) return demoFn ? Promise.resolve().then(demoFn) : demoOnly();
    return ready().then(function (c) { return wrap(fn(c)); }, function (e) { return { data: null, error: normalizeError(e) }; });
  }
  function rpc(name, args, demoFn) {
    return online(function (c) { return c.rpc(name, args || {}); }, demoFn);
  }

  /* ------------------------------------------------------------------
     Idempotent RPCs (G2.13)
     The server stores (scope, key) → response. On a network error / timeout
     / gateway 5xx the SAME key is re-sent up to 2× (the server replays the
     stored response instead of doing the work twice). Still no definite
     answer → MRS_UNKNOWN_RESULT: the page keeps the key and a later retry is
     safe. Keys of calls that ended without a definite answer are remembered
     in memory per (scope + payload) for 2 minutes, so that resubmitting the
     very same data right away reuses them even when the caller did not pass
     one; any definite answer on the same record ends them, and a replay of a
     remembered key is flagged replayedEarlier (already applied earlier).
     ------------------------------------------------------------------ */
  var IDEM_RETRIES = 2;
  var IDEM_TIMEOUT_MS = 25000;
  var IDEM_BACKOFF_MS = [700, 1800];
  // 'scope|fingerprint' → {key, at, row} — only while a result is unknown, and only for a
  // short retry window: a later deliberate identical action must get a fresh key, or the
  // server would replay the old result and nothing would happen.
  var pendingKeys = {};
  var PENDING_TTL_MS = 2 * 60 * 1000;
  // a replay can never return a secret again → after an unknown result, a new click issues a new one
  var NO_KEY_REUSE = { issue_tracking_token: true };
  function newIdemKey() { return uuid(); }
  function isUuid(s) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || '')); }
  function fingerprint(scope, args) {
    var copy = {};
    Object.keys(args || {}).sort().forEach(function (k) {
      var v = args[k];
      if (k === 'p_idem_key') return;
      if (v && typeof v === 'object' && !Array.isArray(v) && (v.idempotencyKey !== undefined || v.antispam !== undefined)) {
        v = Object.assign({}, v); delete v.idempotencyKey; delete v.antispam;   // the form signals change on every submit
      }
      copy[k] = v;
    });
    try { return scope + '|' + JSON.stringify(copy); } catch (e) { return null; }
  }
  // result unknown (the server may have committed): network / timeout, or any 5xx without a
  // PostgREST / Postgres error code (gateway 502-504, Cloudflare 520-523, a bare 500)
  function isTransient(err, status) {
    if (!err) return false;
    if (err.code === 'MRS_NETWORK' || err.code === 'MRS_TIMEOUT' || err.code === 'MRS_IN_PROGRESS') return true;
    var pg = err.raw && err.raw.code;
    return !pg && (status === 0 || status >= 500);
  }
  // the record an idempotent call acts on (a definite answer for it ends every pending key on it)
  function rowOf(name, args) {
    var id = args && (args.p_transaction_id || args.p_request_id);
    return id ? name + '#' + id : null;
  }
  function takePending(fp) {
    var e = fp && pendingKeys[fp];
    if (!e) return null;
    if (Date.now() - e.at > PENDING_TTL_MS) { delete pendingKeys[fp]; return null; }
    return e.key;
  }
  function clearPending(fp, row) {
    if (fp) delete pendingKeys[fp];
    if (!row) return;
    Object.keys(pendingKeys).forEach(function (k) { if (pendingKeys[k].row === row) delete pendingKeys[k]; });
  }
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // one attempt with a timeout (AbortController when supported)
  function rpcAttempt(c, name, args) {
    var ac = typeof AbortController === 'function' ? new AbortController() : null;
    var timedOut = false, timer;
    var q = c.rpc(name, args);
    if (ac && q && typeof q.abortSignal === 'function') q = q.abortSignal(ac.signal);
    var timeout = new Promise(function (resolve) {
      timer = setTimeout(function () { timedOut = true; if (ac) ac.abort(); resolve({ error: { message: 'MRS_TIMEOUT' }, status: 0 }); }, IDEM_TIMEOUT_MS);
    });
    return Promise.race([Promise.resolve(q), timeout]).then(function (res) {
      clearTimeout(timer);
      if (timedOut) return { data: null, error: mkErr('MRS_TIMEOUT'), status: 0 };
      if (res && res.error) return { data: null, error: normalizeError(res.error), status: res.status };
      return { data: res ? (res.data === undefined ? null : res.data) : null, error: null, status: res && res.status };
    }, function (e) {
      clearTimeout(timer);
      return { data: null, error: timedOut ? mkErr('MRS_TIMEOUT') : normalizeError(e), status: 0 };
    });
  }
  // build(key) → RPC args carrying that key (in payload.idempotencyKey or p_idem_key)
  // A result with replayedEarlier:true means the key was remembered from an earlier unknown
  // result and the server replayed it: the action was ALREADY applied then (not just now).
  function idemRpc(name, key, build, demoFn) {
    if (!configured) return demoFn ? Promise.resolve().then(demoFn) : demoOnly();
    var base = build(null);
    var fp = fingerprint(name, base), row = rowOf(name, base);
    var implicit = false;
    if (!isUuid(key)) {
      var kept = NO_KEY_REUSE[name] ? null : takePending(fp);
      implicit = !!kept;
      key = kept || newIdemKey();
    }
    var args = build(key);
    return ready().then(function (c) {
      function attempt(n) {
        return rpcAttempt(c, name, args).then(function (r) {
          if (!r.error || !isTransient(r.error, r.status)) {
            clearPending(fp, row);   // definite answer (success or a real error)
            var out = { data: r.data, error: r.error, idemKey: key };
            if (implicit && r.data && r.data.replayed) out.replayedEarlier = true;
            return out;
          }
          if (n < IDEM_RETRIES) return delay(IDEM_BACKOFF_MS[n] || 2000).then(function () { return attempt(n + 1); });
          if (fp) pendingKeys[fp] = { key: key, at: Date.now(), row: row };
          return { data: null, error: mkErr('MRS_UNKNOWN_RESULT', null, r.error), idemKey: key };
        });
      }
      return attempt(0);
    }, function (e) {
      // supabase-js did not load: nothing was sent, so this is a plain network error
      return { data: null, error: normalizeError(e), idemKey: key };
    });
  }
  function withKey(payload, key) {
    var p = Object.assign({}, payload || {});
    if (key) p.idempotencyKey = key; else delete p.idempotencyKey;
    return p;
  }

  /* ------------------------------------------------------------------
     Payload mappers (request.js / contact.js record shapes → RPC payload)
     ------------------------------------------------------------------ */
  function toRequestPayload(r) {
    if (!r || typeof r !== 'object') return r;
    if (!r.client || !r.shipment) return Object.assign({ orgSlug: ORG_SLUG }, r);   // already flat
    var c = r.client, s = r.shipment, docs = [];
    Object.keys(r.documents || {}).forEach(function (k) {
      (r.documents[k] || []).forEach(function (f) { docs.push({ kind: k, name: f.name, size: f.size }); });
    });
    return {
      orgSlug: ORG_SLUG,
      fullName: c.fullName, company: c.company, phone: c.phone, email: c.email, clientType: c.clientType,
      taxId: c.taxId || c.vatNumber || '', crNumber: c.crNumber || '', contactPref: c.contactPref || '',
      direction: s.direction, service: s.service, mode: s.mode, country: s.country, port: s.port, goods: s.goods,
      hsCode: s.hsCode || '', declarationNo: s.declarationNo || '', needAci: !!s.needAci,
      value: s.value || '', currency: s.currency || '', weight: s.weightKg || '',
      containerType: s.containerType || '', containerNumbers: s.containerNumbers || [], count: s.count || '',
      blNumber: s.blNumber || '', shippingLine: s.shippingLine || '', eta: s.eta || '',
      docsLater: !!r.docsLater, notes: r.notes || '', documents: docs, calc: r.calc || null,
      terms: r.terms == null ? true : !!r.terms   // the wizard only submits after the terms checkbox is ticked
    };
  }
  function toContactPayload(m) {
    m = m || {};
    return {
      orgSlug: ORG_SLUG, name: m.name, company: m.company || '', phone: m.phone, email: m.email,
      subject: m.subject, reference: m.reference || '', message: m.message, preferred: m.preferred || 'phone',
      consent: m.consent == null ? true : !!m.consent
    };
  }

  /* ------------------------------------------------------------------
     Demo fallbacks (existing localStorage behaviour)
     ------------------------------------------------------------------ */
  function readLocal(key) {
    if (M.readLocal) return M.readLocal(key);
    try { var v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function saveLocal(key, obj) {
    if (M.saveLocal) return M.saveLocal(key, obj);
    try {
      var list = JSON.parse(localStorage.getItem(key) || '[]'); if (!Array.isArray(list)) list = [];
      list.push(Object.assign({ savedAt: new Date().toISOString() }, obj));
      localStorage.setItem(key, JSON.stringify(list)); return true;
    } catch (e) { return false; }
  }
  function genRef(prefix) {
    return M.genRef ? M.genRef(prefix) : prefix + '-' + new Date().getFullYear() + '-' + Math.random().toString(36).slice(2, 8).toUpperCase();
  }
  function demoSubmitRequest(record) {
    var rec = (record && record.client) ? record : { payload: record };
    if (!rec.ref) rec.ref = genRef('MRS');
    if (!saveLocal('marsa_requests', rec)) return fail('MRS_LOCAL_SAVE');
    return ok({ ref: rec.ref, tracking_token: null, status: 'new', created_at: new Date().toISOString(), demo: true });
  }
  function demoSubmitContact(entry) {
    var e = Object.assign({}, entry);
    if (!e.ref) e.ref = genRef('MRS');
    if (!saveLocal('marsa_messages', e)) return fail('MRS_LOCAL_SAVE');
    return ok({ ref: e.ref, created_at: new Date().toISOString(), demo: true });
  }
  function demoTrack(ref) {
    var r = String(ref || '').trim().toUpperCase();
    var hit = readLocal('marsa_requests').filter(function (x) { return x && String(x.ref || '').toUpperCase() === r; })[0];
    if (!hit) return fail('MRS_NOT_FOUND');
    return ok({
      ref: hit.ref, kind: 'request', demo: true, environment: 'demo',
      request: {
        ref: hit.ref, status: 'new', status_label_ar: 'محفوظ محليًا (نسخة عرض تجريبية)', status_label_en: 'Saved locally (demo)',
        direction: hit.shipment && hit.shipment.direction, mode: hit.shipment && hit.shipment.mode,
        created_at: hit.createdAt || hit.savedAt, reviewed_at: null
      },
      local: hit   // full local record for the existing tracking.js rendering
    });
  }

  /* ------------------------------------------------------------------
     Utilities
     ------------------------------------------------------------------ */
  function sha256Hex(input) {
    var getBuf = input instanceof ArrayBuffer ? Promise.resolve(input)
      : (input && input.arrayBuffer) ? input.arrayBuffer()
      : Promise.resolve(new TextEncoder().encode(String(input)).buffer);
    return getBuf.then(function (buf) { return crypto.subtle.digest('SHA-256', buf); }).then(function (h) {
      return Array.prototype.map.call(new Uint8Array(h), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  // storage keys: ASCII only; the original (Arabic) name is kept in documents.original_name
  function safeFileName(name) {
    var n = String(name || 'file');
    var dot = n.lastIndexOf('.');
    var ext = dot > 0 ? n.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) : '';
    var base = (dot > 0 ? n.slice(0, dot) : n).normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'file';
    return ext ? base + '.' + ext : base;
  }
  function range(q, o) {
    var limit = Math.min(Math.max(parseInt(o && o.limit, 10) || 50, 1), 500);
    var offset = Math.max(parseInt(o && o.offset, 10) || 0, 0);
    return q.range(offset, offset + limit - 1);
  }
  function likeSafe(s) { return String(s || '').replace(/[%_,()\\]/g, ' ').trim().slice(0, 60); }

  /* ------------------------------------------------------------------
     Auth + context
     ------------------------------------------------------------------ */
  var ctxCache = null;
  function signIn(email, password) {
    return online(function (c) { ctxCache = null; return c.auth.signInWithPassword({ email: String(email || '').trim(), password: password }); });
  }
  // legacy step 8: optional e-mail code login (docs/online/LEGACY_REPORTS_AR.md «الدخول برمز عبر البريد»). Never creates a user
  // (shouldCreateUser: false); the page shows ONE message whatever the answer (no user enumeration) and calls
  // otpSessionCheck() after verifyEmailOtp — the org switch and the staff rule are checked there, MFA (aal2) is unchanged.
  function requestEmailOtp(email) {
    return online(function (c) {
      ctxCache = null;
      return c.auth.signInWithOtp({ email: String(email || '').trim(), options: { shouldCreateUser: false } });
    });
  }
  function verifyEmailOtp(email, code) {
    var token = String(code == null ? '' : code).replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 1632); }).replace(/\D/g, '');
    if (!/^\d{6,10}$/.test(token)) return Promise.resolve(fail('AUTH_OTP_INVALID'));
    return online(function (c) {
      ctxCache = null;
      return c.auth.verifyOtp({ email: String(email || '').trim(), token: token, type: 'email' }).then(function (r) {
        // mark THIS session as opened by the code form of this site (otpGate checks only marked sessions, see there)
        if (r && !r.error && r.data && r.data.session) markOtpSession(r.data.session);
        return r;
      });
    });
  }
  // the code-login marker: the JWT session_id (or sub + the amr time) of a session that verifyEmailOtp opened. It tells a code
  // login apart from an e-mail LINK session (password reset, sign-up / invite confirmation), which GoTrue's implicit flow also
  // stamps amr 'otp' — those must keep working (review 2026-11-11).
  var OTP_MARK_KEY = 'marsa_otp_login';
  function jwtClaims(session) {
    try {
      var part = String(session && session.access_token || '').split('.')[1];
      if (!part) return null;
      part = part.replace(/-/g, '+').replace(/_/g, '/');
      while (part.length % 4) part += '=';
      var json = decodeURIComponent(Array.prototype.map.call(atob(part), function (ch) { return '%' + ('00' + ch.charCodeAt(0).toString(16)).slice(-2); }).join(''));
      var c = JSON.parse(json);
      return c && typeof c === 'object' ? c : null;
    } catch (e) { return null; }
  }
  function otpMarkOf(session) {
    var c = jwtClaims(session);
    if (!c) return '';
    if (c.session_id) return 'sid:' + c.session_id;
    var t = (Array.isArray(c.amr) ? c.amr : []).map(function (x) { return x && x.timestamp; }).filter(Boolean).join(',');
    return c.sub ? 'sub:' + c.sub + ':' + t : '';
  }
  function markOtpSession(session) {
    var m = otpMarkOf(session);
    try { if (m) localStorage.setItem(OTP_MARK_KEY, m); } catch (e) { /* storage blocked: the gate cannot tell; see otpGate */ }
  }
  function sessionFromOtpForm(session) {
    var m = otpMarkOf(session);
    try { return !!m && localStorage.getItem(OTP_MARK_KEY) === m; } catch (e) { return false; }
  }
  function signUp(email, password, meta) {
    meta = meta || {};
    return online(function (c) {
      return c.auth.signUp({
        email: String(email || '').trim(), password: password,
        // profile hints only — roles are NEVER taken from signup data
        options: { data: { full_name: meta.fullName || '', phone: meta.phone || '', locale: meta.locale || 'ar' },
                   emailRedirectTo: meta.redirectTo || (location.origin + location.pathname.replace(/[^/]*$/, '') + 'login.html') }
      });
    });
  }
  // per-user state of this browser: never handed to the next person who signs in here
  function clearUserState() {
    ctxCache = null; applyPlatformChrome(false);
    try { localStorage.removeItem('marsa_active_org'); } catch (e) { /* storage blocked */ }
    try { sessionStorage.removeItem('marsa_invite'); sessionStorage.removeItem('marsa_invite_signup'); } catch (e) { /* storage blocked */ }
    try { localStorage.removeItem(OTP_MARK_KEY); } catch (e) { /* storage blocked */ }
  }
  function signOut() { return online(function (c) { clearUserState(); return c.auth.signOut(); }); }
  // revokes every refresh token of this user (all browsers / devices), then clears this one.
  // Access tokens already issued elsewhere stay valid until they expire (≤ JWT expiry, 1 h default).
  function signOutEverywhere() {
    return online(function (c) { clearUserState(); return c.auth.signOut({ scope: 'global' }); });
  }
  function resetPassword(email, redirectTo) {
    return online(function (c) {
      return c.auth.resetPasswordForEmail(String(email || '').trim(),
        { redirectTo: redirectTo || (location.origin + location.pathname.replace(/[^/]*$/, '') + 'login.html#reset') });
    });
  }
  function updatePassword(newPassword) { return online(function (c) { return c.auth.updateUser({ password: newPassword }); }); }
  function currentUser() {
    return online(function (c) { return c.auth.getUser().then(function (r) { return { data: r.data ? r.data.user : null, error: r.error && r.error.name !== 'AuthSessionMissingError' ? r.error : null }; }); },
      function () { return ok(null); });
  }
  function getSession() {
    return online(function (c) { return c.auth.getSession().then(function (r) { return { data: r.data ? r.data.session : null, error: r.error }; }); },
      function () { return ok(null); }).then(function (r) {
      if (!r || r.error) return r;
      if (!r.data) { capExpiresAt = null; if (capTimer) { clearTimeout(capTimer); capTimer = null; } return r; }
      return sessionCap(r.data).then(function (expired) { return expired ? ok(null) : r; });
    });
  }

  /* ---- session cap (the old system's 12-hour sessions) ----
     MARSA_CONFIG.sessionMaxHours: absent / invalid → 12; 0 → no cap. A session is counted from ITS OWN sign-in: the
     earliest amr[].timestamp of its access token (written once per session by Auth and kept across token refreshes;
     user.last_sign_in_at only when the token has no amr — that one moves on every sign-in of the user on any device).
     The device clock is corrected by the token's iat / exp (sessionClockOffset). A session older than the cap is signed
     out on THIS device (scope local) the next time getSession() runs, or when the timer set at its expiry fires. App pages
     then go to login.html?expired=1&next=<page[#route]>#staff|#client; login.html and public pages only sign out (no
     redirect, no loop). An e-mail link (reset / invite / confirmation) signs in a NEW session, so it starts its own count:
     no page or URL is exempt. */
  var SESSION_MAX_HOURS = (function () {
    var v = cfg.sessionMaxHours;
    if (v === undefined || v === null || v === '') return 12;
    var n = Number(v);
    return (isFinite(n) && n >= 0) ? n : 12;
  })();
  var CAP_APP_PAGES = ['admin.html', 'portal.html', 'platform.html', 'ocr.html', 'bulk-upload.html', 'help.html'];
  var CAP_STORAGE_KEY = 'marsa_auth';   // = createClient auth.storageKey
  var CAP_RETRY_MS = 30000;
  function pageFile() {
    var p = '';
    try { p = String(location.pathname || ''); } catch (e) { p = ''; }
    return p.slice(p.lastIndexOf('/') + 1) || 'index.html';
  }
  var capTimer = null, capExpiresAt = null, capExpiring = null;
  // ms since epoch (server time) of the sign-in this session counts from, or null when unknown
  function sessionSignedInAt(session) {
    var c = jwtClaims(session), first = null;
    (c && Array.isArray(c.amr) ? c.amr : []).forEach(function (x) {
      var s = x && typeof x === 'object' ? Number(x.timestamp) : NaN;
      if (isFinite(s) && s > 0 && (first === null || s * 1000 < first)) first = s * 1000;
    });
    if (first !== null) return first;
    var u = session && session.user;
    var t = u && u.last_sign_in_at ? Date.parse(u.last_sign_in_at) : NaN;
    return isFinite(t) ? t : null;
  }
  // ms to add to Date.now() to get (at least approximately) the server time. A token is never issued in the future
  // (iat > now → the device is behind by at least that) and a token getSession() hands out is not expired yet
  // (now > exp → the device is ahead by at least that); otherwise 0.
  function sessionClockOffset(session) {
    var c = jwtClaims(session), now = Date.now();
    var iat = c ? Number(c.iat) * 1000 : NaN, exp = c ? Number(c.exp) * 1000 : NaN;
    if (isFinite(iat) && iat > now) return iat - now;
    if (isFinite(exp) && exp > 0 && now > exp) return exp - now;
    return 0;
  }
  function sessionExpiryOf(session) {
    if (!SESSION_MAX_HOURS) return null;
    var t = sessionSignedInAt(session);
    return t === null ? null : t + SESSION_MAX_HOURS * 3600000;
  }
  function expiredHref() {
    var page = pageFile(), h = '';
    try { h = String(location.hash || ''); } catch (e) { h = ''; }
    if (CAP_APP_PAGES.indexOf(page) === -1) page = 'admin.html';
    if (!/^#[A-Za-z0-9/_-]{1,120}$/.test(h)) h = '';
    return 'login.html?expired=1&next=' + encodeURIComponent(page + h) + (page === 'portal.html' ? '#client' : '#staff');
  }
  // signs out locally; a failed logout call (offline / 5xx keeps the stored session in supabase-js) → the stored
  // session is removed here, and the session counts as ended only once getSession() no longer returns it
  function expireSession() {
    if (capExpiring) return capExpiring;
    if (capTimer) { clearTimeout(capTimer); capTimer = null; }
    capExpiring = online(function (c) {
      clearUserState();
      return c.auth.signOut({ scope: 'local' }).then(function (r) {
        if (!r || !r.error) return { data: true, error: null };
        try { localStorage.removeItem(CAP_STORAGE_KEY); } catch (e) { /* storage blocked */ }
        return c.auth.getSession().then(function (g) {
          return { data: !(g && g.data && g.data.session), error: null };
        }, function () { return { data: false, error: null }; });
      }, function () {
        try { localStorage.removeItem(CAP_STORAGE_KEY); } catch (e) { /* storage blocked */ }
        return { data: false, error: null };
      });
    }).then(function (r) {
      capExpiring = null; capExpiresAt = null;
      if (!r || r.data !== true) {
        // not gone yet: this page still treats it as signed out, and tries again shortly
        capTimer = setTimeout(function () { capTimer = null; getSession(); }, CAP_RETRY_MS);
        return true;
      }
      if (CAP_APP_PAGES.indexOf(pageFile()) !== -1) {
        try { location.replace(expiredHref()); } catch (e) { /* blocked navigation: the page gates stay (signed out) */ }
      }
      return true;
    });
    return capExpiring;
  }
  // → Promise<true> when the session was over the cap (and is now signed out), <false> otherwise (a timer is set at its expiry)
  function sessionCap(session) {
    if (!SESSION_MAX_HOURS || !session) return Promise.resolve(false);
    var exp = sessionExpiryOf(session);
    capExpiresAt = exp;
    if (exp === null) return Promise.resolve(false);   // no sign-in time known: not capped
    var left = exp - (Date.now() + sessionClockOffset(session));
    if (left <= 0) return expireSession();
    if (capTimer) clearTimeout(capTimer);
    // re-checked through getSession() at the expiry (setTimeout caps at 2^31-1 ms; a longer cap is re-armed then)
    capTimer = setTimeout(function () { capTimer = null; getSession(); }, Math.min(left + 1000, 2147483647));
    return Promise.resolve(false);
  }
  // ISO time (server clock) the current session ends under the cap (after getSession() ran), or null (no cap / unknown / signed out)
  function sessionExpiresAt(session) {
    var exp = session ? sessionExpiryOf(session) : capExpiresAt;
    return exp === null || exp === undefined ? null : new Date(exp).toISOString();
  }
  // cb(event, session) — returns an unsubscribe function (no-op in demo)
  function onAuth(cb) {
    var unsub = function () {};
    if (!configured) return unsub;
    ready().then(function (c) {
      var sub = c.auth.onAuthStateChange(function (event, session) {
        ctxCache = null;
        try { cb(event, session); } catch (e) { if (window.console) console.error(e); }
      });
      unsub = function () { sub.data.subscription.unsubscribe(); };
    }, function () {});
    return function () { unsub(); };
  }
  var ctxPending = null;
  function myContext(force) {
    if (!configured) return demoOnly();
    if (ctxCache && !force) return Promise.resolve(ok(ctxCache));
    if (ctxPending && !force) return ctxPending;   // share one in-flight call between callers
    var p = rpc('my_context').then(function (r) {
      if (ctxPending === p) ctxPending = null;
      if (!r.error) { ctxCache = r.data; applyPlatformChrome(!!(r.data && r.data.is_platform_admin)); }
      return r;
    });
    ctxPending = p;
    return p;
  }

  /* ---- MFA (TOTP, Supabase Auth MFA; docs/online/MFA_SPEC.md §5.1) ----
     Only these wrappers call c.auth.mfa.*; pages use MarsaApi.mfa*. */
  var MFA_QR_RE = /^data:image\/svg\+xml[;,]/;
  // { verified: [factor], unverified: [factor] } — TOTP factors of the signed-in user
  function mfaFactors() {
    return online(function (c) {
      return c.auth.mfa.listFactors().then(function (r) {
        if (r.error) return { data: null, error: r.error };
        var all = (r.data && (r.data.all || r.data.totp)) || [], out = { verified: [], unverified: [] };
        all.forEach(function (f) {
          if (!f || (f.factor_type && f.factor_type !== 'totp')) return;
          (f.status === 'verified' ? out.verified : out.unverified).push(f);
        });
        return { data: out, error: null };
      });
    }, function () { return ok({ verified: [], unverified: [] }); });
  }
  // { current: 'aal1'|'aal2'|null, next: 'aal1'|'aal2'|null }
  function mfaAal() {
    return online(function (c) {
      return c.auth.mfa.getAuthenticatorAssuranceLevel().then(function (r) {
        if (r.error) return { data: null, error: r.error };
        return { data: { current: (r.data && r.data.currentLevel) || null, next: (r.data && r.data.nextLevel) || null }, error: null };
      });
    }, function () { return ok({ current: null, next: null }); });
  }
  // drops stale half-enrollments, then starts a new TOTP enrollment → { factorId, qr (SVG data URI or null), secret }
  function mfaEnroll() {
    return online(function (c) {
      return c.auth.mfa.listFactors().then(function (lr) {
        var stale = ((lr && lr.data && lr.data.all) || []).filter(function (f) { return f && f.status !== 'verified'; });
        return stale.reduce(function (p, f) {
          return p.then(function () { return c.auth.mfa.unenroll({ factorId: f.id }).catch(function () { return null; }); });
        }, Promise.resolve());
      }).then(function () {
        return c.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Marsa ' + new Date().toISOString() });
      }).then(function (r) {
        if (r.error) return { data: null, error: r.error };
        var d = r.data || {}, totp = d.totp || {};
        var qr = typeof totp.qr_code === 'string' && MFA_QR_RE.test(totp.qr_code) ? totp.qr_code : null;
        return { data: { factorId: d.id, qr: qr, secret: typeof totp.secret === 'string' ? totp.secret : '' }, error: null };
      });
    });
  }
  function mfaVerify(factorId, code) {
    return online(function (c) {
      return c.auth.mfa.challengeAndVerify({ factorId: factorId, code: String(code || '') }).then(function (r) {
        if (!r.error) { ctxCache = null; ctxPending = null; }
        return r;
      });
    });
  }
  function mfaUnenroll(factorId) {
    return online(function (c) {
      return c.auth.mfa.unenroll({ factorId: factorId }).then(function (r) {
        if (r.error) return r;
        ctxCache = null; ctxPending = null;
        return c.auth.refreshSession().then(function () { return r; }, function () { return r; });
      });
    });
  }
  // pure: the my_context().mfa object; a context without it (migration not applied yet) counts as satisfied
  function mfaState(ctx) {
    var m = ctx && ctx.mfa;
    if (!m || typeof m !== 'object') return { required: false, satisfied: true, enrolled: false, aal: 'aal1', reasons: [] };
    return { required: !!m.required, satisfied: m.satisfied !== false, enrolled: !!m.enrolled,
             aal: m.aal || 'aal1', reasons: Array.isArray(m.reasons) ? m.reasons : [] };
  }
  function myMemberships() {
    return myContext().then(function (r) { return r.error ? r : ok(r.data.memberships || []); });
  }
  // [data-platform-only] (nav link to platform.html) — cosmetic only; the RPCs enforce access
  function applyPlatformChrome(show) {
    try {
      Array.prototype.forEach.call(document.querySelectorAll('[data-platform-only]'), function (el) { el.hidden = !show; });
    } catch (e) { /* no DOM yet */ }
  }
  var ROLE_RANK = ['client', 'clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'branch_manager', 'operations_manager', 'supervisor', 'admin'];

  /* ---- active organization (users with memberships in more than one org) ----
     localStorage marsa_active_org holds a UUID; it is only honoured while
     my_context() still lists an active membership in that org. Default:
     the configured orgSlug, then the first org with a staff role, then the
     first org at all. */
  var ACTIVE_ORG_KEY = 'marsa_active_org';
  function readActiveOrg() { try { return localStorage.getItem(ACTIVE_ORG_KEY) || null; } catch (e) { return null; } }
  function writeActiveOrg(id) {
    try { if (id) localStorage.setItem(ACTIVE_ORG_KEY, id); else localStorage.removeItem(ACTIVE_ORG_KEY); } catch (e) { /* storage blocked */ }
  }
  function ctxOrgIds(ctx) {
    var ids = [];
    ((ctx && ctx.memberships) || []).forEach(function (m) { if (m.org_id && ids.indexOf(m.org_id) === -1) ids.push(m.org_id); });
    ((ctx && ctx.organizations) || []).forEach(function (o) { if (o.org_id && ids.indexOf(o.org_id) === -1) ids.push(o.org_id); });
    return ids;
  }
  function pickActiveOrg(ctx) {
    var ids = ctxOrgIds(ctx), mships = (ctx && ctx.memberships) || [];
    var stored = readActiveOrg();
    if (stored && ids.indexOf(stored) !== -1) return stored;
    var bySlug = mships.filter(function (m) { return m.org_slug === ORG_SLUG; })[0];
    if (bySlug) return bySlug.org_id;
    var staff = mships.filter(function (m) { return m.role && m.role !== 'client'; })[0];
    if (staff) return staff.org_id;
    var clientOrg = ((ctx && ctx.clients) || [])[0];
    return ids[0] || (clientOrg && clientOrg.org_id) || null;
  }
  function activeOrgId() {
    if (!configured) return demoOnly();
    return myContext().then(function (r) { return r.error ? r : ok(pickActiveOrg(r.data)); });
  }
  function setActiveOrg(id) {
    if (!configured) return demoOnly();
    return myContext().then(function (r) {
      if (r.error) return r;
      if (!id || ctxOrgIds(r.data).indexOf(id) === -1) return fail('MRS_FORBIDDEN', 'organization');
      var changed = readActiveOrg() !== id;
      writeActiveOrg(id);
      if (changed) {
        try { window.dispatchEvent(new CustomEvent('marsa:orgchange', { detail: { orgId: id } })); } catch (e) { /* old browser */ }
      }
      return ok(id);
    });
  }
  // memberships of the requested org: by slug when given, otherwise the active org
  function orgMemberships(orgSlug) {
    return myContext().then(function (r) {
      if (r.error) return r;
      var all = r.data.memberships || [];
      if (orgSlug) return ok(all.filter(function (m) { return m.org_slug === orgSlug; }));
      var oid = pickActiveOrg(r.data);
      return ok(all.filter(function (m) { return m.org_id === oid; }));
    });
  }
  // highest role in the active org (or orgSlug), null when none
  function myRole(orgSlug) {
    return orgMemberships(orgSlug).then(function (r) {
      if (r.error) return r;
      var roles = r.data.map(function (m) { return m.role; });
      roles.sort(function (a, b) { return ROLE_RANK.indexOf(b) - ROLE_RANK.indexOf(a); });
      return ok(roles[0] || null);
    });
  }
  function hasRole(roles, orgSlug) {
    var want = [].concat(roles);
    return orgMemberships(orgSlug).then(function (r) {
      if (r.error) return r;
      return ok(r.data.some(function (m) { return want.indexOf(m.role) !== -1; }));
    });
  }
  function isStaff(orgSlug) { return hasRole(ROLE_RANK.slice(1), orgSlug); }
  function isPlatformAdmin() {
    if (!configured) return Promise.resolve(ok(false));
    return myContext().then(function (r) { return r.error ? r : ok(!!(r.data && r.data.is_platform_admin)); });
  }
  function orgId(orgSlug) {
    if (!orgSlug) {
      return activeOrgId().then(function (r) { return r.error ? r : (r.data ? r : fail('MRS_FORBIDDEN', 'organization')); });
    }
    return myMemberships().then(function (r) {
      if (r.error) return r;
      var m = r.data.filter(function (x) { return x.org_slug === orgSlug; })[0];
      return m ? ok(m.org_id) : fail('MRS_FORBIDDEN', 'organization');
    });
  }
  function setMyLocale(l) {
    var locale = l === 'en' ? 'en' : 'ar';
    if (!configured) return Promise.resolve(ok(null));
    return currentUser().then(function (u) {
      if (u.error || !u.data) return ok(null);   // signed out: nothing to store server-side
      return online(function (c) { return c.from('profiles').update({ locale: locale }).eq('id', u.data.id).select('id,locale').maybeSingle(); })
        .then(function (r) {
          if (!r.error && ctxCache && ctxCache.profile) ctxCache.profile.locale = locale;
          return r;
        });
    });
  }

  /* ------------------------------------------------------------------
     Public RPCs (anon allowed)
     ------------------------------------------------------------------ */
  // idempotent: record.idempotencyKey (or opts.idemKey) is used when given, otherwise one is
  // generated and kept for the automatic retries (and for a resubmit of the same data after
  // MRS_UNKNOWN_RESULT). The result carries it as r.idemKey.
  // opts.antispam = formSignals(form): {hp, elapsedMs} → payload.antispam (20261113000100; the server strips it before
  // the idempotency hash, so a retry with the same key still replays)
  function submitServiceRequest(record, opts) {
    var key = (opts && opts.idemKey) || (record && record.idempotencyKey);
    var base = withSignals(toRequestPayload(record), opts);
    return idemRpc('submit_service_request', key, function (k) { return { payload: withKey(base, k) }; },
      function () { return demoSubmitRequest(record); }).then(noteRefusal('submit_service_request'));
  }
  function submitContactMessage(entry, opts) {
    var key = (opts && opts.idemKey) || (entry && entry.idempotencyKey);
    var base = withSignals(toContactPayload(entry), opts);
    return idemRpc('submit_contact_message', key, function (k) { return { payload: withKey(base, k) }; },
      function () { return demoSubmitContact(entry); }).then(noteRefusal('submit_contact_message'));
  }
  /* ---- public anti-spam: decoy field + render time (docs/online/ANTISPAM_AR.md) ----
     armForm(form) once when the form is shown; formSignals(form) at submit → {hp, elapsedMs}.
     The decoy is the form's [data-hp] input (hidden from people and assistive tech; bots fill it). */
  function armForm(form) {
    if (form && form.setAttribute && !form.getAttribute('data-rendered-at')) form.setAttribute('data-rendered-at', String(Date.now()));
    return form;
  }
  function formSignals(form) {
    if (!form || !form.getAttribute) return null;
    // no render time (form not armed): elapsedMs null → the server skips the fill-time check (never a false 0 ms)
    var t0 = +form.getAttribute('data-rendered-at');
    var hp = form.querySelector ? form.querySelector('[data-hp]') : null;
    return { hp: hp ? String(hp.value || '').slice(0, 200) : '',
      elapsedMs: t0 > 0 ? Math.max(0, Math.min(Math.round(Date.now() - t0), 2000000000)) : null };
  }
  function withSignals(payload, opts) {
    var a = opts && opts.antispam;
    if (!a || typeof a !== 'object' || !payload || typeof payload !== 'object') return payload;
    var ms = a.elapsedMs == null || !isFinite(+a.elapsedMs) ? null : Math.max(0, Math.min(Math.round(+a.elapsedMs), 2000000000));
    return Object.assign({}, payload, { antispam: { hp: String(a.hp == null ? '' : a.hp).slice(0, 200), elapsedMs: ms } });
  }
  // a refusal is counted for monitoring through the error beacon (code only, no form data; deduped, capped per page)
  function noteRefusal(name) {
    return function (r) {
      if (r && r.error && r.error.code === 'MRS_RATE_LIMITED') reportError('MRS_RATE_LIMITED', 'public refusal: ' + name + (r.error.field ? ' ' + r.error.field : ''));
      return r;
    };
  }
  function healthCheck() { return rpc('health_check'); }
  // client error log (anon + authenticated); the server truncates, scrubs and rate-limits
  function logClientError(p) {
    if (!configured) return Promise.resolve(ok({ logged: false }));
    p = p || {};
    return rpc('log_client_error', { p_payload: {
      page: String(p.page || location.pathname || '').slice(0, 200),
      code: p.code ? String(p.code).slice(0, 60) : null,
      message: String(p.message || '').slice(0, 500),
      ua: String(p.ua || (navigator && navigator.userAgent) || '').slice(0, 200),
      orgId: p.orgId || null              // 0300 reads payload.orgId (used only when the caller is a member)
    } });
  }
  /* ---- invitations: public side (login.html?invite=…) ---- */
  function invitationPreview(token) {
    var t = String(token || '').trim();
    if (!/^[0-9a-f]{64}$/i.test(t)) return configured ? Promise.resolve(fail('MRS_NOT_FOUND')) : demoOnly();
    return rpc('invitation_preview', { p_token: t });
  }
  function acceptInvitation(token) {
    var t = String(token || '').trim();
    if (!/^[0-9a-f]{64}$/i.test(t)) return configured ? Promise.resolve(fail('MRS_NOT_FOUND')) : demoOnly();
    return rpc('accept_invitation', { p_token: t }).then(function (r) {
      ctxCache = null; ctxPending = null;   // new membership / client link
      return r;
    });
  }
  function publicTrack(ref, token) {
    return rpc('public_track', { p_ref: String(ref || '').trim(), p_token: String(token || '').trim() }, function () { return demoTrack(ref); })
      .then(trackMiss).then(noteRefusal('public_track'));
  }
  // 20261113000100: a miss is the value {not_found: true} (so the server counts failed guesses) → the same
  // MRS_NOT_FOUND error the pages already show
  function trackMiss(r) {
    if (r && !r.error && r.data && r.data.not_found === true) return fail('MRS_NOT_FOUND');
    return r;
  }
  var labelCache = {};
  function statusLabels(domain) {
    if (labelCache[domain]) return Promise.resolve(ok(labelCache[domain]));
    return online(function (c) {
      return c.from('status_labels').select('code,sort,label_ar,label_en,client_visible').eq('domain', domain).order('sort');
    }, function () { return ok([]); }).then(function (r) { if (!r.error && r.data && r.data.length) labelCache[domain] = r.data; return r; });
  }

  /* ------------------------------------------------------------------
     Organization / branches / memberships (admin)
     ------------------------------------------------------------------ */
  function getOrg(orgSlug) {
    return online(function (c) { return c.from('organizations').select('id,slug,name_ar,name_en,environment,default_locale').eq('slug', orgSlug || ORG_SLUG).maybeSingle(); });
  }
  function listBranches(oid) {
    return online(function (c) {
      var q = c.from('branches').select('id,org_id,code,name_ar,name_en,city,is_active').order('code');
      return oid ? q.eq('org_id', oid) : q;
    });
  }
  function listMemberships(oid) {
    return online(function (c) {
      var q = c.from('memberships').select('id,user_id,org_id,branch_id,role,is_active,created_at,profiles(full_name,phone)').order('created_at');
      return oid ? q.eq('org_id', oid) : q;
    });
  }
  // memberships are written ONLY through the admin RPCs (0650): they refuse self-changes and
  // removing the last active admin. Direct table writes are revoked server-side.
  // admin_add_member is SQL-Editor only since G2 (0200 revokes EXECUTE from authenticated:
  // account-existence oracle). Kept for API compatibility; staff are added with invite().
  function addMembership(m) {
    m = m || {};
    if (!m.email) return Promise.resolve(fail('MRS_REQUIRED', 'email'));
    return Promise.resolve(fail('MRS_FORBIDDEN', 'invite'));
  }
  function setMembershipActive(id, active) {
    return rpc('admin_set_member_active', { p_membership: id, p_active: !!active });
  }
  function listMembers(oid) { return rpc('admin_list_members', { p_org: oid }); }
  // three sign-in tiers (20261215000100): the organisation owner hands the owner flag to another active org-wide
  // admin of the same org → jsonb; MRS_FORBIDDEN owner_only when the caller is not the owner
  function ownerTransfer(oid, membershipId) { return rpc('owner_transfer', { p_org: oid, p_membership: membershipId }); }
  function updateOrg(oid, payload) { return rpc('admin_update_org', { p_org: oid, p_payload: payload || {} }); }
  function createBranch(oid, payload) { return rpc('admin_create_branch', { p_org: oid, p_payload: payload || {} }); }
  function updateBranch(id, payload) { return rpc('admin_update_branch', { p_branch: id, p_payload: payload || {} }); }
  // payload = { email, role, branch_id?, client_id?, idempotencyKey? } → { invitation_id, email, role,
  // expires_at, token, accept_path } — token is shown ONCE (on a replay: token null + token_shown true)
  function invite(oid, payload) {
    var key = payload && payload.idempotencyKey;
    return idemRpc('admin_invite', key, function (k) { return { p_org: oid, p_payload: withKey(payload, k) }; });
  }
  function listInvitations(oid) { return rpc('admin_list_invitations', { p_org: oid }); }
  function revokeInvitation(id) { return rpc('admin_revoke_invitation', { p_invitation: id }); }
  function reissueInvitation(id) { return rpc('admin_reissue_invitation', { p_invitation: id }); }
  // filters = { table_name, actor, from, to, row_id, limit (≤200), before_id }
  function auditLog(oid, filters) { return rpc('admin_audit_log', { p_org: oid, p_filters: filters || {} }); }
  // org admin: errors of one org; without an org id: platform admin view of all orgs
  function recentErrors(oid) { return oid ? rpc('admin_recent_errors', { p_org: oid }) : rpc('platform_recent_errors'); }

  /* ------------------------------------------------------------------
     Platform admin (platform_admins; organizations only, no tenant data)
     ------------------------------------------------------------------ */
  function platformListOrgs() { return rpc('platform_list_orgs'); }
  // payload = { slug, name_ar, name_en?, ref_prefix, default_locale?, branch:{code, name_ar, name_en?, city?},
  //             admin_email, idempotencyKey? } → { org_id, slug, branch_id, invitation_id, token, accept_path }
  function platformCreateOrg(payload) {
    var key = payload && payload.idempotencyKey;
    return idemRpc('platform_create_org', key, function (k) { return { p_payload: withKey(payload, k) }; });
  }
  function platformSetOrgActive(id, active) { return rpc('platform_set_org_active', { p_org: id, p_active: !!active }); }
  // org without an active admin: new one-time link for its pending first-admin invitation
  // → { org_id, invitation_id, email, expires_at, token, accept_path } (shown once, never stored)
  function platformReissueAdminInvitation(orgId) { return rpc('platform_reissue_admin_invitation', { p_org: orgId }); }
  function platformRecentErrors() { return rpc('platform_recent_errors'); }

  /* ------------------------------------------------------------------
     G7 plans, subscriptions & usage (docs/online/G7_SPEC.md §RPC list) — counts only, never tenant rows.
     The limits are enforced by the server (MRS_PLAN_LIMIT / MRS_PLAN_INACTIVE); the UI only shows usage.
     ------------------------------------------------------------------ */
  // → [{code, name_ar, name_en, sort, is_active, limits{users, branches, transactions_month, storage_mb, messages_month, ai_runs_month}, price_monthly_sar, notes, orgs}]
  function platformListPlans() { return rpc('platform_list_plans'); }
  // payload = {name_ar, name_en?, sort?, is_active?, limits:{…six keys, null = unlimited}, price_monthly_sar?, notes?}; code immutable once created
  function platformSavePlan(code, payload) { return rpc('platform_save_plan', { p_code: code, p_payload: payload || {} }); }
  /* ---- the platform and the office are separate (20261216009500, owner review 26 Nov) ----
     publicPlans: the active public plans for the platform home page (anon) →
       [{code, name_ar, name_en, sort, price_monthly_sar (null = on request), currency, period, limits{…}}]
     submitPlatformSignup: the platform subscription request (anon; anti-spam like the contact form: opts.antispam =
       formSignals(form)); entry = {office_name, contact_name, phone, email, city, plan_code?, notes?, lang, consent} → {ref}
     The requests reach the platform panel only (platformListSignupRequests), never an office inbox.
     No demo fallback: demo mode answers MRS_DEMO_MODE (the page then says it could not send, nothing is kept locally). */
  function publicPlans() { return rpc('public_plans'); }
  function submitPlatformSignup(entry, opts) {
    var e = entry || {};
    var key = (opts && opts.idemKey) || e.idempotencyKey;
    var base = withSignals({ office_name: e.office_name || '', contact_name: e.contact_name || '', phone: e.phone || '', email: e.email || '',
      city: e.city || '', plan_code: e.plan_code || null, notes: e.notes || null, lang: e.lang === 'en' ? 'en' : 'ar', consent: !!e.consent }, opts);
    return idemRpc('submit_platform_signup', key, function (k) { return { payload: withKey(base, k) }; })
      .then(noteRefusal('submit_platform_signup'));
  }
  // platform admins: the requests (newest first; status = new | contacted | converted | rejected | null = all)
  function platformListSignupRequests(status) { return rpc('platform_list_signup_requests', { p_status: status || null, p_limit: 200 }); }
  function platformSetSignupRequest(id, status, note) { return rpc('platform_set_signup_request', { p_id: id, p_status: status, p_note: note || null }); }
  // platform admins: show / hide a plan on the platform home page (pilot is never shown)
  function platformSetPlanPublic(code, isPublic) { return rpc('platform_set_plan_public', { p_code: code, p_public: !!isPublic }); }
  // AI provider keys (20261209000100, owner 22 Nov 2026) — platform admins. The key is sent once to the database
  // (kept in Vault) and never read back: the list carries the last 4 characters only.
  var AI_PROVIDER_CODES = ['anthropic', 'openai', 'gemini'];
  function platformAiProviders() { return rpc('platform_ai_providers'); }
  function platformAiSetKey(provider, key) {
    if (AI_PROVIDER_CODES.indexOf(provider) === -1) return Promise.resolve(fail('MRS_INVALID', 'provider'));
    var k = String(key == null ? '' : key).trim();
    if (k.length < 20 || k.length > 400 || /\s/.test(k)) return Promise.resolve(fail('MRS_INVALID', 'key'));
    return rpc('platform_ai_set_key', { p_provider: provider, p_key: k });
  }
  function platformAiClearKey(provider) { return rpc('platform_ai_clear_key', { p_provider: provider }); }
  function platformAiSaveProvider(provider, payload) { return rpc('platform_ai_save_provider', { p_provider: provider, p_payload: payload || {} }); }
  // the connection test: the Edge Function lists the provider's models with the saved key → {provider, ok, note, models}
  function platformAiTestKey(provider) {
    if (!configured) return demoOnly();
    if (AI_PROVIDER_CODES.indexOf(provider) === -1) return Promise.resolve(fail('MRS_INVALID', 'provider'));
    return ready().then(function (c) {
      return c.functions.invoke('ai-extract', { body: { action: 'provider_test', provider: provider } }).then(function (res) {
        if (res && !res.error && res.data && typeof res.data === 'object' && typeof res.data.ok === 'boolean') return ok(res.data);
        return aiEdgeError(res && res.error);
      }, function (e) { return { data: null, error: normalizeError(e) }; });
    }, function (e) { return { data: null, error: normalizeError(e) }; });
  }
  // 20261214000100: the tier of the platform key (gemini 'free' only with consent = true)
  function platformAiSetKeyTier(provider, tier, consent) {
    if (AI_PROVIDER_CODES.indexOf(provider) === -1) return Promise.resolve(fail('MRS_INVALID', 'provider'));
    return rpc('platform_ai_set_key_tier', { p_provider: provider, p_tier: tier === 'free' ? 'free' : 'paid', p_consent: consent === true });
  }
  // 20261214000100: an office's own AI key (org admins). orgAiKeys → [{provider, sort, key: {last4, tier, test…} | null,
  //   platform_key: boolean, platform_tier}]; the key itself is never returned
  function orgAiKeys(oid) { return rpc('org_ai_keys', { p_org: oid }); }
  function orgAiSetKey(oid, provider, key, tier, consent) {
    if (AI_PROVIDER_CODES.indexOf(provider) === -1) return Promise.resolve(fail('MRS_INVALID', 'provider'));
    var k = String(key == null ? '' : key).trim();
    if (k.length < 20 || k.length > 400 || /\s/.test(k)) return Promise.resolve(fail('MRS_INVALID', 'key'));
    var t = tier === 'free' ? 'free' : 'paid';
    if (t === 'free' && consent !== true) return Promise.resolve(fail('MRS_AI_FREE_CONSENT'));
    return rpc('org_ai_set_key', { p_org: oid, p_provider: provider, p_key: k, p_tier: t, p_consent: consent === true });
  }
  function orgAiClearKey(oid, provider) { return rpc('org_ai_clear_key', { p_org: oid, p_provider: provider }); }
  // the office key's connection test (the Edge Function, the office's own key only) → {provider, ok, note, models}
  function orgAiTestKey(oid, provider) {
    if (!configured) return demoOnly();
    if (AI_PROVIDER_CODES.indexOf(provider) === -1) return Promise.resolve(fail('MRS_INVALID', 'provider'));
    return ready().then(function (c) {
      return c.functions.invoke('ai-extract', { body: { action: 'org_key_test', org_id: oid, provider: provider } }).then(function (res) {
        if (res && !res.error && res.data && typeof res.data === 'object' && typeof res.data.ok === 'boolean') return ok(res.data);
        return aiEdgeError(res && res.error);
      }, function (e) { return { data: null, error: normalizeError(e) }; });
    }, function (e) { return { data: null, error: normalizeError(e) }; });
  }
  // → [{org_id, slug, name_ar, name_en, is_active, plan_code, plan_name_ar, plan_name_en, status, period_start, period_end,
  //     limit_overrides, limits, usage, over_limit[], status_reason, suspended_at, updated_at}]
  function platformListSubscriptions() { return rpc('platform_list_subscriptions'); }
  // payload = {plan_code, status: 'trial'|'active', period_start, period_end?, limit_overrides?, reason} → {subscription, usage, over_limit[]}
  // idempotent (p_idem_key): the same key is re-sent on a network error / timeout
  function platformSetOrgPlan(orgId, payload, idemKey) {
    return idemRpc('platform_set_org_plan', idemKey, function (k) { return { p_org: orgId, p_payload: payload || {}, p_idem_key: k }; });
  }
  // status → suspended (or cancelled with cancel=true) + organizations.is_active=false; already so → {unchanged:true}
  function platformSuspendOrg(orgId, reason, cancel) { return rpc('platform_suspend_org', { p_org: orgId, p_reason: reason, p_cancel: !!cancel }); }
  // status → active + organizations.is_active=true; already active → {unchanged:true}
  function platformActivateOrg(orgId, reason) { return rpc('platform_activate_org', { p_org: orgId, p_reason: reason }); }
  // → {org_id, limits, current, history:[{period_start, transactions_month, messages_month, ai_runs_month}], storage_mb, events:[…]}
  function platformOrgUsage(orgId, months) {
    var args = { p_org: orgId };
    if (months != null) args.p_months = months;
    return rpc('platform_org_usage', args);
  }
  function platformRecountUsage(orgId) { return rpc('platform_recount_usage', { p_org: orgId }); }
  // org admin of p_org: {plan_code, plan_name_ar, plan_name_en, status, period_start, period_end, limits, usage, over_limit[]} (no price)
  function orgSubscription(orgId) { return rpc('org_subscription', { p_org: orgId }); }

  // Internal staff fields (transactions.notes, clients.notes/classification) are not selectable by
  // the API roles (0700 column grants). Staff get them through staff_internal_fields(); for clients
  // the RPC returns nothing, so the fields stay absent.
  function withInternal(table, res) {
    if (!res || res.error || !res.data) return Promise.resolve(res);
    var rows = Array.isArray(res.data) ? res.data : [res.data];
    var ids = rows.map(function (r) { return r && r.id; }).filter(Boolean).slice(0, 500);
    if (!ids.length) return Promise.resolve(res);
    return isStaff().then(function (st) {
      if (st.error || !st.data) return res;
      return rpc('staff_internal_fields', { p_table: table, p_ids: ids }).then(function (r) {
        if (r.error || !r.data) return res;
        rows.forEach(function (row) { if (row && r.data[row.id]) Object.assign(row, r.data[row.id]); });
        return res;
      });
    });
  }

  /* ------------------------------------------------------------------
     Optional columns (owner review 26 Nov: 20261216008300_house_bl_fasah_no)
     A column added by a migration that may not be applied yet. Reads ask for it and, when the database answers
     42703 / PGRST204 naming it, remember it as missing and read again without it; writes drop it and retry (the
     result then carries droppedColumns). hasColumn(table, col) → Promise<boolean> lets a screen hide the field.
     ------------------------------------------------------------------ */
  var OPT_COLS = { transactions: { house_bl_number: null }, clients: { fasah_importer_no: null } };   // null = unknown
  function optCols(table) {
    var m = OPT_COLS[table] || {};
    return Object.keys(m).filter(function (k) { return m[k] !== false; }).map(function (k) { return ',' + k; }).join('');
  }
  // the optional column of `table` an error says is missing (and marks it so), else null
  function optColMissing(table, res) {
    var e = res && res.error, raw = e && e.raw, m = OPT_COLS[table];
    if (!e || !raw || !m || (raw.code !== '42703' && raw.code !== 'PGRST204')) return null;
    var txt = String(raw.message || '') + ' ' + String(raw.details || '') + ' ' + String(raw.hint || '');
    var hit = Object.keys(m).filter(function (k) { return m[k] !== false && txt.indexOf(k) !== -1; })[0] || null;
    if (hit) m[hit] = false;
    return hit;
  }
  function optColSeen(table, res) {
    var m = OPT_COLS[table], row = res && !res.error && res.data ? (Array.isArray(res.data) ? res.data[0] : res.data) : null;
    if (!m || !row) return;
    Object.keys(m).forEach(function (k) { if (m[k] === null && k in row) m[k] = true; });
  }
  // run(c, optionalColsText) → a PostgREST builder; read again without a column the database does not have
  function optRead(table, run) {
    var go = function (left) {
      return online(function (c) { return run(c, optCols(table)); }).then(function (res) {
        if (left > 0 && optColMissing(table, res)) return go(left - 1);
        optColSeen(table, res);
        return res;
      });
    };
    return go(Object.keys(OPT_COLS[table] || {}).length);
  }
  // run(c, rowOrPatch, optionalColsText); a missing optional column is dropped from the write and the call is retried
  function optWrite(table, data, run) {
    var dropped = [];
    var go = function (d, left) {
      return online(function (c) { return run(c, d, optCols(table)); }).then(function (res) {
        var miss = left > 0 ? optColMissing(table, res) : null;
        if (miss) {
          var d2 = {}; Object.keys(d).forEach(function (k) { if (k !== miss) d2[k] = d[k]; });
          if (miss in d) dropped.push(miss);
          if (!Object.keys(d2).length) return res;
          return go(d2, left - 1);
        }
        optColSeen(table, res);
        if (dropped.length && res && !res.error) res.droppedColumns = dropped;
        return res;
      });
    };
    var m = OPT_COLS[table] || {}, d0 = {};
    // a column already known missing is never sent
    Object.keys(data || {}).forEach(function (k) { if (m[k] === false) dropped.push(k); else d0[k] = data[k]; });
    if (!Object.keys(d0).length && dropped.length) return Promise.resolve({ data: null, error: null, droppedColumns: dropped });
    return go(d0, Object.keys(m).length);
  }
  function hasColumn(table, col) {
    var m = OPT_COLS[table];
    if (!m || !(col in m)) return Promise.resolve(true);
    if (m[col] !== null) return Promise.resolve(m[col]);
    if (!configured) return Promise.resolve(false);
    return online(function (c) { return c.from(table).select('id,' + col).limit(1); }).then(function (res) {
      if (optColMissing(table, res)) return false;
      if (!res || res.error) return false;   // unknown (offline / refused): hide, never break saving
      m[col] = true;
      return true;
    });
  }

  /* ------------------------------------------------------------------
     Service requests (intake queue)
     ------------------------------------------------------------------ */
  var REQ_COLS = 'id,org_id,branch_id,ref,status,source,client_id,client_type,full_name,company,phone,email,vat_number,cr_number,' +
    'contact_pref,direction,service,mode,country,port,goods,hs_code,declaration_no,need_aci,goods_value,currency,weight_kg,' +
    'container_type,container_numbers,declared_count,count_kind,bl_number,shipping_line,eta,docs_later,declared_documents,' +
    'estimate,notes,status_note,reviewed_by,reviewed_at,created_at,updated_at';
  function listRequests(o) {
    o = o || {};
    return online(function (c) {
      var q = c.from('service_requests').select(REQ_COLS, { count: 'exact' }).order('created_at', { ascending: false });
      if (o.orgId) q = q.eq('org_id', o.orgId);   // multi-org users: RLS returns every org they belong to
      if (o.status) q = q.eq('status', o.status);
      if (o.search) { var s = likeSafe(o.search); if (s) q = q.or('ref.ilike.%' + s + '%,full_name.ilike.%' + s + '%,company.ilike.%' + s + '%,bl_number.ilike.%' + s + '%'); }
      return range(q, o);
    });
  }
  function getRequest(id) {
    return online(function (c) { return c.from('service_requests').select(REQ_COLS).eq('id', id).maybeSingle(); });
  }
  function updateRequest(id, patch) {   // non-status fields only (status/ref are guarded server-side)
    return online(function (c) { return c.from('service_requests').update(patch).eq('id', id).select(REQ_COLS).single(); });
  }
  function setRequestStatus(id, status, note) {
    return rpc('set_request_status', { p_request_id: id, p_status: status, p_note: note || null });
  }
  // o = { branchId, clientId, idemKey } — idempotent (p_idem_key)
  function convertRequest(id, o) {
    o = o || {};
    return idemRpc('convert_request_to_transaction', o.idemKey, function (k) {
      return { p_request_id: id, p_branch_id: o.branchId || null, p_client_id: o.clientId || null, p_idem_key: k };
    });
  }

  /* ------------------------------------------------------------------
     Clients
     ------------------------------------------------------------------ */
  var CLIENT_COLS = 'id,org_id,client_type,name_ar,name_en,contact_person,cr_number,vat_number,phone,email,' +
    'preferred_contact,national_address,national_address_short,is_active,created_at,updated_at';   // notes/classification: withInternal()
  function listClients(o) {
    o = o || {};
    return optRead('clients', function (c, oc) {
      var q = c.from('clients').select(CLIENT_COLS + oc, { count: 'exact' }).order('name_ar');
      if (o.orgId) q = q.eq('org_id', o.orgId);
      if (o.active !== false) q = q.eq('is_active', true);
      // + the Fasah importer number (fasah_importer_no, 20261216008300) while the database has it
      if (o.search) { var s = likeSafe(o.search); if (s) q = q.or('name_ar.ilike.%' + s + '%,name_en.ilike.%' + s + '%,cr_number.ilike.%' + s + '%,vat_number.ilike.%' + s + '%' + (oc.indexOf('fasah_importer_no') !== -1 ? ',fasah_importer_no.ilike.%' + s + '%' : '')); }
      return range(q, o);
    }).then(function (r) { return withInternal('clients', r); });
  }
  function getClient(id) { return optRead('clients', function (c, oc) { return c.from('clients').select(CLIENT_COLS + oc).eq('id', id).maybeSingle(); }).then(function (r) { return withInternal('clients', r); }); }
  function createClient(row) { return optWrite('clients', row, function (c, d, oc) { return c.from('clients').insert(d).select(CLIENT_COLS + oc).single(); }).then(function (r) { return withInternal('clients', r); }); }
  function updateClient(id, patch) { return optWrite('clients', patch, function (c, d, oc) { return c.from('clients').update(d).eq('id', id).select(CLIENT_COLS + oc).single(); }).then(function (r) { return withInternal('clients', r); }); }
  function linkClientUser(o) {
    return online(function (c) {
      return c.from('client_users').insert({ org_id: o.orgId, client_id: o.clientId, user_id: o.userId, role: o.role || 'member' }).select().single();
    });
  }

  /* ------------------------------------------------------------------
     Transactions (hub) + containers + events
     ------------------------------------------------------------------ */
  var TX_COLS = 'id,org_id,branch_id,client_id,request_id,ref,operation,mode,service,port_of_loading,port_of_discharge,country,' +
    'goods_description,hs_code,shipping_line,bl_number,declaration_no,declaration_date,declaration_type,container_count,' +
    'package_count,eta,responsible_user_id,operational_status,status_changed_at,created_at,updated_at,' +
    // legacy step 1 (20261117000100) columns (declaration_notes, cancel_reason, cancelled_by: withInternal(), staff only)
    'port_code,terminal_party_id,cargo_unit_type,chassis_no,vehicle_plate_no,transaction_type,transport_mode,transport_party_id,' +
    'transport_order_no,transport_order_date,cancelled_at';   // notes, financial_status: withInternal() (G5 column grant)
  // 20261127000100: the draft flag + approval time (column-granted). A database without that migration (42703 / PGRST204 on
  // is_draft) is read once more with TX_COLS only (no is_draft: every transaction is active)
  var TX_DRAFT_COLS = ',is_draft,approved_at';
  function txNoDraftCol(res) {
    var e = res && res.error, raw = e && e.raw;
    return !!(e && raw && (raw.code === '42703' || raw.code === 'PGRST204') && /is_draft|approved_at/.test(String(raw.message || '') + String(raw.details || '')));
  }
  // + the optional columns (house_bl_number, 20261216008300): dropped and read again while the database lacks them
  function txSelect(run) {
    return optRead('transactions', function (c, oc) { return run(c, TX_COLS + TX_DRAFT_COLS + oc); }).then(function (res) {
      return txNoDraftCol(res) ? optRead('transactions', function (c, oc) { return run(c, TX_COLS + oc); }) : res;
    });
  }
  function listTransactions(o) {
    o = o || {};
    return txSelect(function (c, cols) {
      var q = c.from('transactions').select(cols + ',clients(name_ar),branches(code,name_ar)', { count: 'exact' })
        .order('created_at', { ascending: false });
      if (o.orgId) q = q.eq('org_id', o.orgId);
      // o.status: one internal stage, or several (an array / a comma list: the internal stages of one owner step)
      if (o.status) {
        var stl = (Array.isArray(o.status) ? o.status : String(o.status).split(',')).map(function (x) { return String(x).trim(); }).filter(Boolean);
        q = stl.length > 1 ? q.in('operational_status', stl) : q.eq('operational_status', stl[0] || String(o.status));
      }
      if (o.branchId) q = q.eq('branch_id', o.branchId);
      if (o.clientId) q = q.eq('client_id', o.clientId);
      // legacy tx (20261118000100): o.cancelled = 'only' (ملغاة) | 'exclude' (live only) | absent (all);
      // o.transactionType (normal | re_export), o.cargoUnitType (container | roro), o.portCode
      if (o.cancelled === 'only') q = q.not('cancelled_at', 'is', null);
      else if (o.cancelled === 'exclude') q = q.is('cancelled_at', null);
      // 20261127000100: o.draft = 'only' (المسودات: is_draft) | 'approved' (غير المسودة: معتمدة أو مُدخلة يدويًا) | absent (all);
      // a database without is_draft has no drafts → 'only' returns nothing, 'approved' everything
      if (o.draft === 'only') q = cols.indexOf('is_draft') >= 0 ? q.eq('is_draft', true) : q.is('id', null);
      else if (o.draft === 'approved' && cols.indexOf('is_draft') >= 0) q = q.eq('is_draft', false);
      if (o.transactionType) q = q.eq('transaction_type', o.transactionType);
      if (o.cargoUnitType) q = q.eq('cargo_unit_type', o.cargoUnitType);
      if (o.portCode) q = q.eq('port_code', o.portCode);
      // + the house B/L (house_bl_number) while the database has it
      if (o.search) { var s = likeSafe(o.search); if (s) q = q.or('ref.ilike.%' + s + '%,bl_number.ilike.%' + s + '%,declaration_no.ilike.%' + s + '%,chassis_no.ilike.%' + s + '%' + (cols.indexOf('house_bl_number') !== -1 ? ',house_bl_number.ilike.%' + s + '%' : '')); }
      return range(q, o);
    }).then(function (r) { return withInternal('transactions', r); }).then(function (r) {
      // financial_status is not API-selectable since G5 (clients must not read it): filtered on the merged staff field
      if (!o.financialStatus || !r || r.error || !Array.isArray(r.data)) return r;
      var kept = r.data.filter(function (x) { return x && x.financial_status === o.financialStatus; });
      return Object.assign({}, r, { data: kept, count: kept.length });
    });
  }
  function getTransaction(id) {
    return txSelect(function (c, cols) {
      return c.from('transactions').select(cols + ',clients(id,name_ar,client_type),branches(code,name_ar),containers(*)').eq('id', id).maybeSingle();
    }).then(function (r) { return withInternal('transactions', r); });
  }
  // an optional column the database lacks (house_bl_number before 20261216008300) is dropped: r.droppedColumns names it
  function createTransaction(row) {   // ref/status are set by the server
    return optWrite('transactions', row, function (c, d, oc) { return c.from('transactions').insert(d).select(TX_COLS + oc).single(); }).then(function (r) { return withInternal('transactions', r); });
  }
  function updateTransaction(id, patch) {
    return optWrite('transactions', patch, function (c, d, oc) { return c.from('transactions').update(d).eq('id', id).select(TX_COLS + oc).single(); }).then(function (r) { return withInternal('transactions', r); });
  }
  // 20261201000100: the follow-up employee (transactions.responsible_user_id). createTransaction(row) takes
  // row.responsible_user_id too; the server (trg_responsible) accepts only an active staff member of the org
  // who reaches the transaction's branch: org-wide or a member of that active branch (MRS_INVALID responsible_user_id).
  // userId null clears it. Same rights as any transaction edit.
  function setTransactionResponsible(txId, userId) {
    return updateTransaction(txId, { responsible_user_id: userId || null });
  }
  // the employees a transaction may be followed up by → { rows [{ user_id, full_name }] } (active staff of the org,
  // never portal users; o.branchId → org-wide members + that branch's members). Ops writers only (MRS_FORBIDDEN role /
  // branch). A database without 20261201000100 (RPC missing) is answered from the memberships list, same shape.
  function listAssignableStaff(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) {
      return rpc('list_assignable_staff', { p_org: oid, p_branch: o.branchId || null }).then(function (r) {
        if (!r.error || !rpcMissing(r.error)) return r;
        return listMemberships(oid).then(function (m) {
          if (m.error) return m;
          var by = {}, out = [];
          (m.data || []).forEach(function (x) {
            if (!x || !x.user_id || x.is_active === false || x.role === 'client') return;
            if (o.branchId && x.branch_id && x.branch_id !== o.branchId) return;
            if (by[x.user_id]) return;
            by[x.user_id] = true;
            out.push({ user_id: x.user_id, full_name: (x.profiles && x.profiles.full_name) || null });
          });
          out.sort(function (a, b) { return String(a.full_name || '').localeCompare(String(b.full_name || '')); });
          return ok({ rows: out });
        });
      });
    });
  }
  // idemKey (optional 4th arg) → p_idem_key; generated when absent and kept for the retries.
  // opts.docsOverride (G3.10) → p_docs_override: the explicit manager override of the document gate
  // (sent only by the override dialog, with the reason in note). Never inferred from a note.
  function setTransactionStatus(id, status, note, idemKey, opts) {
    var ov = !!(opts && opts.docsOverride);
    return idemRpc('set_transaction_status', idemKey, function (k) {
      var a = { p_transaction_id: id, p_status: status, p_note: note || null, p_idem_key: k };
      if (ov) a.p_docs_override = true;
      return a;
    });
  }
  function setFinancialStatus(id, status, note, idemKey) {
    return idemRpc('set_financial_status', idemKey, function (k) {
      return { p_transaction_id: id, p_status: status, p_note: note || null, p_idem_key: k };
    });
  }
  /* legacy step 2 (20261118000100, docs/online/LEGACY_TX_AR.md) */
  // void-only cancel (20261117000100) with the reason (≤ 500) → {transaction_id, ref, from, to:'closed', cancelled_at, event_id, declarations_cancelled}
  function cancelTransaction(id, reason) { return rpc('cancel_transaction', { p_tx: id, p_reason: reason == null ? null : String(reason) }); }
  // form pre-check. o = { orgId?, transactionId?, blNumber, cargoUnitType? ('container' | 'roro'), chassisNo?, containers?: [text] }
  // → { duplicates: [{kind:'container'|'chassis', unit, transaction_id|null, ref|null, branch_id|null, other_branch}],
  //     container_elsewhere: [{container_no, transaction_id, ref, operational_status}] }   (duplicates block, the rest warns)
  function checkTxDuplicates(o) {
    o = o || {};
    var p = { bl_number: o.blNumber || null, cargo_unit_type: o.cargoUnitType || 'container', chassis_no: o.chassisNo || null,
      containers: Array.isArray(o.containers) ? o.containers : [] };
    if (o.transactionId) p.transaction_id = o.transactionId;
    return inActiveOrg(o.orgId, function (oid) { return rpc('check_tx_duplicates', { p_org: oid, p_payload: p }); });
  }
  // the stepper → {transaction_id, ref, operational_status, cancelled, cancelled_at, cargo_unit_type, …, stages:[{code, sort,
  //   label_ar, label_en, state:'done'|'current'|'todo', reached_at, auto, cause}], next:{code, manual, containers_not_returned,
  //   docs_missing:[kind]}|null, pending_containers:[container_no], follow_up_required}
  function txLifecycle(id) { return rpc('tx_lifecycle', { p_tx: id }); }

  /* per-stage checklists «إجراءات» (20261216011100) */
  // the checklist of one transaction (staff of its branch) → {transaction_id, is_archive, cancelled, can_answer, today,
  //   steps:[{code, label_ar, label_en, sort, state, reached_at}], items:[{action_id, code, step_code, step_state, label_ar,
  //   label_en, sort, note, red_after_days, allows_receipt, receipt_kind, proof_kind, status:'done'|'todo'|'open'|'late'|'archive',
  //   done_by:'answers'|'stop'|'document'|null, days_open, proof_document_id, questions:[{key, label_ar, label_en, kind,
  //   options:[{value, label_ar, label_en}], done, stop, after, show_if, pay_link, visible, answer:{value, label_ar, label_en, by,
  //   by_name, at, document_id, note, source}|null}]}]}
  function txActions(txId) { return rpc('tx_actions', { p_tx: txId }); }
  // one answer: o = { transactionId, actionId, question, value (null/'' = clear), documentId?, note? }; opts.idemKey optional
  // → the txActions shape + item (the answered item, null when no longer shown) + cleared (answers removed with it)
  function answerTxAction(o, opts) {
    o = o || {}; opts = opts || {};
    if (!o.transactionId || !o.actionId || !o.question) return Promise.resolve(fail('MRS_REQUIRED', !o.transactionId ? 'transaction' : !o.actionId ? 'action' : 'question'));
    return idemRpc('answer_tx_action', opts.idemKey, function (k) {
      return { p_tx: o.transactionId, p_action: o.actionId, p_question: o.question,
        p_value: o.value == null || o.value === '' ? null : String(o.value), p_document_id: o.documentId || null,
        p_note: o.note == null || o.note === '' ? null : String(o.note), p_idem_key: k };
    });
  }
  // the checklist item settings of the org (staff read; the org admin edits through saveStageAction). Kept for a minute per
  // org unless fresh. f = { orgId?, fresh? } → rows ordered by step, sort, code (inactive rows included)
  var ACT_COLS = 'id,org_id,code,step_code,operation,mode,transaction_type,cargo_unit_type,label_ar,label_en,sort_order,questions,' +
    'depends_on,red_after_days,allows_receipt,receipt_kind,proof_kind,hidden,is_active,note,created_at,updated_at';
  var stageActCache = {};
  function listStageActions(f) {
    f = f || {};
    if (!configured) return demoOnly();
    return inActiveOrg(f.orgId, function (oid) {
      var hit = stageActCache[oid];
      if (hit && !f.fresh && Date.now() - hit.at < 60000) return hit.p;
      var p = online(function (c) {
        return c.from('tx_stage_actions').select(ACT_COLS).eq('org_id', oid)
          .order('step_code').order('sort_order').order('code');
      }).then(function (r) { if (!r || r.error) delete stageActCache[oid]; return r; });
      stageActCache[oid] = { at: Date.now(), p: p };
      return p;
    });
  }
  // insert (no id) or update (id) of an item (org admin; RLS). code is fixed once saved; no delete (is_active = false)
  function saveStageAction(p) {
    stageActCache = {};
    return saveRow('tx_stage_actions', ACT_COLS, p, function () { return orgId(); });
  }

  /* the fee invoices of a transaction and their payments «فواتير المعاملة وسداداتها» (20261218000100) */
  // a fee row (app.fee_row) = { id, transaction_id, tx_ref, branch_id, client_id, client_name, is_archive, tx_cancelled,
  //   fee_type:{id, code, label_ar, label_en, service_code, default_party_id, red_after_days}, issuer_party_id, issuer_name,
  //   invoice_no, payment_no, amount, vat_amount, invoice_date, due_date, date, importer_no_read, bl_read, containers_read[],
  //   document_id, status unpaid|paid|undocumented, payer office|client|null, paid_at, receipt_document_id, has_proof,
  //   disbursement:{id, ref, status, review_status, movement_type, paid_amount, linked}|{linked}|null, linked_at,
  //   mismatch:[importer|bl|container], tone red|yellow|green|grey|none, source reading|manual|checklist|archive, action_id,
  //   action_code, note, hidden, hidden_at, hide_reason, can_record, version, created_at, updated_at }
  // save (operations writers): o = { transactionId, id? (null = new), version? (required with id), payload: { fee_type_id |
  //   fee_type_code, issuer_party_id?, issuer_name?, invoice_no?, payment_no?, amount?, vat_amount?, invoice_date?, due_date?,
  //   importer_no_read?, bl_read?, containers_read?[], document_id?, status?, payer?, paid_at?, receipt_document_id?, note?,
  //   ai_usage_id? + read_fields? (the confirmed reading, together) } }, opts.idemKey optional → the fee row
  //   (MRS_STALE version, MRS_FEE_INVOICE_TAKEN invoice_no: hint = the other row's transaction ref)
  var FEE_PAYLOAD_KEYS = ['fee_type_id', 'fee_type_code', 'issuer_party_id', 'issuer_name', 'invoice_no', 'payment_no', 'amount', 'vat_amount',
    'invoice_date', 'due_date', 'importer_no_read', 'bl_read', 'containers_read', 'document_id', 'status', 'payer', 'paid_at',
    'receipt_document_id', 'note', 'ai_usage_id', 'read_fields', 'confirm_mismatch'];
  function saveTxFeeInvoice(o, opts) {
    o = o || {}; opts = opts || {};
    if (!configured) return demoOnly();
    if (!isUuid(o.transactionId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction'));
    if (o.id != null && !isUuid(o.id)) return Promise.resolve(fail('MRS_INVALID', 'fee_invoice'));
    if (o.id != null && !(o.version >= 1)) return Promise.resolve(fail('MRS_REQUIRED', 'version'));
    var src = o.payload && typeof o.payload === 'object' ? o.payload : {}, p = {};
    FEE_PAYLOAD_KEYS.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(src, k) && src[k] !== undefined) p[k] = src[k]; });
    return idemRpc('save_tx_fee_invoice', opts.idemKey, function (k) {
      return { p_tx: o.transactionId, p_payload: p, p_id: o.id || null, p_version: o.id ? Number(o.version) : null, p_idem_key: k };
    });
  }
  // hide a row (operations or finance writers; a reason; refused while a recorded payment is linked: MRS_FEE_LINKED) → the fee row
  function hideTxFeeInvoice(id, version, reason) {
    if (!configured) return demoOnly();
    if (!isUuid(id)) return Promise.resolve(fail('MRS_REQUIRED', 'fee_invoice'));
    return rpc('hide_tx_fee_invoice', { p_id: id, p_version: Number(version) || null, p_reason: reason == null ? null : String(reason) });
  }
  // the rows of one transaction (staff of its branch) → { transaction_id, can_edit, can_record, types:[{id, code, label_ar,
  //   label_en, service_code, default_party_id, action_code, sort_order}], rows:[fee row] }
  function txFeeInvoices(txId) {
    if (!configured) return demoOnly();
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction'));
    return rpc('tx_fee_invoices', { p_tx: txId });
  }
  // one row + { ai_usage_id, read_fields, read_at, transaction:{bl_number, house_bl_number, containers[], fasah_importer_no} }
  function getTxFeeInvoice(id) {
    if (!configured) return demoOnly();
    if (!isUuid(id)) return Promise.resolve(fail('MRS_REQUIRED', 'fee_invoice'));
    return rpc('get_tx_fee_invoice', { p_id: id });
  }
  // the finance statement (finance readers): filters = { q?, date_from?, date_to?, period? today|week|month|all, status?,
  //   payer?, fee_type? (code), tone?, client_id?, transaction_id?, branch_id?, include_hidden? (approvers), limit? ≤ 500,
  //   offset? } → { total, limit, offset, today, date_from, date_to, rows:[fee row], totals:{ office_paid, client_paid, unpaid,
  //   count, undocumented_count, tones:{red, yellow, green, grey, none} } }
  var FEE_FILTER_KEYS = ['q', 'date_from', 'date_to', 'period', 'status', 'payer', 'fee_type', 'tone', 'client_id', 'transaction_id',
    'branch_id', 'include_hidden', 'unrecorded', 'limit', 'offset'];
  function listTxFeeInvoices(orgIdArg, filters) {
    if (!configured) return demoOnly();
    var src = filters && typeof filters === 'object' ? filters : {}, f = {};
    FEE_FILTER_KEYS.forEach(function (k) { if (src[k] != null && src[k] !== '') f[k] = src[k]; });
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('list_tx_fee_invoices', { p_org: r.data, p_filters: f }); });
  }
  // «سجّل في السدادات» (finance writers): payload = the recordPaymentBundle form of the row's transaction (single; movement_type
  //   org_paid for payer office, client_direct for payer client) → { payment: the full payment, fee: the fee row }
  //   (MRS_FEE_LINKED: a recorded payment is linked already; MRS_BAD_TRANSITION not_paid; MRS_INVALID movement_type)
  function recordFeeInvoicePayment(feeId, payload, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!isUuid(feeId)) return Promise.resolve(fail('MRS_REQUIRED', 'fee_invoice'));
    if (!payload || typeof payload !== 'object') return Promise.resolve(fail('MRS_REQUIRED', 'payment'));
    var p = Object.assign({}, payload);
    delete p.idempotencyKey;
    return idemRpc('record_fee_invoice_payment', o.idemKey, function (k) { return { p_fee: feeId, p_payload: p, p_idem_key: k }; });
  }
  // the fee invoice types of the org (staff read; the org admin edits through saveTxFeeType), inactive rows included
  var FEE_TYPE_COLS = 'id,org_id,code,label_ar,label_en,sort_order,action_code,service_code,default_party_id,red_after_days,operation,mode,' +
    'transaction_type,hidden,is_active,created_at,updated_at';
  function listTxFeeTypes(orgIdArg) {
    if (!configured) return demoOnly();
    return inActiveOrg(orgIdArg, function (oid) {
      return online(function (c) { return c.from('tx_fee_types').select(FEE_TYPE_COLS).eq('org_id', oid).order('sort_order').order('code'); });
    });
  }
  // insert (no id) or update (id) of a type (org admin; RLS). code is fixed once saved; no delete (is_active = false)
  function saveTxFeeType(p) {
    return saveRow('tx_fee_types', FEE_TYPE_COLS, p, function () { return orgId(); });
  }

  /* the transport statement «كشف حركة النقل» from the appointment cards (20261219000100) */
  // a row (app.tts_row) = { appointment_id, appointment_at, appointment_day (Riyadh YYYY-MM-DD), appointment_no, appointment_status,
  //   movement_type, source card|manual, card_id, truck_plate, driver_name, driver_phone, declaration_no, container_no, bl_number,
  //   port_name, port_code, port_source card|transaction|null, card:{declaration_no, bl_number, container_no, port},
  //   transaction_id, tx_ref, client_id, client_name, branch_id, is_archive, tx_hidden, linked_transaction_id, linked_tx_ref,
  //   resolved_transaction_id, match ok|review|picked, tone yellow|none, reasons:[no_match|no_numbers|conflict|linked_differs|
  //   declaration|bl|container], candidates:[{transaction_id, tx_ref, client_name, is_archive, by:[declaration|bl|container],
  //   linked}], tx_numbers:{declarations[], bls[], containers[]}, pick:{transaction_id, by, by_name, at, reason}|null, can_pick,
  //   updated_at }
  // filters = { period? today|week|month|all (default month when no date), date_from?, date_to?, q? (≥ 2), match? ok|review|picked,
  //   archive? only|exclude, branch_id?, client_id?, transaction_id?, include_cancelled?, sort? appointment_asc|appointment_desc,
  //   limit? ≤ 2000 (500), offset? } → { total, limit, offset, today, date_from, date_to, fingerprint, rows:[row],
  //   totals:{count, ok, review, picked, archive, cards, manual} }
  var TTS_FILTER_KEYS = ['period', 'date_from', 'date_to', 'q', 'match', 'archive', 'branch_id', 'client_id', 'transaction_id',
    'include_cancelled', 'sort', 'limit', 'offset'];
  function transportSheet(orgIdArg, filters) {
    if (!configured) return demoOnly();
    var src = filters && typeof filters === 'object' ? filters : {}, f = {};
    TTS_FILTER_KEYS.forEach(function (k) { if (src[k] != null && src[k] !== '') f[k] = src[k]; });
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('transport_sheet', { p_org: r.data, p_filters: f }); });
  }
  // the staff choose the transaction of a row (transport writers of the card's branch); txId null clears the pick → the row
  //   (MRS_FORBIDDEN appointment, MRS_NOT_FOUND transaction, MRS_BAD_TRANSITION transaction_cancelled | appointment_status)
  function transportSheetPick(appointmentId, txId, reason) {
    if (!configured) return demoOnly();
    if (!isUuid(appointmentId)) return Promise.resolve(fail('MRS_REQUIRED', 'appointment'));
    if (txId != null && !isUuid(txId)) return Promise.resolve(fail('MRS_INVALID', 'transaction'));
    return rpc('transport_sheet_pick', { p_appointment: appointmentId, p_tx: txId || null,
      p_reason: reason == null || String(reason).trim() === '' ? null : String(reason) });
  }
  // the live transactions the caller may pick (reference, declaration, B/L, container, client; ≥ 2 characters) →
  //   { items:[{transaction_id, tx_ref, client_id, client_name, branch_id, is_archive, declaration_no, bl_number, containers[]}] }
  function transportSheetFindTx(orgIdArg, text) {
    if (!configured) return demoOnly();
    var t = text == null ? '' : String(text).trim();
    if (t.length < 2) return Promise.resolve(fail('MRS_INVALID', 'search_query_short'));
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('transport_sheet_find_tx', { p_org: r.data, p_q: t }); });
  }

  /* ------------------------------------------------------------------
     «إدخال المعاملات المنتهية» — the archive entry of finished transactions (20261220000100). A batch of files (a
     folder per transaction, or one folder of everything): register (sha256 + size first) → upload the bytes to the
     registered path (the documents bucket, once, upsert false) → mark stored → the reading queue (claim ≤ 3 → the Edge
     Function ai-extract doc_type 'archive' → file result) → the groups (one per transaction, rebuilt by regroup) → staff
     review → archiveApprove (one atomic call: the transaction, its documents, the back-dated stages; nothing is shown
     to the client, no notification). Files are never deleted (hide); every write is version-checked on the group.
     ------------------------------------------------------------------ */
  function arcPick(src, keys) {
    var out = {};
    src = src && typeof src === 'object' ? src : {};
    keys.forEach(function (k) { if (src[k] !== undefined) out[k] = src[k]; });
    return out;
  }
  function arcId(id, field) { return isUuid(id) ? null : Promise.resolve(fail('MRS_REQUIRED', field)); }
  var ARC_BATCH_KEYS = ['branch_id', 'title', 'is_trial', 'idempotencyKey'];
  var ARC_FILE_KEYS = ['client_key', 'folder', 'name', 'mime', 'size', 'sha256', 'kind_hint'];
  var ARC_RESULT_KEYS = ['outcome', 'extraction_id', 'kind', 'page_types', 'declaration_stage', 'meta', 'usage_id', 'reused', 'error_code'];
  var ARC_GROUP_FILTER_KEYS = ['status', 'q', 'limit', 'offset'];
  var ARC_EIR_KEYS = ['version', 'file_id', 'container_no', 'returned_at', 'depot'];
  var ARC_BOOST_KEYS = ['daily_extra', 'budget_extra_usd', 'until', 'reason'];
  var ARC_MAX_BYTES = 26214400;
  // o = { orgId?, title, branchId?, isTrial?, idempotencyKey? } → batch { id, org_id, branch_id, title, is_trial, status
  //   open|paused|closed, pause_reason, created_at, …, progress }
  function archiveCreateBatch(o) {
    o = o || {};
    var p = arcPick({ title: o.title, branch_id: o.branchId || undefined, is_trial: o.isTrial ? true : undefined }, ARC_BATCH_KEYS);
    return inActiveOrg(o.orgId, function (oid) {
      return idemRpc('archive_create_batch', o.idempotencyKey, function (k) { return { p_org: oid, p_payload: withKey(p, k) }; });
    });
  }
  // filter = { status? open|paused|closed|live } → [batch + progress]
  function archiveListBatches(orgIdArg, filter) {
    if (!configured) return demoOnly();
    var f = arcPick(filter, ['status']);
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('archive_list_batches', { p_org: r.data, p_filter: f }); });
  }
  // files = [≤ 200 {client_key, folder?, name, mime?, size, sha256, kind_hint?}] → [{client_key, file_id, storage_path, state
  //   registered|duplicate|…, stored, dup_of, again, reused:{kind, extraction_id}|null}] — upload only rows with state
  //   'registered' and stored false
  function archiveRegisterFiles(batchId, files) {
    if (!configured) return demoOnly();
    var bad = arcId(batchId, 'archive_batch'); if (bad) return bad;
    if (!Array.isArray(files) || !files.length || files.length > 200) return Promise.resolve(fail('MRS_INVALID', 'files'));
    return rpc('archive_register_files', { p_batch: batchId, p_payload: { files: files.map(function (x) { return arcPick(x, ARC_FILE_KEYS); }) } });
  }
  // the bytes of a registered file to its storage_path (the archive insert policy: once, by the registering user)
  function archiveUploadBytes(path, file) {
    if (!configured) return demoOnly();
    if (!file || typeof path !== 'string' || !/^[0-9a-f-]{36}\/a_[0-9a-f-]{36}\/[0-9a-f-]{36}\/[^/]+$/i.test(path)) return Promise.resolve(fail('MRS_INVALID', 'storage_path'));
    if (file.size > ARC_MAX_BYTES) return Promise.resolve(fail('MRS_FILE_TOO_LARGE'));
    return online(function (c) {
      return c.storage.from('documents').upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' });
    });
  }
  // the stored bytes of an archive file (for the reading queue / the preview) → Blob
  function archiveFileBlob(path) {
    if (!configured) return demoOnly();
    if (typeof path !== 'string' || !/^[0-9a-f-]{36}\/a_[0-9a-f-]{36}\//i.test(path)) return Promise.resolve(fail('MRS_INVALID', 'storage_path'));
    return online(function (c) { return c.storage.from('documents').download(path); });
  }
  // after the upload → file (state queued | attachment | reused); MRS_ARCHIVE_NOT_STORED = the bytes are not there yet
  function archiveMarkStored(fileId) {
    if (!configured) return demoOnly();
    var bad = arcId(fileId, 'archive_file'); if (bad) return bad;
    return rpc('archive_mark_stored', { p_file: fileId });
  }
  // n 1..3 → { files:[{file_id, storage_path, name, mime, sha256, size_bytes}], daily_remaining } (a 10 minute lease)
  //   (MRS_ARCHIVE_PAUSED quota|budget|staff, MRS_ARCHIVE_CLOSED)
  function archiveClaim(batchId, n) {
    if (!configured) return demoOnly();
    var bad = arcId(batchId, 'archive_batch'); if (bad) return bad;
    var k = Math.max(1, Math.min(3, parseInt(n, 10) || 1));
    return rpc('archive_claim', { p_batch: batchId, p_payload: { n: k } });
  }
  // the reading of a claimed file (the lease holder). payload = { outcome read|failed, extraction_id? (a read kind: the saved
  //   reading of these bytes), kind?, page_types?, declaration_stage? prepared|final, meta? {importer_no, port_hint,
  //   corrections, warnings}, usage_id?, reused?, error_code? (daily_cap / budget pause the batch) } → { file, progress }
  function archiveFileResult(fileId, payload) {
    if (!configured) return demoOnly();
    var bad = arcId(fileId, 'archive_file'); if (bad) return bad;
    return rpc('archive_file_result', { p_file: fileId, p_payload: arcPick(payload, ARC_RESULT_KEYS) });
  }
  function archivePause(batchId) {
    if (!configured) return demoOnly();
    var bad = arcId(batchId, 'archive_batch'); if (bad) return bad;
    return rpc('archive_pause', { p_batch: batchId });
  }
  function archiveResume(batchId) {
    if (!configured) return demoOnly();
    var bad = arcId(batchId, 'archive_batch'); if (bad) return bad;
    return rpc('archive_resume', { p_batch: batchId });
  }
  function archiveClose(batchId) {
    if (!configured) return demoOnly();
    var bad = arcId(batchId, 'archive_batch'); if (bad) return bad;
    return rpc('archive_close', { p_batch: batchId });
  }
  // the groups rebuilt (staff moves are kept) → progress
  function archiveRegroup(batchId) {
    if (!configured) return demoOnly();
    var bad = arcId(batchId, 'archive_batch'); if (bad) return bad;
    return rpc('archive_regroup', { p_batch: batchId });
  }
  // → { files:{total, registered, stored, queued, reading, read, failed, …}, groups:{total, …}, paused, pause_reason, … }
  function archiveProgress(batchId) {
    if (!configured) return demoOnly();
    var bad = arcId(batchId, 'archive_batch'); if (bad) return bad;
    return rpc('archive_progress', { p_batch: batchId });
  }
  // filter = { status? reading|ready|review|conflict|approved|attached|skipped|open, q?, limit? ≤ 200, offset? }
  //   → { rows:[group row], total, is_trial, provider, provider_label }
  function archiveListGroups(batchId, filter) {
    if (!configured) return demoOnly();
    var bad = arcId(batchId, 'archive_batch'); if (bad) return bad;
    return rpc('archive_list_groups', { p_batch: batchId, p_filter: arcPick(filter, ARC_GROUP_FILTER_KEYS) });
  }
  // → the plan (bl_number, containers, client {chosen, method, …}, values, steps, final_status, duplicates, eir, …) + group,
  //   files, blocking
  function archiveGetGroup(groupId) {
    if (!configured) return demoOnly();
    var bad = arcId(groupId, 'archive_group'); if (bad) return bad;
    return rpc('archive_get_group', { p_group: groupId });
  }
  // the staff choice of a value: key bl_number|invoice_number|invoice_type|currency|total|declaration_number|operation|mode|
  //   cargo_unit_type; value null clears → group row (MRS_ARCHIVE_STALE: reload the group)
  function archiveChoose(groupId, version, key, value, fileId) {
    if (!configured) return demoOnly();
    var bad = arcId(groupId, 'archive_group'); if (bad) return bad;
    var p = { version: version, key: key, value: value == null || value === '' ? null : String(value) };
    if (isUuid(fileId)) p.file_id = fileId;
    return rpc('archive_choose', { p_group: groupId, p_payload: p });
  }
  function archiveSetClient(groupId, version, clientId) {
    if (!configured) return demoOnly();
    var bad = arcId(groupId, 'archive_group'); if (bad) return bad;
    if (clientId != null && !isUuid(clientId)) return Promise.resolve(fail('MRS_INVALID', 'client'));
    return rpc('archive_set_client', { p_group: groupId, p_payload: { version: version, client_id: clientId || null } });
  }
  // target = a group id, or 'new' → { file, from, to }
  function archiveMoveFile(fileId, target) {
    if (!configured) return demoOnly();
    var bad = arcId(fileId, 'archive_file'); if (bad) return bad;
    if (target !== 'new' && !isUuid(target)) return Promise.resolve(fail('MRS_REQUIRED', 'group_id'));
    return rpc('archive_move_file', { p_file: fileId, p_payload: target === 'new' ? { new_group: true } : { group_id: target } });
  }
  function archiveSetKind(fileId, kind) {
    if (!configured) return demoOnly();
    var bad = arcId(fileId, 'archive_file'); if (bad) return bad;
    return rpc('archive_set_kind', { p_file: fileId, p_kind: kind == null ? null : String(kind) });
  }
  // hidden, never deleted (the bytes stay); reason required
  function archiveHideFile(fileId, reason) {
    if (!configured) return demoOnly();
    var bad = arcId(fileId, 'archive_file'); if (bad) return bad;
    if (reason == null || String(reason).trim() === '') return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('archive_hide_file', { p_file: fileId, p_reason: String(reason) });
  }
  function archiveRetryFile(fileId) {
    if (!configured) return demoOnly();
    var bad = arcId(fileId, 'archive_file'); if (bad) return bad;
    return rpc('archive_retry_file', { p_file: fileId });
  }
  // a transport writer approves an empty-return receipt: { version, file_id, container_no (null removes), returned_at (date
  //   AND time), depot } → group row
  function archiveApproveEir(groupId, payload) {
    if (!configured) return demoOnly();
    var bad = arcId(groupId, 'archive_group'); if (bad) return bad;
    return rpc('archive_approve_eir', { p_group: groupId, p_payload: arcPick(payload, ARC_EIR_KEYS) });
  }
  // action skip | attach (+ transactionId: one of plan.duplicates) → group row
  function archiveResolveDuplicate(groupId, version, action, transactionId) {
    if (!configured) return demoOnly();
    var bad = arcId(groupId, 'archive_group'); if (bad) return bad;
    var p = { version: version, action: action };
    if (action === 'attach') p.transaction_id = transactionId || null;
    return rpc('archive_resolve_duplicate', { p_group: groupId, p_payload: p });
  }
  function archiveSkipGroup(groupId, reason) {
    if (!configured) return demoOnly();
    var bad = arcId(groupId, 'archive_group'); if (bad) return bad;
    if (reason == null || String(reason).trim() === '') return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('archive_skip_group', { p_group: groupId, p_reason: String(reason) });
  }
  // «اعتماد المعاملة كمنتهية» (after the staff confirmation): → { transaction_id, ref, final_status, group, opening {status},
  //   steps, events_n, documents_n, declaration, appointments, eir }
  //   (MRS_ARCHIVE_BLOCKED client|bl_number|containers|conflict, MRS_ARCHIVE_READING, MRS_ARCHIVE_TRIAL_CLIENT, MRS_ARCHIVE_STALE)
  function archiveApprove(groupId, version, idempotencyKey) {
    if (!configured) return demoOnly();
    var bad = arcId(groupId, 'archive_group'); if (bad) return bad;
    return idemRpc('archive_approve', idempotencyKey, function (k) {
      return { p_group: groupId, p_payload: withKey({ version: version, confirm: true }, k) };
    });
  }
  // a platform admin raises an org's reading quota for a while: { daily_extra 0..5000, budget_extra_usd 0..500, until
  //   (≤ today + 30; leave out to clear), reason } → { org_id, boost {daily, budget_usd, until, reason}|null, daily_cap_effective }
  function platformAiBoost(orgIdArg, payload) {
    if (!configured) return demoOnly();
    if (!isUuid(orgIdArg)) return Promise.resolve(fail('MRS_REQUIRED', 'org'));
    return rpc('platform_ai_boost', { p_org: orgIdArg, p_payload: arcPick(payload, ARC_BOOST_KEYS) });
  }

  /* ------------------------------------------------------------------
     «الوارد اليوم» — manual intake into the inbox (20261221000100). Files dropped / pasted / shared by staff: register
     (sha256 + size first; the same bytes are never stored or read twice) → upload the bytes to the registered path (the
     documents bucket, <org>/inbox/<item>/<name>, once, upsert false) → mark stored → the reading queue (claim ≤ 3 → the
     Edge Function ai-extract doc_type 'archive' → file result) → the suggested transaction (container → B/L →
     declaration → importer, else «معاملة جديدة») → ONE staff click «تأكيد» (inboxConfirm) saves through the existing
     writers. Nothing is written to a transaction before that click; files are never deleted (hide). No mailbox is
     connected here. The item version is an opaque string (pass it back as read).
     ------------------------------------------------------------------ */
  var INBOX_FILE_KEYS = ['client_key', 'folder', 'name', 'mime', 'size', 'sha256', 'kind_hint'];
  var INBOX_RESULT_KEYS = ['outcome', 'extraction_id', 'kind', 'page_types', 'declaration_stage', 'meta', 'usage_id', 'reused', 'error_code'];
  var INBOX_LIST_KEYS = ['day', 'pending', 'state', 'source', 'mine', 'limit', 'before'];
  var INBOX_CONFIRM_KEYS = ['version', 'transaction_id', 'kind', 'mode', 'idempotencyKey'];
  var INBOX_PATH_RE = /^[0-9a-f-]{36}\/inbox\/[0-9a-f-]{36}\/[^/]+$/i;
  // o = { orgId?, branchId? (required for a user of several branches), via drop|paste|share|picker|camera|…,
  //   files:[≤ 200 {client_key, folder?, name, mime?, size, sha256, kind_hint?}] } → [{client_key, item_id, storage_path,
  //   state registered|duplicate|known, stored, dup_of, again, known:{transaction_id, ref, visible, document_id}|null,
  //   reused:{kind, extraction_id}|null}] — upload only rows with state 'registered' and stored false
  function inboxRegisterFiles(o) {
    o = o || {};
    if (!Array.isArray(o.files) || !o.files.length || o.files.length > 200) return Promise.resolve(fail('MRS_INVALID', 'files'));
    var p = arcPick({ branch_id: o.branchId || undefined, via: o.via || 'drop',
      files: o.files.map(function (x) { return arcPick(x, INBOX_FILE_KEYS); }) }, ['branch_id', 'via', 'files']);
    return inActiveOrg(o.orgId, function (oid) { return rpc('inbox_register_files', { p_org: oid, p_payload: p }); });
  }
  // the bytes of a registered item to its storage_path (the inbox insert policy: once, by the registering user)
  function inboxUploadBytes(path, file) {
    if (!configured) return demoOnly();
    if (!file || typeof path !== 'string' || !INBOX_PATH_RE.test(path)) return Promise.resolve(fail('MRS_INVALID', 'storage_path'));
    if (file.size > ARC_MAX_BYTES) return Promise.resolve(fail('MRS_FILE_TOO_LARGE'));
    return online(function (c) {
      return c.storage.from('documents').upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' });
    });
  }
  // the stored bytes of an inbox item (the reading queue) → Blob
  function inboxFileBlob(path) {
    if (!configured) return demoOnly();
    if (typeof path !== 'string' || !INBOX_PATH_RE.test(path)) return Promise.resolve(fail('MRS_INVALID', 'storage_path'));
    return online(function (c) { return c.storage.from('documents').download(path); });
  }
  // a short-lived link for the preview of an inbox item → { data: url }
  function inboxFileUrl(path, expiresIn) {
    if (!configured) return demoOnly();
    if (typeof path !== 'string' || !INBOX_PATH_RE.test(path)) return Promise.resolve(fail('MRS_INVALID', 'storage_path'));
    return online(function (c) { return c.storage.from('documents').createSignedUrl(path, expiresIn || 300); }).then(function (r) {
      return r && r.error ? r : { data: r && r.data ? r.data.signedUrl : null, error: null };
    });
  }
  // after the upload → item (state queued | attachment | ready); MRS_INBOX_NOT_STORED = the bytes are not there yet
  function inboxMarkStored(itemId) {
    if (!configured) return demoOnly();
    var bad = arcId(itemId, 'inbox_item'); if (bad) return bad;
    return rpc('inbox_mark_stored', { p_item: itemId });
  }
  // n 1..3 → { files:[{file_id, item_id, storage_path, name, mime, sha256, size_bytes, kind, kind_source}], daily_remaining,
  //   reason? quota|budget } (a 10 minute lease; the caller's branches only)
  function inboxClaim(orgIdArg, n) {
    if (!configured) return demoOnly();
    var k = Math.max(1, Math.min(3, parseInt(n, 10) || 1));
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('inbox_claim', { p_org: r.data, p_payload: { n: k } }); });
  }
  // the reading of a claimed item (the lease holder): the archive result payload → { file, progress }
  function inboxFileResult(itemId, payload) {
    if (!configured) return demoOnly();
    var bad = arcId(itemId, 'inbox_item'); if (bad) return bad;
    return rpc('inbox_file_result', { p_item: itemId, p_payload: arcPick(payload, INBOX_RESULT_KEYS) });
  }
  // filter = { day? YYYY-MM-DD, pending?, state?, source?, mine?, limit?, before? } → { items:[item], counts:{pending, ready,
  //   check, choose, new_tx, failed, reading, awaiting_tx, duplicate, known, confirmed}, day }
  function inboxList(orgIdArg, filter) {
    if (!configured) return demoOnly();
    var f = arcPick(filter, INBOX_LIST_KEYS);
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('inbox_list', { p_org: r.data, p_filter: f }); });
  }
  // → item + reading {key values for display}
  function inboxGet(itemId) {
    if (!configured) return demoOnly();
    var bad = arcId(itemId, 'inbox_item'); if (bad) return bad;
    return rpc('inbox_get', { p_item: itemId });
  }
  // → { pending } (the menu badge)
  function inboxCounts(orgIdArg) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('inbox_counts', { p_org: r.data }); });
  }
  function inboxSetKind(itemId, kind) {
    if (!configured) return demoOnly();
    var bad = arcId(itemId, 'inbox_item'); if (bad) return bad;
    if (kind == null || String(kind).trim() === '') return Promise.resolve(fail('MRS_REQUIRED', 'kind'));
    return rpc('inbox_set_kind', { p_item: itemId, p_kind: String(kind) });
  }
  // «تأكيد» (the staff click): o = { version, transaction_id, kind?, mode? apply|attach } → { item, document_id,
  //   document_existing, results:[{writer, status, code?, …}], follow_up none|fee_read|reading_elsewhere|doc_batch_review|
  //   decl_review|appt_review } (MRS_INBOX_STALE, MRS_INBOX_STATE)
  function inboxConfirm(itemId, o, idempotencyKey) {
    if (!configured) return demoOnly();
    var bad = arcId(itemId, 'inbox_item'); if (bad) return bad;
    var p = arcPick(o, INBOX_CONFIRM_KEYS);
    delete p.idempotencyKey;
    if (p.version != null) p.version = String(p.version);
    return idemRpc('inbox_confirm', idempotencyKey, function (k) { return { p_item: itemId, p_payload: withKey(p, k) }; });
  }
  // «معاملة جديدة»: items [≤ 20 item ids, a B/L / invoice / packing list], versions {item_id: version} → { doc_batch_id, items }
  function inboxNewTransaction(orgIdArg, items, versions) {
    if (!configured) return demoOnly();
    if (!Array.isArray(items) || !items.length || items.length > 20 || !items.every(isUuid)) return Promise.resolve(fail('MRS_INVALID', 'items'));
    var v = {};
    Object.keys(versions || {}).forEach(function (k) { v[k] = String(versions[k]); });
    return aiOrg(orgIdArg).then(function (r) {
      return r.error ? r : rpc('inbox_new_transaction', { p_org: r.data, p_payload: { items: items, versions: v } });
    });
  }
  function inboxHide(itemId, reason) {
    if (!configured) return demoOnly();
    var bad = arcId(itemId, 'inbox_item'); if (bad) return bad;
    if (reason == null || String(reason).trim() === '') return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('inbox_hide', { p_item: itemId, p_reason: String(reason) });
  }
  function inboxRetry(itemId) {
    if (!configured) return demoOnly();
    var bad = arcId(itemId, 'inbox_item'); if (bad) return bad;
    return rpc('inbox_retry', { p_item: itemId });
  }

  /* ------------------------------------------------------------------
     «إيميل المعاملات» (20261222000100): the receive-only transactions mailbox — the settings card, the held messages and
     the files that were not taken in. Staff RPCs only: the worker RPCs (tx_mail_run_open … tx_mail_close) belong to the
     Edge Function tx-mail-intake (service_role) and have no wrapper here. No password is ever sent from the page.
     ------------------------------------------------------------------ */
  var TXMAIL_BOX_KEYS = ['address', 'branch_id', 'policy', 'daily_cap'];
  var TXMAIL_ENABLE_KEYS = ['on', 'reason'];
  var TXMAIL_SENDER_KEYS = ['kind', 'value', 'rule', 'note'];
  var TXMAIL_LIST_KEYS = ['state', 'day', 'limit'];
  var TXMAIL_RELEASE_KEYS = ['message_id', 'always_allow'];
  // o = { orgId? } → { box: null | {id, address, branch_id, branch_name, enabled, policy, daily_cap, last_poll_at,
  //   last_ok_at, last_error, connected}, today: {received, stored, held, skipped, failed}, senders: [{id, kind, value,
  //   rule, note}], can_admin }
  function txMailBoxGet(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('tx_mail_box_get', { p_org: oid }); });
  }
  // o = { orgId?, payload: {address?, branch_id?, policy?, daily_cap?} } → the txMailBoxGet shape (an org admin;
  //   MRS_TXMAIL_FORBIDDEN, MRS_TXMAIL_ADDRESS_TAKEN, MRS_TXMAIL_STATE)
  function txMailBoxSave(o) {
    o = o || {};
    var p = arcPick(o.payload, TXMAIL_BOX_KEYS);
    return inActiveOrg(o.orgId, function (oid) { return rpc('tx_mail_box_save', { p_org: oid, p_payload: p }); });
  }
  // o = { orgId?, on: true|false, reason? (required to turn it off) } → the txMailBoxGet shape (on: an org admin; off:
  //   any triage role; MRS_TXMAIL_NOT_CONFIGURED)
  function txMailSetEnabled(o) {
    o = o || {};
    var p = { on: !!o.on };
    if (o.reason != null && String(o.reason).trim() !== '') p.reason = String(o.reason);
    if (!p.on && !p.reason) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    p = arcPick(p, TXMAIL_ENABLE_KEYS);
    return inActiveOrg(o.orgId, function (oid) { return rpc('tx_mail_set_enabled', { p_org: oid, p_payload: p }); });
  }
  // o = { orgId?, payload: {kind address|domain, value, rule allow|deny, note?} } → { id } (an org admin)
  function txMailSenderSave(o) {
    o = o || {};
    var p = arcPick(o.payload, TXMAIL_SENDER_KEYS);
    return inActiveOrg(o.orgId, function (oid) { return rpc('tx_mail_sender_save', { p_org: oid, p_payload: p }); });
  }
  // o = { orgId?, id } → { ok } (an org admin; hidden, never deleted)
  function txMailSenderHide(o) {
    o = o || {};
    var bad = arcId(o.id, 'id'); if (bad) return bad;
    return inActiveOrg(o.orgId, function (oid) { return rpc('tx_mail_sender_hide', { p_org: oid, p_id: o.id }); });
  }
  // o = { orgId?, state held|problems|all, day? YYYY-MM-DD, limit? ≤ 200 } → [{id, from, subject, received_at, state,
  //   dmarc, sender_basis, parts:[{name, mime, size, state, skip_reason}]}]
  function txMailList(o) {
    o = o || {};
    var p = arcPick({ state: o.state || undefined, day: o.day || undefined, limit: o.limit || undefined }, TXMAIL_LIST_KEYS);
    return inActiveOrg(o.orgId, function (oid) { return rpc('tx_mail_list', { p_org: oid, p_payload: p }); });
  }
  // «استلام»: o = { orgId?, messageId, alwaysAllow? (an org admin: also allows this exact sender) } → { ok, state }
  function txMailRelease(o) {
    o = o || {};
    var bad = arcId(o.messageId, 'message_id'); if (bad) return bad;
    var p = { message_id: o.messageId };
    if (o.alwaysAllow) p.always_allow = true;
    p = arcPick(p, TXMAIL_RELEASE_KEYS);
    return inActiveOrg(o.orgId, function (oid) { return rpc('tx_mail_release', { p_org: oid, p_payload: p }); });
  }
  // «تجاهل»: o = { orgId?, messageId } → { ok, state } (hidden, never deleted)
  function txMailIgnore(o) {
    o = o || {};
    var bad = arcId(o.messageId, 'message_id'); if (bad) return bad;
    return inActiveOrg(o.orgId, function (oid) { return rpc('tx_mail_ignore', { p_org: oid, p_message_id: o.messageId }); });
  }

  /* ------------------------------------------------------------------
     One stage list everywhere (owner review 2026-11-26). The 11 internal stages (operational_status) are the engine;
     a user sees the OWNER step that holds the internal stage, from the transaction's stage set (tx_stage_sets /
     tx_stage_steps, 20261204000100: per org and transaction kind) — the same list as the #tx timeline
     (tx_lifecycle.steps). Shared by «مهامي اليوم», the follow-up / document rules, the #tx checklist and the client page.
     A step = { code, label_ar, label_en, sort, stages: [internal codes] }.
     ------------------------------------------------------------------ */
  // the owner's defaults = app.default_stage_steps() (labels in the 'stage' dictionary of i18n.js); used when no set
  // applies, the settings cannot be read, or the database predates the stage sets
  var STAGE_DEFAULTS = [
    { code: 'o_new', sort: 1, stages: ['new', 'in_progress'] },
    { code: 'o_active', sort: 2, stages: ['customs_declaration'] },
    { code: 'o_opdone', sort: 3, stages: ['appointment', 'transport'] },
    { code: 'o_empty', sort: 4, stages: ['empty_return'] },
    { code: 'o_under_billing', sort: 5, stages: ['operationally_complete', 'under_billing'] },
    { code: 'o_billed', sort: 6, stages: ['billed'] },
    { code: 'o_collection', sort: 7, stages: ['collection', 'closed'] }
  ];
  function stgT(key) {
    var I = window.MarsaI18n, k = 'stage.' + key;
    var s = I && typeof I.t === 'function' ? I.t(k) : null;
    return s && s !== k ? s : null;
  }
  function stgEn() { var I = window.MarsaI18n; return !!(I && typeof I.lang === 'function' && I.lang() === 'en'); }
  // server steps (tx_lifecycle.steps / tx_stage_steps / table rows) → the normal shape, in order; empty → the defaults
  function stgNorm(list) {
    var out = (Array.isArray(list) ? list : []).filter(function (x) { return x && x.code && x.is_active !== false; }).map(function (x) {
      var st = x.stages || x.internal_codes || x.members || [];
      return { code: String(x.code), label_ar: x.label_ar || null, label_en: x.label_en || null,
        sort: x.sort != null ? +x.sort : (x.sort_order != null ? +x.sort_order : 0), stages: Array.isArray(st) ? st.slice() : [] };
    }).sort(function (a, b) { return a.sort - b.sort || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0); });
    return out.length ? out : STAGE_DEFAULTS.map(function (d) { return { code: d.code, label_ar: null, label_en: null, sort: d.sort, stages: d.stages.slice() }; });
  }
  function stgLabel(step) {
    if (!step) return '';
    // the dictionary holds the defaults' names in both languages; a step of the owner's own set without an English
    // name shows its Arabic name
    return (stgEn() ? step.label_en : step.label_ar) || stgT(step.code) || step.label_ar || step.code;
  }
  function stgOf(steps, code) {
    var list = stgNorm(steps);
    for (var i = 0; i < list.length; i++) if (list[i].stages.indexOf(code) !== -1) return list[i];
    return null;
  }
  // a step whose internal stages cannot happen for this transaction (Ro-Ro: no appointment / empty return; no
  // containers: no empty return) is left out of «n of t» — unless it is the current one (as tx_lifecycle's 'skipped')
  function stgApplies(step, tx, current) {
    if (!tx || !step) return true;
    var cu = tx.cargo_unit_type || null;
    var hasCtr = cu === 'container' || Number(tx.container_count) > 0 || (tx.containers || []).length > 0;
    var na = function (c) { return (cu === 'roro' && (c === 'appointment' || c === 'empty_return')) || (!hasCtr && c === 'empty_return'); };
    if (current && step.stages.indexOf(current) !== -1) return true;
    return !step.stages.length || !step.stages.every(na);
  }
  // → { steps (that apply), step (current, or null), n (1-based, 0 = none), total }
  function stgPosition(steps, tx) {
    var cur = tx && tx.operational_status, list = stgNorm(steps).filter(function (s) { return stgApplies(s, tx, cur); });
    var n = 0, step = null;
    list.forEach(function (s, i) { if (s.stages.indexOf(cur) !== -1) { n = i + 1; step = s; } });
    return { steps: list, step: step, n: n, total: list.length };
  }
  // the set that applies to a scope ({operation, mode, transaction_type, cargo_unit_type}) — same rule as
  // app.tx_stage_set_for: active, with steps, every non-NULL criterion equal; the most specific wins, then the oldest.
  // strict (a rule's scope, not a transaction): a criterion missing from the scope («any mode») only matches a set that
  // leaves it open; for a transaction a missing transaction_type / cargo_unit_type counts as 'normal' / 'container'.
  function stgPickSet(sets, scope, strict) {
    scope = scope || {};
    var dflt = { transaction_type: 'normal', cargo_unit_type: 'container' }, keys = ['operation', 'mode', 'transaction_type', 'cargo_unit_type'];
    var cand = (Array.isArray(sets) ? sets : []).filter(function (s) {
      if (!s || s.is_active === false || !(s.steps || []).length) return false;
      return keys.every(function (k) {
        if (s[k] == null || s[k] === '') return true;
        var v = scope[k] != null && scope[k] !== '' ? scope[k] : (strict ? null : dflt[k]);
        return v != null && String(s[k]) === String(v);
      });
    });
    cand.sort(function (a, b) {
      var sa = keys.filter(function (k) { return a[k] != null && a[k] !== ''; }).length, sb = keys.filter(function (k) { return b[k] != null && b[k] !== ''; }).length;
      return sb - sa || String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.id || '').localeCompare(String(b.id || ''));
    });
    return cand[0] || null;
  }
  function stgStepsFor(sets, scope, strict) { var s = stgPickSet(sets, scope, strict); return stgNorm(s ? s.steps : null); }
  // a stage-keyed rule («before stage X», an aging rule of stage X): the owner step that holds X, plus the internal stage
  // name as a detail only when that step groups several internal stages (so two rules inside one step stay apart) and
  // that name differs from the step's
  function stgRuleLabel(steps, code, internalLabel) {
    var s = stgOf(steps, code);
    if (!s) return { label: internalLabel || code, detail: null, step: null };
    var lbl = stgLabel(s), det = s.stages.length > 1 ? (internalLabel || code) : null;
    return { label: lbl, detail: det && det !== lbl ? det : null, step: s };
  }
  var STAGES = { defaults: STAGE_DEFAULTS, norm: stgNorm, label: stgLabel, stepOf: stgOf, applies: stgApplies, position: stgPosition,
    pickSet: stgPickSet, stepsFor: stgStepsFor, ruleLabel: stgRuleLabel };

  // the org's active stage sets with their active steps (staff: RLS of 20261204000100) → [{id, operation, mode,
  // transaction_type, cargo_unit_type, created_at, name_ar, name_en, steps:[…]}]; [] when they cannot be read (a client user,
  // an older database) — the callers then show the defaults. Kept for a minute per org.
  var stageSetCache = {};
  function listStageSets(o) {
    o = o || {};
    if (!configured) return Promise.resolve(ok([]));
    return inActiveOrg(o.orgId, function (oid) {
      var hit = stageSetCache[oid];
      if (hit && !o.fresh && Date.now() - hit.at < 60000) return hit.p;
      var p = online(function (c) {
        return Promise.all([
          c.from('tx_stage_sets').select('id,name_ar,name_en,operation,mode,transaction_type,cargo_unit_type,is_active,created_at').eq('org_id', oid).eq('is_active', true),
          c.from('tx_stage_steps').select('set_id,code,label_ar,label_en,sort_order,internal_codes,is_active').eq('org_id', oid).eq('is_active', true)
        ]).then(function (rs) {
          if (rs[0].error || rs[1].error) return ok([]);
          var steps = rs[1].data || [];
          return ok((rs[0].data || []).map(function (s) {
            var mine = steps.filter(function (x) { return x.set_id === s.id; });
            return Object.assign({}, s, { steps: mine.length ? stgNorm(mine) : [] });
          }));
        });
      }).then(function (r) { return r && !r.error ? r : ok([]); }, function () { return ok([]); });
      stageSetCache[oid] = { at: Date.now(), p: p };
      return p;
    });
  }
  // the owner steps of each transaction → { data: { <tx id>: [steps] } } (never an error: a transaction without an answer
  // gets the defaults). public.tx_stage_steps (20261216007100: staff AND the transaction's client); while that function is
  // not deployed, staff fall back to the stage sets read directly + the same choice as the server, a client to the defaults.
  function txStageSteps(txs, o) {
    o = o || {};
    var list = (Array.isArray(txs) ? txs : []).filter(function (t) { return t && t.id; });
    var ids = list.map(function (t) { return t.id; }).filter(function (id, i, a) { return a.indexOf(id) === i; }).slice(0, 200);
    var out = {};
    var fill = function (fn) { list.forEach(function (t) { if (!out[t.id]) out[t.id] = stgNorm(fn ? fn(t) : null); }); return ok(out); };
    if (!ids.length) return Promise.resolve(ok(out));
    if (!configured) return Promise.resolve(fill(null));
    return rpc('tx_stage_steps', { p_txs: ids }).then(function (r) {
      if (!r.error && r.data && typeof r.data === 'object') {
        Object.keys(r.data).forEach(function (id) { out[id] = stgNorm(r.data[id] && r.data[id].steps); });
        return fill(null);
      }
      if (o.client || !rpcMissing(r.error)) return fill(null);
      var orgs = list.map(function (t) { return t.org_id; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
      return Promise.all((orgs.length ? orgs : [null]).map(function (oid) { return listStageSets({ orgId: oid || undefined }); })).then(function (rs) {
        var byOrg = {};
        (orgs.length ? orgs : [null]).forEach(function (oid, i) { byOrg[oid] = rs[i] && rs[i].data ? rs[i].data : []; });
        return fill(function (t) { var sets = byOrg[t.org_id] || byOrg[null] || []; var s = stgPickSet(sets, t); return s ? s.steps : null; });
      });
    }, function () { return fill(null); });
  }
  // combined movement (appointment + trip + return plan; legacy saveMovement). p = { transaction_id, appointment_id?|trip_id?,
  //   container_id, appointment_at, appointment_no, terminal_party_id, window_minutes, appointment_status, driver_id | driver_name +
  //   driver_phone, truck_id | truck_plate, carrier_id, origin, destination, notes, cost_amount, sell_amount (finance roles),
  //   movement_status 'registered'|'delivered'|'cancelled', delivered_at, return_deadline, return_location, return_yard_party_id,
  //   reason, idempotent } → { movement, is_new, already_exists, transaction, lifecycle_status, pending_containers,
  //   follow_up_required, driver_id, driver_created, truck_id, truck_created }
  function saveMovement(p, opts) {
    opts = opts || {};
    return idemRpc('save_movement', opts.idemKey, function (k) { return { p_payload: withKey(p, null), p_idem_key: k }; });
  }
  function listMovements(txId) { return rpc('list_movements', { p_tx: txId }); }
  // typeahead: q ≥ 2 chars (name or phone digits); '' = recent → [{driver_id, full_name, phone, carrier_id, last_truck_id, last_truck_plate}]
  function driverDirectory(q, o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('driver_directory', { p_org: oid, p_q: q == null ? null : String(q) }); });
  }
  // owner stage 3د (20261207000100): the «السائقون» directory → [{ id, full_name, phone, driver_class, license_no, is_active,
  //   truck_plate, party { id, name_ar, name_en, phone, cr_number, contact_name } | null }] (staff; 500 rows, active first)
  function listDriversDirectory(q, o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('list_drivers', { p_org: oid, p_q: q == null || q === '' ? null : String(q) }); });
  }
  // save one driver with its class, party and truck (transport writers): p = { id?, full_name, phone, driver_class,
  //   carrier_id?, truck_plate?, license_no?, is_active? } → the driver as listDriversDirectory returns it
  function saveDriverEntry(p, o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('save_driver', { p_org: oid, p: p || {} }); });
  }
  // terminal operators for a port (mapped first; operators mapped to no port are included) → [{party_id, name_ar, name_en, mapped}]
  function portOperators(portCode, o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('port_operators', { p_org: oid, p_port: portCode || null }); });
  }
  /* legacy step 3 (20261119000100, docs/online/LEGACY_DOCS_AR.md): shipment document batches. Every AI / OCR value stays a
     DRAFT until a staff member approves the batch (approveDocBatch); nothing is approved automatically. */
  // o = { orgId?, transactionId?, branchId?, note?, idempotencyKey? } → batch (full: + draft, comparison, client_match, documents)
  function createDocBatch(o) {
    o = o || {};
    var p = {};
    if (o.transactionId) p.transaction_id = o.transactionId;
    if (o.branchId) p.branch_id = o.branchId;
    if (o.note) p.note = String(o.note);
    return inActiveOrg(o.orgId, function (oid) {
      return idemRpc('create_doc_batch', o.idempotencyKey, function (k) { return { p_org: oid, p_payload: withKey(p, k) }; });
    });
  }
  // slot: bill_of_lading | commercial_invoice | packing_list | customs_declaration → { document {id, slot, seq, extraction_id,
  //   detected_type, created_at}, already_attached, batch (summary) }   (wrong slot: MRS_DOC_WRONG_SLOT '<slot>:<detected>')
  function attachDocBatchDocument(batchId, extractionId, slot) {
    if (!isUuid(batchId)) return Promise.resolve(fail('MRS_REQUIRED', 'doc_batch'));
    if (!isUuid(extractionId)) return Promise.resolve(fail('MRS_REQUIRED', 'extraction_id'));
    return rpc('attach_doc_batch_document', { p_batch: batchId, p_payload: { extraction_id: extractionId, slot: slot } });
  }
  // → { id, detached_at, batch (summary) }
  function detachDocBatchDocument(documentId, reason) {
    return rpc('detach_doc_batch_document', { p_document: documentId, p_reason: reason == null ? null : String(reason) });
  }
  // read-only server merge of the attached readings → { draft, merge_conflicts [{section, field, values [{slot, seq, value}]}],
  //   comparison {engine, matches, conflicts, missing_fields}, version }
  function mergeDocBatch(batchId) { return rpc('merge_doc_batch', { p_batch: batchId }); }
  // o = { version (required: the batch.version read), draft?, clientMatch?, clientId?, note? } → batch (full; version + 1)
  function saveDocBatchDraft(batchId, o) {
    o = o || {};
    if (typeof o.version !== 'number') return Promise.resolve(fail('MRS_REQUIRED', 'version'));
    var p = { version: o.version };
    if (o.draft !== undefined) p.draft = o.draft;
    if (o.clientMatch !== undefined) p.client_match = o.clientMatch;
    if (o.clientId !== undefined) p.client_id = o.clientId || null;
    if (o.note !== undefined) p.note = o.note == null ? null : String(o.note);
    return rpc('save_doc_batch_draft', { p_batch: batchId, p_payload: p });
  }
  function getDocBatch(batchId) { return rpc('get_doc_batch', { p_batch: batchId }); }
  // o = { orgId?, status?: 'draft' (default) | 'approved' | 'discarded' | 'archived' | 'open', transactionId?, limit? (≤ 200) }
  // → [batch summary]
  function listPendingDocBatches(o) {
    o = o || {};
    var f = {};
    if (o.status) f.status = o.status;
    if (o.transactionId) f.transaction_id = o.transactionId;
    if (o.limit != null) f.limit = o.limit;
    return inActiveOrg(o.orgId, function (oid) { return rpc('list_pending_doc_batches', { p_org: oid, p_filter: f }); });
  }
  function discardDocBatch(batchId, reason) { return rpc('discard_doc_batch', { p_batch: batchId, p_reason: reason == null ? null : String(reason) }); }
  function archiveDocBatch(batchId, reason) { return rpc('archive_doc_batch', { p_batch: batchId, p_reason: reason == null ? null : String(reason) }); }
  // o = { version (required), transactionId? | newTransaction? {clientId, operation?, mode?}, shippingAgentId?, confirmClient?,
  //       idemKey? } → { batch_id, status:'approved', transaction_id, ref, created_transaction, client_id, bl {id, bl_number,
  //       created, existing, is_primary} | null, containers {added, updated, unchanged}, invoice_items, packing_items,
  //       extractions_linked, tx_filled, tx_kept, port_code, client_alias {alias_id, status, occurrences, created} | null,
  //       conflicts, missing_fields }
  function approveDocBatch(batchId, o) {
    o = o || {};
    if (typeof o.version !== 'number') return Promise.resolve(fail('MRS_REQUIRED', 'version'));
    var p = { version: o.version };
    if (o.transactionId) p.transaction_id = o.transactionId;
    if (o.newTransaction) {
      p.new_transaction = {};
      if (o.newTransaction.clientId) p.new_transaction.client_id = o.newTransaction.clientId;
      if (o.newTransaction.operation) p.new_transaction.operation = o.newTransaction.operation;
      if (o.newTransaction.mode) p.new_transaction.mode = o.newTransaction.mode;
    }
    if (o.shippingAgentId) p.shipping_agent_id = o.shippingAgentId;
    if (o.confirmClient) p.confirm_client = true;
    return idemRpc('approve_doc_batch', o.idemKey, function (k) { return { p_batch: batchId, p_payload: withKey(p, k) }; });
  }
  /* draft transaction + approval (20261127000100, docs/online/LEGACY_DOCS_AR.md + LEGACY_DECL_AR.md): the B/L + invoice
     readings of the ocr.html matching report become a DRAFT transaction; after the declaration is approved and a three-way
     match is saved, the staff approve it. */
  // o = { version (required: the batch.version read), newTransaction {clientId, operation?, mode?}, cargoUnitType? ('container' |
  //       'roro'), chassisNo? (Ro-Ro: required), vehiclePlateNo?, shippingAgentId?, confirmClient?, idemKey? } → the approveDocBatch result + { transaction_id, ref,
  //       is_draft: true, cargo_unit_type, mode, operation }   (MRS_REQUIRED bl_number / containers, MRS_DUPLICATE_TX …)
  function createDraftTransaction(batchId, o) {
    o = o || {};
    if (!isUuid(batchId)) return Promise.resolve(fail('MRS_REQUIRED', 'doc_batch'));
    if (typeof o.version !== 'number') return Promise.resolve(fail('MRS_REQUIRED', 'version'));
    var nt = o.newTransaction || {};
    if (!isUuid(nt.clientId)) return Promise.resolve(fail('MRS_REQUIRED', 'client_id'));
    var p = { version: o.version, new_transaction: { client_id: nt.clientId } };
    if (nt.operation) p.new_transaction.operation = nt.operation;
    if (nt.mode) p.new_transaction.mode = nt.mode;
    if (o.cargoUnitType) p.cargo_unit_type = o.cargoUnitType;
    if (o.chassisNo) p.chassis_no = String(o.chassisNo);
    if (o.vehiclePlateNo) p.vehicle_plate_no = String(o.vehiclePlateNo);
    if (o.shippingAgentId) p.shipping_agent_id = o.shippingAgentId;
    if (o.confirmClient) p.confirm_client = true;
    return idemRpc('create_draft_transaction', o.idemKey, function (k) { return { p_batch: batchId, p_payload: withKey(p, k) }; });
  }
  // o = { matchId (a saved three-way match of the transaction), confirmMismatch?, note?, idemKey? } → { transaction_id, ref,
  //   is_draft: false, approved_at, approved_by, approved_by_name, approval_match_id, approval_note, confirmed_mismatch, … }
  function approveTransaction(txId, o) {
    o = o || {};
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction'));
    if (!isUuid(o.matchId)) return Promise.resolve(fail('MRS_REQUIRED', 'match_id'));
    if (o.note != null && String(o.note).length > 1000) return Promise.resolve(fail('MRS_TOO_LONG', 'note'));
    var p = { match_id: o.matchId };
    if (o.confirmMismatch) p.confirm_mismatch = true;
    if (o.note != null && String(o.note).trim()) p.note = String(o.note);
    return idemRpc('approve_transaction', o.idemKey, function (k) { return { p_tx: txId, p_payload: withKey(p, k) }; });
  }
  // → { transaction_id, ref, is_draft, approved_at, approved_by, approved_by_name, approval_match_id, approval_note, cancelled,
  //     operational_status, has_declaration, declaration_approval {id, extraction_id, declaration_id, approved_at, bl_status} | null,
  //     last_three_way_match {id, created_at, overall, engine_version, declaration_extraction_id, status, counts} | null }
  function getTransactionApproval(txId) { return rpc('get_transaction_approval', { p_tx: txId }); }
  // → { transaction_id, shipment_data | null, invoice_items [..], packing_items [..], batches [batch summary] }
  function getTransactionShipment(txId) { return rpc('get_transaction_shipment', { p_tx: txId }); }
  /* legacy step 4 (20261120000100, docs/online/LEGACY_DECL_AR.md): customs declaration reading → staff approval, HS reference.
     Every AI value stays a DRAFT until a staff member approves (approveDeclarationExtraction); nothing is approved
     automatically; the transaction's B/L is never replaced. */
  // → { extraction_id, transaction_id, ref, cargo_unit_type, batch_id | null, review_status, prompt_version, approval | null,
  //     draft {declaration_no, declaration_type, type_evidence, status, status_raw, declaration_date, declaration_date_hijri,
  //       date_printed, date_from_hijri, hijri_supported, importer_name_ar, broker_name, consignee_name, bl_number, bl_candidates,
  //       bl_rtl_affected, vessel, voyage, country_of_origin, port_of_loading, port_of_discharge, invoice_number, invoice_value,
  //       currency, local_value, payment_method, packages_count, package_type, gross_weight, net_weight, goods_description,
  //       containers [{container_number, seal_number?, size_type?, gross_weight?}], items [{hs_code?, description?, quantity?,
  //       unit?, value?, origin_country?, net_weight?, gross_weight?, notes?}]},
  //     comparison {bl {status, transaction_bls, candidates, matched_with, rtl_affected}, containers {matched, new,
  //       not_on_declaration}, declaration {action, existing}, status {read, current, direction}, missing, conflicts, can_approve},
  //     version }
  function getDeclarationReview(extractionId, txId) {
    if (!isUuid(extractionId)) return Promise.resolve(fail('MRS_REQUIRED', 'extraction_id'));
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction_id'));
    return rpc('get_declaration_review', { p_extraction: extractionId, p_tx: txId });
  }
  // o = { version (required: getDeclarationReview().version), declarationNo?, declarationType? (import|export|clearance or
  //       Arabic), declarationDate? 'YYYY-MM-DD', declarationDateHijri? 'yyyy/mm/dd', status? (a Fasah stage code or text),
  //       containers? [{container_number, seal_number?, size_type?, gross_weight?}], items? [{hs_code?, description?,
  //       invoice_description?, scientific_name?, quantity?, unit?, value?, origin_country?, net_weight?, gross_weight?,
  //       invoice_number?, notes?}], vessel?, notes?, confirmBlMismatch?, idemKey? } (a key left out keeps the reading's value)
  //   → { approval_id, extraction_id, transaction_id, ref, batch_id, declaration (row), declaration_action added | corrected |
  //       unchanged, status_action initial | forward | same | kept_backward, bl {status match | mismatch_confirmed |
  //       no_transaction_bl | not_read, transaction_bls, matched_with, rtl_affected}, containers {added, updated, unchanged},
  //       items, hs_reference {saved, ids}, tx_filled, tx_kept, warnings, daftra_hook: 'deferred' }
  function approveDeclarationExtraction(extractionId, txId, o) {
    o = o || {};
    if (!isUuid(extractionId)) return Promise.resolve(fail('MRS_REQUIRED', 'extraction_id'));
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction_id'));
    if (typeof o.version !== 'string' || !o.version) return Promise.resolve(fail('MRS_REQUIRED', 'version'));
    var p = { version: o.version };
    var MAP = { declarationNo: 'declaration_no', declarationType: 'declaration_type', declarationDate: 'declaration_date',
      declarationDateHijri: 'declaration_date_hijri', status: 'status', containers: 'containers', items: 'items', vessel: 'vessel',
      notes: 'notes' };
    Object.keys(MAP).forEach(function (k) { if (o[k] !== undefined) p[MAP[k]] = o[k]; });
    if (o.confirmBlMismatch) p.confirm_bl_mismatch = true;
    return idemRpc('approve_declaration_extraction', o.idemKey, function (k) {
      return { p_extraction: extractionId, p_tx: txId, p_payload: withKey(p, k) };
    });
  }
  // → { transaction_id, active (declaration | null), declarations [..], items [live lines of the active declaration:
  //     {id, line_no, hs_code, description_ar, invoice_description, scientific_name, quantity, unit, value, origin_country,
  //     net_weight_kg, gross_weight_kg, invoice_number, notes, declaration_id, approval_id, extraction_id, …}], approvals [..] }
  function getTransactionDeclaration(txId) { return rpc('get_transaction_declaration', { p_tx: txId }); }
  // o = { orgId?, limit? (1–30, default 10) } → { q, items [{id, hs_code, description_ar, invoice_description, scientific_name,
  //   origin_country, last_declaration_no, last_declaration_date, last_importer, usage_count, last_used_at, score}], count }
  //   (a suggestion only: learned from approved declarations; a supplier HS code stays reference only)
  function searchHsReference(q, o) {
    o = o || {};
    var lim = o.limit == null ? 10 : Math.max(1, Math.min(30, parseInt(o.limit, 10) || 10));
    return inActiveOrg(o.orgId, function (oid) { return rpc('search_hs_reference', { p_org: oid, p_q: String(q == null ? '' : q), p_limit: lim }); });
  }
  /* legacy step 5 (20261121000100, docs/online/LEGACY_APPT_AR.md): appointment cards (TAS) and the empty return. Every AI
     value stays a DRAFT until a staff member approves (approveAppointmentDraft / verifyEmptyReturnProof); an EIR reading is
     never applied automatically; a TASTO carrier order never bypasses the empty-return proof. */
  // before reading cards: the state of each file (SHA-256, 64 hex) across the org → [{sha256, state free|pending|approved|released,
  //   same_transaction, card_id, batch_id, transaction_id, ref (null when not visible), appointment_id, can_move}]  (≤ 20)
  function appointmentCardState(txId, sha256s, o) {
    o = o || {};
    if (!Array.isArray(sha256s)) return Promise.resolve(fail('MRS_REQUIRED', 'sha256'));
    return inActiveOrg(o.orgId, function (oid) {
      return rpc('appointment_card_state', { p_org: oid, p_tx: txId || null, p_sha256s: sha256s.map(function (x) { return String(x || '').toLowerCase(); }) });
    });
  }
  // o = { batchId? (absent = create the transaction's open batch), version?, note?, cards?: [ new: {source_sha256, file_name, file_size,
  //   media_type?, extraction_id?, document_id?, reading? (the ai-extract appointment / fields / warnings), review?, status?} |
  //   existing: {card_id, review? (replaces the card review), status? 'pending'|'discarded', extraction_id?, document_id?} ] }
  //   review keys: container_id, container_no, appointment_at, booking_ref, operator_ticket_no, operator_name, terminal_party_id,
  //   zone_gate, barcode, movement_type, driver_name, driver_phone, truck_plate, party_type supplier|company|direct, carrier_id,
  //   party_name, transport_order_no, destination, origin, notes, return_deadline, return_location, cost_amount / sell_amount
  //   (trip-finance roles). → the batch {id, transaction_id, ref, status, version, cards [...], counts, containers, total_bytes, …}
  function saveAppointmentDraft(txId, o) {
    o = o || {};
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction_id'));
    var p = {};
    if (o.batchId) p.batch_id = o.batchId;
    if (typeof o.version === 'number') p.version = o.version;
    if (o.note !== undefined) p.note = o.note == null ? null : String(o.note);
    if (Array.isArray(o.cards)) p.cards = o.cards;
    return rpc('save_appointment_draft', { p_tx: txId, p_payload: p });
  }
  // restore without a re-read: the open batch of the transaction (null when none), or a given batch of it
  function getAppointmentDraft(txId, batchId) { return rpc('get_appointment_draft', { p_tx: txId, p_batch: batchId || null }); }
  // → the batch (status cancelled) + released_cards
  function cancelAppointmentDraft(batchId, reason) { return rpc('cancel_appointment_draft', { p_batch: batchId, p_reason: reason == null ? null : String(reason) }); }
  // targetRef = the other transaction's number (ref) → the target batch
  function moveAppointmentDraft(batchId, targetRef, reason) {
    return rpc('move_appointment_draft', { p_batch: batchId, p_target_ref: String(targetRef || ''), p_reason: reason == null ? null : String(reason) });
  }
  // o = { version?, cardIds? (default: every pending / failed card), idemKey? } → { batch_id, status pending|partial|approved,
  //   results [{card_id, seq, file_name, outcome saved|already_existed|skipped|failed, code, detail, appointment_id, trip_id}],
  //   counts {saved, already_existed, skipped, failed}, batch, readiness }
  function approveAppointmentDraft(batchId, o) {
    o = o || {};
    if (!isUuid(batchId)) return Promise.resolve(fail('MRS_REQUIRED', 'appointment_draft'));
    var p = {};
    if (typeof o.version === 'number') p.version = o.version;
    if (Array.isArray(o.cardIds)) p.card_ids = o.cardIds;
    return idemRpc('approve_appointment_draft', o.idemKey, function (k) { return { p_batch: batchId, p_payload: withKey(p, k) }; });
  }
  // o = { documentId (required), source?: 'ai'|'manual', extractionId?, containerId? | containerNo?, deliveredAt? (date AND time),
  //   depot?, confidence? 0..1, matchNotes?, unreadable?, idemKey? } → proof {id, status pending_review|unreadable, …, container_matched}
  function createEmptyReturnProof(txId, o) {
    o = o || {};
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction_id'));
    if (!isUuid(o.documentId)) return Promise.resolve(fail('MRS_REQUIRED', 'document_id'));
    var p = { document_id: o.documentId };
    var MAP = { source: 'source', extractionId: 'extraction_id', containerId: 'container_id', containerNo: 'container_no', deliveredAt: 'delivered_at',
      depot: 'depot', confidence: 'confidence', matchNotes: 'match_notes' };
    Object.keys(MAP).forEach(function (k) { if (o[k] !== undefined && o[k] !== null) p[MAP[k]] = o[k]; });
    if (o.unreadable) p.unreadable = true;
    return idemRpc('create_empty_return_proof', o.idemKey, function (k) { return { p_tx: txId, p_payload: withKey(p, k) }; });
  }
  // staff confirmation (writes the container return). o = { containerId?, deliveredAt?, depot?, matchNotes?, yardMismatchNote?, idemKey? }
  //   → proof (approved) + {container {id, container_no, return_status, returned_at}, container_already_returned, readiness}
  function verifyEmptyReturnProof(proofId, o) {
    o = o || {};
    var p = {};
    var MAP = { containerId: 'container_id', deliveredAt: 'delivered_at', depot: 'depot', matchNotes: 'match_notes',
      // 20261225000100: the staff note when the proof's depot differs from the approved return yard
      yardMismatchNote: 'yard_mismatch_note' };
    Object.keys(MAP).forEach(function (k) { if (o[k] !== undefined) p[MAP[k]] = o[k]; });
    return idemRpc('verify_empty_return_proof', o.idemKey, function (k) { return { p_proof: proofId, p_payload: withKey(p, k) }; });
  }
  // → proof (voided) + {container_reverted, replaced_by_proof_id, readiness}
  function voidEmptyReturnProof(proofId, reason) { return rpc('void_empty_return_proof', { p_proof: proofId, p_reason: reason == null ? null : String(reason) }); }
  // deadline 'YYYY-MM-DD' | null (clears) → the container return plan (set_container_return)
  function saveEmptyReturnDeadline(containerId, deadline) { return rpc('save_empty_return_deadline', { p_container: containerId, p_deadline: deadline || null }); }
  // → { transaction_id, proofs [...], readiness }
  function listEmptyReturnProofs(txId) { return rpc('list_empty_return_proofs', { p_tx: txId }); }
  /* 20261128000100 (docs/online/LEGACY_APPT_AR.md §5b): empty-return deadline → extension request to the shipping agent. The
     program PREPARES the e-mail; the user sends it from their own mail program (mailto / copy) and records «تم الإرسال». */
  // o = { containerIds? [uuid] (default: due within the lead time / overdue), blId?, agentPartyId?, requestedDays? | requestedUntil?
  //   'YYYY-MM-DD', toAddress?, idemKey? } → request {id, status draft, containers, current_deadline, requested_until, to_address,
  //   subject, body, agent_name, exception_id, …} + {missing_email, lead_days}   (MRS_REQUIRED bl_id when several agents, MRS_RX_EXISTS)
  function rxPayload(o, map) {
    var p = {};
    Object.keys(map).forEach(function (k) { if (o[k] !== undefined) p[map[k]] = o[k]; });
    return p;
  }
  function prepareReturnExtension(txId, o) {
    o = o || {};
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction'));
    if (o.containerIds != null && (!Array.isArray(o.containerIds) || !o.containerIds.length || !o.containerIds.every(isUuid))) return Promise.resolve(fail('MRS_INVALID', 'container_ids'));
    var p = rxPayload(o, { containerIds: 'container_ids', blId: 'bl_id', agentPartyId: 'agent_party_id', requestedDays: 'requested_days',
      requestedUntil: 'requested_until', toAddress: 'to_address' });
    Object.keys(p).forEach(function (k) { if (p[k] === null || p[k] === '') delete p[k]; });
    return idemRpc('prepare_return_extension', o.idemKey, function (k) { return { p_tx: txId, p_payload: withKey(p, k) }; });
  }
  // a draft only. o = { containerIds?, requestedDays? | requestedUntil?, toAddress? (null clears), subject?, body?, rerender? }
  function updateReturnExtension(id, o) {
    o = o || {};
    if (!isUuid(id)) return Promise.resolve(fail('MRS_REQUIRED', 'request'));
    var p = rxPayload(o, { containerIds: 'container_ids', requestedDays: 'requested_days', requestedUntil: 'requested_until', toAddress: 'to_address',
      subject: 'subject', body: 'body' });
    if (o.rerender) p.rerender = true;
    return rpc('update_return_extension', { p_id: id, p_payload: p });
  }
  // the user's statement that they sent the e-mail themselves (the program sends nothing)
  function markReturnExtensionSent(id, note) {
    if (!isUuid(id)) return Promise.resolve(fail('MRS_REQUIRED', 'request'));
    return rpc('mark_return_extension_sent', { p_id: id, p_note: note == null || !String(note).trim() ? null : String(note) });
  }
  // the agent's answer. o = { outcome 'approved'|'partially_approved'|'rejected', decidedUntil? 'YYYY-MM-DD', note?, containerIds?,
  //   msgThreadId?, documentId?, idemKey? } → request + {updated [..], skipped [..], unchanged [..], demurrage_hint}
  function decideReturnExtension(id, o) {
    o = o || {};
    if (!isUuid(id)) return Promise.resolve(fail('MRS_REQUIRED', 'request'));
    if (['approved', 'partially_approved', 'rejected'].indexOf(o.outcome) === -1) return Promise.resolve(fail('MRS_REQUIRED', 'outcome'));
    var p = rxPayload(o, { outcome: 'outcome', decidedUntil: 'decided_until', note: 'note', containerIds: 'container_ids', msgThreadId: 'msg_thread_id',
      documentId: 'document_id' });
    Object.keys(p).forEach(function (k) { if (p[k] === null || p[k] === '') delete p[k]; });
    return idemRpc('decide_return_extension', o.idemKey, function (k) { return { p_id: id, p_payload: withKey(p, k) }; });
  }
  function cancelReturnExtension(id, reason) {
    if (!isUuid(id)) return Promise.resolve(fail('MRS_REQUIRED', 'request'));
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('cancel_return_extension', { p_id: id, p_reason: String(reason).trim() });
  }
  // f = { transactionId?, status? (a status | 'active'), limit?, orgId? } → { items [...], total, counts {draft, sent} }
  function listReturnExtensions(f) {
    f = f || {};
    var p = {};
    if (f.transactionId) p.transaction_id = f.transactionId;
    if (f.status) p.status = f.status;
    if (f.limit) p.limit = f.limit;
    return inActiveOrg(f.orgId, function (oid) { return rpc('list_return_extensions', { p_org: oid, p_filters: p }); });
  }
  // → { rules {lead_days, default_request_days}, defaults, overrides, template {subject, body, custom}, builtin, placeholders, can_edit }
  function getEmptyReturnRules(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('get_empty_return_rules', { p_org: oid }); });
  }
  // owner only: rules = {lead_days?, default_request_days?} (1..30), reason required
  function setEmptyReturnRules(rules, reason, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    var r = rules && typeof rules === 'object' && !Array.isArray(rules) ? rules : {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('set_empty_return_rules', { p_org: oid, p_rules: r, p_reason: String(reason).trim() }); });
  }
  // owner only: tpl = {subject, body} | null (back to the built-in text), reason required
  function setReturnExtensionTemplate(tpl, reason, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    var t = tpl && typeof tpl === 'object' ? { subject: String(tpl.subject || ''), body: String(tpl.body || '') } : {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('set_return_extension_template', { p_org: oid, p_tpl: t, p_reason: String(reason).trim() }); });
  }
  // o = { orderNo (TASTO…), orderDate 'YYYY-MM-DD', partyId? | companyName?, idemKey? } → { transaction_id, ref, operational_status,
  //   transport_mode, order_no, order_date, party_id, party_name, party_created, already_exists, readiness }  (no stage change)
  function saveTransportCarrierOrder(txId, o) {
    o = o || {};
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_REQUIRED', 'transaction_id'));
    var p = { order_no: String(o.orderNo || ''), order_date: o.orderDate || null };
    if (o.partyId) p.party_id = o.partyId; else if (o.companyName) p.company_name = String(o.companyName);
    return idemRpc('save_transport_carrier_order', o.idemKey, function (k) { return { p_tx: txId, p_payload: withKey(p, k) }; });
  }
  // the readiness banner → { policy {empty_return_blocks_billing, switchable}, pending_containers [...], pending_count,
  //   declared_missing, billing_gate_open, blocking, proofs {...}, movements, carrier_order | null, … }
  function txReadiness(txId) { return rpc('tx_readiness', { p_tx: txId }); }

  /* ------------------------------------------------------------------
     Legacy step 6 (20261122000100): the payment register (client_disbursements + allocations + typed attachments,
     booking G4 supplier invoices / payments), four-eyes review, correct = void + re-record, and the client custody.
     Finance roles only; every write is an RPC. Contract: docs/online/LEGACY_PAY_AR.md.
     ------------------------------------------------------------------ */
  // payload = { movement_type org_paid|received_from_client|client_direct, pattern? single|shared, service_item_id | service_code,
  //   transaction_id (single), claim_no?, internal_invoice_no?, invoice_date?, invoice_vat_amount?, invoice_total?, supplier_invoice_id?,
  //   appointment_no?, expected_amount?, paid_amount, paid_at 'YYYY-MM-DD', funding_source?, method, paying_account?, payer_name?,
  //   beneficiary_party_id?, payment_channel?, sadad_number? | bank_reference? | receipt_no?, notes?, review_status? draft|pending,
  //   confirm_invoice_reuse?, charge_client?, allocations? [{transaction_id, amount, claim_no?, internal_invoice_no?, invoice_date?,
  //   invoice_vat_amount?, invoice_total?, supplier_invoice_id?, notes?, key?}], documents? [{finance_document_id, role
  //   entity_invoice|payment_proof|extra, allocation? (1-based index or key)}] }, o = { idemKey? } → the full payment (getPayment)
  function recordPaymentBundle(payload, o) {
    o = o || {};
    if (!payload || typeof payload !== 'object') return Promise.resolve(fail('MRS_REQUIRED', 'payment'));
    var p = Object.assign({}, payload);
    delete p.idempotencyKey;
    return idemRpc('record_payment_bundle', o.idemKey, function (k) { return { p_payload: p, p_idem_key: k }; });
  }
  // the whole corrected form (as recordPaymentBundle + keep_documents? default true, remove_document_ids? [link ids]) + a reason
  //   → { voided: the old payment, payment: the new one, changed: [field names] }
  function correctPayment(paymentId, payload, reason, o) {
    o = o || {};
    if (!isUuid(paymentId)) return Promise.resolve(fail('MRS_REQUIRED', 'payment'));
    var p = Object.assign({}, payload || {});
    delete p.idempotencyKey;
    return idemRpc('correct_payment', o.idemKey, function (k) {
      return { p_id: paymentId, p_payload: p, p_reason: reason == null ? null : String(reason), p_idem_key: k };
    });
  }
  // → the payment (void); finance approvers; MRS_PAY_LOCKED daftra|invoiced|custody
  function voidPayment(paymentId, reason) { return rpc('void_payment', { p_id: paymentId, p_reason: reason == null ? null : String(reason) }); }
  // decision 'submit' (draft → pending) | 'approve' | 'reject' (note required); approver ≠ creator → the payment
  function reviewPayment(paymentId, decision, note) {
    return rpc('review_payment', { p_id: paymentId, p_decision: decision, p_note: note == null ? null : String(note) });
  }
  // docs = [{ finance_document_id, role, allocation? (seq or allocation id) }] → the payment
  function addPaymentDocuments(paymentId, docs, o) {
    o = o || {};
    if (!isUuid(paymentId)) return Promise.resolve(fail('MRS_REQUIRED', 'payment'));
    return idemRpc('add_payment_documents', o.idemKey, function (k) { return { p_id: paymentId, p_documents: docs || [], p_idem_key: k }; });
  }
  // soft removal of one attachment link (payment_documents.id) → the payment
  function removePaymentDocument(linkId, reason) { return rpc('remove_payment_document', { p_link: linkId, p_reason: reason == null ? null : String(reason) }); }
  function getPayment(paymentId) { return rpc('get_payment', { p_id: paymentId }); }
  // filters = { q?, movement_type?, pattern?, method?, funding_source?, review_status?, status? recorded|void|all, date_from?,
  //   date_to?, transaction_id?, client_id?, beneficiary_party_id?, service_code?, branch_id?, limit?, offset? } → { total, rows, totals }
  function listPayments(orgIdArg, filters) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('list_payments', { p_org: r.data, p_filters: filters || {} }); });
  }
  // the payments panel of a transaction (only its share) → { count, total_share, pending_review, rejected, last_paid_at,
  //   by_movement, custody_balance, items [...] }
  function txDisbursements(txId) { return rpc('tx_disbursements', { p_tx: txId }); }
  // the form's live check → { references [...], invoices [...] } (nothing saved)
  function checkPaymentDuplicates(orgIdArg, payload) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('check_payment_duplicates', { p_org: r.data, p_payload: payload || {} }); });
  }
  // hints = { bl_number?, declaration_number?, container_numbers? [], appointment_no?, client_id? } → { candidates, unique_transaction_id }
  function matchPaymentTransaction(orgIdArg, hints) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('match_payment_transaction', { p_org: r.data, p_hints: hints || {} }); });
  }
  // payload = { client_id, kind deposit|deduction|refund, amount, entry_date, transaction_id?, disbursement_id?, branch_id?,
  //   reference?, notes? } → the entry + { balance }
  function saveCustodyEntry(payload, o) {
    o = o || {};
    if (!payload || typeof payload !== 'object') return Promise.resolve(fail('MRS_REQUIRED', 'custody_entry'));
    var p = Object.assign({}, payload);
    delete p.idempotencyKey;
    return idemRpc('save_custody_entry', o.idemKey, function (k) { return { p_payload: p, p_idem_key: k }; });
  }
  // reason ≥ 3 characters → the entry (void) + { balance }; MRS_CUSTODY_NEGATIVE when voiding a deposit would go negative
  function voidCustodyEntry(entryId, reason) { return rpc('void_custody_entry', { p_id: entryId, p_reason: reason == null ? null : String(reason) }); }
  // filters = { client_id?, kind?, status? active|void|all, transaction_id?, date_from?, date_to?, q?, limit?, offset? }
  function listCustodyEntries(orgIdArg, filters) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('list_custody_entries', { p_org: r.data, p_filters: filters || {} }); });
  }
  // filters = { q?, nonzero? } → { rows [{client_id, client_name, client_code, balance, total_deposits, total_deductions, total_refunds,
  // entry_count, last_entry_date}], total_balance, total_deposits, total_deductions, total_refunds, client_count }
  // (20261201000100: client_code = the Daftra client code; q also matches it by prefix; the org totals feed the KPI tiles)
  function custodyBalances(orgIdArg, filters) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('custody_balances', { p_org: r.data, p_filters: filters || {} }); });
  }
  // the client page → { client_id, client_name, balance, total_deposits, total_deductions, total_refunds, entry_count, last_entry_date }
  function clientCustodyBalance(clientId) { return rpc('client_custody_balance', { p_client: clientId }); }
  // the org service / fee catalog (org_service_items, step 1; staff read) for the payment form's service item
  // f = { orgId?, active? (default true) } → [{ id, code, name_ar, name_en, fin_service, sort, is_active }]
  function listServiceItems(f) {
    f = f || {};
    return inActiveOrg(f.orgId, function (oid) {
      return online(function (c) {
        var q = c.from('org_service_items').select('id,code,name_ar,name_en,fin_service,sort,is_active').eq('org_id', oid).order('sort').order('name_ar');
        if (f.active !== false) q = q.eq('is_active', true);
        return q.limit(500);
      });
    });
  }
  // owner stage 3ج (20261206000100): the storage gate of a transaction → { applies, port_code, blocked, containers [{ id,
  //   container_no, storage_state, storage_invoice_no, storage_amount, storage_sent_at, storage_paid_at, storage_note }],
  //   override { reason, approved_by_name, approved_at } | null, can_override }
  function txStorageGate(txId) { return rpc('tx_storage_gate', { p_tx: txId }); }
  // the manager approval to book before the storage is paid (senior ops; reason 3 … 500)
  function approveStorageOverride(txId, reason) { return rpc('approve_storage_override', { p_tx: txId, p_reason: String(reason || '') }); }
  // a container's storage answer: the staff-only public.container_storage row, written only through the definer RPC
  //   set_container_storage (transport writers of the transaction). patch = { storage_state?, storage_invoice_no?,
  //   storage_amount?, storage_note? } (keys present only; null clears) → { id, container_no, storage_state,
  //   storage_invoice_no, storage_amount, storage_sent_at, storage_paid_at, storage_note } (id = the container id)
  function updateContainerStorage(id, patch) {
    var allowed = ['storage_state', 'storage_invoice_no', 'storage_amount', 'storage_note'], row = {};
    Object.keys(patch || {}).forEach(function (k) { if (allowed.indexOf(k) !== -1) row[k] = patch[k] === undefined ? null : patch[k]; });
    return rpc('set_container_storage', { p_container: id, p: row });
  }
  // owner stage 3ب (20261205000100): the default price of a service item (customs_clearance = the opening draft invoice line)
  // f = { orgId?, code } → { id, code, name_ar, name_en, default_price } | null (an error before the migration: no column yet)
  function getServiceItemPrice(f) {
    f = f || {};
    return inActiveOrg(f.orgId, function (oid) {
      return online(function (c) {
        return c.from('org_service_items').select('id,code,name_ar,name_en,default_price').eq('org_id', oid).eq('code', String(f.code || '')).maybeSingle();
      });
    });
  }
  // (id, price | null) → the row; RLS: the org admin / accounts manager only
  function setServiceItemPrice(id, price) {
    return online(function (c) {
      return c.from('org_service_items').update({ default_price: price }).eq('id', id).select('id,code,default_price').single();
    });
  }
  // served ports (20261210000100): every active platform port + served flag (staff of the org) / save the office's
  // choice in order (org admins) / the public website's read of the chosen ports (anon; demo: data null → static list)
  function getServedPorts(orgId) {
    return inActiveOrg(orgId, function (oid) { return rpc('get_served_ports', { p_org: oid }); });
  }
  function saveServedPorts(orgId, codes) {
    return inActiveOrg(orgId, function (oid) {
      return rpc('save_served_ports', { p_org: oid, p_codes: (codes || []).map(function (c) { return String(c || ''); }) });
    });
  }
  function siteServedPorts() {
    return rpc('site_served_ports', { p_org_slug: ORG_SLUG }, function () { return { data: null, error: null }; });
  }
  // 20261213000100: the office identity for its public website → {name_ar, name_en, brand_color, contact_phone,
  //   contact_email, address_ar, address_en, logo_path, whatsapp, hours_ar, hours_en, about_ar, about_en} | null (unknown / inactive office); demo mode → null (page defaults)
  function siteProfile() {
    return rpc('site_profile', { p_org_slug: ORG_SLUG }, function () { return { data: null, error: null }; });
  }
  // o = { orgId?, name (consignee block or name), vatNumber?, crNumber?, limit? } → { source_name, latin_key, candidates
  //   [{client_id, name_ar, name_en, confidence 0..100, method, review, reasons}], best {client_id, confidence, method} | null,
  //   suggested, conflict, confirmed:false, thresholds {suggest:90, review:70} }   (never links: confirm with confirmClientMatch)
  function matchClientV2(o) {
    o = o || {};
    var p = {};
    if (o.name) p.name = String(o.name);
    if (o.vatNumber) p.vat_number = String(o.vatNumber);
    if (o.crNumber) p.cr_number = String(o.crNumber);
    if (o.limit != null) p.limit = o.limit;
    return inActiveOrg(o.orgId, function (oid) { return rpc('match_client_v2', { p_org: oid, p_payload: p }); });
  }
  // o = { orgId?, clientId, sourceName, source?: 'bl' | 'invoice', sourceRef?, confidence? } → { client_id, alias_id, status,
  //   occurrences, created, match_count }
  function confirmClientMatch(o) {
    o = o || {};
    var p = { client_id: o.clientId, source_name: o.sourceName == null ? null : String(o.sourceName) };
    if (o.source) p.source = o.source;
    if (o.sourceRef) p.source_ref = String(o.sourceRef);
    if (o.confidence != null) p.confidence = o.confidence;
    return inActiveOrg(o.orgId, function (oid) { return rpc('confirm_client_match', { p_org: oid, p_payload: p }); });
  }
  function rejectClientAlias(aliasId, reason) { return rpc('reject_client_alias', { p_alias: aliasId, p_reason: reason == null ? null : String(reason) }); }
  // org admin: the 15 legacy shipping agents (idempotent, never a duplicate) → { added, updated, skipped }
  function seedShippingAgents(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('seed_shipping_agents', { p_org: oid }); });
  }
  // → [{ party_id, name_ar, name_en, match: 'name' | 'alias' | 'contains' }]
  function matchShippingAgent(name, o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('match_shipping_agent', { p_org: oid, p_name: name == null ? null : String(name) }); });
  }
  // the 7 approved ports (platform table, read-only) → [{code, unlocode, kind, name_ar, name_en, daftra_value, sort, is_active}]
  function listCustomsPorts() {
    return online(function (c) {
      return c.from('customs_ports').select('code,unlocode,kind,name_ar,name_en,daftra_value,sort,is_active').order('sort');
    });
  }
  // operator ↔ port mapping (transport writers add / (de)activate; never deleted). o = { orgId?, partyId?, portCode?, activeOnly? }
  function listPartyPorts(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) {
      return online(function (c) {
        var q = c.from('party_ports').select('id,org_id,party_id,port_code,is_active,created_at,updated_at').eq('org_id', oid).order('port_code');
        if (o.partyId) q = q.eq('party_id', o.partyId);
        if (o.portCode) q = q.eq('port_code', o.portCode);
        if (o.activeOnly) q = q.eq('is_active', true);
        return q;
      });
    });
  }
  function addPartyPort(partyId, portCode, o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) {
      return online(function (c) {
        return c.from('party_ports').insert({ org_id: oid, party_id: partyId, port_code: portCode }).select('id,org_id,party_id,port_code,is_active').single();
      });
    });
  }
  function setPartyPortActive(id, active) {
    return online(function (c) { return c.from('party_ports').update({ is_active: !!active }).eq('id', id).select('id,party_id,port_code,is_active').single(); });
  }
  // the token is shown once; on a replay the server returns tracking_token null + token_shown true
  function issueTrackingToken(id, idemKey) {
    return idemRpc('issue_tracking_token', idemKey, function (k) { return { p_transaction_id: id, p_idem_key: k }; });
  }
  function listEvents(txId) {
    return online(function (c) {
      return c.from('transaction_events').select('id,event_type,from_status,to_status,note,payload,visible_to_client,actor,created_at')
        .eq('transaction_id', txId).order('created_at').order('id');
    });
  }
  function addNote(txId, note) {
    return getTransaction(txId).then(function (r) {
      if (r.error) return r;
      if (!r.data) return fail('MRS_NOT_FOUND');
      return online(function (c) {
        return c.from('transaction_events').insert({ org_id: r.data.org_id, transaction_id: txId, event_type: 'note', note: note }).select().single();
      });
    });
  }
  function listContainers(txId) {
    return online(function (c) { return c.from('containers').select('*').eq('transaction_id', txId).order('container_no'); });
  }
  // owner ج8 phase 1 «سجل الحاويات» (assets/js/ops/containers-register.js): READ ONLY, a plain RLS read (containers_select →
  // can_read_transaction, i.e. the caller's branches; transactions_select the same). The org's containers of live sea
  // transactions (not drafts, not cancelled, not Ro-Ro) with the transaction (+ client), the return yard and the empty-return
  // proofs. Pages of 500 up to f.cap (default 2000, ≤ 5000). The house B/L is an optional column (OPT_COLS).
  // f = { status: 'open' (default) | 'closed' | 'all', cap, orgId } → { data: { items, total, truncated } }
  var CREG_OPEN = ['pending', 'evidence_submitted', 'disputed'], CREG_CLOSED = ['returned_verified', 'waived'];
  var CREG_COLS = 'id,transaction_id,container_no,container_type,size_type,bl_id,operational_state,gate_out_at,delivered_at,' +
    'return_deadline,return_location,return_yard_party_id,return_status,returned_at,evidence_received_at,updated_at,created_at,';
  var CREG_TX = 'id,ref,branch_id,client_id,mode,operation,cargo_unit_type,bl_number,is_draft,cancelled_at,operational_status,status_changed_at';
  var CREG_EMBEDS = 'parties!containers_return_yard_fk(name_ar,name_en),empty_return_proofs!empty_return_proofs_container_fk(id,status,created_at)';
  function listContainersRegister(f) {
    f = f || {};
    var st = f.status === 'closed' || f.status === 'all' ? f.status : 'open';
    var cap = Math.min(Math.max(parseInt(f.cap, 10) || 2000, 1), 5000);
    return inActiveOrg(f.orgId, function (oid) {
      var items = [];
      function page(offset) {
        return optRead('transactions', function (c, oc) {
          var q = c.from('containers').select(CREG_COLS + 'transactions!inner(' + CREG_TX + oc + ',clients(name_ar,name_en)),' + CREG_EMBEDS, { count: 'exact' })
            .eq('org_id', oid).eq('transactions.mode', 'sea').eq('transactions.is_draft', false).is('transactions.cancelled_at', null)
            .neq('transactions.cargo_unit_type', 'roro');
          if (st === 'open') q = q.in('return_status', CREG_OPEN);
          else if (st === 'closed') q = q.in('return_status', CREG_CLOSED);
          q = st === 'closed' ? q.order('returned_at', { ascending: false, nullsFirst: false }) : q.order('return_deadline', { ascending: true, nullsFirst: true });
          return range(q.order('container_no').order('id'), { limit: Math.min(500, cap - offset), offset: offset });
        }).then(function (r) {
          if (r.error) return r;
          var got = Array.isArray(r.data) ? r.data : [];
          items = items.concat(got);
          var total = r.count != null ? r.count : items.length;
          if (got.length && items.length < total && items.length < cap) return page(items.length);
          return ok({ items: items, total: total, truncated: total > items.length });
        });
      }
      return page(0);
    });
  }
  // owner ج8 phase 2 (20261224000100): the server reader of «سجل الحاويات» (branch scope, totals per tile, search, pages; never an
  // amount). f = { status: 'open' | 'closed' | 'all', tile?, q?, branchId?, limit?, offset?, orgId } → { data: { items, total,
  // totals, truncated, today, lead_days, stale_hours, stale_source } }. listContainersRegister stays as the fallback.
  function containersRegister(f) {
    f = f || {};
    var p = {};
    if (f.status) p.status = f.status;
    if (f.tile) p.tile = f.tile;
    if (f.q && String(f.q).trim()) p.q = String(f.q).trim();
    if (f.branchId) p.branch_id = f.branchId;
    if (f.limit) p.limit = f.limit;
    if (f.offset) p.offset = f.offset;
    return inActiveOrg(f.orgId, function (oid) {
      return rpc('containers_register', { p_org: oid, p_filters: p }).then(function (r) {
        // the migration not applied yet → the phase-1 plain read (no totals, no free time), marked source 'fallback'
        if (r && r.error && rpcMissing(r.error)) {
          return listContainersRegister({ status: f.status, orgId: oid }).then(function (x) {
            if (x.error) return x;
            return ok(Object.assign({}, x.data, { source: 'fallback' }));
          });
        }
        return r;
      });
    });
  }
  // the free-day rules of each shipping line (org settings, no money): staff read; the org owner writes (reason required)
  function listFreeTimeRules(f) {
    f = f || {};
    var p = {};
    if (f.agentPartyId) p.agent_party_id = f.agentPartyId;
    if (f.includeInactive) p.include_inactive = true;
    return inActiveOrg(f.orgId, function (oid) { return rpc('list_free_time_rules', { p_org: oid, p_filters: p }); });
  }
  // rule = {id?, agent_party_id, line_label?, port_code?, container_type?, kind, free_days, counts_discharge_day, start_event,
  //   source_text, seen_on, valid_from?, valid_to?, notes?}
  function saveFreeTimeRule(rule, reason, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return inActiveOrg(o.orgId, function (oid) { return rpc('save_free_time_rule', { p_org: oid, p_rule: rule || {}, p_reason: String(reason).trim() }); });
  }
  function setFreeTimeRuleActive(id, active, reason) {
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('set_free_time_rule_active', { p_id: id, p_active: !!active, p_reason: String(reason).trim() });
  }
  // a container's last free day (transport writers of the branch); none of these writes containers.return_deadline
  // p = {discharged_at, discharge_source?, document_id?}
  function setContainerDischarge(id, p) { return rpc('set_container_discharge', { p_container: id, p: p || {} }); }
  function recomputeContainerLfd(id, reason) {
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('recompute_container_lfd', { p_container: id, p_reason: String(reason).trim() });
  }
  // p = {agent_lfd, confirm_kind, document_id?, note?} (agent_lfd null clears it)
  function setContainerAgentLfd(id, p) { return rpc('set_container_agent_lfd', { p_container: id, p: p || {} }); }
  function correctContainerLfdOriginal(id, date, reason) {
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('correct_container_lfd_original', { p_container: id, p_date: date, p_reason: String(reason).trim() });
  }
  // p = {extension_type, note?} (decided requests only) · charge p = {amount, currency?, vat_rate?, document_id?, note?} (finance)
  function setExtensionTerms(requestId, p) { return rpc('set_extension_terms', { p_request: requestId, p: p || {} }); }
  function setExtensionCharge(requestId, p) { return rpc('set_extension_charge', { p_request: requestId, p: p || {} }); }
  // the transaction screen: {containers [{…, free_time, rule_now, rule_changed, extensions}], can_write, can_correct, fin, fin_write}
  function txFreeTime(txId) { return rpc('tx_free_time', { p_tx: txId }); }
  // the register settings: {rules {not_updated_hours, escalation_hours}, defaults, overrides, can_edit}
  function getCregRules(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('get_creg_rules', { p_org: oid }); });
  }
  function setCregRules(rules, reason, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    var r = rules && typeof rules === 'object' && !Array.isArray(rules) ? rules : {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('set_creg_rules', { p_org: oid, p_rules: r, p_reason: String(reason).trim() }); });
  }
  // owner ج8 phase 3 (20261225000100): «تعذّر الرد», the change of the return place, the ready-made messages, the follow-up log.
  // Nothing here sends anything: a message is RENDERED as a draft the user copies / opens in their own mail program, and
  // logContainerMessageSent records the user's statement «تم الإرسال».
  // p = {reason, started_at, start_document_ids [≥ 1], ready_at?, ready_document_id?, note?, circular_ref?}
  function openCannotReturn(containerId, p, idemKey) {
    return idemRpc('open_cannot_return', idemKey, function (k) { return { p_container: containerId, p: withKey(p || {}, k) }; });
  }
  // p = {ended_at, end_document_ids?, end_note?}
  function closeCannotReturn(periodId, p) { return rpc('close_cannot_return', { p_id: periodId, p: p || {} }); }
  // → {containers [{…, periods, changes, followups}], can_write}
  function listCannotReturn(txId) { return rpc('list_cannot_return', { p_tx: txId }); }
  // p = {return_yard_party_id?, return_location?, return_instruction_document_id?, reason, note?, extra_trip_ref?}
  function changeContainerReturnYard(containerId, p, idemKey) {
    return idemRpc('change_container_return_yard', idemKey, function (k) { return { p_container: containerId, p: withKey(p || {}, k) }; });
  }
  function setReturnChangeTripRef(changeId, ref) { return rpc('set_return_change_trip_ref', { p_id: changeId, p_ref: ref == null ? null : String(ref) }); }
  // → {items [{code, label_ar, label_en, template {subject, body, custom}, builtin}], placeholders, can_edit}
  function getCregTemplates(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('get_creg_templates', { p_org: oid }); });
  }
  // tpl = {subject, body} | {} (back to the built-in text); the org owner, reason required
  function setCregTemplate(code, tpl, reason, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    var t = tpl && typeof tpl === 'object' && !Array.isArray(tpl) ? tpl : {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('set_creg_template', { p_org: oid, p_code: code, p_tpl: t, p_reason: String(reason).trim() }); });
  }
  // → {code, subject, body, to_suggested, custom} — a draft; stores nothing, sends nothing
  function renderCregMessage(code, containerIds) { return rpc('creg_render_message', { p_code: code, p: { container_ids: containerIds || [] } }); }
  // p = {container_ids, template_code, recipient?, note?}
  function logContainerMessageSent(p, idemKey) {
    return idemRpc('log_container_message_sent', idemKey, function (k) { return { p: withKey(p || {}, k) }; });
  }
  // p = {container_ids, note, document_id?, answered_at?}
  function recordAgentAnswer(p, idemKey) {
    return idemRpc('record_agent_answer', idemKey, function (k) { return { p: withKey(p || {}, k) }; });
  }
  // owner ج8 phase 4 (20261226000100): the responsible person + backup, SOC, the planned empty pickup, the route state
  // («في طريق الرد»), the custody card of a temporary yard, the daily reconciliation, the shift handover, the next action.
  // Nothing here sends anything or moves a stage; the register's alerts close only through recordNextAction.
  // p = {owner_user_id, backup_user_id}
  function setContainerOwners(containerId, p) { return rpc('set_container_owners', { p_container: containerId, p: p || {} }); }
  // p = {shipper_owned: boolean, note}
  function setContainerSoc(containerId, p) { return rpc('set_container_soc', { p_container: containerId, p: p || {} }); }
  // p = {empty_pickup_at | null, pickup_driver_id?, note?}
  function setEmptyPickup(containerId, p) { return rpc('set_empty_pickup', { p_container: containerId, p: p || {} }); }
  // p = {route_state: 'with_client' | 'on_way_to_return', note?}
  function setContainerRoute(containerId, p) { return rpc('set_container_route', { p_container: containerId, p: p || {} }); }
  // p = {yard_party_id, in_at, reason, receiver_name, position?, receipt_document_id?, photo_document_ids?, driver_id?, note?}
  function tempYardIn(containerId, p, idemKey) {
    return idemRpc('temp_yard_in', idemKey, function (k) { return { p_container: containerId, p: withKey(p || {}, k) }; });
  }
  // p = {pickup_owner_user_id, pickup_backup_user_id, planned_pickup_at, final_yard_party_id? | final_location?}
  function setCustodyPlan(custodyId, p) { return rpc('set_custody_plan', { p_id: custodyId, p: p || {} }); }
  function confirmDriverLeft(custodyId, p) { return rpc('confirm_driver_left', { p_id: custodyId, p: p || {} }); }
  // p = {out_at, driver_id?, note?}
  function tempYardOut(custodyId, p) { return rpc('temp_yard_out', { p_id: custodyId, p: p || {} }); }
  // → {containers [{id, container_no, route_state, ops, custody, stays, next_action}], staff [{user_id, full_name}], can_write}
  function listContainerOps(txId) { return rpc('list_container_ops', { p_tx: txId }); }
  // f = {branchId?, yardId?, openOnly? (default true), limit?} → {items, yards}
  function listTempYardCustody(f) {
    f = f || {};
    var p = {};
    if (f.branchId) p.branch_id = f.branchId;
    if (f.yardId) p.yard_party_id = f.yardId;
    if (f.openOnly === false) p.open_only = false;
    if (f.limit) p.limit = f.limit;
    return inActiveOrg(f.orgId, function (oid) { return rpc('list_temp_yard_custody', { p_org: oid, p: p }); });
  }
  function tempYardReconPrepare(branchId, yardId, day) { return rpc('temp_yard_recon_prepare', { p_branch: branchId, p_yard: yardId, p_day: day }); }
  // p = {counted: [container numbers], note?}
  function tempYardReconConfirm(reconId, p) { return rpc('temp_yard_recon_confirm', { p_id: reconId, p: p || {} }); }
  // f = {branchId?, yardId?, from?, to?, limit?} → {items}
  function listTempYardRecon(f) {
    f = f || {};
    var p = {};
    if (f.branchId) p.branch_id = f.branchId;
    if (f.yardId) p.yard_party_id = f.yardId;
    if (f.from) p.from = f.from;
    if (f.to) p.to = f.to;
    if (f.limit) p.limit = f.limit;
    return inActiveOrg(f.orgId, function (oid) { return rpc('list_temp_yard_recon', { p_org: oid, p: p }); });
  }
  // p = {to_user_id, container_ids?, note?} — by default the open containers the user is responsible for or backs up
  function startShiftHandover(branchId, p, idemKey) {
    return idemRpc('start_shift_handover', idemKey, function (k) { return { p_branch: branchId, p: withKey(p || {}, k) }; });
  }
  // only the receiving person; p = {note?}
  function confirmHandoverItem(itemId, p) { return rpc('confirm_handover_item', { p_item: itemId, p: p || {} }); }
  // f = {branchId?, status? 'open' | 'all', limit?} → {items}
  function listShiftHandovers(f) {
    f = f || {};
    var p = {};
    if (f.branchId) p.branch_id = f.branchId;
    if (f.status) p.status = f.status;
    if (f.limit) p.limit = f.limit;
    return inActiveOrg(f.orgId, function (oid) { return rpc('list_shift_handovers', { p_org: oid, p: p }); });
  }
  // p = {container_ids, next_action, owner_user_id, due_at, note?} — what, who, by when (the only way the register's alerts close)
  function recordNextAction(p, idemKey) {
    return idemRpc('record_next_action', idemKey, function (k) { return { p: withKey(p || {}, k) }; });
  }

  /* owner ج8 phase 5 (20261227000100): the line's container-charge invoice checked before approval, the line tiers (finance),
     one claim per wrong deduction, the buckets of a container, the management numbers. A check WARNS (the approval RPC is
     unchanged); nothing here sends anything, moves a stage or writes to Daftra. */
  // f = {agentPartyId?, includeInactive?} → {items, agents, can_edit} (finance readers)
  function listLineChargeTiers(f) {
    f = f || {};
    var p = {};
    if (f.agentPartyId) p.agent_party_id = f.agentPartyId;
    if (f.includeInactive) p.include_inactive = true;
    return inActiveOrg(f.orgId, function (oid) { return rpc('list_line_charge_tiers', { p_org: oid, p_filters: p }); });
  }
  // tier = {id?, agent_party_id, line_label?, port_code?, container_type?, kind, from_day, to_day?, rate, currency?, vat_rate?,
  //   source_text, seen_on, valid_from?, valid_to?, notes?} — finance approvers of the whole org, reason required
  function saveLineChargeTier(tier, reason, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return inActiveOrg(o.orgId, function (oid) { return rpc('save_line_charge_tier', { p_org: oid, p_tier: tier || {}, p_reason: String(reason).trim() }); });
  }
  function setLineChargeTierActive(id, active, reason) {
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('set_line_charge_tier_active', { p_id: id, p_active: !!active, p_reason: String(reason).trim() });
  }
  // p = {container_id? | container_no?, bucket, kind?, billed_days?, billed_from?, billed_to?, billed_amount?, note?}
  function linkInvoiceLineContainer(lineId, p) { return rpc('link_invoice_line_container', { p_line: lineId, p: p || {} }); }
  function setChargeLinkActive(id, active, reason) {
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return rpc('set_charge_link_active', { p_id: id, p_active: !!active, p_reason: String(reason).trim() });
  }
  // → {invoice, lines [{…, links, suggestions}], summary {…, needs_note}, can_write, can_approve}
  function invoiceChargeCheck(siId) { return rpc('invoice_charge_check', { p_si: siId }); }
  function checkLineChargeInvoice(siId) { return rpc('check_line_charge_invoice', { p_si: siId }); }
  // → {container, buckets [{bucket, items, totals, billed}], claims {items, totals}} (finance readers)
  function containerCosts(containerId) { return rpc('container_costs', { p_container: containerId }); }
  // p = {check_id? | (container_id, supplier_invoice_id, invoice_line_id?, bucket), reason, amount?, currency?, evidence_document_ids?, note}
  function openContainerClaim(p, idemKey) {
    return idemRpc('open_container_claim', idemKey, function (k) { return { p: withKey(p || {}, k) }; });
  }
  // p = {sent_at?, agent_answer?, answered_at?} — the staff statements (nothing is sent)
  function recordClaimProgress(id, p) { return rpc('record_claim_progress', { p_id: id, p: p || {} }); }
  // p = {status: 'recovered' | 'rejected' | 'borne_by_office', note}
  function decideContainerClaim(id, p) { return rpc('decide_container_claim', { p_id: id, p: p || {} }); }
  // f = {status?, branchId?, containerId?, supplierInvoiceId?, limit?, offset?} → {items, total, totals, can_write, can_approve}
  function listContainerClaims(f) {
    f = f || {};
    var p = {};
    if (f.status) p.status = f.status;
    if (f.branchId) p.branch_id = f.branchId;
    if (f.containerId) p.container_id = f.containerId;
    if (f.supplierInvoiceId) p.supplier_invoice_id = f.supplierInvoiceId;
    if (f.limit) p.limit = f.limit;
    if (f.offset) p.offset = f.offset;
    return inActiveOrg(f.orgId, function (oid) { return rpc('list_container_claims', { p_org: oid, p: p }); });
  }
  // f = {branchId?, weekEnd?, month?} → {daily, weekly, monthly, fin} (money only for finance readers)
  function cregMetrics(f) {
    f = f || {};
    var p = {};
    if (f.branchId) p.branch_id = f.branchId;
    if (f.weekEnd) p.week_end = f.weekEnd;
    if (f.month) p.month = f.month;
    return inActiveOrg(f.orgId, function (oid) { return rpc('creg_metrics', { p_org: oid, p: p }); });
  }
  function addContainer(txId, row) {
    return getTransaction(txId).then(function (r) {
      if (r.error) return r;
      if (!r.data) return fail('MRS_NOT_FOUND');
      return online(function (c) {
        return c.from('containers').insert(Object.assign({}, row, { org_id: r.data.org_id, transaction_id: txId })).select().single();
      });
    });
  }
  // e.g. {return_status:'returned_verified', evidence_document_id, returned_at} — the DB enforces the evidence rule
  function updateContainer(id, patch) {
    return online(function (c) { return c.from('containers').update(patch).eq('id', id).select().single(); });
  }

  /* ------------------------------------------------------------------
     Documents (+ Storage bucket "documents")
     ------------------------------------------------------------------ */
  var DOC_COLS = 'id,org_id,transaction_id,request_id,kind,classification,classification_status,classification_note,classified_by,' +
    'classified_at,storage_path,sha256,original_name,mime_type,size_bytes,version,supersedes_id,source,source_ref,visibility,' +
    'uploaded_by,uploaded_at,voided_at,void_reason';
  function listDocuments(o) {
    o = o || {};
    return online(function (c) {
      var q = c.from('documents').select(DOC_COLS).order('uploaded_at', { ascending: false });
      if (o.orgId) q = q.eq('org_id', o.orgId);
      if (o.transactionId) q = q.eq('transaction_id', o.transactionId);
      if (o.requestId) q = q.eq('request_id', o.requestId);
      if (!o.includeVoided) q = q.is('voided_at', null);
      return q;
    });
  }
  // o = { file, transactionId | requestId, kind, visibility, source, sourceRef, supersedesId }
  function uploadDocument(o) {
    if (!configured) return demoOnly();
    o = o || {};
    var file = o.file;
    if (!file) return Promise.resolve(fail('MRS_REQUIRED', 'documents'));
    if (file.size > 26214400) return Promise.resolve(fail('MRS_FILE_TOO_LARGE'));
    var ownerQ = o.transactionId
      ? online(function (c) { return c.from('transactions').select('org_id').eq('id', o.transactionId).maybeSingle(); })
      : online(function (c) { return c.from('service_requests').select('org_id').eq('id', o.requestId).maybeSingle(); });
    var id = uuid(), path, row;
    return ownerQ.then(function (r) {
      if (r.error) return r;
      if (!r.data) return fail('MRS_NOT_FOUND');
      return sha256Hex(file).then(function (hash) {
        path = r.data.org_id + '/' + (o.transactionId || ('r_' + o.requestId)) + '/' + id + '/' + safeFileName(file.name);
        row = {
          id: id, org_id: r.data.org_id, transaction_id: o.transactionId || null, request_id: o.requestId || null,
          kind: o.kind || 'other', storage_path: path, sha256: hash, original_name: String(file.name || 'file').slice(0, 255),
          mime_type: file.type || null, size_bytes: file.size, source: o.source || 'upload', source_ref: o.sourceRef || null,
          supersedes_id: o.supersedesId || null
          // uploaded_by / classification fields are stamped by the server trigger
        };
        if (o.visibility) row.visibility = o.visibility;
        return online(function (c) { return c.from('documents').insert(row).select(DOC_COLS).single(); });
      });
    }).then(function (r) {
      if (r.error || !r.data) return r;
      var doc = r.data;
      return online(function (c) {
        return c.storage.from('documents').upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' });
      }).then(function (u) {
        if (u.error) return { data: doc, error: mkErr('MRS_UPLOAD', null, u.error.raw || u.error) };  // metadata saved, bytes not
        return ok(doc);
      });
    });
  }
  function documentUrl(docOrPath, expiresIn) {
    var p = typeof docOrPath === 'string' ? docOrPath : docOrPath && docOrPath.storage_path;
    return online(function (c) { return c.storage.from('documents').createSignedUrl(p, expiresIn || 300); })
      .then(function (r) {
        if (r.error) return r;
        // only ever navigate to a signed URL on our own Supabase project (no open redirect via API data)
        var u = r.data && r.data.signedUrl, base = '';
        try { base = new URL(cfg.supabaseUrl).origin; if (new URL(u, base).origin !== base) u = null; } catch (e) { u = null; }
        return u ? ok(u) : fail('MRS_INVALID', 'signed_url');
      });
  }

  /* ------------------------------------------------------------------
     Organisation logo (20261202000100): private bucket "org-assets", object '<org_id>/logo-<ms>.<png|jpg|webp>' (≤ 1 MB),
     path kept in organizations.settings.logo_path (admin_update_org via updateOrg). my_context() returns it as
     organizations[].logo_path and memberships[] / clients[] .org_logo_path; the page shows orgLogoUrl(path) (signed, short-lived).
     Read: members / portal users of the org; upload / remove: the org admin (storage.objects policies).
     ------------------------------------------------------------------ */
  var LOGO_BUCKET = 'org-assets';
  var LOGO_MAX_BYTES = 1048576;
  var LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
  var LOGO_PATH_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/;
  function logoPathOk(p) { return typeof p === 'string' && LOGO_PATH_RE.test(p) && p.indexOf('..') === -1; }
  // the logo path of org oid in a my_context() result (null when none)
  function orgLogoPathOf(ctx, oid) {
    if (!ctx || !oid) return null;
    var rows = [].concat(ctx.organizations || []).map(function (o) { return { org_id: o.org_id, p: o.logo_path }; })
      .concat([].concat(ctx.memberships || [], ctx.clients || []).map(function (m) { return { org_id: m.org_id, p: m.org_logo_path }; }));
    for (var i = 0; i < rows.length; i++) if (rows[i].org_id === oid && logoPathOk(rows[i].p)) return rows[i].p;
    return null;
  }
  // → {data: signed URL (on our own Supabase origin) | null when path is empty, error}
  function orgLogoUrl(path, expiresIn) {
    if (path === null || path === undefined || path === '') return Promise.resolve(ok(null));
    if (!logoPathOk(path)) return Promise.resolve(fail('MRS_INVALID', 'logo_path'));
    var secs = Math.min(Math.max(parseInt(expiresIn, 10) || 600, 60), 3600);
    return online(function (c) { return c.storage.from(LOGO_BUCKET).createSignedUrl(path, secs); })
      .then(function (r) {
        if (r.error) return r;
        // only ever show a signed URL on our own Supabase project (no open redirect / foreign image via API data)
        var u = r.data && r.data.signedUrl, base = '';
        try { base = new URL(cfg.supabaseUrl).origin; if (new URL(u, base).origin !== base) u = null; } catch (e) { u = null; }
        return u ? ok(u) : fail('MRS_INVALID', 'signed_url');
      });
  }
  function currentLogoPath(oid) {
    return myContext(true).then(function (r) { return r.error ? r : ok(orgLogoPathOf(r.data, oid)); });
  }
  function removeLogoObject(path) {
    if (!logoPathOk(path)) return Promise.resolve(ok(null));
    return online(function (c) { return c.storage.from(LOGO_BUCKET).remove([path]); });
  }
  // org admin: validate (type / size) → upload '<org_id>/logo-<ms>.<ext>' → settings.logo_path → the previous object removed
  // (best effort). → {data: {logo_path, org}, error}; a failed path update removes the new object again.
  function uploadOrgLogo(oid, file) {
    if (!configured) return demoOnly();
    if (!isUuid(oid)) return Promise.resolve(fail('MRS_INVALID', 'organization'));
    if (!file) return Promise.resolve(fail('MRS_REQUIRED', 'logo_path'));
    var ext = LOGO_TYPES[String(file.type || '').toLowerCase()];
    if (!ext) return Promise.resolve(fail('MRS_LOGO_TYPE'));
    if (!(file.size > 0) || file.size > LOGO_MAX_BYTES) return Promise.resolve(fail('MRS_LOGO_TOO_LARGE'));
    var path = String(oid).toLowerCase() + '/logo-' + Date.now() + '.' + ext, old = null;
    return currentLogoPath(oid).then(function (cur) {
      old = cur.error ? null : cur.data;
      return online(function (c) { return c.storage.from(LOGO_BUCKET).upload(path, file, { upsert: false, contentType: file.type, cacheControl: '3600' }); });
    }).then(function (u) {
      if (u.error) return { data: null, error: mkErr('MRS_UPLOAD', null, u.error.raw || u.error) };
      return updateOrg(oid, { settings: { logo_path: path } }).then(function (r) {
        if (r.error) return removeLogoObject(path).then(function () { return r; });
        ctxCache = null;
        var done = ok({ logo_path: path, org: r.data });
        if (!old || old === path || String(old).split('/')[0] !== path.split('/')[0]) return done;
        return removeLogoObject(old).then(function () { return done; });
      });
    });
  }
  // org admin: settings.logo_path removed, then its object (best effort) → {data: {logo_path: null, org}, error}
  function removeOrgLogo(oid) {
    if (!configured) return demoOnly();
    if (!isUuid(oid)) return Promise.resolve(fail('MRS_INVALID', 'organization'));
    return currentLogoPath(oid).then(function (cur) {
      var old = cur.error ? null : cur.data;
      return updateOrg(oid, { settings: { logo_path: null } }).then(function (r) {
        if (r.error) return r;
        ctxCache = null;
        var done = ok({ logo_path: null, org: r.data });
        if (!old || String(old).split('/')[0] !== String(oid).toLowerCase()) return done;
        return removeLogoObject(old).then(function () { return done; });
      });
    });
  }
  function classifyDocument(id, classification, status, note) {
    return online(function (c) {
      return c.from('documents').update({ classification: classification, classification_status: status || 'confirmed', classification_note: note || null })
        .eq('id', id).select(DOC_COLS).single();
    });
  }
  function setDocumentVisibility(id, visibility) {
    return online(function (c) { return c.from('documents').update({ visibility: visibility }).eq('id', id).select(DOC_COLS).single(); });
  }
  function voidDocument(id, reason) {
    return online(function (c) {
      return c.from('documents').update({ voided_at: new Date().toISOString(), void_reason: reason }).eq('id', id).select(DOC_COLS).single();
    });
  }

  /* ------------------------------------------------------------------
     Bulk import staging
     ------------------------------------------------------------------ */
  // o = { file? | fingerprint, fileName, fileSize, sheetNames[], clientId?, orgId? }
  function createImportBatch(o) {
    if (!configured) return demoOnly();
    o = o || {};
    var fp = o.fingerprint ? Promise.resolve(o.fingerprint) : sha256Hex(o.file);
    var oid = o.orgId ? Promise.resolve(ok(o.orgId)) : orgId();
    return Promise.all([fp, oid]).then(function (v) {
      if (v[1].error) return v[1];
      return online(function (c) {
        return c.from('import_batches').insert({
          org_id: v[1].data, client_id: o.clientId || null, file_name: String(o.fileName || (o.file && o.file.name) || 'file').slice(0, 255),
          file_size: o.fileSize != null ? o.fileSize : (o.file ? o.file.size : null), file_fingerprint: v[0],
          sheet_names: o.sheetNames || []   // created_by is stamped by the server
        }).select().single();
      });
    }, function (e) { return { data: null, error: normalizeError(e) }; });
  }
  // rows = [{ sheet, rowNo, raw, normalized, status:'valid'|'error'|'pending', errors:[] }]
  function addImportRows(batchId, rows) {
    return online(function (c) {
      return c.from('import_rows').insert((rows || []).map(function (r) {
        // org_id and source_fingerprint are copied from the batch by the server trigger
        return { batch_id: batchId, sheet_name: r.sheet || '', row_no: r.rowNo,
                 raw: r.raw || {}, normalized: r.normalized || null, row_status: r.status || 'pending', validation_errors: r.errors || [] };
      })).select('id,sheet_name,row_no,source_row_id,row_status');
    });
  }
  function listImportRows(batchId) {
    return online(function (c) { return c.from('import_rows').select('*').eq('batch_id', batchId).order('sheet_name').order('row_no'); });
  }
  // patch: { normalized, row_status ('valid'|'error'|'pending'), validation_errors, decision ('accept'|'skip') }
  function updateImportRow(id, patch) {
    return online(function (c) { return c.from('import_rows').update(patch).eq('id', id).select().single(); });
  }
  function findBatchByFingerprint(fingerprint) {
    return online(function (c) { return c.from('import_batches').select('*').eq('file_fingerprint', fingerprint).order('created_at', { ascending: false }); });
  }
  function cancelImportBatch(id) {
    return online(function (c) { return c.from('import_batches').update({ status: 'cancelled' }).eq('id', id).select().single(); });
  }
  function importCommit(batchId) { return rpc('import_commit', { p_batch_id: batchId }); }

  /* ------------------------------------------------------------------
     Document extractions (OCR) — public.document_extractions
     Staff only. extracted_fields / qr_payload / raw_text are the machine output
     and immutable after insert; review changes go to reviewed_fields, line_items,
     review_status, review_note, doc_type. No delete: void with a reason.
     Demo (and signed-out / non-staff use of ocr.html): the same row shape is
     kept in localStorage "marsa_extractions" via api.localExtractions.
     ------------------------------------------------------------------ */
  var EXT_LIST_COLS = 'id,org_id,transaction_id,document_id,doc_type,source_name,source_sha256,source_mime,source_size,source_pages,' +
    'engine,languages,mean_confidence,extracted_fields,qr_payload,reviewed_fields,review_status,review_note,reviewed_by,reviewed_at,' +
    'created_by,created_at,voided_at,void_reason';
  var EXT_COLS = EXT_LIST_COLS + ',raw_text,line_items,ai_usage_id';   // ai_usage_id: an AI reading of any provider (20261208000100)
  var EXT_INSERT = ['org_id', 'transaction_id', 'document_id', 'doc_type', 'source_name', 'source_sha256', 'source_mime', 'source_size',
    'source_pages', 'engine', 'languages', 'mean_confidence', 'raw_text', 'extracted_fields', 'qr_payload', 'line_items',
    'ai_usage_id',    // AI reading (20261114000100): sent only when set (pickKeys skips undefined)
    'ai_detail'];     // ai-doc-v3 reading (20261119000100): the response's ai_detail, sent only when set
  var EXT_REVIEW = ['reviewed_fields', 'line_items', 'review_status', 'review_note', 'doc_type', 'transaction_id', 'document_id'];
  var EXT_LOCAL_KEY = 'marsa_extractions';
  var EXT_LOCAL_MAX = 50;
  function pickKeys(o, keys) {
    var out = {};
    keys.forEach(function (k) { if (o && o[k] !== undefined) out[k] = o[k]; });
    return out;
  }
  // client-side shape checks (the database enforces the same rules)
  function checkExtraction(row, insert) {
    if (insert) {
      if (!row.source_name) return 'source_name';
      if (!/^[0-9a-f]{64}$/.test(String(row.source_sha256 || ''))) return 'source_sha256';
      if (typeof row.raw_text !== 'string') return 'raw_text';
    }
    if (row.raw_text != null && String(row.raw_text).length > 200000) return 'raw_text';
    if (row.line_items != null && !Array.isArray(row.line_items)) return 'line_items';
    if (row.review_status != null && ['unreviewed', 'reviewed', 'rejected'].indexOf(row.review_status) === -1) return 'review_status';
    if (row.review_note != null && String(row.review_note).length > 1000) return 'review_note';
    return null;
  }
  function extErr(r) {
    if (r && r.error && r.error.code === 'DUPLICATE') return { data: null, error: mkErr('MRS_EXTRACTION_DUPLICATE', null, r.error.raw) };
    return r;
  }

  /* local store (demo mode + signed-out / non-staff use of ocr.html) */
  function extLocalRead() {
    try { var v = JSON.parse(localStorage.getItem(EXT_LOCAL_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function extLocalWrite(list) {
    try { localStorage.setItem(EXT_LOCAL_KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
  }
  var localExtractions = {
    save: function (row) {
      row = row || {};
      var bad = checkExtraction(Object.assign({ raw_text: '' }, row), false);
      if (bad) return Promise.resolve(fail('MRS_INVALID', bad));
      var list = extLocalRead();
      var txKey = row.transaction_id || null;
      if (row.source_sha256 && list.some(function (x) { return !x.voided_at && x.source_sha256 === row.source_sha256 && (x.transaction_id || null) === txKey; })) {
        return Promise.resolve(fail('MRS_EXTRACTION_DUPLICATE'));
      }
      var rec = Object.assign({ doc_type: 'other', extracted_fields: {}, qr_payload: null, reviewed_fields: null, line_items: [],
        review_status: 'unreviewed', review_note: null, reviewed_at: null, voided_at: null, void_reason: null },
        pickKeys(row, EXT_INSERT.concat(['reviewed_fields', 'review_status', 'review_note'])),
        { id: uuid(), created_at: new Date().toISOString(), local: true });
      list.unshift(rec);
      while (list.length > EXT_LOCAL_MAX) list.pop();
      if (!extLocalWrite(list)) return Promise.resolve(fail('MRS_LOCAL_SAVE'));
      return Promise.resolve(ok(rec));
    },
    list: function (o) {
      o = o || {};
      var q = String(o.q || '').trim().toLowerCase();
      var rows = extLocalRead().filter(function (x) {
        if (x.voided_at && !o.includeVoided) return false;
        if (!q) return true;
        var f = Object.assign({}, x.extracted_fields || {}, x.reviewed_fields || {});
        return [x.source_name, f.invoice_number, f.supplier_name, f.bl_number].some(function (v) { return String(v || '').toLowerCase().indexOf(q) !== -1; });
      });
      var offset = Math.max(parseInt(o.offset, 10) || 0, 0), limit = Math.min(Math.max(parseInt(o.limit, 10) || 50, 1), 500);
      var page = rows.slice(offset, offset + limit).map(function (x) { var c = Object.assign({}, x); delete c.raw_text; return c; });
      return Promise.resolve({ data: page, error: null, count: rows.length });
    },
    get: function (id) {
      var hit = extLocalRead().filter(function (x) { return x.id === id; })[0];
      return Promise.resolve(hit ? ok(hit) : fail('MRS_NOT_FOUND'));
    },
    review: function (id, patch) {
      var p = pickKeys(patch || {}, EXT_REVIEW);
      var bad = checkExtraction(p, false);
      if (bad) return Promise.resolve(fail('MRS_INVALID', bad));
      var list = extLocalRead(), hit = null;
      list.forEach(function (x) { if (x.id === id) hit = x; });
      if (!hit) return Promise.resolve(fail('MRS_NOT_FOUND'));
      if (hit.voided_at) return Promise.resolve(fail('MRS_EXTRACTION_VOIDED'));
      if ((p.transaction_id && hit.transaction_id && p.transaction_id !== hit.transaction_id) ||
          (p.document_id && hit.document_id && p.document_id !== hit.document_id)) return Promise.resolve(fail('MRS_EXTRACTION_ATTACHED'));
      Object.assign(hit, p);
      if (p.review_status !== undefined || p.reviewed_fields !== undefined) hit.reviewed_at = new Date().toISOString();
      if (!extLocalWrite(list)) return Promise.resolve(fail('MRS_LOCAL_SAVE'));
      return Promise.resolve(ok(hit));
    },
    void: function (id, reason) {
      var list = extLocalRead(), hit = null;
      list.forEach(function (x) { if (x.id === id) hit = x; });
      if (!hit) return Promise.resolve(fail('MRS_NOT_FOUND'));
      if (hit.voided_at) return Promise.resolve(fail('MRS_EXTRACTION_VOIDED'));
      hit.voided_at = new Date().toISOString();
      hit.void_reason = String(reason || '').slice(0, 500);
      return Promise.resolve(extLocalWrite(list) ? ok(hit) : fail('MRS_LOCAL_SAVE'));
    },
    // local only: the server has no delete (void instead)
    remove: function (id) {
      var list = extLocalRead(), n = list.length;
      list = list.filter(function (x) { return x.id !== id; });
      if (list.length === n) return Promise.resolve(fail('MRS_NOT_FOUND'));
      return Promise.resolve(extLocalWrite(list) ? ok(true) : fail('MRS_LOCAL_SAVE'));
    }
  };

  /* ------------------------------------------------------------------
     AI document reading (Claude) — migration 20261114000100 + Edge Function ai-extract.
     Off per organization until an org admin enables it with an explicit consent (document contents are sent to
     Anthropic). The file goes to OUR Edge Function with the user's own access token (functions.invoke); the
     Anthropic key exists only there. Staff only; aiExtract returns the reading, saving stays saveExtraction()
     (engine 'claude-opus-5-5' + ai_usage_id = the reading's usage_id).
     ------------------------------------------------------------------ */
  var AI_EDGE_ERRORS = {
    ai_disabled: 'MRS_AI_DISABLED', daily_cap: 'MRS_AI_DAILY_CAP', budget: 'MRS_AI_BUDGET', refused: 'MRS_AI_REFUSED',
    truncated: 'MRS_AI_TRUNCATED', too_large: 'MRS_AI_TOO_LARGE', unsupported_media: 'MRS_AI_UNSUPPORTED',
    forbidden: 'MRS_FORBIDDEN', mfa_required: 'MRS_MFA_REQUIRED', unauthorized: 'MRS_AUTH_REQUIRED',
    transaction_not_found: 'MRS_NOT_FOUND', not_configured: 'MRS_AI_UNAVAILABLE', upstream_busy: 'MRS_AI_UNAVAILABLE',
    key_rejected: 'MRS_AI_KEY_REJECTED',
    upstream_error: 'MRS_AI_FAILED', bad_output: 'MRS_AI_FAILED', bad_request: 'MRS_AI_FAILED', internal: 'MRS_AI_FAILED',
    // 20261121000100: an appointment card / EIR read — the wrong document (field = the reason), a card without a transaction
    wrong_document_type: 'MRS_AI_WRONG_DOCUMENT', transaction_required: 'MRS_REQUIRED',
    // 20261218000100: a fee invoice read of another document (field = the reason)
    not_fee_invoice: 'MRS_AI_WRONG_DOCUMENT'
  };
  var AI_MEDIA = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
  var AI_DOC_TYPES = ['bill_of_lading', 'commercial_invoice', 'customs_declaration', 'supplier_invoice', 'auto'];
  // prompt ai-doc-v3 (20261119000100): + packing_list; o.promptVersion 'ai-doc-v3' opts in (v2 callers unchanged)
  // 20261121000100: + appointment_ticket (needs transactionId) / empty_return_receipt (≤ 8 MB)
  // 20261122000100: + payment_proof / appointment_invoice (the payment form: ≤ 4 MB each, ≤ 6 documents, one per call)
  var AI_DOC_TYPES_V3 = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'supplier_invoice', 'auto',
    'appointment_ticket', 'empty_return_receipt', 'payment_proof', 'appointment_invoice', 'fee_invoice', 'archive'];
  // 20261220000100: + archive (the archive entry: page classification + the reading of the main kind, one call per file)
  // 20261218000100: + fee_invoice (the transaction's fee invoices: ≤ 4 MB like the payment documents)
  var AI_FEE_TYPES = ['fee_invoice'];
  // the document kinds the archive reads (extract.js ARCHIVE_READ_DOC_KINDS): o.archiveKind of an archive request
  var AI_ARCHIVE_KINDS = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment'];
  var AI_MAX_EIR_BYTES = 8 * 1024 * 1024;
  var AI_PAY_TYPES = ['payment_proof', 'appointment_invoice'];
  var AI_MAX_PAY_BYTES = 4 * 1024 * 1024;
  var AI_PROMPT_V3 = 'ai-doc-v3';
  // quick reading (extract.js QUICK_TYPES): the key facts + a compact item table, faster
  var AI_QUICK_TYPES = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'supplier_invoice', 'auto'];
  var AI_MAX_BYTES = 10 * 1024 * 1024;          // PDF
  var AI_MAX_IMAGE_BYTES = 5 * 1024 * 1024;     // image (the API's per-image limit)
  function aiOrg(orgIdArg) { return orgIdArg ? Promise.resolve(ok(orgIdArg)) : orgId(); }
  // {enabled, can_use, model, daily_request_cap, today_requests, daily_remaining} — staff of the org
  function aiAccess(orgIdArg) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('ai_access', { p_org: r.data }); });
  }
  // org admin (aal2): settings + usage summary
  function aiGetSettings(orgIdArg) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('ai_get_settings', { p_org: r.data }); });
  }
  // payload = {enabled?, consent_ack?, daily_request_cap?, monthly_budget_usd?}
  function aiSaveSettings(orgIdArg, payload) {
    if (!configured) return demoOnly();
    return aiOrg(orgIdArg).then(function (r) { return r.error ? r : rpc('ai_save_settings', { p_org: r.data, p_payload: payload || {} }); });
  }
  // the Edge Function's fixed error code → MRS_*; never shows a server message
  function aiEdgeError(err) {
    var ctx = err && err.context;
    var body = ctx && typeof ctx.json === 'function' ? Promise.resolve().then(function () { return ctx.json(); }).catch(function () { return null; }) : Promise.resolve(null);
    return body.then(function (b) {
      var code = b && typeof b.error === 'string' && Object.prototype.hasOwnProperty.call(AI_EDGE_ERRORS, b.error) ? AI_EDGE_ERRORS[b.error] : null;
      if (code === 'MRS_AI_WRONG_DOCUMENT') return fail(code, typeof b.reason === 'string' ? b.reason : null);
      if (b && b.error === 'transaction_required') return fail('MRS_REQUIRED', 'transaction_id');
      // a request the function refused (bad_request): field says so, e.g. an ai-extract not redeployed after an update
      if (b && b.error === 'bad_request') return fail(code, 'bad_request');
      if (code) return fail(code);
      if (err && (err.name === 'FunctionsFetchError' || err.name === 'FunctionsRelayError')) return fail('MRS_NETWORK');
      return fail('MRS_AI_FAILED');
    });
  }
  // o = { orgId?, docType: bill_of_lading|commercial_invoice|customs_declaration|supplier_invoice|auto (+ packing_list with v3),
  //       file: { media_type, data_b64 }, transactionId?, lang?, promptVersion?: 'ai-doc-v3',
  //       readingMode?: 'quick' (v3 shipping documents / auto: the key fields + compact items; the answer says reading_mode),
  //       archiveKind?: a read kind for docType 'archive' (the kind staff chose: no page classification) }
  // → { usage_id, engine, model, prompt_version, doc_type, detected_type, kind, fields [{name, value, confidence 0..1, page, valid}],
  //     extracted_fields, line_items, warnings [{source, code, text, field}], mean_confidence (0..100), raw_text, usage }
  //   (20261121000100: docType appointment_ticket → + appointment {booking_ref, operator_ticket_no, operator_name, appointment_at
  //   (+03:00), appointment_local, truck_plate, driver_name, driver_phone, zone_gate, barcode, movement_type full_exit|empty_entry,
  //   container_no, document_title, entry, exit, structural}; empty_return_receipt → + empty_return {container_no, delivered_at |
  //   null, delivery_date, time_printed, depot, confidence 0..1, movement}; the wrong document → MRS_AI_WRONG_DOCUMENT <reason>)
  //   v3 adds: containers [{container_number, seal_number, size_type, packages_count, net_weight, gross_weight}], ai_detail
  //   (save it with the reading), source_sha256, reused, extraction_id. reused:true = the same file was already read and
  //   saved (no AI call, no charge): use extraction_id, do NOT save the reading again.
  function aiExtract(o) {
    o = o || {};
    if (!configured) return demoOnly();
    var f = o.file || {};
    if (AI_MEDIA.indexOf(f.media_type) === -1) return Promise.resolve(fail('MRS_AI_UNSUPPORTED'));
    if (typeof f.data_b64 !== 'string' || !f.data_b64) return Promise.resolve(fail('MRS_REQUIRED', 'file'));
    if (Math.floor(f.data_b64.length / 4) * 3 > (f.media_type === 'application/pdf' ? AI_MAX_BYTES : AI_MAX_IMAGE_BYTES)) return Promise.resolve(fail('MRS_AI_TOO_LARGE'));
    var v3 = o.promptVersion === AI_PROMPT_V3;
    var docType = (v3 ? AI_DOC_TYPES_V3 : AI_DOC_TYPES).indexOf(o.docType) !== -1 ? o.docType : 'auto';
    if (docType === 'empty_return_receipt' && Math.floor(f.data_b64.length / 4) * 3 > AI_MAX_EIR_BYTES) return Promise.resolve(fail('MRS_AI_TOO_LARGE'));
    if (AI_PAY_TYPES.indexOf(docType) !== -1 && Math.floor(f.data_b64.length / 4) * 3 > AI_MAX_PAY_BYTES) return Promise.resolve(fail('MRS_PAY_DOCUMENT', 'size'));
    if (AI_FEE_TYPES.indexOf(docType) !== -1 && Math.floor(f.data_b64.length / 4) * 3 > AI_MAX_PAY_BYTES) return Promise.resolve(fail('MRS_AI_TOO_LARGE'));
    if (docType === 'appointment_ticket' && !o.transactionId) return Promise.resolve(fail('MRS_REQUIRED', 'transaction_id'));
    return aiOrg(o.orgId).then(function (r) {
      if (r.error) return r;
      var body = { org_id: r.data, doc_type: docType, file: { media_type: f.media_type, data_b64: f.data_b64 },
        lang: o.lang === 'en' ? 'en' : 'ar' };
      if (v3) body.prompt_version = AI_PROMPT_V3;
      // quick reading (2026-11-14): sent only for 'quick' on a v3 shipping document / auto (a full request is unchanged)
      if (v3 && o.readingMode === 'quick' && AI_QUICK_TYPES.indexOf(docType) !== -1) body.reading_mode = 'quick';
      if (o.transactionId) body.transaction_id = o.transactionId;
      // 20261220000100: the kind staff chose for an archive file (the reader then skips the page classification)
      if (v3 && docType === 'archive' && AI_ARCHIVE_KINDS.indexOf(o.archiveKind) !== -1) body.archive_kind = o.archiveKind;
      return ready().then(function (c) {
        return c.functions.invoke('ai-extract', { body: body }).then(function (res) {
          if (res && !res.error && res.data && typeof res.data === 'object' && res.data.usage_id) return ok(res.data);
          return aiEdgeError(res && res.error);
        }, function (e) { return { data: null, error: normalizeError(e) }; });
      }, function (e) { return { data: null, error: normalizeError(e) }; });
    });
  }

  /* ------------------------------------------------------------------
     Document matching (مطابقة المستندات) — migration 20261116000100. The comparison runs in the browser
     (assets/js/doc-match.js); these calls store the reviewed result of 2 (invoice + B/L) or 3 (+ customs declaration)
     saved extractions, + the optional packing list (بيان التعبئة, 20261126000100: engine match-v2). Staff only; RPCs only
     (the table is read-only to the API).
     ------------------------------------------------------------------ */
  var MATCH_MODES = ['two_way', 'three_way'];
  var MATCH_OVERALL = ['match', 'mismatch', 'review'];
  var MATCH_COLS_V1 = 'id,org_id,transaction_id,invoice_extraction_id,bl_extraction_id,declaration_extraction_id,mode,engine_version,' +
    'overall,match_count,mismatch_count,partial_count,missing_count,reviewed_rows,note,status,reviewed_by,reviewed_at,review_note,' +
    'created_by,created_at,voided_at,void_reason';
  // 20261126000100: + packing_extraction_id. A database without that migration answers 42703 (unknown column): the
  // list / get calls then read the columns of 20261116000100 once more (packing_extraction_id = null).
  var MATCH_COLS = MATCH_COLS_V1 + ',packing_extraction_id';
  function matchNoPackingCol(res) {
    var e = res && res.error, raw = e && e.raw;
    return !!(e && raw && (raw.code === '42703' || raw.code === 'PGRST204') && /packing_extraction_id/.test(String(raw.message || '') + String(raw.details || '')));
  }
  function matchSelect(run) {
    return online(function (c) { return run(c, MATCH_COLS); }).then(function (res) {
      return matchNoPackingCol(res) ? online(function (c) { return run(c, MATCH_COLS_V1); }) : res;
    });
  }
  function matchCount(n) { n = Number(n); return isFinite(n) && n >= 0 && Math.floor(n) === n ? n : 0; }
  // o = { orgId?, transactionId?, invoiceExtractionId, blExtractionId, declarationExtractionId?, packingExtractionId?, mode?,
  //       engineVersion, overall, counts {match, mismatch, partial, missing}, rows [...], reviewedRows [...]?, note?,
  //       idempotencyKey? }
  //   (mode defaults to three_way when a declaration is given — the packing list never changes the mode; engineVersion
  //   defaults to match-v2 with a packing list, else match-v1; packing_extraction_id is sent only when given, so a database
  //   without 20261126000100 keeps accepting the 2- / 3-document saves) → { id, created_at, status, transaction_id, mode, overall }
  function saveDocumentMatch(o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!isUuid(o.invoiceExtractionId)) return Promise.resolve(fail('MRS_REQUIRED', 'invoice_extraction_id'));
    if (!isUuid(o.blExtractionId)) return Promise.resolve(fail('MRS_REQUIRED', 'bl_extraction_id'));
    if (o.declarationExtractionId != null && !isUuid(o.declarationExtractionId)) return Promise.resolve(fail('MRS_INVALID', 'declaration_extraction_id'));
    if (o.packingExtractionId != null && !isUuid(o.packingExtractionId)) return Promise.resolve(fail('MRS_INVALID', 'packing_extraction_id'));
    if (o.transactionId != null && !isUuid(o.transactionId)) return Promise.resolve(fail('MRS_INVALID', 'transaction_id'));
    var mode = o.mode || (o.declarationExtractionId ? 'three_way' : 'two_way');
    if (MATCH_MODES.indexOf(mode) === -1) return Promise.resolve(fail('MRS_INVALID', 'mode'));
    if (MATCH_OVERALL.indexOf(o.overall) === -1) return Promise.resolve(fail('MRS_INVALID', 'overall'));
    if (!Array.isArray(o.rows) || !o.rows.length || o.rows.length > 60) return Promise.resolve(fail('MRS_INVALID', 'rows'));
    if (o.reviewedRows != null && !Array.isArray(o.reviewedRows)) return Promise.resolve(fail('MRS_INVALID', 'reviewed_rows'));
    if (o.note != null && String(o.note).length > 1000) return Promise.resolve(fail('MRS_TOO_LONG', 'note'));
    var c = o.counts || {};
    var payload = {
      invoice_extraction_id: o.invoiceExtractionId, bl_extraction_id: o.blExtractionId,
      declaration_extraction_id: o.declarationExtractionId || null, transaction_id: o.transactionId || null,
      mode: mode, engine_version: String(o.engineVersion || (o.packingExtractionId ? 'match-v2' : 'match-v1')), overall: o.overall,
      counts: { match: matchCount(c.match), mismatch: matchCount(c.mismatch), partial: matchCount(c.partial), missing: matchCount(c.missing) },
      rows: o.rows, reviewed_rows: o.reviewedRows || [], note: o.note == null || o.note === '' ? null : String(o.note)
    };
    if (o.packingExtractionId) payload.packing_extraction_id = o.packingExtractionId;
    return aiOrg(o.orgId).then(function (r) {
      if (r.error) return r;
      var oid = r.data;
      return idemRpc('save_document_match', o.idempotencyKey, function (k) { return { p_org: oid, p_payload: withKey(payload, k) }; });
    });
  }
  // reviewedRows = the row keys the reviewer ticked (at least one) → { id, status 'reviewed', reviewed_at, reviewed_by, reviewed_rows }
  function reviewDocumentMatch(id, reviewedRows, note) {
    if (!configured) return demoOnly();
    if (!isUuid(id)) return Promise.resolve(fail('MRS_INVALID', 'document_match'));
    if (!Array.isArray(reviewedRows) || !reviewedRows.length) return Promise.resolve(fail('MRS_REQUIRED', 'reviewed_rows'));
    if (note != null && String(note).length > 1000) return Promise.resolve(fail('MRS_TOO_LONG', 'note'));
    return rpc('review_document_match', { p_id: id, p_reviewed_rows: reviewedRows, p_note: note == null || note === '' ? null : String(note) });
  }
  function voidDocumentMatch(id, reason) {
    var why = String(reason || '').trim();
    if (!configured) return demoOnly();
    if (!isUuid(id)) return Promise.resolve(fail('MRS_INVALID', 'document_match'));
    if (!why) return Promise.resolve(fail('MRS_REQUIRED', 'void_reason'));
    if (why.length > 500) return Promise.resolve(fail('MRS_TOO_LONG', 'void_reason'));
    return rpc('void_document_match', { p_id: id, p_reason: why });
  }
  // o = { orgId?, transactionId?, limit (default 10, max 100), includeVoided? } → newest first:
  //   [{ id, created_at, overall, mode, transaction_id, transaction_ref, counts {match, mismatch, partial, missing},
  //      match_count …, status ('saved' | 'reviewed' | 'voided'), reviewed_at, … }] (rows are not listed: getDocumentMatch)
  function listDocumentMatches(o) {
    o = o || {};
    if (!configured) return demoOnly();
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 10, 1), 100);
    return aiOrg(o.orgId).then(function (r) {
      if (r.error) return r;
      var oid = r.data;
      return matchSelect(function (c, cols) {
        var q = c.from('document_matches').select(cols + ',transactions!document_matches_tx_fk(ref)').eq('org_id', oid)
          .order('created_at', { ascending: false }).limit(limit);
        if (o.transactionId) q = q.eq('transaction_id', o.transactionId);
        if (!o.includeVoided) q = q.is('voided_at', null);
        return q;
      }).then(function (res) {
        if (res.error) return res;
        return { data: (res.data || []).map(matchRow), error: null };
      });
    });
  }
  function getDocumentMatch(id) {
    if (!configured) return demoOnly();
    if (!isUuid(id)) return Promise.resolve(fail('MRS_INVALID', 'document_match'));
    return matchSelect(function (c, cols) { return c.from('document_matches').select(cols + ',rows,transactions!document_matches_tx_fk(ref)').eq('id', id).maybeSingle(); })
      .then(function (r) { return r.error ? r : (r.data ? ok(matchRow(r.data)) : fail('MRS_NOT_FOUND', 'document_match')); });
  }
  function matchRow(m) {
    var out = Object.assign({}, m);
    var tx = out.transactions;
    delete out.transactions;
    out.transaction_ref = tx && tx.ref ? tx.ref : null;
    if (out.packing_extraction_id === undefined) out.packing_extraction_id = null;
    out.with_packing = !!out.packing_extraction_id;
    out.counts = { match: m.match_count || 0, mismatch: m.mismatch_count || 0, partial: m.partial_count || 0, missing: m.missing_count || 0 };
    if (m.voided_at) out.status = 'voided';
    return out;
  }

  // row = { org_id?, transaction_id?, document_id?, doc_type, source_name, source_sha256, source_mime, source_size,
  //         source_pages, engine, languages, mean_confidence, raw_text, extracted_fields, qr_payload, line_items }
  // created_by / created_at are stamped by the server. Review fields go through reviewExtraction().
  function saveExtraction(row) {
    row = row || {};
    if (!configured) return localExtractions.save(row);
    var ins = pickKeys(row, EXT_INSERT);
    var bad = checkExtraction(ins, true);
    if (bad) return Promise.resolve(fail('MRS_INVALID', bad));
    var oid = ins.org_id ? Promise.resolve(ok(ins.org_id))
      : ins.transaction_id ? online(function (c) { return c.from('transactions').select('org_id').eq('id', ins.transaction_id).maybeSingle(); })
          .then(function (r) { return r.error ? r : (r.data ? ok(r.data.org_id) : fail('MRS_NOT_FOUND')); })
      : orgId();
    return oid.then(function (r) {
      if (r.error) return r;
      ins.org_id = r.data;
      return online(function (c) { return c.from('document_extractions').insert(ins).select(EXT_COLS).single(); }).then(extErr);
    });
  }
  // o = { limit, offset, q, transactionId, status, includeVoided } — raw_text / line_items are not listed (use getExtraction)
  function listExtractions(o) {
    o = o || {};
    if (!configured) return localExtractions.list(o);
    return online(function (c) {
      var q = c.from('document_extractions').select(EXT_LIST_COLS, { count: 'exact' }).order('created_at', { ascending: false });
      if (o.orgId) q = q.eq('org_id', o.orgId);
      if (!o.includeVoided) q = q.is('voided_at', null);
      if (o.transactionId) q = q.eq('transaction_id', o.transactionId);
      if (o.status) q = q.eq('review_status', o.status);
      if (o.q) {
        var s = likeSafe(o.q);
        if (s) q = q.or('source_name.ilike.%' + s + '%,extracted_fields->>invoice_number.ilike.%' + s + '%,reviewed_fields->>invoice_number.ilike.%' + s +
          '%,extracted_fields->>bl_number.ilike.%' + s + '%,extracted_fields->>supplier_name.ilike.%' + s + '%');
      }
      return range(q, o);
    });
  }
  // The saved, non-voided extraction of the same file (org + source_sha256 + transaction, the key of
  // document_extractions_dedupe_uidx): used to reuse a reading after MRS_EXTRACTION_DUPLICATE.
  // o = { orgId?, sha256, transactionId? (null/'' = not linked) } → { data: row | null }
  function findExtractionBySource(o) {
    o = o || {};
    var sha = String(o.sha256 || '');
    if (!/^[0-9a-f]{64}$/.test(sha)) return Promise.resolve(fail('MRS_INVALID', 'source_sha256'));
    var tx = o.transactionId || null;
    if (!configured) {
      var hit = extLocalRead().filter(function (x) { return !x.voided_at && x.source_sha256 === sha && (x.transaction_id || null) === tx; })[0];
      return Promise.resolve(ok(hit || null));
    }
    return online(function (c) {
      var q = c.from('document_extractions').select(EXT_COLS).eq('source_sha256', sha).is('voided_at', null);
      if (o.orgId) q = q.eq('org_id', o.orgId);
      q = tx ? q.eq('transaction_id', tx) : q.is('transaction_id', null);
      return q.order('created_at', { ascending: false }).limit(1);
    }).then(function (r) {
      if (r.error) return r;
      return ok(Array.isArray(r.data) ? (r.data[0] || null) : (r.data || null));
    });
  }
  // ids = [uuid…] (≤ 10) → [{ id, doc_type, source_name, source_pages }] (the saved match summary; no raw text / fields)
  function listExtractionNames(ids) {
    var list = (Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 10);
    if (!list.length) return Promise.resolve(ok([]));
    if (!configured) return Promise.all(list.map(function (id) { return localExtractions.get(id); })).then(function (rs) {
      return ok(rs.filter(function (r) { return r && r.data; }).map(function (r) { return { id: r.data.id, doc_type: r.data.doc_type, source_name: r.data.source_name, source_pages: r.data.source_pages }; }));
    });
    return online(function (c) { return c.from('document_extractions').select('id,doc_type,source_name,source_pages').in('id', list); });
  }
  function getExtraction(id) {
    if (!configured) return localExtractions.get(id);
    return online(function (c) { return c.from('document_extractions').select(EXT_COLS).eq('id', id).maybeSingle(); })
      .then(function (r) { return r.error || r.data ? r : fail('MRS_NOT_FOUND'); });
  }
  // patch = { reviewed_fields, line_items, review_status, review_note, doc_type, transaction_id (NULL→value), document_id (NULL→value) }
  // reviewed_by / reviewed_at are stamped by the server
  function reviewExtraction(id, patch) {
    if (!configured) return localExtractions.review(id, patch);
    var p = pickKeys(patch || {}, EXT_REVIEW);
    var bad = checkExtraction(p, false);
    if (bad) return Promise.resolve(fail('MRS_INVALID', bad));
    if (!Object.keys(p).length) return getExtraction(id);
    return online(function (c) { return c.from('document_extractions').update(p).eq('id', id).select(EXT_COLS).single(); }).then(extErr);
  }
  function voidExtraction(id, reason) {
    var why = String(reason || '').trim();
    if (!why) return Promise.resolve(fail('MRS_REQUIRED', 'void_reason'));
    if (!configured) return localExtractions.void(id, why);
    return online(function (c) {
      return c.from('document_extractions').update({ voided_at: new Date().toISOString(), void_reason: why.slice(0, 500) })
        .eq('id', id).select(EXT_COLS).single();
    });
  }
  // Upload the original file to the transaction (documents + Storage), then link it to the
  // extraction (transaction_id / document_id: NULL→value only). Same bytes already on that
  // transaction → the existing document row is reused.
  function attachExtractionDocument(id, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!o.file || !o.transactionId) return Promise.resolve(fail('MRS_REQUIRED', !o.file ? 'documents' : 'transaction_id'));
    return uploadDocument({ file: o.file, transactionId: o.transactionId, kind: o.kind || 'other', source: 'staff_scan', sourceRef: 'ocr:' + id })
      .then(function (r) {
        if (r.error && r.error.code === 'DUPLICATE') {
          return sha256Hex(o.file).then(function (hash) {
            return online(function (c) {
              return c.from('documents').select(DOC_COLS).eq('transaction_id', o.transactionId).eq('sha256', hash).is('voided_at', null).maybeSingle();
            });
          }).then(function (d) { return d.error || d.data ? d : fail('MRS_NOT_FOUND'); });
        }
        return r;   // { data: doc, error: MRS_UPLOAD } = metadata saved but the bytes were not
      })
      .then(function (r) {
        if (!r.data) return r;
        var doc = r.data, upErr = r.error;
        return reviewExtraction(id, { transaction_id: o.transactionId, document_id: doc.id }).then(function (u) {
          if (u.error) return u;
          return { data: { extraction: u.data, document: doc }, error: upErr || null };
        });
      });
  }

  /* ------------------------------------------------------------------
     Contact messages (staff inbox)
     ------------------------------------------------------------------ */
  function listContactMessages(o) {
    o = o || {};
    return online(function (c) {
      var q = c.from('contact_messages').select('*', { count: 'exact' }).order('created_at', { ascending: false });
      if (o.orgId) q = q.eq('org_id', o.orgId);
      if (o.status) q = q.eq('status', o.status);
      return range(q, o);
    });
  }
  function setContactStatus(id, status) {
    return online(function (c) { return c.from('contact_messages').update({ status: status }).eq('id', id).select().single(); });
  }
  function listAudit(o) {
    o = o || {};
    return online(function (c) {
      var q = c.from('audit_log').select('*').order('at', { ascending: false });
      if (o.orgId) q = q.eq('org_id', o.orgId);
      if (o.table) q = q.eq('table_name', o.table);
      if (o.rowId) q = q.eq('row_id', o.rowId);
      return range(q, o);
    });
  }

  /* ------------------------------------------------------------------
     G3 — clearance & transport operations (docs/online/G3_SPEC.md)
     Directories (parties / drivers / trucks / client aliases / document
     requirements) are RLS-guarded direct reads and writes. Everything with a
     state machine goes through its RPC; the creating RPCs are idempotent
     (p_idem_key, same key across retries — pass opts.idemKey to keep one
     across a page-level retry). Lists are scoped to the active org (or
     f.orgId). Internal notes / trip money are never selected directly:
     staff_internal_fields() and trip_finance() add them for the roles that
     may read them.
     ------------------------------------------------------------------ */
  // active org (or the explicit one) → fn(orgId)
  function inActiveOrg(explicit, fn) {
    if (!configured) return demoOnly();
    var pick = explicit ? Promise.resolve(ok(explicit)) : orgId();
    return pick.then(function (r) { return r.error ? r : fn(r.data); });
  }
  // org of a parent row (child inserts carry the parent's org_id)
  function orgOfRow(table, id) {
    if (!configured) return demoOnly();
    return online(function (c) { return c.from(table).select('org_id').eq('id', id).maybeSingle(); })
      .then(function (r) { return r.error ? r : (r.data ? ok(r.data.org_id) : fail('MRS_NOT_FOUND')); });
  }
  // insert (no id) or update (id) of a directory row; id / org_id / audit columns are never patched
  function saveRow(table, cols, p, orgFn) {
    if (!configured) return demoOnly();
    p = Object.assign({}, p || {});
    var id = p.id;
    ['id', 'org_id', 'created_by', 'created_at', 'updated_at'].forEach(function (k) { delete p[k]; });
    if (id) return online(function (c) { return c.from(table).update(p).eq('id', id).select(cols).single(); });
    return orgFn().then(function (r) {
      if (r.error) return r;
      return online(function (c) { return c.from(table).insert(Object.assign(p, { org_id: r.data })).select(cols).single(); });
    });
  }
  function rowsOrList(r) {   // RPCs may return a bare array or {rows|items|visits}
    if (!r || r.error || !r.data || Array.isArray(r.data)) return r;
    var d = r.data.rows || r.data.items || r.data.visits;
    return Array.isArray(d) ? { data: d, error: null, count: r.data.total != null ? r.data.total : d.length } : r;
  }
  function dayStart(v) { if (!v) return null; var d = new Date(v); return isNaN(d) ? null : d.toISOString(); }

  /* parties (+ drivers / trucks) */
  var PARTY_COLS = 'id,org_id,kinds,name_ar,name_en,cr_number,vat_number,phone,email,notes,is_active,created_at,updated_at';
  var DRIVER_COLS = 'id,org_id,carrier_id,full_name,phone,national_id_last4,license_no,is_active,created_at,updated_at';
  var TRUCK_COLS = 'id,org_id,carrier_id,plate_no,plate_type,is_active,created_at,updated_at';
  // f = { kind, search, active (default true; false = include inactive), orgId, limit, offset }
  function listParties(f) {
    f = f || {};
    return inActiveOrg(f.orgId, function (oid) {
      return online(function (c) {
        var q = c.from('parties').select(PARTY_COLS, { count: 'exact' }).eq('org_id', oid).order('name_ar');
        if (f.kind) q = q.contains('kinds', [f.kind]);
        if (f.active !== false) q = q.eq('is_active', true);
        if (f.search) { var s = likeSafe(f.search); if (s) q = q.or('name_ar.ilike.%' + s + '%,name_en.ilike.%' + s + '%,cr_number.ilike.%' + s + '%,vat_number.ilike.%' + s + '%'); }
        return range(q, f);
      });
    });
  }
  function saveParty(p) { return saveRow('parties', PARTY_COLS, p, function () { return orgId(); }); }
  function listChildren(table, cols, order, carrierId) {
    return inActiveOrg(null, function (oid) {
      return online(function (c) {
        var q = c.from(table).select(cols).eq('org_id', oid).order(order);
        if (carrierId) q = q.eq('carrier_id', carrierId);
        return q.limit(500);
      });
    });
  }
  function listDrivers(carrierId) { return listChildren('drivers', DRIVER_COLS, 'full_name', carrierId); }
  function listTrucks(carrierId) { return listChildren('trucks', TRUCK_COLS, 'plate_no', carrierId); }
  function saveDriver(p) {
    p = p || {};
    if (!p.id && !p.carrier_id) return Promise.resolve(fail('MRS_REQUIRED', 'carrier_id'));
    return saveRow('drivers', DRIVER_COLS, p, function () { return orgOfRow('parties', p.carrier_id); });
  }
  function saveTruck(p) {
    p = p || {};
    if (!p.id && !p.carrier_id) return Promise.resolve(fail('MRS_REQUIRED', 'carrier_id'));
    if (p.plate_no) p = Object.assign({}, p, { plate_no: String(p.plate_no).trim().toUpperCase() });
    return saveRow('trucks', TRUCK_COLS, p, function () { return orgOfRow('parties', p.carrier_id); });
  }

  /* client identity (G3.2) — alias_norm is computed by the server */
  var ALIAS_COLS = 'id,org_id,client_id,alias,alias_norm,source,created_by,created_at';
  function listClientAliases(clientId) {
    return online(function (c) { return c.from('client_aliases').select(ALIAS_COLS).eq('client_id', clientId).order('created_at'); });
  }
  function addClientAlias(clientId, alias, source) {
    var a = String(alias || '').replace(/\s+/g, ' ').trim();
    if (!a) return Promise.resolve(fail('MRS_REQUIRED', 'alias'));
    return orgOfRow('clients', clientId).then(function (r) {
      if (r.error) return r;
      return online(function (c) {
        return c.from('client_aliases').insert({ org_id: r.data, client_id: clientId, alias: a.slice(0, 200), source: source || 'manual' }).select(ALIAS_COLS).single();
      });
    });
  }
  function removeClientAlias(id) {
    return online(function (c) { return c.from('client_aliases').delete().eq('id', id).select('id').maybeSingle(); });
  }
  // payload = { name, name_en?, vat_number, cr_number, daftra_client_code? } → { candidates [{client_id, name_ar, name_en, match
  // (strong | alias | weak), rank, score, reasons, daftra_client_code, port_category, …}], conflict, linked: false }; never links.
  // 20261201000100: the Daftra client code matches exactly (strong, reason daftra_code) or by prefix (weak, daftra_code_prefix),
  // sent as daftra_client_code or typed into name as one code-like token; a name of 2+ letters matches the start of a word of
  // the client's name (weak, name_prefix)
  function matchClient(payload, o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('match_client', { p_org: oid, p_payload: payload || {} }); });
  }
  // 20261201000100: the client category + Daftra client code (the #clients edit dialog; ops writers of the org).
  // patch = { port_category?: 'airport'|'port'|'shared'|null, daftra_client_code?: string|null } — only the keys given change
  // ('' / null clears) → { client_id, port_category, daftra_client_code, changed }. Errors: MRS_INVALID port_category /
  // daftra_client_code / daftra_client_code_taken, MRS_FORBIDDEN client_edit, MRS_NOT_FOUND client
  function setClientLegacyFields(clientId, patch) {
    var p = {};
    ['port_category', 'daftra_client_code'].forEach(function (k) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, k)) {
        var v = patch[k];
        p[k] = v == null ? null : (String(v).trim() || null);
      }
    });
    if (!Object.keys(p).length) return Promise.resolve(fail('MRS_REQUIRED', 'payload'));
    return rpc('set_client_legacy_fields', { p_client: clientId, p_payload: p });
  }

  /* customs declarations (G3.5) — any status; the newest first */
  // notes / cancel_reason are not API-selectable (column grants): staff get them through staff_internal_fields()
  var DECL_COLS = 'id,org_id,transaction_id,declaration_no,declaration_type,declaration_date,declaration_date_hijri,status,source,source_document_id,' +
    'corrected_at,cancelled_at,replaced_by_id,created_by,created_at,updated_at';
  var DECL_CLIENT_COLS = 'id,transaction_id,declaration_no,declaration_type,declaration_date,status,replaced_by_id,created_at';
  // o = { minimal } (portal: number / type / date / status only)
  function listDeclarations(txId, o) {
    o = o || {};
    return online(function (c) {
      return c.from('customs_declarations').select(o.minimal ? DECL_CLIENT_COLS : DECL_COLS).eq('transaction_id', txId)
        .order('created_at', { ascending: false });
    }).then(function (r) { return o.minimal ? r : withInternal('customs_declarations', r); });
  }
  // p = { declaration_no, declaration_type, declaration_date, status, source, source_document_id, notes }
  function addDeclaration(txId, p, opts) {
    opts = opts || {};
    return idemRpc('add_declaration', opts.idemKey, function (k) { return { p_tx: txId, p_payload: p || {}, p_idem_key: k }; });
  }
  function setDeclarationStatus(id, s, note) { return rpc('set_declaration_status', { p_id: id, p_status: s, p_note: note || null }); }
  // replacement (optional) = a new declaration payload linked via replaced_by_id, in the same server transaction
  function cancelDeclaration(id, reason, replacement) {
    return rpc('cancel_declaration', { p_id: id, p_reason: reason || null, p_replacement: replacement || null });
  }
  function correctDeclaration(id, p, reason) { return rpc('correct_declaration', { p_id: id, p_payload: p || {}, p_reason: reason || null }); }

  /* bills of lading (G3.6) — many-to-many with transactions */
  var BL_COLS = 'id,org_id,bl_number,bl_type,shipping_agent_id,carrier_name,vessel,voyage,port_of_loading,port_of_discharge,' +
    'origin_country,goods_description,packages,gross_weight_kg,issued_at,created_by,created_at,updated_at';
  var BL_CLIENT_COLS = 'id,bl_number,bl_type,vessel,voyage,port_of_loading,port_of_discharge';
  // listBLs(txId) → the transaction's B/Ls [{…bl, is_primary, linked_at}] (primary first);
  // listBLs({ search, orgId, limit }) → the org's B/L register (to link an existing one).
  // o = { minimal } (portal)
  function listBLs(txId, o) {
    o = o || {};
    if (txId && typeof txId === 'object') {
      var f = txId;
      return inActiveOrg(f.orgId, function (oid) {
        return online(function (c) {
          var q = c.from('bills_of_lading').select(BL_COLS, { count: 'exact' }).eq('org_id', oid).order('created_at', { ascending: false });
          if (f.search) { var pat = likeContains(f.search); if (pat) q = q.ilike('bl_number', pat); }
          return range(q, f);
        });
      }).then(function (r) { return withInternal('bills_of_lading', r); });
    }
    return online(function (c) {
      return c.from('transaction_bls').select('transaction_id,bl_id,is_primary,created_at,bills_of_lading(' + (o.minimal ? BL_CLIENT_COLS : BL_COLS) + ')')
        .eq('transaction_id', txId).order('is_primary', { ascending: false }).order('created_at');
    }).then(function (r) {
      if (r.error) return r;
      var rows = (r.data || []).filter(function (x) { return x && x.bills_of_lading; }).map(function (x) {
        return Object.assign({}, x.bills_of_lading, { is_primary: !!x.is_primary, linked_at: x.created_at, transaction_id: x.transaction_id });
      });
      return o.minimal ? ok(rows) : withInternal('bills_of_lading', ok(rows));
    });
  }
  // p = { id? (update), bl_number, bl_type, shipping_agent_id, carrier_name, vessel, voyage, …,
  //       transaction_id + primary (optional: link in the same server transaction → result.linked) }
  function saveBL(p, opts) {
    opts = opts || {};
    return idemRpc('save_bl', opts.idemKey, function (k) { return { p_payload: withKey(p, null), p_idem_key: k }; });
  }
  function linkBL(txId, blId, primary) { return rpc('link_bl', { p_tx: txId, p_bl: blId, p_primary: !!primary }); }
  function unlinkBL(txId, blId, reason) { return rpc('unlink_bl', { p_tx: txId, p_bl: blId, p_reason: reason || null }); }

  /* containers (G3.7 / G3.13) — updateContainer (above) patches operational fields */
  // every visit of a container number in the org (a number may repeat across transactions)
  function containerHistory(no, o) {
    o = o || {};
    var n = String(no || '').toUpperCase().replace(/[\s-]/g, '');
    if (!n) return Promise.resolve(fail('MRS_REQUIRED', 'container_no'));
    return inActiveOrg(o.orgId, function (oid) { return rpc('container_history', { p_org: oid, p_container_no: n }).then(rowsOrList); });
  }
  // p = { return_deadline, return_yard_party_id, return_location, return_instruction_document_id } (evidence_received_at: server-stamped)
  // (returned_verified keeps its own evidence path: updateContainer with a confirmed empty_return_receipt)
  function setContainerReturn(id, p) { return rpc('set_container_return', { p_container: id, p_payload: p || {} }); }

  /* completeness + document checklist (G3.4 / G3.10) */
  function txCompleteness(txId) { return rpc('transaction_completeness', { p_tx: txId }); }
  function txChecklist(txId) { return rpc('tx_checklist', { p_tx: txId }).then(rowsOrList); }
  var REQ_RULE_COLS = 'id,org_id,operation,mode,port,document_kind,required_for_stage,is_optional,is_active,note,created_at,updated_at';
  function listRequirements(f) {
    f = f || {};
    return inActiveOrg(f.orgId, function (oid) {
      return online(function (c) {
        return c.from('document_requirements').select(REQ_RULE_COLS).eq('org_id', oid)
          .order('operation').order('mode').order('required_for_stage').order('document_kind');
      });
    });
  }
  function saveRequirement(p) { return saveRow('document_requirements', REQ_RULE_COLS, p, function () { return orgId(); }); }

  /* port appointments (G3.11) — a reschedule is a NEW row; the old one becomes 'rescheduled' */
  var APPT_COLS = 'id,org_id,transaction_id,container_id,terminal_party_id,appointment_at,window_minutes,appointment_no,driver_id,truck_id,' +
    'status,status_reason,rescheduled_from_id,created_by,created_at,updated_at,transactions!port_appointments_tx_fk(id,ref,branch_id),containers(container_no)';
  var APPT_CLIENT_COLS = 'id,transaction_id,container_id,appointment_at,window_minutes,status';
  // f = { txId, containerId, status (code or array), terminalId, driverId, from, to (ISO / date), orgId, limit, offset, minimal }
  function listAppointments(f) {
    f = f || {};
    function build(c, oid) {
      var q = c.from('port_appointments').select(f.minimal ? APPT_CLIENT_COLS : APPT_COLS, f.minimal ? undefined : { count: 'exact' }).order('appointment_at');
      if (oid) q = q.eq('org_id', oid);
      if (f.txId) q = q.eq('transaction_id', f.txId);
      if (f.containerId) q = q.eq('container_id', f.containerId);
      if (f.status) q = Array.isArray(f.status) ? q.in('status', f.status) : q.eq('status', f.status);
      if (f.terminalId) q = q.eq('terminal_party_id', f.terminalId);
      if (f.driverId) q = q.eq('driver_id', f.driverId);
      if (f.from) q = q.gte('appointment_at', dayStart(f.from));
      if (f.to) q = q.lt('appointment_at', dayStart(f.to));
      return range(q, Object.assign({ limit: 500 }, f));
    }
    // a transaction's rows need no org filter (RLS + the transaction scope it); the portal never sends one
    if (f.txId || f.minimal) return online(function (c) { return build(c, f.orgId || null); });
    return inActiveOrg(f.orgId, function (oid) { return online(function (c) { return build(c, oid); }); });
  }
  // p = { transaction_id, container_id, terminal_party_id, appointment_at, window_minutes, appointment_no, driver_id, truck_id, status }
  function createAppointment(p, opts) {
    opts = opts || {};
    return idemRpc('create_appointment', opts.idemKey, function (k) { return { p_payload: withKey(p, null), p_idem_key: k }; });
  }
  function rescheduleAppointment(id, p, reason, opts) {
    opts = opts || {};
    return idemRpc('reschedule_appointment', opts.idemKey, function (k) { return { p_id: id, p_payload: withKey(p, null), p_reason: reason || null, p_idem_key: k }; });
  }
  function setAppointmentStatus(id, s, reason) { return rpc('set_appointment_status', { p_id: id, p_status: s, p_reason: reason || null }); }

  /* transport trips (G3.12) — cost / sell come only from tripFinance() (column grants) */
  // notes are API-selectable (staff only read trips); only cost / sell / currencies / cost_basis are outside the grant
  var TRIP_COLS = 'id,org_id,transaction_id,container_id,leg_no,carrier_id,driver_id,truck_id,origin,destination,planned_at,loaded_at,' +
    'unloaded_at,status,status_reason,notes,created_by,created_at,updated_at,transactions(id,ref,branch_id),containers(container_no)';
  // f = { txId, containerId, status, carrierId, driverId, from, to (planned_at), anyAt, orgId, limit, offset }
  // anyAt (with from + to): the window matches planned_at, else loaded_at, else unloaded_at (a leg created
  // without a planned time still shows on a board once it is loaded / delivered)
  function listTrips(f) {
    f = f || {};
    function build(c, oid) {
      var q = c.from('transport_trips').select(TRIP_COLS, { count: 'exact' }).order('planned_at', { nullsFirst: false }).order('leg_no');
      if (oid) q = q.eq('org_id', oid);
      if (f.txId) q = q.eq('transaction_id', f.txId);
      if (f.containerId) q = q.eq('container_id', f.containerId);
      if (f.status) q = Array.isArray(f.status) ? q.in('status', f.status) : q.eq('status', f.status);
      if (f.carrierId) q = q.eq('carrier_id', f.carrierId);
      if (f.driverId) q = q.eq('driver_id', f.driverId);
      if (f.anyAt && dayStart(f.from) && dayStart(f.to)) {
        var F = '"' + dayStart(f.from) + '"', T = '"' + dayStart(f.to) + '"';
        q = q.or('and(planned_at.gte.' + F + ',planned_at.lt.' + T + '),' +
          'and(planned_at.is.null,loaded_at.gte.' + F + ',loaded_at.lt.' + T + '),' +
          'and(planned_at.is.null,loaded_at.is.null,unloaded_at.gte.' + F + ',unloaded_at.lt.' + T + ')');
      } else {
        if (f.from) q = q.gte('planned_at', dayStart(f.from));
        if (f.to) q = q.lt('planned_at', dayStart(f.to));
      }
      return range(q, Object.assign({ limit: 500 }, f));
    }
    return f.txId ? online(function (c) { return build(c, f.orgId || null); })
      : inActiveOrg(f.orgId, function (oid) { return online(function (c) { return build(c, oid); }); });
  }
  // p = { transaction_id, container_id, leg_no, carrier_id, driver_id, truck_id, origin, destination, planned_at,
  //       cost_amount, cost_currency, sell_amount, sell_currency, cost_basis, notes }
  function createTrip(p, opts) {
    opts = opts || {};
    return idemRpc('create_trip', opts.idemKey, function (k) { return { p_payload: withKey(p, null), p_idem_key: k }; });
  }
  function updateTrip(id, p) { return rpc('update_trip', { p_id: id, p_payload: p || {} }); }
  function setTripStatus(id, s, at, note) { return rpc('set_trip_status', { p_id: id, p_status: s, p_at: at || null, p_note: note || null }); }
  // { <trip id>: {cost_amount, cost_currency, sell_amount?, sell_currency?, cost_basis} } — only for the roles allowed
  // (the server leaves out what the caller may not see; transport_staff / clients get nothing)
  function tripFinance(ids) {
    ids = (ids || []).filter(isUuid).slice(0, 500);
    if (!ids.length) return Promise.resolve(ok({}));
    return rpc('trip_finance', { p_ids: ids }).then(function (r) {
      if (r.error || !Array.isArray(r.data)) return r;
      var map = {};   // tolerate a row list
      r.data.forEach(function (x) { if (x && x.id) map[x.id] = x; });
      return ok(map);
    });
  }

  /* operational exceptions (G3.14) */
  var EXC_COLS = 'id,org_id,transaction_id,container_id,kind,occurred_at,source,document_id,reason,amount,currency,status,' +
    'resolved_at,resolved_by,resolution_note,created_by,created_at,updated_at,transactions(id,ref,branch_id)';
  // f = { txId, containerId, status (code or array), kind, from, to (occurred_at), orgId, limit, offset }
  function listExceptions(f) {
    f = f || {};
    function build(c, oid) {
      var q = c.from('operational_exceptions').select(EXC_COLS, { count: 'exact' }).order('occurred_at', { ascending: false });
      if (oid) q = q.eq('org_id', oid);
      if (f.txId) q = q.eq('transaction_id', f.txId);
      if (f.containerId) q = q.eq('container_id', f.containerId);
      if (f.status) q = Array.isArray(f.status) ? q.in('status', f.status) : q.eq('status', f.status);
      if (f.kind) q = q.eq('kind', f.kind);
      if (f.from) q = q.gte('occurred_at', dayStart(f.from));
      if (f.to) q = q.lt('occurred_at', dayStart(f.to));
      return range(q, Object.assign({ limit: 500 }, f));
    }
    if (f.txId) return online(function (c) { return build(c, f.orgId || null); });
    return inActiveOrg(f.orgId, function (oid) { return online(function (c) { return build(c, oid); }); });
  }
  // p = { transaction_id, container_id, kind, occurred_at, source, document_id, reason, amount, currency }
  function createException(p, opts) {
    opts = opts || {};
    return idemRpc('create_exception', opts.idemKey, function (k) { return { p_payload: withKey(p, null), p_idem_key: k }; });
  }
  function resolveException(id, s, note) { return rpc('resolve_exception', { p_id: id, p_status: s, p_note: note || null }); }

  /* operational alerts (G3.16) — viewing never closes an alert */
  // f = { status, severity, kind, branch_id, transaction_id, due_before, limit, before_id, orgId } → p_filters (orgId stripped)
  // count_only → { data: { count, counts } } (nav badge). list_alerts accepts only the keys below and limit ≤ 200;
  // rows get transaction_ref (= ref) and the result carries the server's per-severity counts (r.counts).
  var ALERT_FILTER_KEYS = ['status', 'severity', 'kind', 'transaction_id', 'branch_id', 'limit', 'offset'];
  function listAlerts(f) {
    f = Object.assign({}, f || {});
    var explicit = f.orgId, countOnly = !!f.count_only, pf = {};
    ALERT_FILTER_KEYS.forEach(function (k) { if (f[k] != null && f[k] !== '') pf[k] = f[k]; });
    if (countOnly) pf.limit = 1;
    else if (pf.limit != null) pf.limit = Math.max(1, Math.min(200, parseInt(pf.limit, 10) || 100));
    return inActiveOrg(explicit, function (oid) {
      return rpc('list_alerts', { p_org: oid, p_filters: pf }).then(function (r) {
        if (r.error || !r.data || Array.isArray(r.data)) return r;
        var counts = r.data.counts || null;
        if (countOnly) return ok({ count: r.data.total != null ? r.data.total : 0, counts: counts });
        (r.data.items || []).forEach(function (a) { if (a && a.ref && !a.transaction_ref) a.transaction_ref = a.ref; });
        var out = rowsOrList(r);
        out.counts = counts;
        return out;
      });
    });
  }
  function ackAlert(id) { return rpc('ack_alert', { p_id: id }); }
  function resolveAlert(id, note) { return rpc('resolve_alert', { p_id: id, p_note: note || null }); }
  // staff may refresh at most once per minute per org (the server rate-limits and says so)
  function refreshAlerts(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('refresh_alerts', { p_org: oid }); });
  }

  /* ------------------------------------------------------------------
     G4 — suppliers & operating costs (docs/online/G4_SPEC.md)
     Every G4 write is an RPC (the tables are SELECT-only for the API); the
     creating RPCs are idempotent (p_idem_key, kept across retries; pass
     opts.idemKey to keep one across a page-level retry). Org-level readers
     take the active org (or f.orgId) as p_org and the remaining filter keys
     as p_filters (empty values dropped). Results are returned as the server
     shapes them ({items, total, …} / row json). Finance originals live in the
     private 'finance' bucket, never in 'documents'. Clients see nothing (G4-7).
     ------------------------------------------------------------------ */
  function finFilters(f) {
    var out = {};
    Object.keys(f || {}).forEach(function (k) {
      var v = f[k];
      if (k === 'orgId' || v == null || v === '' || typeof v === 'function') return;
      out[k] = v;
    });
    if (out.limit != null) out.limit = Math.max(1, Math.min(200, parseInt(out.limit, 10) || 50));
    if (out.offset != null) out.offset = Math.max(0, parseInt(out.offset, 10) || 0);
    return out;
  }
  // org-level reader: name(p_org, p_filters)
  function finOrgRpc(name, f) {
    f = f || {};
    return inActiveOrg(f.orgId, function (oid) { return rpc(name, { p_org: oid, p_filters: finFilters(f) }); });
  }
  // idempotent create: name(p_payload, p_idem_key) — idempotencyKey never travels inside the payload
  function finCreate(name, p, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    return idemRpc(name, opts.idemKey, function (k) { return { p_payload: withKey(p, null), p_idem_key: k }; });
  }
  function txRpc(name, txId) {
    if (!configured) return demoOnly();
    if (!isUuid(txId)) return Promise.resolve(fail('MRS_INVALID', 'transaction_id'));
    return rpc(name, { p_tx: txId });
  }
  function reasonRpc(name, id, reason) { return rpc(name, { p_id: id, p_reason: reason == null ? null : String(reason) }); }

  /* party finance columns (iban_last4, bank_name, payment_terms_days, default_currency) — only through this RPC */
  function savePartyFinance(partyId, p) { return rpc('save_party_finance', { p_party: partyId, p_payload: p || {} }); }

  /* finance originals (supplier invoices, credit notes, payment / collection / adjustment / demurrage evidence)
     o = { file, branchId, kind } → sha256 in the browser → register_finance_document → upload to the returned path.
     → { data: { id, storage_bucket, storage_path, sha256, original_name } }. A duplicate file (same sha256, not voided)
     is refused by the server (MRS_INVALID 'file_duplicate', error.refId = the existing document). When the row is saved
     but the bytes are not, the result carries both data and error MRS_UPLOAD; retrying with the same opts.idemKey
     replays the registration and uploads again. */
  var FIN_DOC_KINDS = ['supplier_invoice', 'credit_note', 'payment_evidence', 'collection_evidence', 'adjustment_evidence', 'demurrage_evidence', 'other'];
  function uploadFinanceDocument(o, opts) {
    if (!configured) return demoOnly();
    o = o || {}; opts = opts || {};
    var file = o.file;
    if (!file) return Promise.resolve(fail('MRS_REQUIRED', 'finance_document_id'));
    if (!file.size) return Promise.resolve(fail('MRS_INVALID', 'size_bytes'));
    if (file.size > 26214400) return Promise.resolve(fail('MRS_FILE_TOO_LARGE'));
    if (!isUuid(o.branchId)) return Promise.resolve(fail('MRS_REQUIRED', 'branch_id'));
    var kind = FIN_DOC_KINDS.indexOf(o.kind) !== -1 ? o.kind : 'other';
    return sha256Hex(file).then(function (hash) {
      var payload = {
        branch_id: o.branchId, kind: kind, original_name: String(file.name || 'file').slice(0, 255),
        mime_type: file.type || null, size_bytes: file.size, sha256: hash
      };
      return idemRpc('register_finance_document', opts.idemKey, function (k) { return { p_payload: payload, p_idem_key: k }; })
        .then(function (r) {
          if (r.error || !r.data) return r;
          var doc = Object.assign({ sha256: hash, original_name: payload.original_name }, r.data), key = r.idemKey;
          var path = doc.storage_path;
          if (!path || String(path).split('/').length !== 3 || String(path).indexOf('..') !== -1) {
            return { data: doc, error: mkErr('MRS_UPLOAD', 'storage_path'), idemKey: key };
          }
          return online(function (c) {
            return c.storage.from('finance').upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' });
          }).then(function (u) {
            // a replayed registration whose bytes are already there: the object exists → fine
            var exists = u.error && /already exists|duplicate|409/i.test(String((u.error.raw && (u.error.raw.message || u.error.raw.statusCode)) || ''));
            if (u.error && !exists) return { data: doc, error: mkErr('MRS_UPLOAD', null, u.error.raw || u.error), idemKey: key };
            return { data: doc, error: null, idemKey: key };
          });
        });
    }, function (e) { return { data: null, error: normalizeError(e) }; });
  }
  function financeDocumentUrl(docOrPath, expiresIn) {
    var p = typeof docOrPath === 'string' ? docOrPath : docOrPath && docOrPath.storage_path;
    if (!p) return Promise.resolve(fail('MRS_NOT_FOUND'));
    return online(function (c) { return c.storage.from('finance').createSignedUrl(p, expiresIn || 300); })
      .then(function (r) {
        if (r.error) return r;
        var u = r.data && r.data.signedUrl, base = '';
        try { base = new URL(cfg.supabaseUrl).origin; if (new URL(u, base).origin !== base) u = null; } catch (e) { u = null; }
        return u ? ok(u) : fail('MRS_INVALID', 'signed_url');
      });
  }
  function voidFinanceDocument(id, reason) { return reasonRpc('void_finance_document', id, reason); }

  /* supplier invoices (+ lines) */
  // p = { supplier_id, invoice_number, invoice_date, total_amount, doc_type?, sha256? } → { exact[], possible[], file[] }
  function checkInvoiceDuplicate(p) {
    p = Object.assign({}, p || {});
    var explicit = p.orgId; delete p.orgId;
    return inActiveOrg(explicit, function (oid) { return rpc('check_supplier_invoice_duplicate', { p_org: oid, p_payload: finFilters(p) }); });
  }
  // f = { status, payment_status, supplier_id, branch_id, from, to, q, needs_review, limit ≤ 200, offset, orgId }
  function listSupplierInvoices(f) { return finOrgRpc('list_supplier_invoices', f); }
  function getSupplierInvoice(id) { return rpc('get_supplier_invoice', { p_id: id }); }
  // p = { branch_id, supplier_id, doc_type, adjusts_invoice_id, invoice_number, invoice_date, due_date, currency, subtotal,
  //       vat_amount, total_amount, reference, supplier_vat_number, finance_document_id, source_document_id, notes, lines[] }
  function createSupplierInvoice(p, opts) { return finCreate('create_supplier_invoice', p, opts); }
  function updateSupplierInvoice(id, p) { return rpc('update_supplier_invoice', { p_id: id, p_payload: p || {} }); }
  function setSupplierInvoiceStatus(id, s, note) { return rpc('set_supplier_invoice_status', { p_id: id, p_status: s, p_note: note || null }); }
  // lines = [{ description, quantity, unit, unit_price, net_amount, vat_rate, vat_amount, total_amount, service_code,
  //            container_no_hint, reference_hint }] (≤ 200); source 'manual' | 'ocr' | 'import'
  function addInvoiceLines(invoiceId, lines, source, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    lines = Array.isArray(lines) ? lines : [];
    if (!lines.length) return Promise.resolve(fail('MRS_REQUIRED', 'lines'));
    if (lines.length > 200) return Promise.resolve(fail('MRS_TOO_LONG', 'lines'));
    return idemRpc('add_invoice_lines', opts.idemKey, function (k) {
      return { p_invoice: invoiceId, p_lines: lines, p_source: source || 'manual', p_idem_key: k };
    });
  }
  function updateInvoiceLine(id, p) { return rpc('update_invoice_line', { p_id: id, p_payload: p || {} }); }
  // decision ok | overhead | excluded | disputed (a note is required except for ok)
  function reviewInvoiceLine(id, decision, note, serviceCode) {
    return rpc('review_invoice_line', { p_id: id, p_decision: decision, p_note: note || null, p_service_code: serviceCode || null });
  }

  /* cost allocations (never more than the line's net; approval is four-eyes) */
  // targets = [{ transaction_id, container_id?, trip_id?, demurrage_case_id?, accrual_id?, amount? | share_pct?, service_code?, note? }]
  function allocateInvoiceLine(lineId, targets, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    return idemRpc('allocate_invoice_line', opts.idemKey, function (k) {
      return { p_line: lineId, p_targets: Array.isArray(targets) ? targets : [], p_idem_key: k };
    });
  }
  function approveAllocations(ids, note) {
    ids = (Array.isArray(ids) ? ids : [ids]).filter(isUuid);
    if (!ids.length) return Promise.resolve(configured ? fail('MRS_REQUIRED', 'ids') : fail(misconfigured ? 'MRS_CONFIG' : 'MRS_DEMO_MODE'));
    if (ids.length > 100) return Promise.resolve(fail('MRS_TOO_LONG', 'ids'));
    return rpc('approve_allocations', { p_ids: ids, p_note: note || null });
  }
  function rejectAllocation(id, reason) { return reasonRpc('reject_allocation', id, reason); }
  function reverseAllocation(id, reason) { return reasonRpc('reverse_allocation', id, reason); }
  // f = { branch_id, kind, orgId }
  function costReviewQueue(f) { return finOrgRpc('cost_review_queue', f); }

  /* accruals (expected costs; never a payment) */
  // f = { transaction_id, status, source, supplier_id, limit, offset, orgId }
  function listAccruals(f) { return finOrgRpc('list_accruals', f); }
  // p = { transaction_id, container_id, supplier_id, service_code, amount, currency, basis, note }
  function createAccrual(p, opts) { return finCreate('create_accrual', p, opts); }
  // decision accept | keep_open | accept_new_amount | keep_amount (note required)
  function reviewAccrualVariance(id, decision, note) { return rpc('review_accrual_variance', { p_id: id, p_decision: decision, p_note: note || null }); }
  function voidAccrual(id, reason) { return reasonRpc('void_accrual', id, reason); }

  /* supplier payments (evidence; paid ≠ due ≠ revenue) */
  // f = { supplier_id, branch_id, payer, status, from, to, limit, offset, orgId }
  function listSupplierPayments(f) { return finOrgRpc('list_supplier_payments', f); }
  // p = { supplier_invoice_id, amount, currency, paid_at, method, payer, client_id, reference, evidence_document_id }
  function recordSupplierPayment(p, opts) { return finCreate('record_supplier_payment', p, opts); }
  function voidSupplierPayment(id, reason) { return reasonRpc('void_supplier_payment', id, reason); }

  /* client charges (sell side) + collections evidence */
  function listClientCharges(txId) { return txRpc('list_client_charges', txId); }
  function suggestClientCharges(txId) { return txRpc('suggest_client_charges', txId); }
  // p = { transaction_id, container_id, kind, service_code, description, quantity, unit_price, vat_rate, currency, source,
  //       cost_allocation_id, accrual_id, trip_id, demurrage_case_id, markup_pct, note }
  function createClientCharge(p, opts) { return finCreate('create_client_charge', p, opts); }
  function updateClientCharge(id, p) { return rpc('update_client_charge', { p_id: id, p_payload: p || {} }); }
  // s draft | approved | void ('invoiced' is G5 only)
  function setChargeStatus(id, s, note) { return rpc('set_charge_status', { p_id: id, p_status: s, p_note: note || null }); }
  // p = { charge_id, amount, currency, collected_at, method, reference, evidence_document_id }
  function recordChargeCollection(p, opts) { return finCreate('record_charge_collection', p, opts); }
  function voidChargeCollection(id, reason) { return reasonRpc('void_charge_collection', id, reason); }

  /* storage / demurrage / detention cases */
  // f = { transaction_id, status, kind, operator_id, limit, offset, orgId }
  function listDemurrage(f) { return finOrgRpc('list_demurrage', f); }
  // p = { transaction_id, container_id, kind, operator_id, exception_id, free_until, charged_until, days,
  //       estimated_amount, estimated_vat_rate, currency, status_note }
  function createDemurrageCase(p, opts) { return finCreate('create_demurrage_case', p, opts); }
  function updateDemurrageCase(id, p) { return rpc('update_demurrage_case', { p_id: id, p_payload: p || {} }); }
  function setDemurrageStatus(id, s, note) { return rpc('set_demurrage_status', { p_id: id, p_status: s, p_note: note || null }); }

  /* exceptional fees & adjustments */
  // f = { transaction_id, supplier_invoice_id, status, kind, limit, offset, orgId }
  function listCostAdjustments(f) { return finOrgRpc('list_cost_adjustments', f); }
  // p = { kind, transaction_id, container_id, supplier_invoice_id, related_invoice_id, exception_id, supplier_id,
  //       service_code, amount, currency, finance_document_id, document_id, reason }
  function createCostAdjustment(p, opts) { return finCreate('create_cost_adjustment', p, opts); }
  // decision approved | rejected (note required; four eyes)
  function reviewCostAdjustment(id, decision, note) { return rpc('review_cost_adjustment', { p_id: id, p_decision: decision, p_note: note || null }); }

  /* reports (analytical, per currency — not accounting profit) */
  function txCosts(txId) { return txRpc('tx_costs', txId); }
  function txMargin(txId) { return txRpc('tx_margin', txId); }
  // f = { branch_id, client_id, from, to, operational_status, level, currency, limit ≤ 200, offset, orgId }
  function marginReport(f) { return finOrgRpc('margin_report', f); }
  // f = { group_by (required): transaction | client | supplier | service | branch | level, from, to, branch_id, client_id,
  //       supplier_id, service_code, level, currency, include_overhead, orgId }
  function costReport(f) {
    f = f || {};
    if (['transaction', 'client', 'supplier', 'service', 'branch', 'level'].indexOf(f.group_by) === -1) {
      return Promise.resolve(configured ? fail('MRS_REQUIRED', 'group_by') : fail(misconfigured ? 'MRS_CONFIG' : 'MRS_DEMO_MODE'));
    }
    // cost_report is not paged (one row per group): limit / offset are outside its filter whitelist
    var g = {}; Object.keys(f).forEach(function (k) { if (k !== 'limit' && k !== 'offset') g[k] = f[k]; });
    return finOrgRpc('cost_report', g);
  }

  /* ------------------------------------------------------------------
     G5 — Daftra integration & invoicing (docs/online/G5_SPEC.md)
     Marsa prepares invoice DRAFTS in Daftra from approved G4 client charges and pulls their
     status back; the accountant issues inside Daftra (G5-4). Staff RPCs only: they write rows
     and queue outbox jobs (billing_sync_jobs); the server-side worker (supabase/functions/
     daftra-sync, service role) runs them. The worker RPCs (daftra_*) are NEVER exposed here,
     and no Daftra key / secret ever reaches the browser. Until the worker is deployed, queued
     jobs stay 'queued'. Org-level calls take the active org (or f.orgId / opts.orgId) as p_org.
     ------------------------------------------------------------------ */
  function billOrg(explicit, fn) { return inActiveOrg(explicit, fn); }
  // a malformed id never reaches the server (callers check demo mode first)
  function billId(id, field) { return isUuid(id) ? null : Promise.resolve(fail('MRS_INVALID', field)); }
  function billText(v) { return v == null ? null : String(v); }

  /* connection & capability probe (bill_admin writes; fin_read reads) */
  // → { connection (or defaults, exists:false), counts:{jobs_by_status, links_by_status, items_by_status}, push_ready, missing_capabilities[] }
  function getDaftraConnection(o) { o = o || {}; return billOrg(o.orgId, function (oid) { return rpc('get_daftra_connection', { p_org: oid }); }); }
  // p = { mode: 'mock'|'live_pending', subdomain, sync_enabled, default_service_vat_rate, allowed_vat_rates[], reimbursable_tax_code, invoice_notes,
  //       provider: 'daftra', provider_label (display name, null = the i18n name), legacy_ref_prefix ('XX-'), opening_date_window_days (0..60) }
  // opening_mode is echoed unchanged only (owner: setDaftraWritePolicy / setOpeningMode)
  function saveDaftraConnection(p, o) {
    o = o || {};
    p = Object.assign({}, p || {}); delete p.orgId;
    return billOrg(o.orgId, function (oid) { return rpc('save_daftra_connection', { p_org: oid, p_payload: p }); });
  }
  // → job (probe); idempotent
  function requestDaftraProbe(opts) {
    opts = opts || {};
    return billOrg(opts.orgId, function (oid) {
      return idemRpc('request_daftra_probe', opts.idemKey, function (k) { return { p_org: oid, p_idem_key: k }; });
    });
  }

  /* client links (one Marsa client ↔ one Daftra client per org; drift is shown, never auto-overwritten) */
  // f = { status, q, billable_only, limit ≤ 200, offset, orgId } → { items, unlinked, total, counts }
  function listDaftraClientLinks(f) { return finOrgRpc('list_daftra_client_links', f); }
  // externalId null → search by our reference / create (worker); set → manual link, verified by a client_refresh job → { link, job }
  function linkDaftraClient(clientId, externalId, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = billId(clientId, 'client_id'); if (bad) return bad;
    var ext = externalId == null || externalId === '' ? null : String(externalId).trim();
    return idemRpc('link_daftra_client', opts.idemKey, function (k) { return { p_client: clientId, p_external_id: ext, p_idem_key: k }; });
  }
  function refreshDaftraClient(linkId) {
    if (!configured) return demoOnly();
    var bad = billId(linkId, 'link_id'); if (bad) return bad;
    return rpc('refresh_daftra_client', { p_link: linkId });
  }
  // decision push_local | acknowledge | choose (externalId ∈ candidates) | create_new; note required
  function resolveClientDrift(linkId, decision, note, externalId) {
    if (!configured) return demoOnly();
    var bad = billId(linkId, 'link_id'); if (bad) return bad;
    return rpc('resolve_client_drift', { p_link: linkId, p_decision: decision, p_note: billText(note), p_external_id: externalId == null || externalId === '' ? null : String(externalId) });
  }
  function unlinkDaftraClient(linkId, reason) {
    if (!configured) return demoOnly();
    var bad = billId(linkId, 'link_id'); if (bad) return bad;
    return rpc('unlink_daftra_client', { p_link: linkId, p_reason: billText(reason) }).then(function (r) {
      // 'in_use' is a shared detail word (G4: document in use); here it means the client has a Daftra invoice
      if (r && r.error && r.error.field === 'in_use') {
        var e = mkErr(r.error.code, 'client_in_use', r.error.raw);
        if (r.error.refId) e.refId = r.error.refId;
        return { data: null, error: e };
      }
      return r;
    });
  }

  /* item / service catalog (every possible key, mapped or with defaults) */
  function listDaftraItems(o) { o = o || {}; return billOrg(o.orgId, function (oid) { return rpc('list_daftra_items', { p_org: oid }); }); }
  // p = { name_ar, name_en, default_vat_rate, tax_code, external_product_id, retire }
  function saveDaftraItem(itemKey, p, o) {
    o = o || {};
    p = Object.assign({}, p || {}); delete p.orgId;
    return billOrg(o.orgId, function (oid) { return rpc('save_daftra_item', { p_org: oid, p_item_key: billText(itemKey), p_payload: p }); });
  }

  /* billing intents «غرض الفوترة» + lines */
  // p = { transaction_id, purpose: final|interim|supplementary, currency, note, add_eligible (default true) } → intent (+ lines)
  function createBillingIntent(p, opts) { return finCreate('create_billing_intent', p, opts); }
  // f = { status, sync_state, transaction_id, client_id, branch_id, payment_status, q, limit ≤ 200, offset, orgId }
  function listBillingIntents(f) { return finOrgRpc('list_billing_intents', f); }
  // → { intent, transaction, client, lines[], eligible_charges[], jobs[], review_items[], checks, can }
  function getBillingIntent(id) {
    if (!configured) return demoOnly();
    var bad = billId(id, 'intent_id'); if (bad) return bad;
    return rpc('get_billing_intent', { p_id: id });
  }
  // chargeIds null / undefined = every eligible approved charge (same tx + currency); an array = exactly these
  // (never filtered or widened: [] → MRS_REQUIRED 'lines', a malformed id → MRS_INVALID 'charge_ids') → { intent, added[] }
  function addBillingLines(intentId, chargeIds, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = billId(intentId, 'intent_id'); if (bad) return bad;
    var ids = null;
    if (chargeIds !== null && chargeIds !== undefined) {
      if (!Array.isArray(chargeIds) || !chargeIds.every(isUuid)) return Promise.resolve(fail('MRS_INVALID', 'charge_ids'));
      if (!chargeIds.length) return Promise.resolve(fail('MRS_REQUIRED', 'lines'));
      ids = chargeIds.slice();
    }
    if (ids && ids.length > 200) return Promise.resolve(fail('MRS_TOO_LONG', 'charge_ids'));
    return idemRpc('add_billing_lines', opts.idemKey, function (k) { return { p_intent: intentId, p_charge_ids: ids, p_idem_key: k }; });
  }
  // never-pushed line → removed at once; pushed line → pending_remove (the worker removes only that line_ref)
  function removeBillingLine(lineId, reason) {
    if (!configured) return demoOnly();
    var bad = billId(lineId, 'line_id'); if (bad) return bad;
    return rpc('remove_billing_line', { p_line: lineId, p_reason: billText(reason) });
  }
  // → { intent, job, deduplicated } (a double click returns the same live job)
  function requestBillingPush(intentId, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = billId(intentId, 'intent_id'); if (bad) return bad;
    return idemRpc('request_billing_push', opts.idemKey, function (k) { return { p_intent: intentId, p_idem_key: k }; });
  }
  function requestBillingPull(intentId) {
    if (!configured) return demoOnly();
    var bad = billId(intentId, 'intent_id'); if (bad) return bad;
    return rpc('request_billing_pull', { p_intent: intentId });
  }
  // decision keep_remote | overwrite_remote | recreate | release (note required; fin_approve)
  function resolveBillingConflict(intentId, decision, note) {
    if (!configured) return demoOnly();
    var bad = billId(intentId, 'intent_id'); if (bad) return bad;
    return rpc('resolve_billing_conflict', { p_intent: intentId, p_decision: decision, p_note: billText(note) });
  }
  function cancelBillingIntent(intentId, reason) {
    if (!configured) return demoOnly();
    var bad = billId(intentId, 'intent_id'); if (bad) return bad;
    return rpc('cancel_billing_intent', { p_intent: intentId, p_reason: billText(reason) });
  }

  /* sync queue & review */
  // f = { status, kind, intent_id, limit ≤ 200, offset, orgId } → { items, total, counts }
  function listBillingJobs(f) { return finOrgRpc('list_billing_jobs', f); }
  // → { job, attempts[] (calls redacted by the server) }
  function getBillingJob(id) {
    if (!configured) return demoOnly();
    var bad = billId(id, 'job_id'); if (bad) return bad;
    return rpc('get_billing_job', { p_id: id });
  }
  // failed | dead → queued
  function retryBillingJob(jobId) {
    if (!configured) return demoOnly();
    var bad = billId(jobId, 'job_id'); if (bad) return bad;
    return rpc('retry_billing_job', { p_job: jobId });
  }
  // f = { branch_id, kind, orgId } → { late_charges, issued_mismatch, issued_cancelled, conflicts, unknown, failed_jobs, client_drift, client_review, item_review, counts }
  function billingReviewQueue(f) { return finOrgRpc('billing_review_queue', f); }
  // late_charge: supplementary (intentId) | dismiss · issued_mismatch: accept | credit_note_in_daftra · issued_cancelled: release_charges | dismiss
  function resolveBillingReview(id, decision, note, intentId) {
    if (!configured) return demoOnly();
    var bad = billId(id, 'id'); if (bad) return bad;
    return rpc('resolve_billing_review', { p_id: id, p_decision: decision, p_note: billText(note), p_intent: isUuid(intentId) ? intentId : null });
  }
  // → { intents[] (+ lines), eligible_charges[], review_items[], financial_status, connection:{status, mode, sync_enabled,
  //     opening_mode, provider, provider_label, ref_lookup_verified, …}, opening:{…, mode, eligible, search, check} }
  function txBilling(txId) { return txRpc('tx_billing', txId); }

  /* ------------------------------------------------------------------
     Legacy port step 7 — Daftra alignment (docs/online/LEGACY_DAFTRA_AR.md). Staff RPCs only: they write
     settings / staging rows and queue READ-ONLY or draft-only outbox jobs for the server-side worker; the
     worker RPCs (daftra_*) are never exposed. Owner decisions: no edit of an existing Daftra draft (HF5),
     products resolved by code and never created, the KSA account guard before any write, the opening
     draft and the purchase drafts are org settings (OFF).
     ------------------------------------------------------------------ */
  function dftId(id, field) { return isUuid(id) ? null : Promise.resolve(fail('MRS_INVALID', field)); }
  // OWNER ONLY (org-wide admin): p = { allow_draft_update?, allow_product_create?, purchase_drafts_enabled?,
  //   opening_mode?: 'off'|'search_only'|'on' (the automatic clearance draft after the read-only search; the legacy
  //   auto_draft_on_declaration boolean maps to on / off) }, reason required → connection (+ from)
  function setDaftraWritePolicy(p, reason, o) {
    o = o || {};
    p = Object.assign({}, p || {}); delete p.orgId;
    return billOrg(o.orgId, function (oid) { return rpc('set_daftra_write_policy', { p_org: oid, p_payload: p, p_reason: billText(reason) }); });
  }
  // OWNER ONLY: the opening mode alone ('off' | 'search_only' | 'on'), reason required → connection
  function setOpeningMode(mode, reason, o) {
    if (['off', 'search_only', 'on'].indexOf(mode) < 0) return Promise.resolve(fail('MRS_INVALID', 'opening_mode'));
    return setDaftraWritePolicy({ opening_mode: mode }, reason, o);
  }
  // OWNER ONLY: verified true stamps the reference "none" proof (needs a probe showing po_number kept); false clears it
  // → connection (+ from.ref_lookup_verified_at)
  function stampRefLookupVerified(verified, reason, o) {
    o = o || {};
    return billOrg(o.orgId, function (oid) {
      return rpc('stamp_daftra_ref_lookup_verified', { p_org: oid, p_verified: verified === true, p_reason: billText(reason) });
    });
  }
  // approver: the search found candidates and every one was rejected → the opening draft (mode on)
  // → { status: queued|blocked|exists, intent_id?, job?, search_id }
  function openingCreateAfterReview(txId, reason, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = dftId(txId, 'transaction_id'); if (bad) return bad;
    return idemRpc('opening_create_after_review', opts.idemKey, function (k) { return { p_tx: txId, p_reason: billText(reason), p_idem_key: k }; });
  }
  // finance readers: the invoice column of a list (≤ 500 ids) → [{ transaction_id, ref, status: green|yellow|grey, reason,
  //   daftra_number, intent_status, search_state }] in the given order (unreadable ids left out)
  function txInvoiceStatusBulk(ids) {
    if (!configured) return demoOnly();
    var list = (Array.isArray(ids) ? ids : []).filter(isUuid);
    if (list.length > 500) return Promise.resolve(fail('MRS_INVALID', 'transactions'));
    return rpc('tx_invoice_status_bulk', { p_tx: list });
  }
  // map = { fields: { declaration_no|declaration_date|bl|port|declaration_type|containers|goods|origin: { key, required } },
  //         port_values: { <port code>: value }, type_values: { import|export|clearance: value } } → connection
  function saveDaftraCustomFields(map, o) {
    o = o || {};
    return billOrg(o.orgId, function (oid) { return rpc('save_daftra_custom_fields', { p_org: oid, p_map: map || {} }); });
  }
  // OWNER ONLY, read-only dry run → { payload, fields, values, missing[], unmapped[], account_check, ok, would_send:false }
  function testDaftraCustomFields(txId) { return txRpc('test_daftra_custom_fields', txId); }
  // → { items:[{ item_key, service_item, link, mapped }], counts, policy }
  function listDaftraProductMap(o) { o = o || {}; return billOrg(o.orgId, function (oid) { return rpc('list_daftra_product_map', { p_org: oid }); }); }
  // the existing Daftra product code of an item key (null clears it) → item link
  function saveDaftraProductCode(itemKey, code, o) {
    o = o || {};
    return billOrg(o.orgId, function (oid) {
      return rpc('save_daftra_product_code', { p_org: oid, p_item_key: billText(itemKey), p_code: code == null || code === '' ? null : String(code) });
    });
  }
  // read-only match job; itemKeys null = every key with a configured code → run (+ job)
  function requestDaftraProductMatch(itemKeys, opts) {
    opts = opts || {};
    var p = Array.isArray(itemKeys) && itemKeys.length ? { item_keys: itemKeys.slice() } : {};
    return billOrg(opts.orgId, function (oid) {
      return idemRpc('request_daftra_product_match', opts.idemKey, function (k) { return { p_org: oid, p_payload: p, p_idem_key: k }; });
    });
  }
  // the human confirmation of a candidate (its code = the configured one without leading zeros) → item link
  function confirmDaftraProductMapping(itemKey, externalProductId, o) {
    o = o || {};
    return billOrg(o.orgId, function (oid) {
      return rpc('confirm_daftra_product_mapping', { p_org: oid, p_item_key: billText(itemKey), p_payload: { external_product_id: billText(externalProductId) } });
    });
  }
  // → { status: searching (the read-only search runs again; existing when one is running)|exists|retried, search_id?, intent_id?, job? }
  function retryDaftraOpening(txId, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = dftId(txId, 'transaction_id'); if (bad) return bad;
    return idemRpc('retry_daftra_opening', opts.idemKey, function (k) { return { p_tx: txId, p_idem_key: k }; });
  }
  // manual_in_daftra: done_in_daftra | dismiss · date_mismatch / readback_mismatch / client_mismatch: acknowledge · opening_blocked: dismiss
  function resolveDaftraReview(id, decision, note) {
    if (!configured) return demoOnly();
    var bad = dftId(id, 'id'); if (bad) return bad;
    return rpc('resolve_daftra_review', { p_id: id, p_decision: billText(decision), p_note: billText(note) });
  }
  // f = { kind, status (open), branch_id, limit, offset, orgId } → { items, total, counts }
  function listDaftraReviews(f) { return finOrgRpc('list_daftra_reviews', f); }
  // read-only paged import of the Daftra clients into staging → run (+ job)
  function requestDaftraClientImport(opts) {
    opts = opts || {};
    return billOrg(opts.orgId, function (oid) {
      return idemRpc('request_daftra_client_import', opts.idemKey, function (k) { return { p_org: oid, p_idem_key: k }; });
    });
  }
  // f = { action, status, q, limit ≤ 500, offset } → { run, rows, total, counts }
  function listDaftraClientImport(runId, f) {
    if (!configured) return demoOnly();
    var bad = dftId(runId, 'run_id'); if (bad) return bad;
    var x = Object.assign({}, f || {}); delete x.orgId;
    return rpc('list_daftra_client_import', { p_run: runId, p_filters: x });
  }
  // p = { decisions?: [{ row_id, action: create|link|skip, client_id? }], apply_safe? (true) } → run + { applied, waiting }
  function applyDaftraClientImport(runId, p, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = dftId(runId, 'run_id'); if (bad) return bad;
    var x = Object.assign({}, p || {});
    return idemRpc('apply_daftra_client_import', opts.idemKey, function (k) { return { p_run: runId, p_payload: x, p_idem_key: k }; });
  }
  // the tenant's own CSV / XLSX rows (parsed in the page): [{ client_number?, name, name_en?, vat_number?, cr_number?, phone?, email?,
  // city?, port_category? }] ≤ 2000; options = { dry_run?, file_name? } → run + { applied, waiting, dry_run }
  function importClients(rows, options, opts) {
    opts = opts || {};
    if (!Array.isArray(rows) || !rows.length) return Promise.resolve(fail('MRS_DAFTRA_IMPORT', 'empty'));
    var o = Object.assign({}, options || {});
    return billOrg(opts.orgId, function (oid) {
      return idemRpc('import_clients', opts.idemKey, function (k) { return { p_org: oid, p_rows: rows, p_options: o, p_idem_key: k }; });
    });
  }
  // p = { mode: 'number', number } | { mode: 'composite' } → { transaction_id, mode, job }
  function requestDaftraInvoiceLookup(txId, p, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = dftId(txId, 'transaction_id'); if (bad) return bad;
    var x = Object.assign({}, p || {});
    return idemRpc('request_daftra_invoice_lookup', opts.idemKey, function (k) { return { p_tx: txId, p_payload: x, p_idem_key: k }; });
  }
  // the visual confirmation: p = { confirm_number (typed again), choose_among_multiple?, note? } → { intent, candidate, job }
  function confirmInvoiceLink(candidateId, p, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = dftId(candidateId, 'candidate_id'); if (bad) return bad;
    var x = Object.assign({}, p || {});
    return idemRpc('confirm_invoice_link', opts.idemKey, function (k) { return { p_candidate: candidateId, p_payload: x, p_idem_key: k }; });
  }
  function rejectInvoiceCandidate(candidateId, note) {
    if (!configured) return demoOnly();
    var bad = dftId(candidateId, 'candidate_id'); if (bad) return bad;
    return rpc('reject_invoice_candidate', { p_candidate: candidateId, p_note: billText(note) });
  }
  // p = { restart?, page_size? ≤ 100, pages_per_job? ≤ 10 } → run (+ job, resumed)
  function requestDaftraLegacyScan(p, opts) {
    opts = opts || {};
    var x = Object.assign({}, p || {}); delete x.orgId;
    return billOrg(opts.orgId, function (oid) {
      return idemRpc('request_daftra_legacy_scan', opts.idemKey, function (k) { return { p_org: oid, p_payload: x, p_idem_key: k }; });
    });
  }
  function getDaftraRun(runId) {
    if (!configured) return demoOnly();
    var bad = dftId(runId, 'run_id'); if (bad) return bad;
    return rpc('get_daftra_run', { p_run: runId });
  }
  // on opening a transaction: read-only pulls of its stale Daftra invoices → { enqueued, jobs, reason? }
  function refreshTxDaftra(txId) { return txRpc('refresh_tx_daftra', txId); }
  // p = { q?, party_id?, trip_id? } → run (+ job); the supplier id is stored only on a unique exact match
  function requestDaftraSupplierSearch(p, opts) {
    opts = opts || {};
    var x = Object.assign({}, p || {}); delete x.orgId;
    return billOrg(opts.orgId, function (oid) {
      return idemRpc('request_daftra_supplier_search', opts.idemKey, function (k) { return { p_org: oid, p_payload: x, p_idem_key: k }; });
    });
  }
  function listDaftraSupplierLinks(o) { o = o || {}; return billOrg(o.orgId, function (oid) { return rpc('list_daftra_supplier_links', { p_org: oid }); }); }
  // review: bill_admin, reason required, audited → the link (status unlinked); frees the party / name / Daftra supplier id
  function unlinkDaftraSupplier(linkId, reason) {
    if (!configured) return demoOnly();
    var bad = dftId(linkId, 'link_id'); if (bad) return bad;
    return rpc('unlink_daftra_supplier', { p_link: linkId, p_reason: billText(reason) });
  }
  // behind the org flag purchase_drafts_enabled (OFF) → purchase draft (+ job, deduplicated)
  function requestDaftraPurchaseDraft(tripId, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = dftId(tripId, 'trip_id'); if (bad) return bad;
    return idemRpc('request_daftra_purchase_draft', opts.idemKey, function (k) { return { p_trip: tripId, p_idem_key: k }; });
  }

  /* ------------------------------------------------------------------
     App shell: global search (command palette) + dashboard counters.
     Plain RLS-scoped PostgREST reads, limited to the active org (or o.orgId).
     ------------------------------------------------------------------ */
  // ILIKE "contains" pattern with the LIKE metacharacters \ % _ escaped (Postgres' default
  // escape is the backslash). '*' is PostgREST's own wildcard alias and cannot be escaped,
  // so it is dropped. One column per query: no or() string, so , ( ) " need no quoting.
  function likeContains(s) {
    var v = String(s == null ? '' : s).replace(/\*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    return v ? '%' + v.replace(/[\\%_]/g, '\\$&') + '%' : '';
  }
  function localDay(offsetDays) {
    var d = new Date(); d.setDate(d.getDate() + (offsetDays || 0));
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  var SEARCH_TX_COLS = 'id,org_id,ref,bl_number,declaration_no,operational_status,created_at,clients(name_ar,name_en)';
  // q ≥ 2 characters. o = { limit (≤ 8 per group), orgId }.
  // → { data: { transactions: [{…row, matched, container_no?}], clients: [{…row, matched}], requests: [{…row, matched}] }, error }
  // Transactions match ref / B/L / declaration no. / container no., plus (G3) any customs declaration of any status
  // (customs_declarations, incl. cancelled / replaced numbers) and every linked B/L (bills_of_lading via
  // transaction_bls); such hits carry declaration_no + declaration_status or bl_number of the matching row.
  // Clients name (ar/en) / CR / VAT; requests ref.
  // error only when every query failed (e.g. network); a failed group is otherwise just empty.
  // G6a-11: the transactions group comes from search_records ({q, limit}); this G2 PostgREST path stays the fallback
  // while the RPC is missing (42883 / PGRST202). skipTx → the clients / requests groups only.
  function globalSearchG2(q, o, skipTx) {
    o = o || {};
    var empty = { transactions: [], clients: [], requests: [] };
    if (!configured) return demoOnly();
    var pat = likeContains(q);
    if (!pat || String(q).trim().length < 2) return Promise.resolve(ok(empty));
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 8, 1), 8);
    var oid = o.orgId || (ctxCache ? pickActiveOrg(ctxCache) : null);
    function scoped(b) { return oid ? b.eq('org_id', oid) : b; }
    // map(row) → the transaction item of a child-table hit (or null); matched = the column reported to the caller
    function by(table, cols, col, order, map, matched) {
      return online(function (c) {
        var b = scoped(c.from(table).select(cols)).ilike(col, pat);
        if (order) b = b.order(order, { ascending: false });
        return b.limit(limit);
      }).then(function (r) { r.col = matched || col; r.map = map || null; return r; });
    }
    function viaTx(extra) {
      return function (row) { return row && row.transactions ? Object.assign({}, row.transactions, extra(row)) : null; };
    }
    var groups = {
      transactions: skipTx ? [] : [by('transactions', SEARCH_TX_COLS, 'ref', 'created_at'), by('transactions', SEARCH_TX_COLS, 'bl_number', 'created_at'),
        by('transactions', SEARCH_TX_COLS, 'declaration_no', 'created_at'),
        by('containers', 'container_no,transaction_id,transactions(' + SEARCH_TX_COLS + ')', 'container_no', null,
          viaTx(function (row) { return { container_no: row.container_no }; })),
        by('customs_declarations', 'declaration_no,status,transaction_id,transactions(' + SEARCH_TX_COLS + ')', 'declaration_no', 'created_at',
          viaTx(function (row) { return { declaration_no: row.declaration_no, declaration_status: row.status }; })),
        by('transaction_bls', 'transaction_id,bills_of_lading!inner(bl_number),transactions(' + SEARCH_TX_COLS + ')', 'bills_of_lading.bl_number', null,
          viaTx(function (row) { return { bl_number: row.bills_of_lading && row.bills_of_lading.bl_number }; }), 'bl_number')],
      clients: ['name_ar', 'name_en', 'cr_number', 'vat_number'].map(function (col) {
        return by('clients', 'id,org_id,client_type,name_ar,name_en,cr_number,vat_number,is_active', col, null);
      }),
      requests: [by('service_requests', 'id,org_id,ref,status,full_name,company,created_at', 'ref', 'created_at')]
    };
    var names = Object.keys(groups), jobs = [], total = 0, failed = [];
    names.forEach(function (g) { groups[g].forEach(function (p) { jobs.push(p); total++; }); });
    return Promise.all(jobs).then(function (res) {
      var data = {}, i = 0;
      names.forEach(function (g) {
        var seen = {}, out = [];
        groups[g].forEach(function () {
          var r = res[i++];
          if (r.error) { failed.push(r.error); return; }
          (r.data || []).forEach(function (row) {
            var item = r.map ? r.map(row) : row;   // container / declaration / B/L hit → its transaction
            if (!item || !item.id || seen[item.id] || out.length >= limit) return;
            seen[item.id] = true;
            out.push(Object.assign({}, item, { matched: r.col }));
          });
        });
        data[g] = out;
      });
      if (failed.length === total) return { data: null, error: failed[0] };
      return ok(data);
    }, function (e) { return { data: null, error: normalizeError(e) }; });
  }
  // a function that is not deployed yet (G6a migration not applied): Postgres 42883 / PostgREST PGRST202
  function rpcMissing(err) {
    var raw = err && (err.raw || err);
    var code = raw && raw.code ? String(raw.code) : '';
    return code === '42883' || code === 'PGRST202' || /could not find the function/i.test(String((raw && raw.message) || ''));
  }
  // search_records item → the palette's G2 row shape ({id, org_id, ref, bl_number, declaration_no, operational_status,
  // created_at, clients:{name_ar, name_en}, matched: column, container_no? | declaration_status?})
  function searchItemToRow(it, oid) {
    var m = Array.isArray(it.matched) ? it.matched : [];
    var pick = null, declStatus = null;
    m.forEach(function (x) {
      if (!x || typeof x !== 'object') return;
      if (x.field === 'declaration_status') { declStatus = x.value; return; }
      if (!pick && (x.field === 'container_no' || x.field === 'declaration_no' || x.field === 'bl_number')) pick = x;
    });
    var row = { id: it.id, org_id: it.org_id || oid || null, ref: it.ref, bl_number: it.bl_number || null, declaration_no: it.declaration_no || null,
      operational_status: it.operational_status, created_at: it.created_at,
      clients: { name_ar: it.client_name || null, name_en: it.client_name_en || null }, matched: pick ? pick.field : 'ref' };
    if (pick && pick.field === 'container_no') row.container_no = pick.value;
    if (pick && pick.field === 'bl_number') row.bl_number = pick.value;
    if (pick && pick.field === 'declaration_no') { row.declaration_no = pick.value; row.declaration_status = pick.status || declStatus || null; }
    return row;
  }
  function globalSearch(q, o) {
    o = o || {};
    if (!configured) return demoOnly();
    var trimmed = String(q == null ? '' : q).replace(/\s+/g, ' ').trim();
    if (trimmed.length < 2 || !likeContains(q)) return Promise.resolve(ok({ transactions: [], clients: [], requests: [] }));
    var limit = Math.min(Math.max(parseInt(o.limit, 10) || 8, 1), 8);
    var cached = o.orgId || (ctxCache ? pickActiveOrg(ctxCache) : null);
    var pick = cached ? Promise.resolve(ok(cached)) : orgId();
    return pick.then(function (r) {
      if (r.error || !r.data) return globalSearchG2(q, o);
      var oid = r.data;
      return Promise.all([
        rpc('search_records', { p_org: oid, p_filters: { q: trimmed.slice(0, 80), limit: limit } }),
        globalSearchG2(q, Object.assign({}, o, { orgId: oid }), true)
      ]).then(function (res) {
        var sr = res[0], rest = res[1];
        if (sr.error && rpcMissing(sr.error)) return globalSearchG2(q, Object.assign({}, o, { orgId: oid }));
        if (sr.error && rest.error) return { data: null, error: sr.error };
        var data = rest.data ? { clients: rest.data.clients || [], requests: rest.data.requests || [] } : { clients: [], requests: [] };
        var items = sr.error ? [] : ((sr.data && Array.isArray(sr.data.items)) ? sr.data.items : []);
        var seen = {};
        data.transactions = items.filter(function (it) {
          if (!it || !isUuid(it.id) || seen[it.id]) return false;
          seen[it.id] = true; return true;
        }).slice(0, limit).map(function (it) { return searchItemToRow(it, oid); });
        return ok(data);
      });
    }, function (e) { return { data: null, error: normalizeError(e) }; });
  }

  /* ------------------------------------------------------------------
     G6a — advanced search, role dashboards, reports & export log, portal readers
     (docs/online/G6A_SPEC.md §8). Every reader is an RLS-scoped / guarded RPC
     with p_org = the active org (or f.orgId) and p_filters = the remaining keys
     (null / '' / empty arrays dropped, strings trimmed, limit / offset clamped).
     The server filters by org, branch scope and role; the UI never does.
     ------------------------------------------------------------------ */
  function rptFilters(f, maxLimit) {
    var out = {};
    Object.keys(f || {}).forEach(function (k) {
      var v = f[k];
      if (k === 'orgId' || v == null || typeof v === 'function') return;
      if (Array.isArray(v)) { v = v.filter(function (x) { return x != null && x !== ''; }); if (!v.length) return; }
      else if (typeof v === 'string') { v = v.trim(); if (v === '') return; }
      else if (typeof v === 'object') return;
      out[k] = v;
    });
    if (maxLimit) {
      if (out.limit != null) out.limit = Math.max(1, Math.min(maxLimit, parseInt(out.limit, 10) || maxLimit));
      if (out.offset != null) out.offset = Math.max(0, Math.min(1000000, parseInt(out.offset, 10) || 0));
    } else { delete out.limit; delete out.offset; }
    return out;
  }
  function rptRpc(name, f, maxLimit) {
    f = f || {};
    return inActiveOrg(f.orgId, function (oid) { return rpc(name, { p_org: oid, p_filters: rptFilters(f, maxLimit) }); });
  }
  function searchRecords(f) { return rptRpc('search_records', f, 100); }
  function dashOps(f) { return rptRpc('dash_ops', f, 0); }
  function dashFinance(f) { return rptRpc('dash_finance', f, 0); }
  function dashManagement(f) { return rptRpc('dash_management', f, 0); }
  function reportTransactions(f) { return rptRpc('report_transactions', f, 500); }
  function reportContainers(f) { return rptRpc('report_containers', f, 500); }
  // 20261201000100: f.party_type accepts 'unset' (trips without a party type) beside supplier / company / direct; items + client_name,
  // party_type, transport_order_no (the trip's), tx_transport_order_no / tx_transport_order_date (the transaction's TASTO order),
  // driver_phone, declaration_no, client_id; totals.transport_value = { currency: Σ cost } (include_finance only, else {})
  function reportTrips(f) { return rptRpc('report_trips', f, 500); }
  function listReportExports(f) { return rptRpc('list_report_exports', f, 200); }
  // p = { report, format, filters, row_count } — only these keys travel (never rows or totals); the filters are the
  // report's own filter object without limit / offset / empty values (G6a-9: the server stores who / what / how many)
  var EXPORT_REPORTS = ['search', 'transactions', 'containers', 'trips', 'margins', 'costs', 'fasah_sheet',
    'movements', 'payments', 'tx_followup', 'fasah_recon', 'tx_fees', 'transport_sheet'], EXPORT_FORMATS = ['xlsx', 'csv', 'print'];
  function logReportExport(p) {
    p = p || {};
    if (!configured) return demoOnly();
    if (EXPORT_REPORTS.indexOf(p.report) === -1) return Promise.resolve(fail('MRS_INVALID', 'report'));
    if (EXPORT_FORMATS.indexOf(p.format) === -1) return Promise.resolve(fail('MRS_INVALID', 'format'));
    var n = Number(p.row_count);
    if (!isFinite(n) || n < 0 || Math.floor(n) !== n) return Promise.resolve(fail('MRS_INVALID', 'export_rows'));
    var filters = rptFilters(p.filters && typeof p.filters === 'object' && !Array.isArray(p.filters) ? p.filters : {}, 0);
    var orgPick = p.orgId || (p.filters && p.filters.orgId) || null;
    return inActiveOrg(orgPick, function (oid) {
      return rpc('log_report_export', { p_org: oid, p_payload: { report: p.report, format: p.format, filters: filters, row_count: n } });
    });
  }
  // portal (client): plain RLS read of the client's containers — only the fixed portal columns (G6a-14)
  var PORTAL_CONTAINER_COLS = 'id,transaction_id,container_no,container_type,operational_state,return_status,return_deadline,returned_at,transactions(ref)';
  function listMyContainers(o) {
    o = o || {};
    return online(function (c) {
      var b = c.from('containers').select(PORTAL_CONTAINER_COLS);
      if (o.openOnly) b = b.in('return_status', DASH_OPEN_RETURN);
      return b.order('return_deadline', { ascending: true, nullsFirst: false }).order('container_no', { ascending: true }).limit(500);
    });
  }
  // portal (client): issued Daftra invoices of the client's own transactions (G6a-1); txId optional
  function portalInvoices(txId) {
    if (!configured) return demoOnly();
    if (txId != null && txId !== '' && !isUuid(txId)) return Promise.resolve(fail('MRS_INVALID', 'transaction'));
    return rpc('portal_invoices', { p_tx: txId ? String(txId) : null });
  }

  /* ------------------------------------------------------------------
     Legacy step 8 — reports, dashboards, alerts (docs/online/LEGACY_REPORTS_AR.md, 20261124000100).
     Readers take the active org (or f.orgId) as p_org and the remaining keys as p_filters (empty values dropped, limit /
     offset clamped); the server scopes by org, branch and role. Nothing here writes business data.
     ------------------------------------------------------------------ */
  // KPI tiles: {total, open, cancelled, by_status, declaration_stages, by_declaration_status, no_declaration, drafts, appointments_today,
  // transported_containers, attention, daftra | null, today, branch_id, generated_at}; f = {branch_id}
  function dashTxCounts(f) { return rptRpc('dash_tx_counts', f, 0); }
  // attention of the SAME filtered set as reportTransactions(f) (banner, «المتأخرة فقط», follow-up export); limit / offset ignored
  function txAttention(f) { return rptRpc('tx_attention', f, 0); }
  // appointments & transport (one row per movement); amounts only with trip finance at the row's branch
  function reportMovements(f) { return rptRpc('report_movements', f, 500); }
  // payments register report (finance readers only)
  function reportPayments(f) { return rptRpc('report_payments', f, 500); }
  // monthly Fasah reconciliation, system side: nos = declaration numbers read from the files (≤ 20000), scopes = [{port_code,
  // month 'YYYY-MM'}] (≤ 100); o = {orgId}
  function reportFasahScope(nos, scopes, o) {
    o = o || {};
    if (!configured) return demoOnly();
    var list = (Array.isArray(nos) ? nos : []).map(function (x) { return x == null ? '' : String(x).trim(); }).filter(function (x) { return x !== ''; });
    if (list.length > 20000) return Promise.resolve(fail('MRS_TOO_LONG', 'nos'));
    var sc = (Array.isArray(scopes) ? scopes : []).filter(function (x) { return x && x.port_code && x.month; })
      .map(function (x) { return { port_code: String(x.port_code).trim().toUpperCase(), month: String(x.month).trim() }; });
    if (sc.length > 100) return Promise.resolve(fail('MRS_INVALID', 'scopes'));
    return inActiveOrg(o.orgId, function (oid) { return rpc('report_fasah_scope', { p_org: oid, p_nos: list, p_scopes: sc }); });
  }
  // aging rules: {rules, defaults, overrides, email_otp_login, can_edit}
  function getStatusAgingRules(o) {
    o = o || {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('get_status_aging_rules', { p_org: oid }); });
  }
  // owner only (org-wide admin, aal2): rules = {status | 'appointment_not_updated': {warning_hours, critical_hours} | null}, reason required
  function setStatusAgingRules(rules, reason, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    var r = rules && typeof rules === 'object' && !Array.isArray(rules) ? rules : {};
    return inActiveOrg(o.orgId, function (oid) { return rpc('set_status_aging_rules', { p_org: oid, p_rules: r, p_reason: String(reason).trim() }); });
  }
  // owner only: allow / forbid the e-mail code login for the org (OFF by default)
  function setEmailOtpLogin(enabled, reason, o) {
    o = o || {};
    if (!configured) return demoOnly();
    if (!reason || !String(reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    return inActiveOrg(o.orgId, function (oid) { return rpc('set_email_otp_login', { p_org: oid, p_enabled: !!enabled, p_reason: String(reason).trim() }); });
  }
  // about THIS session: {otp_session, allowed, reason, aal, mfa_pending} — after an e-mail code login, sign out when !allowed
  function otpSessionCheck() {
    if (!configured) return demoOnly();
    return rpc('otp_session_check', {});
  }
  // the sign-in method of a session from its access token's amr claim: true for an e-mail proof session — a code, a magic
  // link, and (GoTrue implicit flow) a password-reset / sign-up / invite confirmation link alike
  function sessionUsedOtp(session) {
    var c = jwtClaims(session), amr = c && c.amr;
    return Array.isArray(amr) && amr.some(function (x) { var m = x && typeof x === 'object' ? x.method : x; return m === 'otp' || m === 'magiclink' || m === 'email'; });
  }
  // every app page (app-shell.js) and the login page: a session opened by the CODE FORM of this site (verifyEmailOtp marker)
  // must be allowed by BOTH the platform switch (MARSA_CONFIG.emailOtpLogin === true) and otp_session_check() (staff membership
  // + every org enabled). Fails closed: an error of the check blocks it too.
  // An e-mail LINK session (reset / confirmation) carries the same amr 'otp' and is NOT gated: the server cannot tell the two
  // apart, and an e-mail proof is what a password reset already accepts, so the switches are a policy of this site's login
  // form, not a server boundary — the boundary is MFA (aal2 for the gated roles, enforced by RLS), unchanged by any e-mail session.
  // → {data: {allowed, reason, otp_session, mfa_pending}, error: null}
  function otpGate() {
    if (!configured) return Promise.resolve(ok({ allowed: true, reason: 'demo', otp_session: false }));
    return getSession().then(function (s) {
      if (s.error || !s.data || !sessionUsedOtp(s.data)) return ok({ allowed: true, reason: 'password', otp_session: false });
      if (!sessionFromOtpForm(s.data)) return ok({ allowed: true, reason: 'email_link', otp_session: false });
      if (cfg.emailOtpLogin !== true) return ok({ allowed: false, reason: 'platform_disabled', otp_session: true });
      return otpSessionCheck().then(function (r) {
        if (r.error || !r.data) return ok({ allowed: false, reason: 'check_failed', otp_session: true });
        return ok(r.data);
      });
    });
  }
  // operations log with business labels and the field diff (admin / supervisor): f = {transaction_id, table_name, row_id, actor, from,
  // to, limit ≤ 200, before_id}
  function auditTrail(f) {
    f = Object.assign({}, f || {});
    var before = f.before_id; delete f.before_id;
    return inActiveOrg(f.orgId, function (oid) {
      var pf = rptFilters(f, 200);
      if (before != null && before !== '') pf.before_id = String(before);
      return rpc('audit_trail', { p_org: oid, p_filters: pf });
    });
  }


  /* ------------------------------------------------------------------
     Legacy step 9 — legacy data migration (docs/online/LEGACY_IMPORT_AR.md, 20261125000100). A one-off import of the tenant's own
     legacy Google Sheets export (read in the browser with xlsx-lite / CSV, mapped to the field keys of legacyImportDictionary()).
     OWNER ONLY (org-wide admin, aal2): every call is refused for anyone else. The server validates, commits in chunks (resumable,
     idempotent), never approves or verifies anything, and voids a run only when nothing it created changed afterwards.
     ------------------------------------------------------------------ */
  var LI_ENTITIES = ['customers', 'aliases', 'drivers', 'transactions', 'containers', 'movements', 'payments', 'custody'];
  function liRun(runId) { return String(runId == null ? '' : runId); }
  // {version, entities [{entity, order, sheets[], fields [{key, required, headers[]}]}], limits, labels {li_entity, li_run_status,
  // li_row_status, li_message: {code: {ar, en}}}, defaults}
  function legacyImportDictionary() {
    if (!configured) return demoOnly();
    return rpc('legacy_import_dictionary', {});
  }
  // p = {branch_id?, entities[], files [{name, sha256 (hex), size, sheets[]}] ≤ 20, mapping?, options?, reason}; o = {orgId, idemKey}
  function legacyImportCreateRun(p, o) {
    o = o || {};
    var x = Object.assign({}, p || {}); var org = x.orgId || o.orgId; delete x.orgId;
    if (!x.reason || !String(x.reason).trim()) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    if (Array.isArray(x.files) && x.files.length > 20) return Promise.resolve(fail('MRS_LI_LIMIT', 'files'));
    x.reason = String(x.reason).trim();
    return inActiveOrg(org, function (oid) {
      return idemRpc('legacy_import_create_run', o.idemKey, function (k) { return { p_org: oid, p_payload: x, p_idem_key: k }; });
    });
  }
  // p = {branch_id?, mapping? {ports|service_items|clients|branches: {legacy text: code / id}}, options? {default_funding_source,
  // default_paying_account, default_movement_type, daftra_invoice_prefix}} — every row goes back to pending (validate again)
  function legacyImportSetOptions(runId, p) {
    if (!configured) return demoOnly();
    return rpc('legacy_import_set_options', { p_run: liRun(runId), p_payload: p || {} });
  }
  // one chunk of one sheet: rows = [{row_no, data {field key: value}}] (≤ 500; values string / number / boolean / null);
  // o.replace = true on the first chunk of a sheet: the rows staged before under that sheet label are removed first (a corrected file)
  function legacyImportStage(runId, entity, sheet, rows, o) {
    if (!configured) return demoOnly();
    if (LI_ENTITIES.indexOf(entity) < 0) return Promise.resolve(fail('MRS_INVALID', 'entity'));
    var list = Array.isArray(rows) ? rows : [];
    if (list.length > 500) return Promise.resolve(fail('MRS_LI_LIMIT', 'rows_per_call'));
    var p = { entity: entity, sheet: String(sheet || '').slice(0, 120), rows: list };
    if (o && o.replace) p.replace = true;
    return rpc('legacy_import_stage', { p_run: liRun(runId), p_payload: p });
  }
  // one validation chunk → {done, processed, run}; call again while !done
  function legacyImportValidate(runId, o) {
    if (!configured) return demoOnly();
    o = o || {};
    return rpc('legacy_import_validate', { p_run: liRun(runId), p_payload: o.limit ? { limit: Math.min(500, Math.max(1, +o.limit || 500)) } : {} });
  }
  // one commit chunk → {done, committed, failed, run}; the first call needs o.confirm = true; call again while !done (a retry after
  // a timeout is safe: committed rows are never written twice)
  function legacyImportCommit(runId, o) {
    if (!configured) return demoOnly();
    o = o || {};
    var p = {};
    if (o.limit) p.limit = Math.min(200, Math.max(1, +o.limit || 200));
    if (o.confirm) p.confirm = true;
    return rpc('legacy_import_commit', { p_run: liRun(runId), p_payload: p });
  }
  // void (reason required); o.dryRun → {blockers {total, items [{table, id, reason, label}]}} without changing anything; otherwise one
  // chunk (o.limit ≤ 500 rows) → {done, rows, voided {table: n}, kept_containers, run}: call again while !done (status voiding)
  function legacyImportVoid(runId, reason, o) {
    if (!configured) return demoOnly();
    o = o || {};
    if (!reason || String(reason).trim().length < 3) return Promise.resolve(fail('MRS_NOTE_REQUIRED', 'reason'));
    var p = o.dryRun ? { dry_run: true } : {};
    if (!o.dryRun && o.limit) p.limit = Math.min(500, Math.max(1, +o.limit || 200));
    return rpc('legacy_import_void', { p_run: liRun(runId), p_reason: String(reason).trim(), p_payload: p });
  }
  function legacyImportGetRun(runId) {
    if (!configured) return demoOnly();
    return rpc('legacy_import_get_run', { p_run: liRun(runId) });
  }
  // f = {orgId, limit ≤ 100, offset}
  function legacyImportListRuns(f) {
    f = Object.assign({}, f || {});
    var org = f.orgId; delete f.orgId;
    return inActiveOrg(org, function (oid) {
      var p = {};
      if (f.limit != null) p.limit = Math.min(100, Math.max(1, +f.limit || 50));
      if (f.offset != null) p.offset = Math.max(0, +f.offset || 0);
      return rpc('legacy_import_list_runs', { p_org: oid, p_filters: p });
    });
  }
  // f = {entity, status (one or array), q, limit ≤ 500, offset}
  function legacyImportListRows(runId, f) {
    if (!configured) return demoOnly();
    f = f || {};
    var p = {};
    ['entity', 'status', 'q'].forEach(function (k) { if (f[k] != null && f[k] !== '' && !(Array.isArray(f[k]) && !f[k].length)) p[k] = f[k]; });
    if (f.limit != null) p.limit = Math.min(500, Math.max(1, +f.limit || 100));
    if (f.offset != null) p.offset = Math.max(0, +f.offset || 0);
    return rpc('legacy_import_list_rows', { p_run: liRun(runId), p_filters: p });
  }
  // the owner leaves rows out (skip = true) or takes them back (false); ≤ 500 ids; the run goes back to staged
  function legacyImportSkipRows(runId, rowIds, skip) {
    if (!configured) return demoOnly();
    var ids = (Array.isArray(rowIds) ? rowIds : []).map(String);
    if (!ids.length) return Promise.resolve(fail('MRS_REQUIRED', 'row_ids'));
    if (ids.length > 500) return Promise.resolve(fail('MRS_LI_LIMIT', 'rows_per_call'));
    return rpc('legacy_import_skip_rows', { p_run: liRun(runId), p_payload: { row_ids: ids, skip: !!skip } });
  }
  // after the commit: queue the step-7 read-only invoice lookups (RHK- numbers) + the legacy scan → {lookups_queued,
  // lookups_deduplicated, scan, run}; o = {idemKey}
  function legacyImportQueueDaftra(runId, o) {
    o = o || {};
    return idemRpc('legacy_import_queue_daftra', o.idemKey, function (k) { return { p_run: liRun(runId), p_idem_key: k }; });
  }
  // the Daftra invoice candidates of the run's transactions (confirm with confirmInvoiceLink / reject with rejectInvoiceCandidate)
  function legacyImportDaftraCandidates(runId, f) {
    if (!configured) return demoOnly();
    f = f || {};
    return rpc('legacy_import_daftra_candidates', { p_run: liRun(runId), p_filters: f.state ? { state: f.state } : {} });
  }

  /* ------------------------------------------------------------------
     G6b — official channels, unified inbox, matching & approved replies
     (docs/online/G6B_SPEC.md "Front end → MarsaApi"). Staff RPCs only: the
     service RPCs (msg_ingest_messages, msg_record_delivery, msg_claim_jobs,
     msg_complete_job, msg_renew_lease, msg_schedule, msg_mock_load,
     msg_mock_save) are NEVER exposed here. No mailbox / WhatsApp credential
     ever reaches the browser; channels hold mode + status only. Approval and
     send are two separate calls (decideMsgReply, then sendMsgReply by a send
     role); the server decides every gate. Org-level calls take the active org
     (or f.orgId / opts.orgId) as p_org. A malformed id never reaches the server.
     Message bodies / subjects / addresses returned here are untrusted DATA:
     callers render them with textContent only.
     ------------------------------------------------------------------ */
  function msgId(id, field) { return isUuid(id) ? null : Promise.resolve(fail('MRS_INVALID', field)); }
  function msgText(v) { return v == null ? null : String(v); }
  // payload copy: orgId / idempotencyKey / functions / undefined never travel; null stays (explicit clear)
  function msgPayload(p) {
    var out = {};
    Object.keys(p && typeof p === 'object' && !Array.isArray(p) ? p : {}).forEach(function (k) {
      var v = p[k];
      if (k === 'orgId' || k === 'idempotencyKey' || v === undefined || typeof v === 'function') return;
      out[k] = v;
    });
    return out;
  }
  function msgOrgRpc(name, o) { o = o || {}; return inActiveOrg(o.orgId, function (oid) { return rpc(name, { p_org: oid }); }); }
  function msgListRpc(name, f, maxLimit) { return rptRpc(name, f, maxLimit); }
  function msgOrgPayload(name, p, o) {
    o = o || {};
    var org = o.orgId || (p && p.orgId) || null;
    return inActiveOrg(org, function (oid) { return rpc(name, { p_org: oid, p_payload: msgPayload(p) }); });
  }
  function msgOrgIdem(name, p, opts) {
    opts = opts || {};
    var org = opts.orgId || (p && p.orgId) || null;
    var payload = msgPayload(p);
    return inActiveOrg(org, function (oid) {
      return idemRpc(name, opts.idemKey || (p && p.idempotencyKey), function (k) { return { p_org: oid, p_payload: payload, p_idem_key: k }; });
    });
  }
  function msgCall(name, idField, id, args) {
    if (!configured) return demoOnly();
    var bad = msgId(id, idField); if (bad) return bad;
    return rpc(name, args);
  }
  function msgDecision(d, allowed) { return allowed.indexOf(d) === -1 ? Promise.resolve(fail('MRS_INVALID', 'decision')) : null; }

  /* settings & channels (msg_admin writes; msg_read reads) */
  // → { settings (or defaults, exists:false) }
  function getMsgSettings(o) { return msgOrgRpc('get_msg_settings', o); }
  // p = { ai_provider: 'rule_mock'|'llm_pending', ai_monthly_budget_usd, auto_link_enabled, retention_days, violation_repeat_days,
  //       default_lang, signature_ar, signature_en }  (require_four_eyes / purge_enabled are fixed in v1)
  function saveMsgSettings(p, o) { return msgOrgPayload('save_msg_settings', p, o); }
  // → { items:[channel + counts{threads_open, jobs_by_status}], mock }
  function listMsgChannels(o) { return msgOrgRpc('list_msg_channels', o); }
  // p = { id?, kind, name, address, default_branch_id, mode: 'mock'|'live_pending', ingest_enabled, send_enabled, provider_terms_ack } — no secret field exists
  function saveMsgChannel(p, opts) { return msgOrgIdem('save_msg_channel', p, opts); }
  function requestMsgChannelProbe(channelId, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = msgId(channelId, 'channel_id'); if (bad) return bad;
    return idemRpc('request_msg_channel_probe', opts.idemKey, function (k) { return { p_channel: channelId, p_idem_key: k }; });
  }
  // f = { status, kind, channel_id, limit ≤ 200, offset, orgId } → { items, total, counts }
  function listMsgJobs(f) { return msgListRpc('list_msg_jobs', f, 200); }
  // failed | dead → queued (refused for send jobs: retryMsgSend)
  function retryMsgJob(jobId) { return msgCall('retry_msg_job', 'job_id', jobId, { p_job: jobId }); }
  // → { retention_days, older_than, messages, attachments, threads } (counts only; no purge exists)
  function msgRetentionPreview(o) { return msgOrgRpc('msg_retention_preview', o); }
  // f = { from, to, orgId } → { runs, by_provider, budget_usd, month_to_date_usd }
  function msgAiUsage(f) { return msgListRpc('msg_ai_usage', f, 0); }

  /* contacts directory — «العنوان ليس تفويضًا» */
  // f = { q, entity_type, client_id, party_id, verified, limit ≤ 200, offset, orgId } → { items, total }
  function listMsgContacts(f) { return msgListRpc('list_msg_contacts', f, 200); }
  // → { contact, addresses, authorizations, recent_threads }
  function getMsgContact(id) { return msgCall('get_msg_contact', 'contact', id, { p_id: id }); }
  // p = { id?, display_name, entity_type, client_id, party_id, role_label, lang, notes, is_active }
  function saveMsgContact(p, opts) { return msgOrgIdem('save_msg_contact', p, opts); }
  // p = { kind: 'email'|'whatsapp', address }
  function addMsgContactAddress(contactId, p, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = msgId(contactId, 'contact'); if (bad) return bad;
    var payload = msgPayload(p);
    return idemRpc('add_msg_contact_address', opts.idemKey, function (k) { return { p_contact: contactId, p_payload: payload, p_idem_key: k }; });
  }
  function retireMsgContactAddress(addressId, reason) {
    return msgCall('retire_msg_contact_address', 'address', addressId, { p_address: addressId, p_reason: msgText(reason) });
  }
  // method callback | known_domain | in_person | signed_document | provider_verified; note required
  function verifyMsgContactAddress(addressId, method, note) {
    return msgCall('verify_msg_contact_address', 'address', addressId, { p_address: addressId, p_method: msgText(method), p_note: msgText(note) });
  }
  // p = { scope_type: 'client'|'party'|'transaction', client_id | party_id | transaction_id, may_receive_kinds[], may_discuss[], valid_from, valid_until }
  function grantMsgAuthorization(contactId, p, note) {
    return msgCall('grant_msg_authorization', 'contact', contactId, { p_contact: contactId, p_payload: msgPayload(p), p_note: msgText(note) });
  }
  function revokeMsgAuthorization(id, reason) { return msgCall('revoke_msg_authorization', 'id', id, { p_id: id, p_reason: msgText(reason) }); }

  /* unified inbox (thread scope = org + branch, decided by the server) */
  // f = { box: all|mine|unassigned|review|approval|sent, status, priority, category, channel_id, branch_id, owner_id, match_status,
  //       transaction_id, risk, q, from, to, limit ≤ 100, offset, orgId } → { items, total, counts:{by_box, by_status, by_priority} }
  function listMsgThreads(f) { return msgListRpc('list_msg_threads', f, 100); }
  // → { thread, messages, links, candidates, replies, suggestions, can } (marks inbound read for the caller)
  function getMsgThread(id) { return msgCall('get_msg_thread', 'thread', id, { p_id: id }); }
  // p = { status, priority, owner_id, due_at, branch_id } (only the keys given change)
  function updateMsgThread(id, p) { return msgCall('update_msg_thread', 'thread', id, { p_id: id, p_payload: msgPayload(p) }); }
  function linkMsgThread(threadId, txId, note) {
    if (!configured) return demoOnly();
    var bad = msgId(threadId, 'thread') || msgId(txId, 'transaction_id'); if (bad) return bad;
    return rpc('link_msg_thread', { p_thread: threadId, p_tx: txId, p_note: msgText(note) });
  }
  function unlinkMsgThread(threadId, reason) { return msgCall('unlink_msg_thread', 'thread', threadId, { p_thread: threadId, p_reason: msgText(reason) }); }
  function markMsgNotRelated(threadId, reason) { return msgCall('mark_msg_not_related', 'thread', threadId, { p_thread: threadId, p_reason: msgText(reason) }); }
  // decision confirm | correct (value) | reject
  function reviewMsgExtraction(id, decision, value, note) {
    if (!configured) return demoOnly();
    var bad = msgId(id, 'extraction') || msgDecision(decision, ['confirm', 'correct', 'reject']); if (bad) return bad;
    return rpc('review_msg_extraction', { p_id: id, p_decision: decision, p_value: msgText(value), p_note: msgText(note) });
  }
  function correctMsgClassification(messageId, category, note) {
    return msgCall('correct_msg_classification', 'message_id', messageId, { p_message: messageId, p_category: msgText(category), p_note: msgText(note) });
  }
  // p = { owner_id, set_due } (due_at is copied only from a spanned deadline)
  function acceptMsgSummary(summaryId, p) { return msgCall('accept_msg_summary', 'summary_id', summaryId, { p_summary: summaryId, p_payload: msgPayload(p) }); }
  // → { threads:[…], counts } (transaction-detail section)
  function txMessages(txId) { return txRpc('tx_messages', txId); }
  // signed URL of an inbound attachment in the private 'messages' bucket — only once the worker stored the bytes
  function msgAttachmentUrl(att, seconds) {
    if (!configured) return demoOnly();
    var a = att && typeof att === 'object' ? att : null;
    if (!a || a.storage_status !== 'stored') return Promise.resolve(fail('MRS_BAD_TRANSITION', 'attachment_not_stored'));
    var p = a.storage_path;
    if (typeof p !== 'string' || !/^[0-9a-f-]{36}\//i.test(p) || p.indexOf('..') !== -1 || (a.storage_bucket && a.storage_bucket !== 'messages')) {
      return Promise.resolve(fail('MRS_INVALID', 'storage_path'));
    }
    var secs = Math.max(30, Math.min(600, parseInt(seconds, 10) || 120));
    return online(function (c) { return c.storage.from('messages').createSignedUrl(p, secs); }).then(function (r) {
      if (r.error) return r;
      var u = r.data && r.data.signedUrl, base = '';
      try { base = new URL(cfg.supabaseUrl).origin; if (new URL(u, base).origin !== base) u = null; } catch (e) { u = null; }
      return u ? ok(u) : fail('MRS_INVALID', 'signed_url');
    });
  }

  /* replies: draft → submit → approve (msg_approve + level, four-eyes) → send (msg_send) */
  // p = { template_key, lang, reply_to_message_id } → { job, reply? } (a draft job; no reply is created automatically)
  function requestMsgDraft(threadId, p, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = msgId(threadId, 'thread'); if (bad) return bad;
    var payload = msgPayload(p);
    return idemRpc('request_msg_draft', opts.idemKey, function (k) { return { p_thread: threadId, p_payload: payload, p_idem_key: k }; });
  }
  // replyId null → a new reply; p = { thread_id, reply_to_message_id, lang, subject, body_text, to[], cc[] } → reply + version
  function saveMsgReply(replyId, p, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var rid = replyId == null || replyId === '' ? null : replyId;
    if (rid !== null) { var bad = msgId(rid, 'reply'); if (bad) return bad; }
    var payload = msgPayload(p);
    return idemRpc('save_msg_reply', opts.idemKey, function (k) { return { p_reply: rid, p_payload: payload, p_idem_key: k }; });
  }
  // → { items:[{document_id, kind, classification, name, sensitive, suggested_for, can_share, reasons[]}] } — nothing is attached
  function msgAttachmentSuggestions(replyId) { return msgCall('msg_attachment_suggestions', 'reply', replyId, { p_reply: replyId }); }
  // exactly these documents (≤ 10; [] clears); a document the recipients may not receive is refused by the server
  function setMsgReplyAttachments(replyId, documentIds) {
    if (!configured) return demoOnly();
    var bad = msgId(replyId, 'reply'); if (bad) return bad;
    if (!Array.isArray(documentIds) || !documentIds.every(isUuid)) return Promise.resolve(fail('MRS_INVALID', 'document_ids'));
    if (documentIds.length > 10) return Promise.resolve(fail('MRS_TOO_LONG', 'document_ids'));
    var ids = documentIds.filter(function (x, i, a) { return a.indexOf(x) === i; });
    return rpc('set_msg_reply_attachments', { p_reply: replyId, p_document_ids: ids });
  }
  function submitMsgReply(replyId) { return msgCall('submit_msg_reply', 'reply', replyId, { p_reply: replyId }); }
  function cancelMsgReply(replyId, reason) { return msgCall('cancel_msg_reply', 'reply', replyId, { p_reply: replyId, p_reason: msgText(reason) }); }
  // decision approve | reject (note required for reject and for a sensitive ack); versionId = the version shown to the approver
  function decideMsgReply(replyId, versionId, decision, note, sensitiveAck) {
    if (!configured) return demoOnly();
    var bad = msgId(replyId, 'reply') || msgId(versionId, 'version_id') || msgDecision(decision, ['approve', 'reject']); if (bad) return bad;
    return rpc('decide_msg_reply', { p_reply: replyId, p_version: versionId, p_decision: decision, p_note: msgText(note), p_sensitive_ack: sensitiveAck === true });
  }
  // → { outbound, job, deduplicated } — one outbound per approved version (a double click returns the same row)
  function sendMsgReply(replyId, opts) {
    if (!configured) return demoOnly();
    opts = opts || {};
    var bad = msgId(replyId, 'reply'); if (bad) return bad;
    return idemRpc('send_msg_reply', opts.idemKey, function (k) { return { p_reply: replyId, p_idem_key: k }; });
  }
  // failed (last attempt applied:'no') → queued, same provider request id
  function retryMsgSend(outboundId) { return msgCall('retry_msg_send', 'outbound_id', outboundId, { p_outbound: outboundId }); }
  // decision confirmed_sent | confirmed_not_sent; note required
  function resolveMsgSendUnknown(outboundId, decision, note) {
    if (!configured) return demoOnly();
    var bad = msgId(outboundId, 'outbound_id') || msgDecision(decision, ['confirmed_sent', 'confirmed_not_sent']); if (bad) return bad;
    return rpc('resolve_msg_send_unknown', { p_outbound: outboundId, p_decision: decision, p_note: msgText(note) });
  }

  /* library: instructions, templates, auto-reply policies (disabled in v1) */
  function listMsgInstructions(f) { return msgListRpc('list_msg_instructions', f, 200); }
  function saveMsgInstruction(p, opts) { return msgOrgIdem('save_msg_instruction', p, opts); }
  function reviewMsgInstruction(id, decision, note) {
    if (!configured) return demoOnly();
    var bad = msgId(id, 'id') || msgDecision(decision, ['approve', 'retire']); if (bad) return bad;
    return rpc('review_msg_instruction', { p_id: id, p_decision: decision, p_note: msgText(note) });
  }
  function listMsgTemplates(f) { return msgListRpc('list_msg_templates', f, 200); }
  function saveMsgTemplate(p, opts) { return msgOrgIdem('save_msg_template', p, opts); }
  function reviewMsgTemplate(id, decision, note) {
    if (!configured) return demoOnly();
    var bad = msgId(id, 'id') || msgDecision(decision, ['approve', 'retire']); if (bad) return bad;
    return rpc('review_msg_template', { p_id: id, p_decision: decision, p_note: msgText(note) });
  }
  // → { inserted } (built-in defaults as draft versions; idempotent by key + language)
  function seedMsgTemplates(o) { return msgOrgRpc('seed_msg_templates', o); }
  function listMsgAutoReplyPolicies(o) { return msgOrgRpc('list_msg_auto_reply_policies', o); }
  // enabled=true is refused here and by the server (G6b-11: auto-replies are not active in v1)
  function saveMsgAutoReplyPolicy(p, o) {
    if (!configured) return demoOnly();
    if (p && p.enabled === true) return Promise.resolve(fail('MRS_BAD_TRANSITION', 'auto_reply_disabled_v1'));
    return msgOrgPayload('save_msg_auto_reply_policy', p, o);
  }

  var DASH_REQ = ['new', 'under_review', 'converted', 'rejected'];
  var DASH_TX = ['new', 'in_progress', 'customs_declaration', 'appointment', 'transport', 'empty_return',
    'operationally_complete', 'under_billing', 'billed', 'collection', 'closed'];
  var DASH_OPEN_RETURN = ['pending', 'evidence_submitted', 'disputed'];
  // Parallel HEAD counts for the active org (or orgId).
  // → { data: { org_id, requests: {<status>: n}, transactions: {<operational_status>: n, open: n},
  //             containers: { pending_return, overdue, due_3d }, documents: { unreviewed }, failed: n }, error }
  // A count that failed is null (RLS gives 0 for what a role may not read); error only when all failed.
  function dashboardStats(oid) {
    if (!configured) return demoOnly();
    var pick = oid ? Promise.resolve(ok(oid)) : activeOrgId();
    return pick.then(function (r) {
      if (r.error) return r;
      if (!r.data) return fail('MRS_FORBIDDEN', 'organization');
      var org = r.data, jobs = [], failed = [];
      function count(table, build) {
        var p = online(function (c) { return build(c.from(table).select('id', { count: 'exact', head: true }).eq('org_id', org)); })
          .then(function (x) { if (x.error) { failed.push(x.error); return null; } return x.count || 0; });
        jobs.push(p);
        return p;
      }
      var today = localDay(0), in3 = localDay(3);
      var reqs = DASH_REQ.map(function (s) { return count('service_requests', function (q) { return q.eq('status', s); }); });
      var txs = DASH_TX.map(function (s) { return count('transactions', function (q) { return q.eq('operational_status', s); }); });
      var ctr = [
        count('containers', function (q) { return q.in('return_status', DASH_OPEN_RETURN); }),
        count('containers', function (q) { return q.in('return_status', DASH_OPEN_RETURN).lt('return_deadline', today); }),
        count('containers', function (q) { return q.in('return_status', DASH_OPEN_RETURN).gte('return_deadline', today).lte('return_deadline', in3); })
      ];
      var docs = count('documents', function (q) { return q.eq('classification_status', 'unreviewed').is('voided_at', null); });
      return Promise.all([Promise.all(reqs), Promise.all(txs), Promise.all(ctr), docs]).then(function (v) {
        if (failed.length === jobs.length) return { data: null, error: failed[0] };
        var d = { org_id: org, requests: {}, transactions: { open: 0 }, containers: {}, documents: {}, failed: failed.length };
        DASH_REQ.forEach(function (s, i) { d.requests[s] = v[0][i]; });
        DASH_TX.forEach(function (s, i) {
          d.transactions[s] = v[1][i];
          if (s !== 'closed' && v[1][i] != null) d.transactions.open += v[1][i];
        });
        d.containers = { pending_return: v[2][0], overdue: v[2][1], due_3d: v[2][2] };
        d.documents = { unreviewed: v[3] };
        return ok(d);
      });
    }, function (e) { return { data: null, error: normalizeError(e) }; });
  }

  /* ------------------------------------------------------------------
     Page chrome: mark the mode and relabel the demo banner when online
     ------------------------------------------------------------------ */
  function applyModeToPage() {
    // main.js owns the chrome text; tell it the effective mode (a bad/secret key => demo)
    if (window.Marsa && typeof window.Marsa.setMode === 'function') { window.Marsa.setMode(configured ? 'staging' : 'demo'); return; }
    document.documentElement.setAttribute('data-marsa-mode', configured ? 'online' : 'demo');
    if (!configured) return;
    var b = document.querySelector('[data-demo-banner]');
    if (b && cfg.environment === 'production') { b.hidden = true; return; }   // production: no environment banner
    var p = document.querySelector('[data-demo-banner] p');
    if (p) p.textContent = AR.banner.staging;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyModeToPage);
  else applyModeToPage();

  /* ------------------------------------------------------------------
     Client error reporting (online only): uncaught errors and unhandled
     rejections → log_client_error. Deduped per message, at most 5 per page
     load. Only location.pathname is sent (never ?query / #hash: they can
     carry invite / recovery / tracking tokens).
     ------------------------------------------------------------------ */
  var ERR_MAX = 5, errSent = 0, errSeen = {};
  function reportError(code, message) {
    if (!configured || errSent >= ERR_MAX) return;
    var msg = String(message || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!msg || /^script error\.?$/i.test(msg)) return;   // opaque cross-origin error: nothing useful
    if (errSeen[msg]) return;
    errSeen[msg] = true; errSent++;
    var cachedOrg = ctxCache ? pickActiveOrg(ctxCache) : null;
    try { logClientError({ code: code, message: msg, page: location.pathname, orgId: cachedOrg }).then(function () {}, function () {}); }
    catch (e) { /* never let reporting throw */ }
  }
  if (configured && window.addEventListener) {
    window.addEventListener('error', function (ev) {
      if (!ev || (ev.target && ev.target !== window)) return;   // resource load errors (img/script) are not JS errors
      var where = ev.filename ? ' @' + String(ev.filename).replace(/[?#].*$/, '').split('/').pop() + ':' + (ev.lineno || 0) : '';
      reportError('JS_ERROR', (ev.message || (ev.error && ev.error.message) || 'error') + where);
    });
    window.addEventListener('unhandledrejection', function (ev) {
      var r = ev && ev.reason;
      reportError('UNHANDLED_REJECTION', r && (r.message || r.code) ? (r.code ? r.code + ': ' : '') + (r.message || '') : String(r));
    });
  }

  /* ------------------------------------------------------------------
     Public API
     ------------------------------------------------------------------ */
  var api = {
    version: '0.2.0',
    environment: cfg.environment || 'demo',
    orgSlug: ORG_SLUG,
    i18n: { ar: AR },
    client: null,                         // supabase client once ready() resolved (online only)
    isOnline: function () { return configured; },
    isMisconfigured: function () { return misconfigured; },
    ready: function () { return ready().then(function (c) { return ok(c); }, function (e) { return { data: null, error: normalizeError(e) }; }); },
    errorMessage: function (err) { return normalizeError(err).message; },
    // auth
    signIn: signIn, signUp: signUp, signOut: signOut, signOutEverywhere: signOutEverywhere,
    requestEmailOtp: requestEmailOtp, verifyEmailOtp: verifyEmailOtp,
    resetPassword: resetPassword, updatePassword: updatePassword,
    onAuth: onAuth, currentUser: currentUser, getSession: getSession,
    // session cap (MARSA_CONFIG.sessionMaxHours, default 12; 0 = none): hours, and the ISO end of the current session (or null)
    sessionMaxHours: function () { return SESSION_MAX_HOURS; }, sessionExpiresAt: sessionExpiresAt,
    mfaFactors: mfaFactors, mfaAal: mfaAal, mfaEnroll: mfaEnroll, mfaVerify: mfaVerify, mfaUnenroll: mfaUnenroll, mfaState: mfaState,
    myContext: myContext, myMemberships: myMemberships, myRole: myRole, hasRole: hasRole, isStaff: isStaff, orgId: orgId,
    isPlatformAdmin: isPlatformAdmin, activeOrgId: activeOrgId, setActiveOrg: setActiveOrg, setMyLocale: setMyLocale,
    // public
    submitServiceRequest: submitServiceRequest, submitContactMessage: submitContactMessage, publicTrack: publicTrack,
    statusLabels: statusLabels, healthCheck: healthCheck, logClientError: logClientError, armForm: armForm, formSignals: formSignals,
    invitationPreview: invitationPreview, acceptInvitation: acceptInvitation,
    // idempotency
    newIdemKey: newIdemKey,
    // org admin
    getOrg: getOrg, listBranches: listBranches, listMemberships: listMemberships, addMembership: addMembership,
    setMembershipActive: setMembershipActive, listMembers: listMembers, ownerTransfer: ownerTransfer,
    updateOrg: updateOrg, createBranch: createBranch, updateBranch: updateBranch,
    invite: invite, listInvitations: listInvitations, revokeInvitation: revokeInvitation, reissueInvitation: reissueInvitation,
    auditLog: auditLog, recentErrors: recentErrors,
    // platform admin
    platformListOrgs: platformListOrgs, platformCreateOrg: platformCreateOrg, platformSetOrgActive: platformSetOrgActive,
    platformReissueAdminInvitation: platformReissueAdminInvitation,
    platformRecentErrors: platformRecentErrors,
    // G7 plans / subscriptions / usage (platform admin) + the org admin's own subscription
    platformListPlans: platformListPlans, platformSavePlan: platformSavePlan,
    publicPlans: publicPlans, submitPlatformSignup: submitPlatformSignup, platformListSignupRequests: platformListSignupRequests,
    platformSetSignupRequest: platformSetSignupRequest, platformSetPlanPublic: platformSetPlanPublic,
    platformAiProviders: platformAiProviders, platformAiSetKey: platformAiSetKey, platformAiClearKey: platformAiClearKey,
    platformAiSaveProvider: platformAiSaveProvider, platformAiTestKey: platformAiTestKey, platformListSubscriptions: platformListSubscriptions,
    platformAiSetKeyTier: platformAiSetKeyTier, orgAiKeys: orgAiKeys, orgAiSetKey: orgAiSetKey, orgAiClearKey: orgAiClearKey, orgAiTestKey: orgAiTestKey,
    platformSetOrgPlan: platformSetOrgPlan, platformSuspendOrg: platformSuspendOrg, platformActivateOrg: platformActivateOrg,
    platformOrgUsage: platformOrgUsage, platformRecountUsage: platformRecountUsage, orgSubscription: orgSubscription,
    // requests
    listRequests: listRequests, getRequest: getRequest, updateRequest: updateRequest,
    setRequestStatus: setRequestStatus, convertRequest: convertRequest,
    // clients
    listClients: listClients, getClient: getClient, createClient: createClient, updateClient: updateClient, hasColumn: hasColumn,
    linkClientUser: linkClientUser,
    // transactions
    listTransactions: listTransactions, getTransaction: getTransaction, createTransaction: createTransaction,
    updateTransaction: updateTransaction, setTransactionStatus: setTransactionStatus, setFinancialStatus: setFinancialStatus,
    issueTrackingToken: issueTrackingToken, listEvents: listEvents, addNote: addNote,
    // legacy step 2 (20261118000100)
    cancelTransaction: cancelTransaction, checkTxDuplicates: checkTxDuplicates, txLifecycle: txLifecycle, saveMovement: saveMovement,
    // per-stage checklists «إجراءات» (20261216011100)
    txActions: txActions, answerTxAction: answerTxAction, listStageActions: listStageActions, saveStageAction: saveStageAction,
    saveTxFeeInvoice: saveTxFeeInvoice, hideTxFeeInvoice: hideTxFeeInvoice, txFeeInvoices: txFeeInvoices, getTxFeeInvoice: getTxFeeInvoice,
    listTxFeeInvoices: listTxFeeInvoices, recordFeeInvoicePayment: recordFeeInvoicePayment, listTxFeeTypes: listTxFeeTypes, saveTxFeeType: saveTxFeeType,
    // the transport statement «كشف حركة النقل» (20261219000100)
    transportSheet: transportSheet, transportSheetPick: transportSheetPick, transportSheetFindTx: transportSheetFindTx,
    // the archive entry of finished transactions «إدخال المعاملات المنتهية» (20261220000100)
    archiveCreateBatch: archiveCreateBatch, archiveListBatches: archiveListBatches, archiveRegisterFiles: archiveRegisterFiles,
    archiveUploadBytes: archiveUploadBytes, archiveFileBlob: archiveFileBlob, archiveMarkStored: archiveMarkStored,
    archiveClaim: archiveClaim, archiveFileResult: archiveFileResult, archivePause: archivePause, archiveResume: archiveResume,
    archiveClose: archiveClose, archiveRegroup: archiveRegroup, archiveProgress: archiveProgress, archiveListGroups: archiveListGroups,
    archiveGetGroup: archiveGetGroup, archiveChoose: archiveChoose, archiveSetClient: archiveSetClient, archiveMoveFile: archiveMoveFile,
    archiveSetKind: archiveSetKind, archiveHideFile: archiveHideFile, archiveRetryFile: archiveRetryFile,
    archiveApproveEir: archiveApproveEir, archiveResolveDuplicate: archiveResolveDuplicate, archiveSkipGroup: archiveSkipGroup,
    archiveApprove: archiveApprove, platformAiBoost: platformAiBoost,
    // manual intake into the inbox «الوارد اليوم» (20261221000100)
    inboxRegisterFiles: inboxRegisterFiles, inboxUploadBytes: inboxUploadBytes, inboxFileBlob: inboxFileBlob, inboxFileUrl: inboxFileUrl,
    inboxMarkStored: inboxMarkStored, inboxClaim: inboxClaim, inboxFileResult: inboxFileResult, inboxList: inboxList, inboxGet: inboxGet,
    inboxCounts: inboxCounts, inboxSetKind: inboxSetKind, inboxConfirm: inboxConfirm, inboxNewTransaction: inboxNewTransaction,
    inboxHide: inboxHide, inboxRetry: inboxRetry,
    // «إيميل المعاملات» (20261222000100): the staff RPCs only
    txMailBoxGet: txMailBoxGet, txMailBoxSave: txMailBoxSave, txMailSetEnabled: txMailSetEnabled, txMailSenderSave: txMailSenderSave,
    txMailSenderHide: txMailSenderHide, txMailList: txMailList, txMailRelease: txMailRelease, txMailIgnore: txMailIgnore,
    // one stage list everywhere (20261216007100): the owner steps (pure helpers), the org's stage sets, the steps per transaction
    stages: STAGES, listStageSets: listStageSets, txStageSteps: txStageSteps,
    listMovements: listMovements, driverDirectory: driverDirectory, portOperators: portOperators, listCustomsPorts: listCustomsPorts,
    listPartyPorts: listPartyPorts, addPartyPort: addPartyPort, setPartyPortActive: setPartyPortActive,
    // legacy step 3 (20261119000100)
    createDocBatch: createDocBatch, attachDocBatchDocument: attachDocBatchDocument, detachDocBatchDocument: detachDocBatchDocument,
    mergeDocBatch: mergeDocBatch, saveDocBatchDraft: saveDocBatchDraft, getDocBatch: getDocBatch,
    listPendingDocBatches: listPendingDocBatches, discardDocBatch: discardDocBatch, archiveDocBatch: archiveDocBatch,
    approveDocBatch: approveDocBatch, getTransactionShipment: getTransactionShipment, matchClientV2: matchClientV2,
    createDraftTransaction: createDraftTransaction, approveTransaction: approveTransaction, getTransactionApproval: getTransactionApproval,
    confirmClientMatch: confirmClientMatch, rejectClientAlias: rejectClientAlias, seedShippingAgents: seedShippingAgents,
    matchShippingAgent: matchShippingAgent,
    // legacy step 4 (20261120000100)
    getDeclarationReview: getDeclarationReview, approveDeclarationExtraction: approveDeclarationExtraction,
    getTransactionDeclaration: getTransactionDeclaration, searchHsReference: searchHsReference,
    // legacy step 5 (20261121000100)
    appointmentCardState: appointmentCardState, saveAppointmentDraft: saveAppointmentDraft, getAppointmentDraft: getAppointmentDraft,
    cancelAppointmentDraft: cancelAppointmentDraft, moveAppointmentDraft: moveAppointmentDraft, approveAppointmentDraft: approveAppointmentDraft,
    createEmptyReturnProof: createEmptyReturnProof, verifyEmptyReturnProof: verifyEmptyReturnProof, voidEmptyReturnProof: voidEmptyReturnProof,
    saveEmptyReturnDeadline: saveEmptyReturnDeadline, listEmptyReturnProofs: listEmptyReturnProofs,
    saveTransportCarrierOrder: saveTransportCarrierOrder, txReadiness: txReadiness,
    // 20261128000100: empty-return extension request
    prepareReturnExtension: prepareReturnExtension, updateReturnExtension: updateReturnExtension, markReturnExtensionSent: markReturnExtensionSent,
    decideReturnExtension: decideReturnExtension, cancelReturnExtension: cancelReturnExtension, listReturnExtensions: listReturnExtensions,
    getEmptyReturnRules: getEmptyReturnRules, setEmptyReturnRules: setEmptyReturnRules, setReturnExtensionTemplate: setReturnExtensionTemplate,
    // legacy step 6 (20261122000100)
    recordPaymentBundle: recordPaymentBundle, correctPayment: correctPayment, voidPayment: voidPayment, reviewPayment: reviewPayment,
    addPaymentDocuments: addPaymentDocuments, removePaymentDocument: removePaymentDocument, getPayment: getPayment,
    listPayments: listPayments, txDisbursements: txDisbursements, checkPaymentDuplicates: checkPaymentDuplicates,
    matchPaymentTransaction: matchPaymentTransaction, saveCustodyEntry: saveCustodyEntry, voidCustodyEntry: voidCustodyEntry,
    listCustodyEntries: listCustodyEntries, custodyBalances: custodyBalances, clientCustodyBalance: clientCustodyBalance,
    listServiceItems: listServiceItems, getServiceItemPrice: getServiceItemPrice, setServiceItemPrice: setServiceItemPrice, getServedPorts: getServedPorts, saveServedPorts: saveServedPorts, siteServedPorts: siteServedPorts, siteProfile: siteProfile, txStorageGate: txStorageGate, approveStorageOverride: approveStorageOverride, updateContainerStorage: updateContainerStorage, listDriversDirectory: listDriversDirectory, saveDriverEntry: saveDriverEntry,
    // 20261201000100: legacy gaps (client category / Daftra code, follow-up employee)
    setClientLegacyFields: setClientLegacyFields, setTransactionResponsible: setTransactionResponsible, listAssignableStaff: listAssignableStaff,
    listContainers: listContainers, addContainer: addContainer, updateContainer: updateContainer,
    // documents
    listDocuments: listDocuments, uploadDocument: uploadDocument, documentUrl: documentUrl,
    // organisation logo (20261202000100, bucket org-assets)
    orgLogoUrl: orgLogoUrl, uploadOrgLogo: uploadOrgLogo, removeOrgLogo: removeOrgLogo, orgLogoPathOf: orgLogoPathOf,
    classifyDocument: classifyDocument, setDocumentVisibility: setDocumentVisibility, voidDocument: voidDocument,
    // bulk import
    createImportBatch: createImportBatch, addImportRows: addImportRows, listImportRows: listImportRows,
    updateImportRow: updateImportRow, findBatchByFingerprint: findBatchByFingerprint,
    cancelImportBatch: cancelImportBatch, importCommit: importCommit,
    // document extractions (OCR)
    saveExtraction: saveExtraction, listExtractions: listExtractions, getExtraction: getExtraction, listExtractionNames: listExtractionNames, findExtractionBySource: findExtractionBySource,
    reviewExtraction: reviewExtraction, voidExtraction: voidExtraction, attachExtractionDocument: attachExtractionDocument,
    localExtractions: localExtractions,
    // AI document reading (Claude, Edge Function ai-extract; 20261114000100)
    aiAccess: aiAccess, aiExtract: aiExtract, aiGetSettings: aiGetSettings, aiSaveSettings: aiSaveSettings,
    saveDocumentMatch: saveDocumentMatch, reviewDocumentMatch: reviewDocumentMatch, voidDocumentMatch: voidDocumentMatch,
    listDocumentMatches: listDocumentMatches, getDocumentMatch: getDocumentMatch,
    // inbox / audit
    listContactMessages: listContactMessages, setContactStatus: setContactStatus, listAudit: listAudit,
    // G3 operations (docs/online/G3_SPEC.md)
    listParties: listParties, saveParty: saveParty, listDrivers: listDrivers, saveDriver: saveDriver,
    listTrucks: listTrucks, saveTruck: saveTruck,
    listClientAliases: listClientAliases, addClientAlias: addClientAlias, removeClientAlias: removeClientAlias, matchClient: matchClient,
    listDeclarations: listDeclarations, addDeclaration: addDeclaration, setDeclarationStatus: setDeclarationStatus,
    cancelDeclaration: cancelDeclaration, correctDeclaration: correctDeclaration,
    listBLs: listBLs, saveBL: saveBL, linkBL: linkBL, unlinkBL: unlinkBL,
    containerHistory: containerHistory, setContainerReturn: setContainerReturn,
    txCompleteness: txCompleteness, txChecklist: txChecklist, listRequirements: listRequirements, saveRequirement: saveRequirement,
    listAppointments: listAppointments, createAppointment: createAppointment, rescheduleAppointment: rescheduleAppointment,
    setAppointmentStatus: setAppointmentStatus,
    listTrips: listTrips, createTrip: createTrip, updateTrip: updateTrip, setTripStatus: setTripStatus, tripFinance: tripFinance,
    listExceptions: listExceptions, createException: createException, resolveException: resolveException,
    listAlerts: listAlerts, ackAlert: ackAlert, resolveAlert: resolveAlert, refreshAlerts: refreshAlerts,
    // G4 suppliers & operating costs (docs/online/G4_SPEC.md)
    savePartyFinance: savePartyFinance,
    uploadFinanceDocument: uploadFinanceDocument, financeDocumentUrl: financeDocumentUrl, voidFinanceDocument: voidFinanceDocument,
    checkInvoiceDuplicate: checkInvoiceDuplicate, listSupplierInvoices: listSupplierInvoices, getSupplierInvoice: getSupplierInvoice,
    createSupplierInvoice: createSupplierInvoice, updateSupplierInvoice: updateSupplierInvoice, setSupplierInvoiceStatus: setSupplierInvoiceStatus,
    addInvoiceLines: addInvoiceLines, updateInvoiceLine: updateInvoiceLine, reviewInvoiceLine: reviewInvoiceLine,
    allocateInvoiceLine: allocateInvoiceLine, approveAllocations: approveAllocations, rejectAllocation: rejectAllocation,
    reverseAllocation: reverseAllocation, costReviewQueue: costReviewQueue,
    listAccruals: listAccruals, createAccrual: createAccrual, reviewAccrualVariance: reviewAccrualVariance, voidAccrual: voidAccrual,
    listSupplierPayments: listSupplierPayments, recordSupplierPayment: recordSupplierPayment, voidSupplierPayment: voidSupplierPayment,
    listClientCharges: listClientCharges, suggestClientCharges: suggestClientCharges, createClientCharge: createClientCharge,
    updateClientCharge: updateClientCharge, setChargeStatus: setChargeStatus,
    recordChargeCollection: recordChargeCollection, voidChargeCollection: voidChargeCollection,
    listDemurrage: listDemurrage, createDemurrageCase: createDemurrageCase, updateDemurrageCase: updateDemurrageCase,
    setDemurrageStatus: setDemurrageStatus,
    listCostAdjustments: listCostAdjustments, createCostAdjustment: createCostAdjustment, reviewCostAdjustment: reviewCostAdjustment,
    txCosts: txCosts, txMargin: txMargin, marginReport: marginReport, costReport: costReport,
    // G5 Daftra integration & invoicing (docs/online/G5_SPEC.md) — staff RPCs only, never the daftra_* worker RPCs
    getDaftraConnection: getDaftraConnection, saveDaftraConnection: saveDaftraConnection, requestDaftraProbe: requestDaftraProbe,
    listDaftraClientLinks: listDaftraClientLinks, linkDaftraClient: linkDaftraClient, refreshDaftraClient: refreshDaftraClient,
    resolveClientDrift: resolveClientDrift, unlinkDaftraClient: unlinkDaftraClient,
    listDaftraItems: listDaftraItems, saveDaftraItem: saveDaftraItem,
    createBillingIntent: createBillingIntent, listBillingIntents: listBillingIntents, getBillingIntent: getBillingIntent,
    addBillingLines: addBillingLines, removeBillingLine: removeBillingLine, requestBillingPush: requestBillingPush,
    requestBillingPull: requestBillingPull, resolveBillingConflict: resolveBillingConflict, cancelBillingIntent: cancelBillingIntent,
    listBillingJobs: listBillingJobs, getBillingJob: getBillingJob, retryBillingJob: retryBillingJob,
    billingReviewQueue: billingReviewQueue, resolveBillingReview: resolveBillingReview, txBilling: txBilling,
    // legacy step 7 — Daftra alignment (docs/online/LEGACY_DAFTRA_AR.md)
    setDaftraWritePolicy: setDaftraWritePolicy, saveDaftraCustomFields: saveDaftraCustomFields, testDaftraCustomFields: testDaftraCustomFields,
    listDaftraProductMap: listDaftraProductMap, saveDaftraProductCode: saveDaftraProductCode, requestDaftraProductMatch: requestDaftraProductMatch,
    confirmDaftraProductMapping: confirmDaftraProductMapping, retryDaftraOpening: retryDaftraOpening, resolveDaftraReview: resolveDaftraReview,
    // new transaction flow phase 4 — the automatic clearance draft after the read-only search (20261217000100)
    setOpeningMode: setOpeningMode, stampRefLookupVerified: stampRefLookupVerified, openingCreateAfterReview: openingCreateAfterReview,
    txInvoiceStatusBulk: txInvoiceStatusBulk,
    listDaftraReviews: listDaftraReviews, requestDaftraClientImport: requestDaftraClientImport, listDaftraClientImport: listDaftraClientImport,
    applyDaftraClientImport: applyDaftraClientImport, importClients: importClients, requestDaftraInvoiceLookup: requestDaftraInvoiceLookup,
    confirmInvoiceLink: confirmInvoiceLink, rejectInvoiceCandidate: rejectInvoiceCandidate, requestDaftraLegacyScan: requestDaftraLegacyScan,
    getDaftraRun: getDaftraRun, refreshTxDaftra: refreshTxDaftra, requestDaftraSupplierSearch: requestDaftraSupplierSearch,
    listDaftraSupplierLinks: listDaftraSupplierLinks, unlinkDaftraSupplier: unlinkDaftraSupplier, requestDaftraPurchaseDraft: requestDaftraPurchaseDraft,
    // G6a portal, dashboards, advanced search, reports & export log (docs/online/G6A_SPEC.md §8)
    searchRecords: searchRecords, dashOps: dashOps, dashFinance: dashFinance, dashManagement: dashManagement,
    reportTransactions: reportTransactions, reportContainers: reportContainers, listContainersRegister: listContainersRegister, reportTrips: reportTrips,
    // owner ج8 phase 2: free days per line, last free day, extension terms, the register reader (20261224000100)
    containersRegister: containersRegister, listFreeTimeRules: listFreeTimeRules, saveFreeTimeRule: saveFreeTimeRule,
    setFreeTimeRuleActive: setFreeTimeRuleActive, setContainerDischarge: setContainerDischarge, recomputeContainerLfd: recomputeContainerLfd,
    setContainerAgentLfd: setContainerAgentLfd, correctContainerLfdOriginal: correctContainerLfdOriginal,
    setExtensionTerms: setExtensionTerms, setExtensionCharge: setExtensionCharge, txFreeTime: txFreeTime,
    getCregRules: getCregRules, setCregRules: setCregRules,
    // owner ج8 phase 3: «تعذّر الرد», return-place changes, ready-made messages, follow-ups (20261225000100)
    openCannotReturn: openCannotReturn, closeCannotReturn: closeCannotReturn, listCannotReturn: listCannotReturn,
    changeContainerReturnYard: changeContainerReturnYard, setReturnChangeTripRef: setReturnChangeTripRef,
    getCregTemplates: getCregTemplates, setCregTemplate: setCregTemplate, renderCregMessage: renderCregMessage,
    logContainerMessageSent: logContainerMessageSent, recordAgentAnswer: recordAgentAnswer,
    // owner ج8 phase 4: responsible + backup, SOC, pickup, route, temporary-yard custody, reconciliation, handover, next action (20261226000100)
    setContainerOwners: setContainerOwners, setContainerSoc: setContainerSoc, setEmptyPickup: setEmptyPickup, setContainerRoute: setContainerRoute,
    tempYardIn: tempYardIn, setCustodyPlan: setCustodyPlan, confirmDriverLeft: confirmDriverLeft, tempYardOut: tempYardOut,
    listContainerOps: listContainerOps, listTempYardCustody: listTempYardCustody, tempYardReconPrepare: tempYardReconPrepare,
    tempYardReconConfirm: tempYardReconConfirm, listTempYardRecon: listTempYardRecon, startShiftHandover: startShiftHandover,
    confirmHandoverItem: confirmHandoverItem, listShiftHandovers: listShiftHandovers, recordNextAction: recordNextAction,
    // owner ج8 phase 5: line invoice check, tiers, claims, buckets, management numbers (20261227000100)
    listLineChargeTiers: listLineChargeTiers, saveLineChargeTier: saveLineChargeTier, setLineChargeTierActive: setLineChargeTierActive,
    linkInvoiceLineContainer: linkInvoiceLineContainer, setChargeLinkActive: setChargeLinkActive, invoiceChargeCheck: invoiceChargeCheck,
    checkLineChargeInvoice: checkLineChargeInvoice, containerCosts: containerCosts, openContainerClaim: openContainerClaim,
    recordClaimProgress: recordClaimProgress, decideContainerClaim: decideContainerClaim, listContainerClaims: listContainerClaims,
    cregMetrics: cregMetrics,
    logReportExport: logReportExport, listReportExports: listReportExports,
    listMyContainers: listMyContainers, portalInvoices: portalInvoices,
    // legacy step 8: reports, dashboards, alerts, audit trail, e-mail code login (docs/online/LEGACY_REPORTS_AR.md)
    dashTxCounts: dashTxCounts, txAttention: txAttention, reportMovements: reportMovements, reportPayments: reportPayments,
    reportFasahScope: reportFasahScope, getStatusAgingRules: getStatusAgingRules, setStatusAgingRules: setStatusAgingRules,
    setEmailOtpLogin: setEmailOtpLogin, otpSessionCheck: otpSessionCheck, auditTrail: auditTrail, otpGate: otpGate, sessionUsedOtp: sessionUsedOtp, sessionFromOtpForm: sessionFromOtpForm,
    emailOtpEnabled: function () { return configured && cfg.emailOtpLogin === true; },
    // legacy step 9: legacy data import (docs/online/LEGACY_IMPORT_AR.md) — owner only
    legacyImportDictionary: legacyImportDictionary, legacyImportCreateRun: legacyImportCreateRun, legacyImportSetOptions: legacyImportSetOptions,
    legacyImportStage: legacyImportStage, legacyImportValidate: legacyImportValidate, legacyImportCommit: legacyImportCommit,
    legacyImportVoid: legacyImportVoid, legacyImportGetRun: legacyImportGetRun, legacyImportListRuns: legacyImportListRuns,
    legacyImportListRows: legacyImportListRows, legacyImportSkipRows: legacyImportSkipRows, legacyImportQueueDaftra: legacyImportQueueDaftra,
    legacyImportDaftraCandidates: legacyImportDaftraCandidates,
    // G6b channels, unified inbox, approved replies (docs/online/G6B_SPEC.md) — staff RPCs only, never the msg_* service RPCs
    getMsgSettings: getMsgSettings, saveMsgSettings: saveMsgSettings, listMsgChannels: listMsgChannels, saveMsgChannel: saveMsgChannel,
    requestMsgChannelProbe: requestMsgChannelProbe, listMsgJobs: listMsgJobs, retryMsgJob: retryMsgJob,
    msgRetentionPreview: msgRetentionPreview, msgAiUsage: msgAiUsage,
    listMsgContacts: listMsgContacts, getMsgContact: getMsgContact, saveMsgContact: saveMsgContact,
    addMsgContactAddress: addMsgContactAddress, retireMsgContactAddress: retireMsgContactAddress,
    verifyMsgContactAddress: verifyMsgContactAddress, grantMsgAuthorization: grantMsgAuthorization, revokeMsgAuthorization: revokeMsgAuthorization,
    listMsgThreads: listMsgThreads, getMsgThread: getMsgThread, updateMsgThread: updateMsgThread,
    linkMsgThread: linkMsgThread, unlinkMsgThread: unlinkMsgThread, markMsgNotRelated: markMsgNotRelated,
    reviewMsgExtraction: reviewMsgExtraction, correctMsgClassification: correctMsgClassification, acceptMsgSummary: acceptMsgSummary,
    txMessages: txMessages, msgAttachmentUrl: msgAttachmentUrl,
    requestMsgDraft: requestMsgDraft, saveMsgReply: saveMsgReply, msgAttachmentSuggestions: msgAttachmentSuggestions,
    setMsgReplyAttachments: setMsgReplyAttachments, submitMsgReply: submitMsgReply, cancelMsgReply: cancelMsgReply,
    decideMsgReply: decideMsgReply, sendMsgReply: sendMsgReply, retryMsgSend: retryMsgSend, resolveMsgSendUnknown: resolveMsgSendUnknown,
    listMsgInstructions: listMsgInstructions, saveMsgInstruction: saveMsgInstruction, reviewMsgInstruction: reviewMsgInstruction,
    listMsgTemplates: listMsgTemplates, saveMsgTemplate: saveMsgTemplate, reviewMsgTemplate: reviewMsgTemplate, seedMsgTemplates: seedMsgTemplates,
    listMsgAutoReplyPolicies: listMsgAutoReplyPolicies, saveMsgAutoReplyPolicy: saveMsgAutoReplyPolicy,
    // app shell
    globalSearch: globalSearch, dashboardStats: dashboardStats,
    // utils
    util: { sha256Hex: sha256Hex, uuid: uuid, safeFileName: safeFileName, toRequestPayload: toRequestPayload, toContactPayload: toContactPayload }
  };
  window.MarsaApi = api;
})();
