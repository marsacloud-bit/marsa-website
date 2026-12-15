/* ==========================================================================
   مرسى | MARSA — login.html (STAGING)
   Client / staff sign-in, client sign-up, forgot + reset password, sign-out,
   sign-out of all devices, and invitations (login.html?invite=<token>).
   Classic marketing page (site header, page hero, footer — main.js drives the header,
   drawer, demo banner and language toggle). Also the PWA start page
   (manifest start_url = login.html?source=pwa). No theme switching.
   Load order: config.js → i18n.js → assets/i18n/login.js → assets/i18n/app.js → main.js
               → supa.js → pwa.js → auth.js
               (plain <script defer>)

   * Demo mode (config empty): the credential forms stay hidden; a notice
     explains that login needs the online setup. No network calls.
   * Online mode: Supabase Auth through window.MarsaApi. After sign-in the
     user is routed by role from my_context(): staff → admin.html#dashboard (or a
     safe ?next=), platform admins without a staff role → platform.html, everyone
     else → portal.html. Roles are NEVER read from signup data.
   * Three office tiers (owner 2026-12-15) share the staff form: #org (the office owner),
     #management (admin / branch_manager / supervisor), #staff (every other non-client role).
     userTiers(my_context()) gives the tiers of the signed-in user (org = my_context's is_owner,
     already the effective owner status incl. the server's legacy fallback; only when the key is
     absent — a server without 20261215000100 — an org-wide admin counts as the owner).
     A tier is enforced only when the visitor picked it: a tab click / keyboard selection on this
     page, or arriving on #org / #management. The legacy #staff link (site header, sign-outs,
     app-shell…) and no hash enforce nothing: the user is routed by their own tiers. The e-mail
     code login never enforces a tier. routeByRole(expectTier), after the two-step step (aal2):
     when the picked tier is not one of theirs → signed out at once + a message naming the right
     tab with a button to it (e-mail kept). Otherwise org → admin.html#team, mgmt / staff →
     admin.html#dashboard (a safe ?next= still wins). The client panel (#client, #signup) opens
     from a small link under the tiers. The permissions themselves are enforced by the server.
   * One office-team form (owner 2026-12-15, client feedback): the three tier tabs are HIDDEN unless
     MARSA_CONFIG.loginTiers === true (TIERS_ON; default off, the tier code is kept). With the switch off
     #org / #management / #staff all open ONE «دخول» form (teamTitle / teamLead / teamBtn), no tier is ever
     enforced (staffExpect() → null) and routeByRole(null) routes by the user's own role from my_context().
     The panel #staff is then a region labelled by its own title (#staff-title), not by a hidden tab.
     Sign-outs / invite-dismiss / a two-step cancel return to the team form (the client form only when the
     sign-in came from #client-signin-form). The session card's «متابعة» names the destination (office or portal).
   * ?from=platform (the Marsa home page): Marsa branding (<body data-site-contact-only> before site-profile.js
     runs: no office colour / title / logo / name), the brand / breadcrumb / back links go to index.html, the
     parameter survives cleanUrl(), and ONLY a platform admin who is also staff, with no safe ?next=, lands on
     platform.html (decided after my_context(); a forged ?from=platform gives a non-admin nothing). Without
     ?from the office branding and routing stay as they were.
   * ?source=pwa (installed app start): an existing session is routed at once.
   * ?signedout=1|all: notice after a sign-out started on another page.
   * ?expired=1[&next=…]: sent by supa.js when the session cap (api.sessionMaxHours(), default 12 h)
     ended the session: a notice with the number of hours; only ?expired is dropped from the address
     (next is kept for the sign-in).
   * Recovery: resetPassword() redirects back to login.html?mode=reset;
     supabase-js reads the token from the URL (type=recovery) and fires
     PASSWORD_RECOVERY; we then show the "new password" form.
   * Invitation: the token is read once from ?invite=, moved to
     sessionStorage (marsa_invite) and removed from the address bar
     (history.replaceState). It is never logged and never sent anywhere but
     invitation_preview / accept_invitation. Preview → (sign in | sign up
     with the invited e-mail | accept when already signed in) → accept →
     admin.html#dashboard for staff roles, portal.html for client invitations.
   * Two-step verification (TOTP, docs/online/MFA_SPEC.md §5.3): routeByRole() is the single
     choke point after every sign-in / "continue" / PWA start / confirmation link. A user with a
     verified factor at aal1 gets the code challenge; a user for whom my_context().mfa says MFA
     is required (org admin / platform admin) without a verified factor gets the enrollment
     (assets/js/mfa.js, view "mfa"). Cancel = sign out.
     ?mfa=1[&next=…] (sent by app-shell.js / admin / platform gates): with a session → that step at
     once; without → the staff sign-in tab (next is kept). ?security=1 → the account security view.
   ========================================================================== */
(function () {
  'use strict';

  var api = window.MarsaApi;
  var M = window.Marsa || {};
  var I = window.MarsaI18n || null;
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* ---- strings: assets/i18n/login.js ('login.*', ar + en); Arabic fallback here ---- */
  var T = {
    required: 'هذا الحقل مطلوب.',
    email: 'أدخل بريدًا إلكترونيًا صحيحًا.',
    password: 'كلمة المرور 8 أحرف على الأقل وتجمع حروفًا وأرقامًا.',
    passwordMatch: 'كلمتا المرور غير متطابقتين.',
    phone: 'أدخل رقم جوال سعودي صحيحًا يبدأ بـ 05.',
    name: 'أدخل الاسم الكامل (حرفان على الأقل).',
    terms: 'يلزم الإقرار للمتابعة.',
    working: 'جارٍ التنفيذ…',
    signedIn: 'تم تسجيل الدخول. جارٍ تحويلك…',
    signedOut: 'تم تسجيل الخروج.',
    signedOutAll: 'تم تسجيل الخروج هنا وإلغاء جلسات الأجهزة الأخرى؛ قد يبقى جهاز آخر متصلًا حتى تنتهي جلسته الحالية (ساعة على الأكثر).',
    signupSent: 'أرسلنا رسالة تأكيد إلى بريدك الإلكتروني إن كان صالحًا للتسجيل. افتح الرابط في الرسالة لتفعيل حسابك ثم سجّل الدخول. إن لم تصلك الرسالة خلال دقائق فراجع مجلد الرسائل غير المرغوب فيها.',
    resetSent: 'إن كان هذا البريد مسجّلًا لدينا فستصلك رسالة فيها رابط لتعيين كلمة مرور جديدة. الرابط صالح لمدة محدودة.',
    resetDone: 'تم تحديث كلمة المرور بنجاح.',
    resetNoSession: 'رابط استعادة كلمة المرور غير صالح أو انتهت صلاحيته. اطلب رابطًا جديدًا.',
    linkError: 'الرابط الذي فتحته غير صالح أو انتهت صلاحيته. اطلب رابطًا جديدًا.',
    confirmed: 'تم تأكيد بريدك الإلكتروني. يمكنك تسجيل الدخول الآن.',
    notStaff: 'هذا الحساب ليست له صلاحيات موظف في المنصة. سنحوّلك إلى بوابة العميل.',
    sessionAs: 'أنت مسجّل الدخول بالحساب',
    loadFail: 'تعذّر تحميل خدمة الدخول. تحقّق من اتصالك ثم أعد تحميل الصفحة.',
    showPw: 'إظهار كلمة المرور',
    hidePw: 'إخفاء كلمة المرور',
    unknownError: 'حدث خطأ غير متوقع.',
    inviteInvalid: 'رابط الدعوة غير صالح أو انتهت صلاحيته أو استُخدم من قبل. اطلب من مدير المؤسسة دعوة جديدة.',
    inviteDemo: 'الدعوات تعمل في البيئة المتصلة فقط.',
    inviteAccepted: 'تم قبول الدعوة. جارٍ تحويلك…',
    inviteSignupSent: 'أنشأنا حسابك وأرسلنا رسالة تأكيد إلى بريدك. افتح رابط التأكيد ثم ارجع إلى رابط الدعوة نفسه (أو سجّل الدخول هنا في هذه النافذة) لقبول الدعوة.',
    inviteMismatch: 'هذه الدعوة موجّهة إلى بريد إلكتروني آخر. سجّل الخروج ثم ادخل بالبريد المدعو.',
    inviteUnconfirmed: 'يلزم تأكيد بريدك الإلكتروني أولًا من الرسالة المرسلة إليك، ثم اضغط «قبول الدعوة».',
    inviteRetry: 'تعذّر التحقق من الدعوة الآن. تحقّق من اتصالك ثم أعد تحميل الصفحة.',
    inviteDismissed: 'تم تجاهل الدعوة في هذه النافذة. يمكنك فتح رابطها من جديد لاحقًا.',
    otpSent: 'إن كان هذا البريد لحساب موظف يُسمح له بالدخول بالرمز فستصله رسالة فيها رمز صالح لمدة محدودة. أدخل الرمز هنا.',
    otpWait: 'يمكن طلب رمز جديد بعد {s} ثانية.',
    otpWrong: 'الرمز غير صحيح أو انتهت صلاحيته. المحاولات المتبقية: {n}.',
    otpLocked: 'تجاوزت عدد المحاولات. اطلب رمزًا جديدًا.',
    otpCodeError: 'أدخل الرمز المكوّن من 6 أرقام.',
    otpOrgDisabled: 'الدخول بالرمز غير مفعّل لمؤسستك (أو لإحدى مؤسساتك). ادخل بكلمة المرور.',
    otpStaffOnly: 'الدخول بالرمز متاح لحسابات الموظفين فقط. ادخل بكلمة المرور.',
    otpNotAllowed: 'الدخول بالرمز غير متاح الآن. ادخل بكلمة المرور.',
    otpValidity: 'الرمز صالح لمدة محدودة ولمرة واحدة فقط. بعد الدخول تبقى الجلسة {h} ساعة، ثم يلزم تسجيل الدخول من جديد.',
    otpValidityNoCap: 'الرمز صالح لمدة محدودة ولمرة واحدة فقط.',
    sessionExpired: 'انتهت مدة الجلسة ({h} ساعة). سجّل الدخول من جديد.',
    sessionExpiredNoCap: 'انتهت مدة الجلسة. سجّل الدخول من جديد.',
    tierOrgTab: 'دخول المؤسسة',
    tierMgmtTab: 'دخول الإدارة',
    tierStaffTab: 'دخول الموظفين',
    tierOrgLead: 'لمالك المكتب: إدارة الفريق والمديرين وإعدادات المؤسسة.',
    tierMgmtLead: 'لمديري المكتب والفروع والمشرفين: متابعة العمل وإدارة الموظفين بحسب صلاحياتك.',
    staffTitle: 'دخول الموظفين',
    staffLead: 'حسابات الموظفين تُنشأ بدعوة من مدير المؤسسة أو الفرع، والصلاحيات تحددها عضويتك في المؤسسة والفرع. لا يوجد تسجيل ذاتي للموظفين.',
    staffBtn: 'دخول الموظفين',
    teamTitle: 'دخول فريق المكتب',
    teamLead: 'ادخل ببريدك وكلمة المرور، وننقلك إلى مساحة مكتبك.',
    teamBtn: 'دخول',
    continue: 'متابعة',
    continueStaff: 'متابعة إلى مكتبك',
    continuePortal: 'متابعة إلى بوابتي',
    tierMismatch: 'هذا الحساب لا يدخل من «{chosen}». بحسب صلاحياتك ادخل من «{right}» بالبريد وكلمة المرور نفسيهما.',
    tierGoTo: 'الانتقال إلى «{right}»',
    roleFallback: { admin: 'مدير المؤسسة', branch_manager: 'مدير الفرع', supervisor: 'مشرف', operations_manager: 'مدير العمليات',
      accounts_manager: 'مدير الحسابات', accountant: 'محاسب', clearance_staff: 'موظف تخليص', transport_staff: 'موظف نقل', client: 'عميل (بوابة العميل)' }
  };
  function interp(s, vars) {
    return vars ? String(s).replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; }) : s;
  }
  function tr(k, vars) {
    var key = 'login.' + k;
    if (I && typeof I.t === 'function') {
      var s = I.t(key, vars);
      if (s && s !== key) return s;
    }
    return T[k] != null ? interp(T[k], vars) : k;
  }
  function lang() { return I && typeof I.lang === 'function' ? I.lang() : 'ar'; }

  /* ---- document title follows the language (the original hero title + brand) ---- */
  document.documentElement.removeAttribute('data-theme');   // no dark theme any more
  function setDocTitle() {
    var v = tr('pageTitle');
    if (v && v !== 'pageTitle') document.title = v + ' | ' + (window.MarsaI18n && typeof window.MarsaI18n.brand === 'function' ? window.MarsaI18n.brand() : 'Marsa');
  }
  window.addEventListener('marsa:langchange', setDocTitle);
  setDocTitle();

  var hashAtLoad = location.hash || '';
  var searchAtLoad = location.search || '';
  var params = parseParams(hashAtLoad.replace(/^#/, ''));
  var query = parseParams(searchAtLoad.replace(/^\?/, ''));
  var recoveryMode = params.type === 'recovery' || query.mode === 'reset';
  var linkErrorAtLoad = !!(params.error || params.error_code || query.error || query.error_code);
  var confirmedAtLoad = params.type === 'signup' || query.confirmed === '1';
  var fromPwa = query.source === 'pwa';
  var signedOutAtLoad = query.signedout === 'all' ? 'all' : (query.signedout === '1' ? 'one' : '');
  var mfaAtLoad = query.mfa === '1';
  // legacy step 8: sent back by app-shell.js after an e-mail code session that is not allowed (reason code only)
  var otpAtLoad = /^[a-z_]{1,40}$/.test(query.otp || '') ? query.otp : '';
  var securityAtLoad = query.security === '1';
  // the session cap ended the previous session (supa.js expiredHref → login.html?expired=1&next=…#staff|#client)
  var expiredAtLoad = query.expired === '1';
  var routing = false;
  // owner review 26 Nov: the platform home page links here as login.html?from=platform (no tab forced: the visitor is
  // an office owner or employee and is routed by their own tiers); «العودة إلى الموقع» then goes back to the platform page
  if (query.from === 'platform') $$('.lg-back').forEach(function (a) { a.setAttribute('href', 'index.html'); });
  // owner 2026-12-15: from the Marsa home → Marsa branding (site-profile.js, loaded after this file, then applies the
  // contact hooks only) and the brand / breadcrumb links back to the Marsa home; from the office site → office branding
  var fromPlatform = query.from === 'platform';
  if (fromPlatform) {
    if (document.body) document.body.setAttribute('data-site-contact-only', '');
    $$('.lg-brand, .breadcrumb a[data-i18n="login.home"]').forEach(function (a) { a.setAttribute('href', 'index.html'); });
  }
  // owner 2026-12-15: the three tier tabs only when MARSA_CONFIG.loginTiers === true (off by default; code kept)
  var TIERS_ON = !!(window.MARSA_CONFIG && window.MARSA_CONFIG.loginTiers === true);

  function parseParams(s) {
    var o = {};
    String(s || '').split('&').forEach(function (kv) {
      if (!kv || kv.indexOf('=') === -1) return;
      var i = kv.indexOf('=');
      try { o[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' ')); } catch (e) { /* ignore */ }
    });
    return o;
  }
  // Only same-site pages from this allow-list may be used as "next" (an optional #route of
  // plain characters is kept, e.g. admin.html#transactions/<uuid>); anything else is ignored.
  var NEXT_PAGES = ['portal.html', 'admin.html', 'platform.html', 'ocr.html', 'bulk-upload.html', 'help.html'];
  function safeNext() {
    var n = String(query.next || '').replace(/^\.?\//, '');
    var m = /^([a-z-]+\.html)(#[A-Za-z0-9/_-]{1,120})?$/.exec(n);
    return m && NEXT_PAGES.indexOf(m[1]) !== -1 ? n : '';
  }
  function nextPage(n) { return String(n || '').split('#')[0]; }
  // hours of the session cap (api.sessionMaxHours(): 12 by default, 0 = no cap); 0 when unknown
  function capHours() {
    var h = api && typeof api.sessionMaxHours === 'function' ? Number(api.sessionMaxHours()) : 0;
    return isFinite(h) && h > 0 ? h : 0;
  }
  // drop one parameter from the address bar (the others and the hash stay: ?next= still works after a reload)
  function dropQueryParam(name) {
    if (!Object.prototype.hasOwnProperty.call(query, name)) return;
    delete query[name];
    var rest = Object.keys(query).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(query[k]); }).join('&');
    searchAtLoad = rest ? '?' + rest : '';
    try { history.replaceState(null, '', location.pathname + searchAtLoad + location.hash); } catch (e) { /* ignore */ }
  }
  function cleanUrl(keepHash) {
    // ?from=platform is kept (the Marsa branding and landing survive a reload)
    try { history.replaceState(null, '', location.pathname + (fromPlatform ? '?from=platform' : '') + (keepHash ? '#' + keepHash : '')); } catch (e) { /* ignore */ }
  }

  /* ---- invitation token: ?invite=<64 hex> → sessionStorage, out of the address bar ---- */
  var INVITE_KEY = 'marsa_invite';
  var TOKEN_RE = /^[0-9a-f]{64}$/i;
  var inviteToken = null;
  var inviteFromUrl = false;   // the token came in THIS page's address (a link anyone could have sent)
  // marker set by the invite sign-up form of this tab: {t: token, e: e-mail}. Only with it may
  // the page accept automatically after the confirmation link (never from URL flags alone).
  var SIGNUP_KEY = 'marsa_invite_signup';
  function readSignupMarker() {
    try { var m = JSON.parse(sessionStorage.getItem(SIGNUP_KEY) || 'null'); return m && typeof m === 'object' ? m : null; } catch (e) { return null; }
  }
  function storeSignupMarker(m) {
    try { if (m) sessionStorage.setItem(SIGNUP_KEY, JSON.stringify(m)); else sessionStorage.removeItem(SIGNUP_KEY); } catch (e) { /* storage blocked */ }
  }
  function storeInvite(t) { try { if (t) sessionStorage.setItem(INVITE_KEY, t); else sessionStorage.removeItem(INVITE_KEY); } catch (e) { /* storage blocked: memory only */ } }
  (function readInvite() {
    if (query.invite != null) {
      inviteFromUrl = true;
      var t = String(query.invite).trim();
      inviteToken = TOKEN_RE.test(t) ? t.toLowerCase() : '';
      storeInvite(inviteToken || null);
      delete query.invite;
      // rebuild the URL without the token (keep the other parameters and the hash)
      var rest = Object.keys(query).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(query[k]); }).join('&');
      try { history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + location.hash); } catch (e) { /* ignore */ }
      searchAtLoad = rest ? '?' + rest : '';
      return;
    }
    try { var s = sessionStorage.getItem(INVITE_KEY); if (s && TOKEN_RE.test(s)) inviteToken = s; } catch (e) { /* ignore */ }
  })();
  function clearInvite() { inviteToken = null; invitePreview = null; storeInvite(null); storeSignupMarker(null); }

  /* ---- UI helpers ---- */
  var msgBox = $('[data-auth-msg]');
  var msgActionFn = null;   // the optional button under the message (tier mismatch → the right tab)
  function msgAction() { return msgBox ? msgBox.querySelector('[data-auth-msg-action]') : null; }
  (function () {
    var b = msgAction();
    if (b) b.addEventListener('click', function () { var f = msgActionFn; if (f) f(); });
  })();
  function showMsg(text, type, action) {
    if (!msgBox) return;
    msgBox.className = 'alert alert-' + (type || 'info') + ' mb-3';
    msgBox.querySelector('[data-auth-msg-text]').textContent = text;
    var ab = msgAction();
    msgActionFn = action ? action.run : null;
    if (ab) { ab.hidden = !action; ab.textContent = action ? action.label : ''; }
    msgBox.hidden = false;
    try { msgBox.focus({ preventScroll: false }); } catch (e) { msgBox.focus(); }
  }
  function hideMsg() { if (msgBox) msgBox.hidden = true; }

  var VIEWS = ['loading', 'tabs', 'forgot', 'reset', 'session', 'demo', 'invite', 'mfa', 'security'];
  function showView(name) {
    VIEWS.forEach(function (v) {
      var el = $('[data-auth-view="' + v + '"]');
      if (el) el.hidden = v !== name;
    });
  }
  function showClientSub(name) {   // signin | signup
    $$('[data-client-sub]').forEach(function (el) { el.hidden = el.getAttribute('data-client-sub') !== name; });
  }
  function showInviteSub(name) {   // accept | signin | signup | none
    $$('[data-invite-sub]').forEach(function (el) { el.hidden = el.getAttribute('data-invite-sub') !== name; });
  }
  /* ---- the three office tiers + the client panel ----
     which: 'org' | 'mgmt' | 'management' | 'staff' | 'client'. byUser: the visitor chose it (a click, a #hash link). */
  var TIER_ORDER = ['org', 'mgmt', 'staff'];
  var TIER_TABS = { org: 'tab-org', mgmt: 'tab-management', staff: 'tab-staff' };
  var TIER_HASH = { org: 'org', mgmt: 'management', staff: 'staff' };
  var HASH_TIER = { org: 'org', management: 'mgmt', staff: 'staff' };
  var TIER_TEXT = {
    org: { tab: 'tierOrgTab', title: 'tierOrgTab', lead: 'tierOrgLead', btn: 'tierOrgTab' },
    mgmt: { tab: 'tierMgmtTab', title: 'tierMgmtTab', lead: 'tierMgmtLead', btn: 'tierMgmtTab' },
    staff: { tab: 'tierStaffTab', title: 'staffTitle', lead: 'staffLead', btn: 'staffBtn' }
  };
  var MGMT_ROLES = ['admin', 'branch_manager', 'supervisor'];
  var currentTier = 'staff', clientMode = false;
  var tierFromUser = false;   // only a tier the visitor picked is enforced (expectTier); see the initial state
  var tabByCode = false;      // a tab click made by selectTab(), not by the visitor
  var tabsBound = false;      // the #hash handlers of the tabs are bound (after the initial selection)
  function tierOf(which) { return !TIERS_ON ? 'staff' : (HASH_TIER[which] || (TIER_TABS[which] ? which : 'staff')); }
  function tierLabel(tier) { return tr((TIER_TEXT[tier] || TIER_TEXT.staff).tab); }
  // the tiers of the signed-in user from my_context() (order: org, mgmt, staff); [] = no staff membership
  function userTiers(ctx) {
    var ms = (ctx && ctx.memberships) || [], has = { org: false, mgmt: false, staff: false };
    ms.forEach(function (m) {
      if (!m || !m.role || m.role === 'client') return;
      // trust the server: my_context's is_owner is already the effective owner status (its legacy fallback included)
      if ('is_owner' in m) { if (m.is_owner === true) has.org = true; }
      // an older server without the key: an org-wide admin counts as the owner (today's behaviour)
      else if (m.role === 'admin' && !m.branch_id) has.org = true;
      if (MGMT_ROLES.indexOf(m.role) !== -1) has.mgmt = true; else has.staff = true;
    });
    return TIER_ORDER.filter(function (k) { return has[k]; });
  }
  function tierDest(tier) { return tier === 'org' ? 'admin.html#team' : 'admin.html#dashboard'; }
  // the tier the staff form expects (null = route by the user's own tiers)
  function staffExpect() { return TIERS_ON && tierFromUser ? currentTier : null; }
  function setTierText(el, key) {
    if (!el) return;
    el.setAttribute('data-i18n', 'login.' + key);   // i18n.js re-applies it on a language change
    if (!el.getAttribute('data-label')) el.textContent = tr(key);   // not while a busy button shows «working…»
  }
  // panels, link rows, the tier texts and the e-mail code block follow currentTier / clientMode
  function syncTiers() {
    var cp = document.getElementById('client'), sp = document.getElementById('staff');
    if (cp) cp.hidden = !clientMode;
    if (sp) {
      sp.hidden = clientMode;
      // tiers off: no visible tab names the panel → a region labelled by its own title
      sp.setAttribute('role', TIERS_ON ? 'tabpanel' : 'region');
      sp.setAttribute('aria-labelledby', TIERS_ON ? TIER_TABS[currentTier] : 'staff-title');
    }
    var box = $('[data-tiers]'), cl = $('[data-client-link-row]'), tl = $('[data-team-link-row]');
    if (box) box.hidden = clientMode || !TIERS_ON;
    if (cl) cl.hidden = clientMode;
    if (tl) tl.hidden = !clientMode;
    var tx = TIERS_ON ? TIER_TEXT[currentTier] : { title: 'teamTitle', lead: 'teamLead', btn: 'teamBtn' };
    setTierText($('[data-tier-title]'), tx.title);
    setTierText($('[data-tier-lead]'), tx.lead);
    setTierText($('[data-tier-btn]'), tx.btn);
    // the e-mail code login lives on the staff tier only
    if (otpBox && otpOn()) otpBox.hidden = currentTier !== 'staff';
  }
  function selectTab(which, byUser) {
    if (which === 'client') {
      clientMode = true;
      if (tabsBound && document.getElementById('client')) {   // as the old client tab did once its #hash handler was bound
        try { history.replaceState(null, '', location.pathname + searchAtLoad + '#client'); } catch (e) { /* ignore */ }
      }
      syncTiers();
      return;
    }
    clientMode = false;
    currentTier = tierOf(which);
    if (byUser && TIERS_ON) tierFromUser = true;
    var tab = document.getElementById(TIER_TABS[currentTier]);
    // mark the selection here too: main.js may bind its tab handlers after this runs (it then keeps the selected tab)
    $$('[data-tier]').forEach(function (t) {
      t.setAttribute('aria-selected', String(t === tab));
      t.setAttribute('tabindex', t === tab ? '0' : '-1');
    });
    tabByCode = true;
    try { if (tab) tab.click(); } finally { tabByCode = false; }   // main.js: aria-selected / tabindex; auth.js: the #hash
    syncTiers();
  }
  function setBusy(form, busy) {
    var btn = form.querySelector('button[type="submit"]');
    $$('input, button, select', form).forEach(function (el) { el.disabled = busy; });
    if (btn) btnBusy(btn, busy);
  }
  function btnBusy(btn, busy) {
    if (busy) { btn.setAttribute('data-label', btn.textContent); btn.textContent = tr('working'); btn.setAttribute('aria-busy', 'true'); btn.disabled = true; }
    else {
      if (btn.getAttribute('data-label')) btn.textContent = btn.getAttribute('data-label');
      btn.removeAttribute('data-label'); btn.removeAttribute('aria-busy'); btn.disabled = false;
    }
  }
  function fieldError(input, msg) {
    var g = input.closest('.form-group');
    if (!g) return;
    var err = g.querySelector('.form-error');
    if (msg) {
      g.classList.add('has-error'); input.setAttribute('aria-invalid', 'true');
      if (err) err.textContent = msg;
    } else {
      g.classList.remove('has-error'); input.removeAttribute('aria-invalid');
    }
  }
  function clearErrors(form) { $$('.form-control', form).forEach(function (i) { fieldError(i, null); }); }
  function normDigits(s) {
    return String(s || '').replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 1632); })
      .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 1776); });
  }
  function normPhone(s) {
    var v = normDigits(s).replace(/[\s().-]/g, '');
    if (v.indexOf('+966') === 0) v = '0' + v.slice(4);
    else if (v.indexOf('00966') === 0) v = '0' + v.slice(5);
    else if (/^966\d{9}$/.test(v)) v = '0' + v.slice(3);
    if (/^5\d{8}$/.test(v)) v = '0' + v;
    return /^05\d{8}$/.test(v) ? v : null;
  }
  function validEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim()) && String(s).length <= 160; }
  function validPassword(s) { return typeof s === 'string' && s.length >= 8 && s.length <= 72 && /[A-Za-z؀-ۿ]/.test(s) && /\d/.test(s); }
  function errText(err) { return (err && err.message) || (api && api.errorMessage ? api.errorMessage(err) : tr('unknownError')); }

  /* ---- password show/hide toggles ---- */
  $$('[data-toggle-password]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var input = document.getElementById(btn.getAttribute('aria-controls'));
      if (!input) return;
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? tr('hidePw') : tr('showPw'));
    });
  });

  /* ---- routing by role ----
     expectTier: 'org' | 'mgmt' | 'staff' (the tier tab the visitor signed in from) or null */
  function routeByRole(expectTier) {
    if (routing) return Promise.resolve();
    routing = true;
    var aalP = typeof api.mfaAal === 'function' ? api.mfaAal() : Promise.resolve({ data: null, error: null });
    return Promise.all([api.myContext(true), aalP]).then(function (rs) {
      var r = rs[0];
      var ctx = r.data || {};
      // staff in any organization (multi-org users pick the org in admin.html), split into the three tiers
      var tiers = r.error ? [] : userTiers(ctx);
      var staff = tiers.length > 0;
      // two-step verification before any routing (MFA_SPEC §5.3); its onDone calls routeByRole(expectTier) again at aal2
      if (!r.error && mfaStep(ctx, (rs[1] && rs[1].data) || {}, expectTier)) { routing = false; return; }
      // the wrong tier tab (after the two-step step): signed out at once, the right tab named
      if (expectTier && staff && tiers.indexOf(expectTier) === -1) { routing = false; return tierMismatch(expectTier, tiers[0]); }
      var platform = !r.error && !!ctx.is_platform_admin;
      var next = safeNext();
      var tier = expectTier && tiers.indexOf(expectTier) !== -1 ? expectTier : tiers[0];
      // staff: any allowed page (else org → #team, mgmt / staff → #dashboard); platform-only admin: platform.html; client: portal.html
      var dest = staff ? (next || tierDest(tier))
        : (platform ? 'platform.html' : (nextPage(next) === 'portal.html' ? next : 'portal.html'));
      // owner 2026-12-15: a platform admin entering from the Marsa home (and no safe ?next=) → the platform console
      if (fromPlatform && platform && staff && !next) dest = 'platform.html';
      // a client-only account signed in through the office form (any tier, enforced or not): a short notice first
      if ((expectTier || fromStaffForm) && !staff && !platform) {
        showMsg(tr('notStaff'), 'warning');
        setTimeout(function () { location.replace(dest); }, 1800);
        return;
      }
      showMsg(tr('signedIn'), 'success');
      location.replace(dest);
    });
  }

  /* ---- the wrong tier tab: sign out, name the right one, a button to it (the e-mail stays in the form) ---- */
  function tierMismatch(chosen, right) {
    var em = $('#st-email');
    var email = (em && em.value) || otpEmail || '';
    return api.signOut().then(function () {
      showView('tabs'); showClientSub('signin');
      selectTab(chosen);
      if (em && email) em.value = email;
      var pw = $('#st-password'); if (pw) pw.value = '';
      showMsg(tr('tierMismatch', { chosen: tierLabel(chosen), right: tierLabel(right) }), 'warning', {
        label: tr('tierGoTo', { right: tierLabel(right) }),
        run: function () {
          hideMsg();
          selectTab(right, true);
          var f = $(em && em.value ? '#st-password' : '#st-email'); if (f) f.focus();
        }
      });
    });
  }

  /* ---- two-step verification step (view "mfa") ----
     true when a challenge / enrollment screen is shown instead of routing */
  function mfaStep(ctx, aal, expectTier) {
    var Mfa = window.MarsaMfa, host = $('[data-mfa-host]');
    if (!Mfa || !host || typeof api.mfaState !== 'function') return false;   // the server still denies admin access at aal1
    var st = api.mfaState(ctx);
    var challenge = (aal.current === 'aal1' && aal.next === 'aal2') || (st.required && !st.satisfied && st.enrolled);
    var enroll = !challenge && st.required && !st.satisfied;
    if (!challenge && !enroll) return false;
    hideMsg();
    showView('mfa');
    var opts = {
      required: st.required,
      onDone: function () { routing = false; routeByRole(expectTier); },
      onCancel: function () {
        api.signOut().then(function () {
          showView('tabs'); selectTab(expectTier || (fromClientForm ? 'client' : currentTier)); showClientSub('signin');
          showMsg(tr('signedOut'), 'info');
        });
      }
    };
    if (challenge) Mfa.renderChallenge(host, opts); else Mfa.renderEnroll(host, opts);
    return true;
  }

  /* ---- account security (view "security") ---- */
  function showSecurity() {
    hideMsg();
    showView('security');
    var host = $('[data-security-host]');
    return api.myContext(true).then(function (r) {
      if (r.error && r.error.code === 'MRS_AUTH_REQUIRED') { showView('tabs'); return; }
      if (window.MarsaMfa && host) window.MarsaMfa.renderManage(host, { ctx: r.error ? null : r.data });
    });
  }

  /* ---- signed-in panel ---- */
  function showSession(user) {
    var who = $('[data-session-email]');
    if (who) who.textContent = (user && user.email) || '';
    // «متابعة» names where it goes: office staff → «متابعة إلى مكتبك», clients → «متابعة إلى بوابتي» (neutral until known)
    var cb = $('[data-continue]');
    setTierText(cb, 'continue');
    if (cb && typeof api.myContext === 'function') {
      api.myContext().then(function (r) {
        if (!r || r.error) return;
        var staff = userTiers(r.data).length > 0, platform = !!(r.data && r.data.is_platform_admin);
        setTierText(cb, staff ? 'continueStaff' : (platform ? 'continue' : 'continuePortal'));
      });
    }
    showView('session');
  }

  /* ======================================================================
     DEMO MODE
     ====================================================================== */
  if (!api || !api.isOnline()) {
    showView('demo');
    if (api && api.isMisconfigured && api.isMisconfigured()) {
      var mc = $('[data-demo-misconfig]');
      if (mc) mc.hidden = false;
    }
    if (inviteToken !== null) {
      // an invitation cannot be used without the online setup
      showMsg(inviteToken ? tr('inviteDemo') : tr('inviteInvalid'), 'warning');
      clearInvite();
    }
    return;
  }

  /* ======================================================================
     ONLINE MODE
     ====================================================================== */
  document.documentElement.setAttribute('data-auth-ready', 'loading');
  $$('[data-online-only]').forEach(function (el) { el.hidden = false; });
  // #org / #management / #staff → that tier; #client / #signup (and the client sign-up confirmation) → the client panel;
  // no hash → the staff tier (the office team is the main way in; clients use the link under the tiers)
  var hashName = hashAtLoad.replace(/^#/, '');
  var initialTab = HASH_TIER[hashName] ? hashName
    : (/staff/.test(hashAtLoad) ? 'staff' : (/client|signup/.test(hashAtLoad) || confirmedAtLoad ? 'client' : 'staff'));
  // a tier is enforced only when the visitor picked it: arriving on the new #org / #management links — not the legacy
  // #staff link (linked from the site header, sign-outs, the admin gate, app-shell), not the tab a sign-out,
  // session-cap, two-step or e-mail-code redirect lands on, and not the default tab
  tierFromUser = TIERS_ON && !!HASH_TIER[hashName] && hashName !== 'staff' && !(expiredAtLoad || mfaAtLoad || otpAtLoad || signedOutAtLoad);
  // until the session is known: a neutral loading state (no form flash before a PWA redirect)
  if (inviteToken) { showView('invite'); showInviteSub('none'); }
  else showView('loading');
  selectTab(initialTab);
  showClientSub(/signup/.test(hashAtLoad) ? 'signup' : 'signin');

  // keep the #org / #management / #staff / #client / #signup anchors working after load
  window.addEventListener('hashchange', function () {
    var h = location.hash, ht = HASH_TIER[h.replace(/^#/, '')];
    // only the new #org / #management links pick a tier; a #staff link lands on the staff tab without enforcing it
    if (ht) { if (ht === 'staff') tierFromUser = false; showView('tabs'); showClientSub('signin'); selectTab(ht, TIERS_ON && ht !== 'staff'); }
    else if (h === '#client' || h === '#signup') { showView('tabs'); selectTab('client'); showClientSub(h === '#signup' ? 'signup' : 'signin'); }
  });
  $$('[data-tab-hash]').forEach(function (t) {
    t.addEventListener('click', function () {
      try { history.replaceState(null, '', location.pathname + searchAtLoad + '#' + t.getAttribute('data-tab-hash')); } catch (e) { /* ignore */ }
      var tier = t.getAttribute('data-tier');
      if (!tier) return;
      // main.js ran first (aria-selected) and toggled #staff per tab: the shared panel is put right here
      if (!tabByCode && TIERS_ON) tierFromUser = true;
      currentTier = TIERS_ON ? tier : 'staff'; clientMode = false;
      syncTiers();
    });
  });
  tabsBound = true;
  // keyboard selection (main.js moves aria-selected without a click): follow it
  if (typeof MutationObserver === 'function') {
    var tierObs = new MutationObserver(function () {
      var on = $$('[data-tier]').filter(function (t) { return t.getAttribute('aria-selected') === 'true'; })[0];
      if (!on || tabByCode) return;
      var tier = on.getAttribute('data-tier');
      // in the client panel main.js may still re-select a tier tab (its late init): only put the panels back
      // (tiers off: never a tier choice, but the panels are still put back after main.js toggled #staff)
      if (TIERS_ON && !clientMode && tier !== currentTier) {
        currentTier = tier; tierFromUser = true;
        try { history.replaceState(null, '', location.pathname + searchAtLoad + '#' + TIER_HASH[tier]); } catch (e) { /* ignore */ }
      }
      syncTiers();
    });
    $$('[data-tier]').forEach(function (t) { tierObs.observe(t, { attributes: true, attributeFilter: ['aria-selected'] }); });
  }
  // the small client link under the tiers, and back to the tiers from the client panel
  $$('[data-go-client]').forEach(function (b) {
    b.addEventListener('click', function () { hideMsg(); selectTab('client'); showClientSub('signin'); var f = $('#ci-email'); if (f) f.focus(); });
  });
  $$('[data-go-team]').forEach(function (b) {
    b.addEventListener('click', function () {
      hideMsg(); showClientSub('signin'); selectTab(currentTier);   // back to the tiers: not a tier choice by itself
      var tab = TIERS_ON ? document.getElementById(TIER_TABS[currentTier]) : $('#st-email'); if (tab) tab.focus();
    });
  });

  // view switches
  $$('[data-go-signup]').forEach(function (b) { b.addEventListener('click', function () { hideMsg(); showClientSub('signup'); var f = $('#su-name'); if (f) f.focus(); }); });
  $$('[data-go-signin]').forEach(function (b) { b.addEventListener('click', function () { hideMsg(); showClientSub('signin'); var f = $('#ci-email'); if (f) f.focus(); }); });
  $$('[data-go-forgot]').forEach(function (b) {
    b.addEventListener('click', function () {
      hideMsg();
      var src = $('#' + (b.getAttribute('data-email-from') || 'ci-email'));
      var fe = $('#fp-email');
      if (src && fe && src.value) fe.value = src.value.trim();
      showView('forgot');
      if (fe) fe.focus();
    });
  });
  $$('[data-go-tabs]').forEach(function (b) {
    b.addEventListener('click', function () { hideMsg(); if (inviteToken && invitePreview) { showView('invite'); showInviteSub('signin'); } else showView('tabs'); });
  });

  /* ---- sign-in (client + staff share Supabase auth) ---- */
  // onSignedIn(): what happens after a successful sign-in (default: route by role)
  // expect: the expected tier (a value, or a function read at submit time), null for the client form
  var fromStaffForm = false;
  var fromClientForm = false;   // the last sign-in came from the client form (a two-step cancel returns there)
  function bindSignIn(form, emailId, pwId, expect, onSignedIn) {
    if (!form) return;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      hideMsg(); clearErrors(form);
      var em = $('#' + emailId), pw = $('#' + pwId), bad = false;
      if (!validEmail(em.value)) { fieldError(em, tr('email')); bad = true; }
      if (!pw.value) { fieldError(pw, tr('required')); bad = true; }
      if (bad) { (form.querySelector('[aria-invalid="true"]') || em).focus(); return; }
      setBusy(form, true);
      fromStaffForm = form.id === 'staff-signin-form';
      fromClientForm = form.id === 'client-signin-form';
      var tier = typeof expect === 'function' ? expect() : (expect || null);
      api.signIn(em.value.trim(), pw.value).then(function (r) {
        if (r.error) { setBusy(form, false); pw.value = ''; showMsg(errText(r.error), 'danger'); return; }
        pw.value = '';
        var next = onSignedIn ? onSignedIn(r.data) : routeByRole(tier);
        return Promise.resolve(next).then(function () { setBusy(form, false); });
      });
    });
  }
  bindSignIn($('#client-signin-form'), 'ci-email', 'ci-password', null);
  bindSignIn($('#staff-signin-form'), 'st-email', 'st-password', staffExpect);

  /* ---- legacy step 8: optional e-mail code login (staff only; docs/online/LEGACY_REPORTS_AR.md) ----
     Shown only when the platform switch of this site is on (MARSA_CONFIG.emailOtpLogin === true → api.emailOtpEnabled()).
     signInWithOtp never creates a user (shouldCreateUser: false) and the page shows ONE message whatever the answer, so
     nobody learns whether an address has an account. 60 s between codes, at most 5 wrong codes per code on this page (Supabase
     keeps its own expiry / rate limits). After the code: otpGate() (otp_session_check + the platform switch) — not allowed →
     signed out at once; allowed → routeByRole(null) (no tier enforced), where the two-step verification (aal2) is asked as for a password session. */
  var OTP_COOLDOWN_S = 60, OTP_MAX_TRIES = 5;
  var otpBox = $('[data-otp]'), otpReq = $('#otp-request-form'), otpVer = $('#otp-verify-form');
  var otpEmail = '', otpTries = 0, otpUntil = 0, otpTimer = null;
  // «valid for a limited time» + the session length (api.sessionMaxHours()) under both code forms
  function otpNote() {
    var h = capHours(), txt = h ? tr('otpValidity', { h: h }) : tr('otpValidityNoCap');
    $$('[data-otp-note]').forEach(function (el) { el.textContent = txt; });
  }
  function otpOn() { return !!(otpBox && typeof api.emailOtpEnabled === 'function' && api.emailOtpEnabled() && typeof api.requestEmailOtp === 'function' && typeof api.otpGate === 'function'); }
  function otpCooldown() {
    var cd = $('[data-otp-cooldown]'), rs = $('[data-otp-resend]');
    var left = Math.max(0, Math.ceil((otpUntil - Date.now()) / 1000));
    if (cd) cd.textContent = left ? tr('otpWait', { s: left }) : '';
    if (rs) rs.disabled = left > 0;
    if (!left && otpTimer) { clearInterval(otpTimer); otpTimer = null; }
  }
  function otpSend(email, form) {
    if (Date.now() < otpUntil) { otpCooldown(); return Promise.resolve(); }
    setBusy(form, true);
    return api.requestEmailOtp(email).then(function (r) {
      setBusy(form, false);
      // the same answer for an unknown address, a portal user or a staff member (no enumeration); only the network differs
      if (r.error && r.error.code === 'MRS_NETWORK') { showMsg(errText(r.error), 'danger'); return; }
      otpEmail = email; otpTries = 0; otpUntil = Date.now() + OTP_COOLDOWN_S * 1000;
      if (otpTimer) clearInterval(otpTimer);
      otpTimer = setInterval(otpCooldown, 1000); otpCooldown();
      otpReq.hidden = true; otpVer.hidden = false;
      var sent = $('[data-otp-sent]'); if (sent) sent.textContent = tr('otpSent');
      showMsg(tr('otpSent'), 'info');
      var c = $('#otp-code'); if (c) { c.value = ''; c.focus(); }
    });
  }
  function otpBlockedText(reason) { return tr(reason === 'org_disabled' ? 'otpOrgDisabled' : reason === 'no_staff_membership' ? 'otpStaffOnly' : 'otpNotAllowed'); }
  if (otpOn()) {
    otpBox.hidden = currentTier !== 'staff';   // the staff tier only (syncTiers keeps it so)
    otpNote();
    window.addEventListener('marsa:langchange', otpNote);
    var opener = $('[data-otp-open]');
    if (opener) opener.addEventListener('click', function () {
      hideMsg();
      var open = otpReq.hidden && otpVer.hidden;
      otpReq.hidden = !open; otpVer.hidden = true;
      opener.setAttribute('aria-expanded', String(open));
      var em = $('#otp-email'), st = $('#st-email');
      if (open && em) { if (!em.value && st && st.value) em.value = st.value; em.focus(); }
    });
    otpReq.addEventListener('submit', function (e) {
      e.preventDefault(); hideMsg(); clearErrors(otpReq);
      var em = $('#otp-email');
      if (!validEmail(em.value)) { fieldError(em, tr('email')); em.focus(); return; }
      otpSend(em.value.trim().toLowerCase(), otpReq);
    });
    var resend = $('[data-otp-resend]');
    if (resend) resend.addEventListener('click', function () { hideMsg(); if (otpEmail) otpSend(otpEmail, otpVer); });
    otpVer.addEventListener('submit', function (e) {
      e.preventDefault(); hideMsg(); clearErrors(otpVer);
      var c = $('#otp-code'), code = normDigits(c.value).replace(/\D/g, '');
      if (!/^\d{6,10}$/.test(code)) { fieldError(c, tr('otpCodeError')); c.focus(); return; }
      if (otpTries >= OTP_MAX_TRIES) { otpVer.hidden = true; otpReq.hidden = false; showMsg(tr('otpLocked'), 'warning'); return; }
      setBusy(otpVer, true);
      api.verifyEmailOtp(otpEmail, code).then(function (r) {
        if (r.error) {
          setBusy(otpVer, false); c.value = '';
          otpTries++;
          if (otpTries >= OTP_MAX_TRIES) { otpVer.hidden = true; otpReq.hidden = false; showMsg(tr('otpLocked'), 'warning'); return; }
          showMsg(r.error.code === 'AUTH_RATE' ? errText(r.error) : tr('otpWrong', { n: OTP_MAX_TRIES - otpTries }), 'danger');
          return;
        }
        return api.otpGate().then(function (g) {
          var gd = (g && g.data) || {};
          if (gd.allowed !== true) {
            return api.signOut().then(function () {
              setBusy(otpVer, false); otpVer.hidden = true; otpReq.hidden = false;
              showMsg(otpBlockedText(gd.reason), 'warning');
            });
          }
          setBusy(otpVer, false);
          fromStaffForm = true;
          return routeByRole(null);   // the e-mail code login never enforces a tier: routed by the user's own tiers
        });
      });
    });
  }

  /* ---- client sign-up ---- */
  var signupRedirect = location.origin + location.pathname.replace(/[^/]*$/, '') + 'login.html?confirmed=1';
  var su = $('#client-signup-form');
  if (su) su.addEventListener('submit', function (e) {
    e.preventDefault();
    hideMsg(); clearErrors(su);
    var name = $('#su-name'), phone = $('#su-phone'), em = $('#su-email'), pw = $('#su-password'), pw2 = $('#su-password2'), ack = $('#su-ack');
    var bad = false, p = normPhone(phone.value);
    if (String(name.value).trim().length < 2 || String(name.value).trim().length > 120) { fieldError(name, tr('name')); bad = true; }
    if (!p) { fieldError(phone, tr('phone')); bad = true; }
    if (!validEmail(em.value)) { fieldError(em, tr('email')); bad = true; }
    if (!validPassword(pw.value)) { fieldError(pw, tr('password')); bad = true; }
    if (pw2.value !== pw.value) { fieldError(pw2, tr('passwordMatch')); bad = true; }
    var ackGroup = ack.closest('.form-group');
    if (!ack.checked) { if (ackGroup) ackGroup.classList.add('has-error'); bad = true; } else if (ackGroup) ackGroup.classList.remove('has-error');
    if (bad) { (su.querySelector('[aria-invalid="true"]') || name).focus(); return; }
    setBusy(su, true);
    api.signUp(em.value.trim(), pw.value, { fullName: String(name.value).trim(), phone: p, locale: lang(), redirectTo: signupRedirect })
      .then(function (r) {
        setBusy(su, false);
        pw.value = ''; pw2.value = '';
        if (r.error) { showMsg(errText(r.error), 'danger'); return; }
        if (r.data && r.data.session) { return routeByRole(null); }   // email confirmation disabled on this project
        su.reset();
        showClientSub('signin');
        showMsg(tr('signupSent'), 'success');
      });
  });

  /* ---- forgot password ---- */
  var fp = $('#forgot-form');
  if (fp) fp.addEventListener('submit', function (e) {
    e.preventDefault();
    hideMsg(); clearErrors(fp);
    var em = $('#fp-email');
    if (!validEmail(em.value)) { fieldError(em, tr('email')); em.focus(); return; }
    setBusy(fp, true);
    var redirect = location.origin + location.pathname.replace(/[^/]*$/, '') + 'login.html?mode=reset';
    api.resetPassword(em.value.trim(), redirect).then(function (r) {
      setBusy(fp, false);
      // same message whether or not the address exists (no account enumeration)
      if (r.error && r.error.code === 'AUTH_RATE') { showMsg(errText(r.error), 'warning'); return; }
      if (r.error && r.error.code === 'MRS_NETWORK') { showMsg(errText(r.error), 'danger'); return; }
      showMsg(tr('resetSent'), 'success');
    });
  });

  /* ---- reset (new password after the recovery link) ---- */
  var rp = $('#reset-form');
  if (rp) rp.addEventListener('submit', function (e) {
    e.preventDefault();
    hideMsg(); clearErrors(rp);
    var pw = $('#rp-password'), pw2 = $('#rp-password2'), bad = false;
    if (!validPassword(pw.value)) { fieldError(pw, tr('password')); bad = true; }
    if (pw2.value !== pw.value) { fieldError(pw2, tr('passwordMatch')); bad = true; }
    if (bad) { (rp.querySelector('[aria-invalid="true"]') || pw).focus(); return; }
    setBusy(rp, true);
    api.getSession().then(function (s) {
      if (!s.data) { setBusy(rp, false); showMsg(tr('resetNoSession'), 'danger'); return; }
      return api.updatePassword(pw.value).then(function (r) {
        setBusy(rp, false);
        pw.value = ''; pw2.value = '';
        if (r.error) { showMsg(errText(r.error), 'danger'); return; }
        recoveryMode = false;
        cleanUrl();
        if (M.toast) M.toast(tr('resetDone'), 'success');
        showMsg(tr('resetDone'), 'success');
        if (inviteToken) return api.getSession().then(function (s2) { startInvite(s2.data, false); });
        routeByRole(null);
      });
    });
  });

  /* ---- sign-out (this device / all devices) + continue (signed-in panel) ---- */
  $$('[data-sign-out]').forEach(function (b) {
    b.addEventListener('click', function () {
      b.disabled = true;
      api.signOut().then(function () {
        b.disabled = false;
        showView('tabs'); selectTab('staff'); showClientSub('signin');
        showMsg(tr('signedOut'), 'info');
      });
    });
  });
  $$('[data-sign-out-all]').forEach(function (b) {
    b.addEventListener('click', function () {
      btnBusy(b, true);
      api.signOutEverywhere().then(function (r) {
        btnBusy(b, false);
        if (r.error) { showMsg(errText(r.error), 'danger'); return; }
        showView('tabs'); selectTab('staff'); showClientSub('signin');
        showMsg(tr('signedOutAll'), 'info');
      });
    });
  });
  $$('[data-continue]').forEach(function (b) { b.addEventListener('click', function () { fromClientForm = false; routeByRole(null); }); });
  $$('[data-go-security]').forEach(function (b) { b.addEventListener('click', function () { showSecurity(); }); });
  $$('[data-go-session]').forEach(function (b) {
    b.addEventListener('click', function () {
      hideMsg();
      api.getSession().then(function (s) { if (s.data) showSession(s.data.user); else showView('tabs'); });
    });
  });

  /* ======================================================================
     INVITATION
     ====================================================================== */
  var invitePreview = null;
  function roleLabel(p) {
    var l = lang();
    return (l === 'en' ? p.role_label_en : p.role_label_ar) || p.role_label_ar ||
      (I && I.has && I.has('login.role_' + p.role) ? I.t('login.role_' + p.role) : (T.roleFallback[p.role] || p.role || ''));
  }
  function fmtDate(d) {
    if (!d) return '';
    if (I && typeof I.fmtDate === 'function') return I.fmtDate(d, { time: true });
    try { return new Date(d).toLocaleString('ar-SA-u-nu-latn-ca-gregory'); } catch (e) { return String(d); }
  }
  function renderInvite() {
    var p = invitePreview;
    if (!p) return;
    var l = lang();
    var set = function (sel, v) { var el = $(sel); if (el) el.textContent = v == null ? '' : String(v); };
    set('[data-invite-org]', (l === 'en' && p.org_name_en) ? p.org_name_en : (p.org_name_ar || p.org_name_en || ''));
    set('[data-invite-role]', roleLabel(p));
    set('[data-invite-email]', p.email_masked || '');
    set('[data-invite-expires]', fmtDate(p.expires_at));
    var br = $('[data-invite-branch-row]');
    if (br) br.hidden = !p.branch_name_ar;
    set('[data-invite-branch]', p.branch_name_ar || '');
    var lo = $('[data-invite-loading]'); if (lo) lo.hidden = true;
    var card = $('[data-invite-card]'); if (card) card.hidden = false;
  }
  window.addEventListener('marsa:langchange', renderInvite);

  // session: current Supabase session (or null); autoAccept: accept right away when signed in
  function startInvite(session, autoAccept) {
    hideMsg();
    showView('invite'); showInviteSub('none');
    var lo = $('[data-invite-loading]'); if (lo) lo.hidden = false;
    var card = $('[data-invite-card]'); if (card) card.hidden = true;
    return api.invitationPreview(inviteToken).then(function (r) {
      if (r.error) {
        if (lo) lo.hidden = true;
        if (r.error.code === 'MRS_NOT_FOUND' || r.error.code === 'MRS_EXPIRED' || r.error.code === 'MRS_INVALID') {
          clearInvite();
          if (session) showSession(session.user); else showView('tabs');
          showMsg(tr('inviteInvalid'), 'danger');
        } else {
          showMsg(tr('inviteRetry') + ' ' + errText(r.error), 'danger');
        }
        return;
      }
      invitePreview = r.data || {};
      renderInvite();
      if (session) {
        var se = $('[data-invite-session-email]'); if (se) se.textContent = (session.user && session.user.email) || '';
        showInviteSub('accept');
        if (autoAccept) return acceptNow();
      } else {
        showInviteSub('signin');
      }
    });
  }
  function acceptNow() {
    var btn = $('[data-invite-accept]');
    if (!inviteToken) return Promise.resolve();
    if (btn) btnBusy(btn, true);
    var role = invitePreview && invitePreview.role;
    return api.acceptInvitation(inviteToken).then(function (r) {
      if (btn) btnBusy(btn, false);
      if (r.error) {
        var c = r.error.code;
        api.getSession().then(function (s) {
          if (c === 'MRS_NOT_FOUND' || c === 'MRS_EXPIRED') {
            clearInvite();
            if (s.data) showSession(s.data.user); else showView('tabs');
            showMsg(tr('inviteInvalid'), 'danger');
            return;
          }
          showView('invite');
          if (s.data) {
            var se = $('[data-invite-session-email]'); if (se) se.textContent = (s.data.user && s.data.user.email) || '';
            showInviteSub('accept');
          } else showInviteSub('signin');
          showMsg(c === 'MRS_EMAIL_MISMATCH' ? tr('inviteMismatch') : c === 'MRS_EMAIL_UNCONFIRMED' ? tr('inviteUnconfirmed') : errText(r.error),
            c === 'MRS_EMAIL_UNCONFIRMED' ? 'warning' : 'danger');
        });
        return;
      }
      var d = r.data || {};
      clearInvite();
      role = d.role || role;
      showMsg(tr('inviteAccepted'), 'success');
      var dest = role === 'client' ? 'portal.html' : 'admin.html#dashboard';
      var setOrg = d.org_id && role !== 'client' ? api.setActiveOrg(d.org_id) : Promise.resolve();
      return setOrg.then(function () { routing = true; location.replace(dest); });
    });
  }
  var acceptBtn = $('[data-invite-accept]');
  if (acceptBtn) acceptBtn.addEventListener('click', function () { hideMsg(); acceptNow(); });
  $$('[data-invite-go]').forEach(function (b) {
    b.addEventListener('click', function () {
      hideMsg();
      var to = b.getAttribute('data-invite-go');
      showInviteSub(to);
      var f = $(to === 'signup' ? '#ivs-name' : '#iv-email'); if (f) f.focus();
    });
  });
  $$('[data-invite-switch]').forEach(function (b) {
    b.addEventListener('click', function () {
      b.disabled = true;
      api.signOut().then(function () {
        storeInvite(inviteToken);   // signOut clears per-user storage; this invitation continues
        b.disabled = false; hideMsg(); showInviteSub('signin'); var f = $('#iv-email'); if (f) f.focus();
      });
    });
  });
  $$('[data-invite-dismiss]').forEach(function (b) {
    b.addEventListener('click', function () {
      clearInvite();
      api.getSession().then(function (s) {
        if (s.data) showSession(s.data.user); else { showView('tabs'); selectTab('staff'); showClientSub('signin'); }
        showMsg(tr('inviteDismissed'), 'info');
      });
    });
  });
  // sign in with the invited e-mail → accept right away (no role routing first)
  bindSignIn($('#invite-signin-form'), 'iv-email', 'iv-password', null, function () { return acceptNow(); });

  // sign up with the invited e-mail; accept after confirmation + sign-in
  var ivs = $('#invite-signup-form');
  if (ivs) ivs.addEventListener('submit', function (e) {
    e.preventDefault();
    hideMsg(); clearErrors(ivs);
    var name = $('#ivs-name'), phone = $('#ivs-phone'), em = $('#ivs-email'), pw = $('#ivs-password'), pw2 = $('#ivs-password2'), ack = $('#ivs-ack');
    var bad = false, p = phone.value.trim() ? normPhone(phone.value) : '';
    if (String(name.value).trim().length < 2 || String(name.value).trim().length > 120) { fieldError(name, tr('name')); bad = true; }
    if (p === null) { fieldError(phone, tr('phone')); bad = true; }
    if (!validEmail(em.value)) { fieldError(em, tr('email')); bad = true; }
    if (!validPassword(pw.value)) { fieldError(pw, tr('password')); bad = true; }
    if (pw2.value !== pw.value) { fieldError(pw2, tr('passwordMatch')); bad = true; }
    var ackGroup = ack.closest('.form-group');
    if (!ack.checked) { if (ackGroup) ackGroup.classList.add('has-error'); bad = true; } else if (ackGroup) ackGroup.classList.remove('has-error');
    if (bad) { (ivs.querySelector('[aria-invalid="true"]') || name).focus(); return; }
    setBusy(ivs, true);
    var email = em.value.trim();
    api.signUp(email, pw.value, { fullName: String(name.value).trim(), phone: p || '', locale: lang(), redirectTo: signupRedirect })
      .then(function (r) {
        setBusy(ivs, false);
        pw.value = ''; pw2.value = '';
        if (r.error) { showMsg(errText(r.error), 'danger'); return; }
        if (r.data && r.data.session) return acceptNow();   // email confirmation disabled on this project
        storeSignupMarker({ t: inviteToken, e: email.toLowerCase() });
        ivs.reset();
        var ie = $('#iv-email'); if (ie) ie.value = email;
        showInviteSub('signin');
        showMsg(tr('inviteSignupSent'), 'success');
      });
  });

  /* ---- auth events ---- */
  api.onAuth(function (event) {
    if (event === 'PASSWORD_RECOVERY') { recoveryMode = true; hideMsg(); showView('reset'); var f = $('#rp-password'); if (f) f.focus(); }
  });

  /* ---- initial state ---- */
  api.ready().then(function (r) {
    document.documentElement.setAttribute('data-auth-ready', r.error ? 'error' : 'ready');
    if (r.error) {
      if (!inviteToken) showView('tabs');
      showMsg(tr('loadFail'), 'danger'); $$('form[data-auth-form]').forEach(function (f) { setBusy(f, true); }); return;
    }
    return api.getSession().then(function (s) {
      var session = s.data;
      if (linkErrorAtLoad && !session) {
        cleanUrl(); showView(recoveryMode ? 'forgot' : 'tabs'); showMsg(tr('linkError'), 'danger'); return;
      }
      if (recoveryMode) {
        if (session) { showView('reset'); var f = $('#rp-password'); if (f) f.focus(); }
        else { cleanUrl(); showView('forgot'); showMsg(tr('resetNoSession'), 'danger'); }
        return;
      }
      if (inviteToken) {
        // Back from the e-mail confirmation link in this tab → accept straight away, but only
        // when this tab itself started the invite sign-up for this token and the signed-in
        // e-mail is the one used there. A crafted login.html?invite=…&confirmed=1 link (or
        // #type=signup) only shows the preview + accept button (no silent joining).
        var mk = readSignupMarker();
        var auto = !!(session && confirmedAtLoad && !inviteFromUrl && mk && mk.t === inviteToken
          && session.user && String(session.user.email || '').toLowerCase() === mk.e);
        if (confirmedAtLoad || inviteFromUrl) cleanUrl();
        return startInvite(session, auto);
      }
      if (inviteToken === '') {   // ?invite= present but not a well-formed token
        inviteToken = null;
        if (session) showSession(session.user); else showView('tabs');
        showMsg(tr('inviteInvalid'), 'danger');
        return;
      }
      if (session && typeof api.otpGate === 'function') {
        return api.otpGate().then(function (g) {
          var gd = (g && g.data) || {};
          if (gd.allowed === false) {
            return api.signOut().then(function () { showView('tabs'); selectTab('staff'); showMsg(otpBlockedText(gd.reason), 'warning'); });
          }
          return afterSession(session);
        });
      }
      return afterSession(session);
    });
  });
  // the page state for a (signed-in or not) visitor once the e-mail code gate is passed
  function afterSession(session) {
    {   // (kept as a block: the body was the tail of the initial-state handler)
      if (session) {
        if (expiredAtLoad) dropQueryParam('expired');   // signed in again meanwhile (another tab): no notice
        if (securityAtLoad) return showSecurity();
        // sent here for two-step verification (app-shell / admin / platform gates): that step at once
        if (mfaAtLoad) return routeByRole(null);
        // back from the confirmation link, or the installed app starting: go straight in
        if (confirmedAtLoad || fromPwa) { cleanUrl(); return routeByRole(null); }
        showSession(session.user);
        return;
      }
      showView('tabs');
      if (mfaAtLoad) { selectTab('staff'); return; }
      if (confirmedAtLoad) { cleanUrl('client'); showMsg(tr('confirmed'), 'success'); return; }
      if (expiredAtLoad) {
        dropQueryParam('expired');
        var eh = capHours();
        showMsg(eh ? tr('sessionExpired', { h: eh }) : tr('sessionExpiredNoCap'), 'warning');
        return;
      }
      if (signedOutAtLoad) {
        cleanUrl(location.hash.replace(/^#/, ''));
        showMsg(tr(signedOutAtLoad === 'all' ? 'signedOutAll' : 'signedOut'), 'info');
        return;
      }
      if (fromPwa) cleanUrl(location.hash.replace(/^#/, ''));
      if (otpAtLoad) { cleanUrl('staff'); selectTab('staff'); showMsg(otpBlockedText(otpAtLoad), 'warning'); }
    }
  }
})();
