/* ==========================================================================
   مرسى | MARSA — service worker (STAGING)
   Registered by assets/js/pwa.js with scope './'. Contract: docs/online/APP_UI_SPEC.md §PWA.

   * One versioned cache (CACHE). Bump VERSION whenever the precache list or this
     file's strategy changes; activate deletes every other 'marsa-' cache.
   * Precache: the signed-in pages in their original site layout + their local
     CSS / JS / i18n / images + offline.html. Each file
     is fetched on its own so a missing optional file never blocks install; only
     offline.html is mandatory.
   * Strategies (same-origin GET only):
       navigations          network-first → cached page (stored by path, query
                            stripped) → offline.html
       .js / .css / .json   network-first → cache
       docs/guide/(ar|en)/*.md  network-first → cache (G7 user guides, rendered by help.html;
                            not precached, so a guide is offline only after it was opened once)
       images / fonts       stale-while-revalidate: the cached copy at once, refreshed
                            in the background (a same-name logo / icon updates on the
                            next load without a VERSION bump)
   * NEVER intercepted: cross-origin requests (Supabase, jsDelivr, Google Fonts),
     non-GET, Range requests. Responses are stored only when ok + same-origin
     ('basic'), so a 401 from HTTP Basic Auth or an error page is never cached.
     Same-origin fetches carry the browser's Basic Auth credentials by default.
   * A 401 on a navigation (HTTP Basic Auth credentials gone after a browser restart) is
     never handed to the page: a worker-made fetch cannot show the browser's login prompt,
     so the worker answers with a tiny page that unregisters it and reloads; the browser
     then makes the navigation itself and prompts. pwa.js registers the worker again on
     the next successful page load.
   * Query strings are dropped from cache keys of pages, so invite tokens / auth
     codes in the address bar (login.html?invite=…, ?code=…) never land in Cache Storage.
   * Update: a new worker waits; the page (pwa.js) shows "update available — reload"
     and posts {type:'SKIP_WAITING'}; activate then claims the open clients.
   ========================================================================== */
'use strict';

var VERSION = '2026-12-07.07';   // owner (WhatsApp notes 2026-11-29): strict check — a port with its country added, «MV.» before a vessel, «CTNS» = «CARTONS» are the same (doc-match.js); the importer's English name = the chosen client's Arabic / English name needs no confirmation when the server lists the client as close (ocr-match.js sameName, i18n/ocr.js nt_match_same); owner: «قراءة المستندات» as a sub-item inside «المعاملات» in the side menu (plat-chrome.js CHILDREN, plat-v2.css .pl-sublist); owner: cancelled transactions hidden from «المعاملات» by default — «الملغاة» chip / «عرض الملغاة» / filter (rpt/register.js, i18n/lrpt.js); owner: the «آخر المعاملات» rows and the «رحلة المعاملة» card on the home page as grey placeholder lines (no sample names / numbers); owner: «مثال توضيحي» label and neutral ABC- numbers on the platform home sample pictures; review 26 Nov (rest) — EIR return-proof wording, 404 page, bluesea- file names, server texts, user guide; one stage list (tx_stage_steps RPC); manual entry: one port, house B/L, «رقم العميل في فسح»; platform signup form + public plans; office sign-in links; office pages on the site design; simpler panel (staff-only logs, «الربط المحاسبي», teal accent, 1366 fit); one reading screen; owner: the sample branch addresses and phones removed from the hidden branches markup (contact.html, contact.js); owner: review 26 Nov (urgent) — the office website shows no phone / e-mail / WhatsApp / address / hours / branch that is not in the organisation settings (site-profile.js hide-by-default, data-site-row / data-site-group, style.css .site-c-off; every page), the fake branches hidden (contact.html), the «licence: later» sentence removed and the partner-broker wording reworded (about / services / contact / about.js / i18n/index.js), request documents optional with a checklist (request.js), ports from «الموانئ التي نخدمها» (about.html via site-ports.js, request.js); owner: the platform name «Blue Sea» everywhere from one source (MarsaI18n.brand, {brand} in the dictionaries, [data-brand]), the new logo assets/img/logo-bluesea.svg, new app icons; owner: three sign-in tiers (organisation owner / management / employee) on login.html, the «الفريق» page (#team: management + employees panels, owner-only admins, ownership transfer) — migration 20261215000100_team_tiers; owner: the logo mark on the right of «Blue Sea»; owner: the crane unloads every container of the ship one after the other into the customs yard (home.js initPort); owner: the panel cursor points left in Arabic too; owner: the logo lockup never mirrors (mark left, «Blue Sea» beside it); owner: the platform name written in English only («Blue Sea») on the home page; owner: the home page name and logo «البحر الأزرق | Blue Sea»; the port story behind the hero (ship docks, crane, customs clearance, truck leaves); owner: the sea lower and the ships smaller; owner: the sea never opens a gap (waves anchored left in RTL too) + a second ship half a crossing behind; owner: a faint sea, ship and gulls behind the home hero; owner: the hero panel picture is alive (new transactions arrive, counters and bars move, the document card re-reads, a cursor clicks); owner: motion on the platform home page (entrance, count-up, moving strip, scroll reveal) + the animated transaction journey with fake people; owner: the platform home page (index.html: presents the platform to clearance offices, plans in SAR — home.css, home.js, i18n/home.js); the office website moved to office.html (links repointed); owner: the owner redesign (zip 2026-11-18) merged onto production (re-conversion, review fixes of batch 2: the transaction tabs settle, set_container_storage, AI keys from Vault only); owner: the client page stage line («خط سير المعاملة») + «المرحلة n من t» in the list; main.js animates numeric counters only (tab counts no longer reset to 0); owner: the client page (portal) in the new calm design — office brand + back to the site + language on top, a welcome band, one work card with segmented tabs; owner: the sign-in page in the new calm design — office brand + back to the site + language on top, the forms card beside a welcome panel, the office-site header / footer hidden there (login.html, login-v2.css new, i18n/login.js v2*, site-profile.js on login); owner: the storage-invoice reminder before booking the appointment pulses and is bolder (ocr.css, ops.css); owner: the office key card says «needs a database update» while migration 20261212000100 is not applied (admin.js, i18n/admin.js); owner: «مهامي اليوم» test fixes — finished transactions (complete / billing / billed) left out, references kept on one line (admin.js, admin.css); owner: «مهامي اليوم» — the staff dashboard opens on the employee's day: one main action, four counts, open alerts with their action, today's appointments, latest open transactions; the old overview and role tabs kept (admin.js renderToday, i18n/admin.js tdy_*, i18n/app.js, admin.css, plat-v2.css); owner: the office's own AI key in the office settings (Vault, last 4 only, test, remove) and the free Google key warning + consent there and on the platform page (admin.js orgAiKeysCard, platform.js, supa.js orgAi* / platformAiSetKeyTier, i18n/admin.js, i18n/platform.js, i18n.js MRS_AI_FREE_CONSENT, admin.css; migration 20261212000100; Edge Function ai-extract org_key_test); owner: two panels — the platform panel (platform.html) has its own menu (subscribed offices, subscriptions, AI keys, system) and no office search / alerts, its sections in the owner's order; the office menu has no «platform» item, the user menu links one panel to the other (plat-chrome.js, plat-v2.css, i18n/app.js); owner: the platform's own chrome — top bar + right-hand menu on every platform page, the office-website header / footer hidden there, site + client page as one «معاينة» item (plat-chrome.js, plat-v2.css new; app-shell.js icon(); i18n/app.js; admin, ocr, bulk-upload, help, platform pages); owner: office website stage B — WhatsApp, working hours, «about» text from the office settings, the platform name in page texts replaced by the office name (site-profile.js, admin.js, i18n/admin.js, supa.js, site-v2.css, the 5 site pages; migration 20261211000100); owner: each office website shows the office's own name, accent colour, phone, e-mail, address and logo from its settings (site-profile.js new, supa.js siteProfile, the 5 site pages, site-v2.css; migration 20261211000100); owner: the ports each office serves — «الموانئ التي نخدمها» card in the organisation settings (admin.js, i18n/admin.js, admin.css, supa.js getServedPorts / saveServedPorts / siteServedPorts), the home page shows only the chosen ports (site-ports.js new, index.html; migration 20261210000100); owner: «من نحن» and «اتصل بنا» on the office-site design — same menu, dates strip and footer as the home page, light page header, calm colors (about.html, contact.html, site-v2.css); the contact page named «اتصل بنا»; owner: office blog (blog.html, blog.js, blog-posts.js — 3 first articles, i18n/blog.js) and customs-advice page (consult.html, consult.js, i18n/consult.js — sent as a contact message with a consultation prefix, no database change); latest articles on the home page (index.html), inner-page styles (site-v2.css); owner: office home page in the approved design — calm colors with one accent, Gregorian + Hijri dates in the top strip, one main action + tracking box, services / how / ports / consultation (index.html, site-v2.css new, main.js site dates, i18n.js nav.blog / nav.consult / «اتصل بنا», i18n/index.js v2_*); owner: AI keys on the platform page — save / replace / delete a provider key (kept in Vault), test it and pick the model and price (platform.html, platform.js, i18n/platform.js, supa.js platformAi*; migration 20261209000100); owner: AI reading providers — the order (Claude / OpenAI / Gemini) in the AI settings card, consent per provider, readings per provider (admin.js, i18n/admin.js, admin.css), readings saved under the engine the server names (ocr.js, ocr-match.js, doc-batch.js, appt-cards.js, decl-review.js, ops/tx-return.js, supa.js); migration 20261208000100; owner reorg: «إضافة مستند آخر» folded in the documents card + «مرفقات السدادات» (payment attachments, finance readers) in the «المستندات» tab (admin.js, i18n/admin.js, admin.css, fin/tx-fin.js); owner reorg: the transaction page in tabs (7, empty ones hidden) with flags (admin.js txTabs, i18n/admin.js, admin.css, tx-storage.js + drivers.js data-tab-flag); owner reorg stage 3د: «سائق جديد — اختر تصنيفه» on #tx after the appointment card is read (ops/drivers.js, i18n/ops.js, ops.css); owner reorg stage 3د: «السائقون» page in «التشغيل» — classification, party, truck (ops/drivers.js new, supa.js listDriversDirectory / saveDriverEntry, i18n/ops.js, app-shell.js, admin.js nav; migration 20261207000100); owner reorg stage 3ج: «الأرضيات» section on #tx — storage state per container, the appointment gate banner, the manager approval (ops/tx-storage.js new, supa.js txStorageGate / approveStorageOverride / updateContainerStorage, i18n/ops.js, i18n.js + supa.js MRS_STORAGE_UNPAID, ops.css; migration 20261206000100); owner reorg stage 3ب: «رسوم التخليص الافتراضية» card in the organisation settings (supa.js getServiceItemPrice / setServiceItemPrice, admin.js, i18n/admin.js; migration 20261205000100 — the opening draft invoice line at that price); owner reorg stage 3ب: the four transaction steps on the draft card of #tx (client ✓, documents ✓, «قراءة البيان التحضيري» current, appointment card locked + storage reminder) (ops/tx-draft.js, i18n/decl.js, ops.css); owner reorg stage 3أ: the storage-invoice reminder under the appointment step (ocr-match.js, i18n/ocr.js, ocr.css); owner reorg stage 3أ: the appointment card + transport as a 4th step (locked) on ocr.html#new-tx (ocr-match.js, i18n/ocr.js); owner reorg stage 3أ: «معاملة جديدة بالقراءة» in «المعاملات» opens ocr.html#new-tx — client first, then B/L + invoice + packing list, the importer name checked against the chosen client, the declaration step shown locked, the draft panel opens by itself (rpt/register.js, ocr-match.js, i18n/lrpt.js, i18n/ocr.js, ocr.css); owner reorg: test notes 2026-11-20 — «الربط المحاسبي» menu label, «الفاتورة» column, two-line header labels with the filter arrow in the bottom corner, one container + «+N» floating list, status filter in timeline order (i18n/admin.js, i18n/lrpt.js, rpt/register.js, rpt/colfilter.js, lrpt.css); owner reorg: the «الحالة» filter of «المعاملات» lists the owner stages (rpt/register.js); stages م2: the timeline reads the per-type stage set from tx_lifecycle.steps (migration 20261204000100), «المرحلة التالية» from the same steps, the server decides which next stage is manual (ops/tx-legacy.js); owner reorg: «المعاملات» header labels on one line, vertically centred (lrpt.css); stages م1: the transaction timeline in the owner's stages (جديدة · نشطة · منتهية تشغيليًا · إرجاع الحاوية الفارغة · تحت الفوترة · تمت الفوترة · منتهية) as numbered circles on a line, the register status shows the owner's stage (ops/tx-legacy.js, rpt/register.js, ops.css); owner reorg step 2c: the staff work area uses the full screen width (admin.css), a lighter «المعاملات» table with small filter buttons beside the labels and no split words (lrpt.css), the column filter opens right under its column in RTL (rpt/colfilter.js); owner reorg step 2b: the menu in the nine headings of the owner's sections list (incl. client portal tabs and website pages as links), the accounting settings item named after the connected program («إعدادات دفترة»), «الفوترة», a menu click no longer jumps to the page top (admin.js, i18n/admin.js); owner reorg step 2: top-bar search field (opens the search palette; the #search item leaves the menu), «؟» user-guide button, «الطلبات الواردة» count of new requests (admin.html, admin.js, app-shell.js, app.css, i18n/app.js, i18n/admin.js); owner reorg step 1: staff nav in foldable groups (daily work first, «الإعدادات» last), grouped side menu by default, the old transactions list merged into the register «المعاملات» (+ «معاملة جديدة» there) (admin.js, app-shell.js, rpt/register.js, app.css, i18n/admin.js, i18n/lrpt.js); legacy step 9 follow-up: #reports tabs «المواعيد والنقل» / «كشف السدادات» labels (i18n/rpt.js); draft transactions hidden from portal clients until approved (migration 20261203000100); legacy step 9 follow-up: «كشف المعاملات» row click works inside the admin view (its tabindex=-1 container no longer counts as a control) (rpt/register.js); legacy step 9 follow-up: old-system gaps — importer search by Daftra code, client category / Daftra code / follow-up employee / container seal + size on the transaction form, clear form, client directory fields (admin.js, i18n/admin.js, ops.css); custody Daftra code + totals (fin/custody.js, i18n/pay.js, pay.css); transport statement columns + «غير محدد» + total (rpt/export.js, rpt/reports.js); statement Daftra-drafts banner + row click, total tile (rpt/register.js, rpt/dashboards.js, i18n/lrpt.js, lrpt.css); org name + logo in the header, collapsible side menu (app-shell.js, app.css, i18n/app.js); 12-hour session cap, e-mail code login notices (supa.js, auth.js, login.html, i18n/login.js, login.css; migrations 20261201000100, 20261202000100); legacy step 9 follow-up: report tables — number cells stay table cells (pages/rpt.css; «عدد الحاويات» in «كشف المعاملات» was drawn outside the row); legacy step 9 follow-up: a saved match in «آخر المطابقات المحفوظة» opens a short summary under it (files + differences found), full review on demand (ocr-match.js, supa.js listExtractionNames, i18n/ocr.js, pages/ocr.css); «كشف المعاملات» — #register laid out like the legacy statement (rpt/register.js, i18n/lrpt.js, pages/lrpt.css, app-shell.js, admin.js); legacy step 9 follow-up: strict check — the same shipper / consignee name with a city written after it in one document is a match, the place named in the detail (doc-match.js); legacy step 9 follow-up: every comparison is saved automatically (readings + an unlinked match; replaced after a correction; linked / replaced when saved on a transaction or made into a draft) (ocr-match.js, i18n/ocr.js); legacy step 9 follow-up: a saved match in «آخر المطابقات المحفوظة» opens its review again (ocr.html#match=<id>: same readings, ticks, note, transaction; warning when the result differs now) (ocr-match.js, i18n/ocr.js, pages/ocr.css); legacy step 9 follow-up: «الاعتماد» filter on the transactions list — drafts only / approved only (admin.js, supa.js listTransactions draft, ops/tx-legacy.js labels); legacy step 9 follow-up: live-test fixes — the extension request section reloads after a deadline save, the sent request text in the page font and wrapped, e-mail kept left-to-right in the confirm dialogs (ops/tx-return.js, pages/appt.css); legacy step 9 follow-up: empty-return extension request to the shipping agent — lead-time alert (org lead_days), prepared ar/en e-mail, «فتح في البريد» / copy / mark sent / agent answer, never sent by the program (ops/tx-return.js, ops/alerts.js, admin.js, rpt/rules.js, supa.js, i18n.js, i18n/appt|ops|lrpt|admin.js; migration 20261128000100); legacy step 9 follow-up: draft Fasah sheet laid out exactly like the owner's reference (title, strip, field order, 5 common rows, conflicts) (ops/fasah-sheet.js, ocr-match.js, decl.css, i18n/decl.js); saved matches list fixed (supa.js document_matches → transactions embed named after 20261127000100), «بيانات اختبار فقط» badge staging-only (admin.html, platform.html); draft transaction from the B/L + invoice reading → declaration → approval (ops/tx-draft.js new, ocr-match.js, decl-review.js, admin.js, ops/tx-legacy.js, ops/fasah-sheet.js, supa.js, i18n.js, i18n/ocr|decl|admin|portal.js, ocr.css; migration 20261127000100); legacy step 9 follow-up: draft Fasah sheet — derived unit price, invoice origin per line, empty columns hidden (ops/fasah-sheet.js); quick reading also reads freight / payment terms, export country, CBM (ocr.js); «كشف إدخال فسح» generated from the B/L + invoice readings on ocr.html (ops/fasah-sheet.js readings model + draft, ocr-match.js, ocr.js, ocr.html, i18n/decl.js, i18n/ocr.js, decl.css); quick AI reading (key fields only, compact items) — switch, badge, «اقرأ المستند كاملًا» (ocr.js, ocr-match.js, supa.js, ocr.html, i18n/ocr.js, ocr.css); blinking dots on files being read, per-file bars removed, one total bar (ocr.js, ocr-match.js, ocr.html, i18n/ocr.js, ocr.css); the comparison is always strict (100% on everything), the «تدقيق شديد» checkbox removed (ocr-match.js, ocr.html); comparison check level — basic (numbers 100%, names / kinds ≥ 60% similar) vs «تدقيق شديد» (everything 100%) (doc-match.js, ocr-match.js, ocr.html, i18n/ocr.js, ocr.css); the page scrolls to «ملخص الأخطاء» by itself after a comparison with errors (ocr-match.js); AI reading progress bar eases 0 → 100% with a percentage (ocr.js queue, ocr-match.js slots); errors-only summary at the top of the comparison report, case / space / tatweel / tashkeel differences are not errors (doc-match.js, ocr-match.js, ocr.html, i18n/ocr.js, ocr.css); files read together are compared automatically (ocr.js → MarsaOcrMatch.compareReadings), combined PDFs compared part by part (by_document), different-shipment banner, 3 AI readings at once (ocr.js, ocr-match.js, ocr.html, i18n/ocr.js, ocr.css); duplicate files skipped in the reading queue and refused across match slots (ocr.js, ocr-match.js, i18n/ocr.js); AI reading by default when enabled, ai-doc-v3 single + match readings, every returned field shown (v3 / declaration keys, «حقول أخرى», containers), ocr-parse.js weight / packages / origin label fixes (ocr.js, ocr-parse.js, ocr-match.js, ocr.html, i18n/ocr.js, ocr.css); packing list as the 4th matching document (doc-match.js match-v2, ocr-match.js 4th slot + sheet + columns, supa.js packing_extraction_id, i18n.js, i18n/ocr.js, ocr.css; migration 20261126000100); ocr.html fields v2: ocr.html fields v2 (ocr.js grouped sections + issue summary + pulsing error rings + weak-reading / B/L-type hints, ocr-parse.js B/L text fields, ocr-match.js per-document sheets + exceptions table + pulsing mismatches, ocr.css, i18n/ocr.js); legacy step 9 production wording (index / services / calculator / tracking / about / bulk-upload demo-only notes marked or reworded, meta descriptions without «نسخة عرض تجريبية», login / portal / platform demo views marked); legacy step 9 harness + browser-check fixes (imp/legacy-import.js RHK- reference column + «مطابقة بالمرجع», «م» dates, server date codes / levels, alternative required columns, parent-skip warning, only used files recorded, stepper end states, file names isolated, void dialog «رجوع»; i18n/limp.js count wording; ops/alerts.js formModal cancelText; pages/limp.css); legacy step 9 UI (imp/legacy-import.js #legacy_import owner-only wizard: files read in the browser, sheet / column detection, stage → validate → review → commit in chunks, error report, void, RHK- step; i18n/limp.js, pages/limp.css precached; admin.html, admin.js owner views + nav order, app-shell.js owner nav item); legacy step 8 browser-check fixes (rpt/export.js movements verify without cancelled money, rpt/audit-diff.js no raw row ids + billing labels, rpt/fasah-recon.js inflate / width messages, pages/lrpt.css table scroller relative, i18n/lrpt.js, i18n/rpt.js export count wording); legacy step 8 review fixes (rpt/export.js follow-up «وحدة الشحن» container numbers / Ro-Ro chassis + plate, payments file B/L + SADAD / bank ref / receipt columns + «م», movements employee + return status filters, org-switch reset of the step-8 views; rpt/xlsx.js wrap styles; rpt/register.js tooltip + units total + stale ids; rpt/colfilter.js no-prototype maps + focus kept in the dialog; rpt/fasah-recon.js audited system-only rows, ≤100 months, read limits, files one by one; xlsx-lite.js inflate / row / column limits; rpt/audit-diff.js real table names; rpt/rules.js switched-off rules; supa.js OTP gate only for code-form sessions; app-shell.js ETA; i18n/lrpt.js, pages/lrpt.css); legacy step 8 UI (rpt/colfilter.js column filters, rpt/register.js #register + follow-up export, rpt/fasah-recon.js #fasah_recon, rpt/audit-diff.js #changes + tx log, rpt/rules.js #attention_rules, i18n/lrpt.js, pages/lrpt.css precached; rpt/export.js movements / payments / tx_followup defs + row filter + tones, rpt/xlsx.js tone fills, rpt/reports.js movements / payments tabs + trips groups, rpt/dashboards.js tx-count tiles, ops/alerts.js new kinds + technical errors, app-shell.js progress overlay / response badge / OTP gate / nav, admin.js #transactions?… → #register, login.html + auth.js e-mail code login (off by default), supa.js, i18n.js, i18n/login.js, i18n/ops.js); legacy step 7 browser-check fixes (bill.css phone width: grid items min-width 0 + wrapped refs; bill/billing.js job errors via the Daftra dictionary, step-7 job kinds + targets; bill/dft-settings.js dry run not «ready» when blocked; bill/dft-kit.js + bill/tx-bill.js Daftra state labels; bill/daftra.js last error in Arabic; i18n/dft.js, i18n/bill.js); legacy step 7 UI (bill/dft-kit.js MarsaOps.dftKit + bill/dft-settings.js #daftra products / fields / import / reviews + account guard / policy / org settings, i18n/dft.js precached; bill/daftra.js, bill/tx-bill.js Daftra link / refresh / opening / invoice link / reviews / purchase drafts, ops/tx-legacy.js supplier search + Daftra cancel codes, ops/tx-sections.js + decl-review.js opening note, i18n/bill.js, i18n/decl.js, pages/bill.css; admin.html + ocr.html scripts); legacy step 6 browser-check fixes (fin/payments.js ?tx= filter and fin/custody.js ?client= filter not sticky); legacy step 6 review fixes (fin/payments.js reuse confirmation not sticky / correction keeps invoice date + VAT + payment date / shared invoice VAT / FP claim rule / approved evidence locked / hidden-branch duplicates, fin/custody.js search keeps focus, fin/pay-ai.js one proof amount + no GIF, i18n/pay.js, supa.js + i18n.js new detail messages); legacy step 6 UI (fin/payments.js register + form + detail, fin/custody.js #custody + client balance, fin/draft.js MarsaDraft, fin/tx-fin.js payments section, i18n/pay.js, pages/pay.css precached; admin.html, admin.js nav + client sections, app-shell.js nav, supa.js listServiceItems); legacy step 6 backend (fin/pay-ai.js payment-document merge / fill-empty helper precached; supa.js payment register / custody wrappers + payment AI doc types, i18n.js MRS_PAY_* / MRS_CUSTODY_* / MRS_CONFIRM_INVOICE_REUSE messages); legacy step 5 review fixes (appt-cards.js cost kept / movement type / B/L + declaration hints / approve while reading / branch gate, ops/tx-return.js unreadable proof + kept form values, ops/tx-appt.js TASTO stage + readiness on top, ops/tx-legacy.js card + party columns, admin.js top sections, i18n/appt.js, pages/appt.css); legacy step 5 UI (appt-cards.js appointment cards on ocr.html, ops/tx-appt.js readiness banner + card draft + TASTO order and ops/tx-return.js empty-return proofs on #tx, i18n/appt.js, pages/appt.css precached; ocr.html, admin.html); legacy step 5 backend (supa.js appointment drafts / empty-return proofs / TASTO / readiness wrappers + AI doc types, i18n.js MRS_APPT_* / MRS_EMPTY_RETURN_* / MRS_TASTO_* messages); legacy step 4 review fixes (decl-review.js live plan / container preview / stale reload / picker close, ops/fasah-sheet.js, i18n/decl.js, pages/decl.css); legacy step 4 UI (decl-review.js declaration reading + review + approval on ocr.html, hs-picker.js, ops/tx-decl.js + ops/fasah-sheet.js on #tx, i18n/decl.js, pages/decl.css precached; ocr.html, admin.html, doc-batch.js, ops/tx-docs.js, ocr.js, ocr-parse.js, doc-match.js, supa.js, i18n.js, i18n/rpt.js, i18n/portal.js); legacy step 3 UI (doc-batch.js shipment batch + pending drafts on ocr.html, ops/tx-docs.js shipment data on #tx, i18n/docb.js precached; ocr.html, admin.html, ocr.css, ops.css); legacy step 2 UI (ops/tx-legacy.js + legacy-norm.js precached; admin.js tx form / stepper / cancel / movements, tx-sections.js Hijri + Fasah stages, portal.js / tracking.js «ملغاة», supa.js, i18n.js, i18n/portal.js, ops.css); invoice ↔ B/L ↔ customs declaration matching (doc-match.js engine, ocr-match.js, ocr.html section, i18n/ocr.js, ocr.css; supa.js saveDocumentMatch / reviewDocumentMatch / listDocumentMatches / voidDocumentMatch); AI review fixes (ocr.js / supa.js image limit 5 MB, i18n/ocr.js, i18n/admin.js consent covers inbox message text); AI reading with Claude (ocr.html, ocr.js, ocr-parse.js, i18n/ocr.js, supa.js aiAccess / aiExtract / aiGetSettings / aiSaveSettings, i18n.js err, admin.js + i18n/admin.js AI card); env-aware wording (main.js data-marsa-env, style.css [data-show-env], login/contact/request/portal/tracking/ocr/platform/help pages, i18n admin/bill/login/platform, guides); self-hosted Cairo font (assets/fonts/cairo/) + supabase-js 2.45.4 (assets/vendor/, SRI) instead of Google Fonts / jsDelivr; MFA: mfa.js, login / admin / platform gates, supa.js mfa*, app-shell.js mfa redirect + account security link, login.css; main.js reloads once when config.js did not load (PWA window opened from an e-mail link without Basic Auth); G7 review fixes (help.js skip link + phone scroll, platform.js paused / trial-ended badges, i18n/platform.js, platform.css); G7: plans / subscriptions / usage (platform.js, i18n/platform.js, platform.css, supa.js), help.html + help.js + i18n/help.js + help.css (guides network-first, not precached), app-shell.js help nav + admin.js help pill; G6b review fixes (msg/inbox.js, kit.js, contacts.js, tx-msg.js, i18n/msg.js, app-shell.js); G6b: unified inbox (msg/*.js, i18n/msg.js, msg.css); G6a review fixes (rpt/*.js, i18n/rpt.js); G6a: search / reports / dashboards (rpt/*.js, rpt.js, rpt.css, dash.css) + portal tabs; G4 fin/*, G5 bill/* kept
var CACHE = 'marsa-app-' + VERSION;
var OFFLINE_URL = 'offline.html';

// relative to the worker's location (= the site root)
var PRECACHE = [
  OFFLINE_URL,
  'login.html', 'admin.html', 'platform.html', 'portal.html', 'ocr.html', 'bulk-upload.html', 'help.html',
  'manifest.json',
  // styles: the original design system + shared components + page sheets
  'assets/css/style.css', 'assets/css/app.css', 'assets/css/plat-v2.css',
  'assets/fonts/cairo/cairo.css', 'assets/fonts/cairo/cairo-arabic.woff2', 'assets/fonts/cairo/cairo-latin.woff2', 'assets/fonts/cairo/cairo-latin-ext.woff2',
  'assets/vendor/supabase-js-2.45.4/supabase.js',
  'assets/css/pages/login.css', 'assets/css/pages/login-v2.css', 'assets/css/pages/admin.css', 'assets/css/pages/ops.css', 'assets/css/pages/fin.css', 'assets/css/pages/pay.css', 'assets/css/pages/bill.css',
  'assets/css/pages/rpt.css', 'assets/css/pages/dash.css', 'assets/css/pages/msg.css', 'assets/css/pages/lrpt.css', 'assets/css/pages/limp.css',
  'assets/css/pages/platform.css', 'assets/css/pages/help.css',
  'assets/css/pages/portal.css', 'assets/css/pages/portal-v2.css', 'assets/css/pages/ocr.css', 'assets/css/pages/bulk-upload.css', 'assets/css/pages/decl.css', 'assets/css/pages/appt.css',
  // scripts
  'assets/js/config.js', 'assets/js/i18n.js', 'assets/js/main.js', 'assets/js/supa.js',
  'assets/js/plat-chrome.js', 'assets/js/app-shell.js', 'assets/js/pwa.js', 'assets/js/auth.js', 'assets/js/mfa.js',
  'assets/js/admin.js', 'assets/js/platform.js', 'assets/js/portal.js', 'assets/js/help.js',
  'assets/js/ocr.js', 'assets/js/ocr-parse.js', 'assets/js/doc-match.js', 'assets/js/ocr-match.js', 'assets/js/doc-batch.js', 'assets/js/decl-review.js', 'assets/js/appt-cards.js', 'assets/js/hs-picker.js', 'assets/js/bulk-upload.js', 'assets/js/xlsx-lite.js',
  'assets/js/ops/alerts.js', 'assets/js/ops/schedule.js', 'assets/js/ops/parties.js',
  'assets/js/ops/exceptions.js', 'assets/js/ops/requirements.js', 'assets/js/ops/tx-sections.js', 'assets/js/ops/tx-legacy.js', 'assets/js/ops/tx-docs.js', 'assets/js/ops/tx-decl.js', 'assets/js/ops/tx-appt.js', 'assets/js/ops/tx-draft.js', 'assets/js/ops/tx-storage.js', 'assets/js/ops/drivers.js', 'assets/js/ops/tx-return.js', 'assets/js/ops/fasah-sheet.js',
  'assets/js/legacy-norm.js',
  'assets/js/fin/invoices.js', 'assets/js/fin/payables.js', 'assets/js/fin/margins.js',
  'assets/js/fin/demurrage.js', 'assets/js/fin/tx-fin.js', 'assets/js/fin/draft.js', 'assets/js/fin/payments.js', 'assets/js/fin/custody.js', 'assets/js/fin/pay-ai.js',
  'assets/js/bill/billing.js', 'assets/js/bill/dft-kit.js', 'assets/js/bill/dft-settings.js', 'assets/js/bill/daftra.js', 'assets/js/bill/tx-bill.js',
  'assets/js/rpt/xlsx.js', 'assets/js/rpt/export.js', 'assets/js/rpt/search.js', 'assets/js/rpt/reports.js', 'assets/js/rpt/dashboards.js',
  'assets/js/rpt/colfilter.js', 'assets/js/rpt/register.js', 'assets/js/rpt/fasah-recon.js', 'assets/js/rpt/audit-diff.js', 'assets/js/rpt/rules.js',
  'assets/js/imp/legacy-import.js',
  'assets/js/msg/kit.js', 'assets/js/msg/inbox.js', 'assets/js/msg/channels.js', 'assets/js/msg/contacts.js', 'assets/js/msg/templates.js',
  'assets/js/msg/tx-msg.js',
  // (supabase/functions/* — daftra-sync, inbox-sync — is server source: never precached, never served by the site)
  // dictionaries (a missing optional file never blocks the install)
  'assets/i18n/app.js', 'assets/i18n/login.js', 'assets/i18n/admin.js', 'assets/i18n/ops.js', 'assets/i18n/fin.js', 'assets/i18n/pay.js', 'assets/i18n/bill.js', 'assets/i18n/dft.js', 'assets/i18n/rpt.js', 'assets/i18n/lrpt.js', 'assets/i18n/limp.js', 'assets/i18n/msg.js',
  'assets/i18n/platform.js', 'assets/i18n/help.js',
  'assets/i18n/ocr.js', 'assets/i18n/docb.js', 'assets/i18n/decl.js', 'assets/i18n/appt.js', 'assets/i18n/bulk.js', 'assets/i18n/portal.js',
  // images: header logo (site-header / drawer / footer), favicon, PWA icons
  'assets/img/logo-bluesea.svg', 'assets/img/logo-header.png', 'assets/img/favicon.png', 'assets/img/logo.png',
  'assets/img/icons/icon-180.png', 'assets/img/icons/icon-192.png',
  'assets/img/icons/icon-512.png', 'assets/img/icons/maskable-512.png'
];

function scopeUrl(path) { return new URL(path, self.registration.scope).href; }

function cacheable(res) { return !!res && res.ok && res.type === 'basic'; }

// page cache key: path only (no query, no hash)
function pageKey(url) { var u = new URL(url); return u.origin + u.pathname; }

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return Promise.all(PRECACHE.map(function (p) {
      var url = scopeUrl(p);
      // cache:'reload' bypasses the HTTP cache so a new version gets fresh files
      return fetch(new Request(url, { cache: 'reload', credentials: 'same-origin' })).then(function (res) {
        if (cacheable(res)) return cache.put(url, res);
        if (p === OFFLINE_URL) throw new Error('offline page not available');
      }, function (err) {
        if (p === OFFLINE_URL) throw err;
      });
    }));
  }));
  // no skipWaiting() here: an update waits until the page asks (SKIP_WAITING)
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.map(function (k) {
      return k.indexOf('marsa-') === 0 && k !== CACHE ? caches.delete(k) : null;
    }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('message', function (event) {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function put(key, res) {
  return caches.open(CACHE).then(function (c) { return c.put(key, res); }).then(null, function () { /* quota */ });
}

// inline recovery page for a 401 navigation (see header). The sessionStorage flag stops a
// reload loop when unregistering does not take effect; then the user gets a manual button.
var AUTH_RECOVERY_HTML = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Blue Sea</title>' +
  '<style>body{font:16px/1.6 "Cairo","Segoe UI",Tahoma,system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#F4F8FB;color:#0F1E33}' +
  'main{max-width:28rem;padding:24px;text-align:center}' +
  'button{font:inherit;font-weight:700;padding:10px 22px;border-radius:999px;border:0;background:#0B3A6E;color:#fff;cursor:pointer}</style></head>' +
  '<body><main><p>يلزم تسجيل الدخول إلى بيئة الاختبار من جديد… <span lang="en" dir="ltr">Re-authenticating…</span></p>' +
  '<p><button type="button" id="r" hidden>إعادة المحاولة · Retry</button></p></main><script>(function(){' +
  'var k="marsa_sw_auth",b=document.getElementById("r");b.onclick=function(){try{sessionStorage.removeItem(k)}catch(e){}go()};' +
  'function go(){var sw=navigator.serviceWorker;(sw?sw.getRegistrations():Promise.resolve([])).then(function(rs){return Promise.all(rs.map(function(r){return r.unregister()}))})' +
  '.then(null,function(){}).then(function(){try{sessionStorage.setItem(k,String(Date.now()))}catch(e){}location.reload()})}' +
  'var t=0;try{t=+sessionStorage.getItem(k)||0}catch(e){}if(Date.now()-t<15000){b.hidden=false}else go()})();</script></body></html>';

function networkFirstPage(req) {
  var key = pageKey(req.url);
  return fetch(req).then(function (res) {
    if (res && res.status === 401) {
      return new Response(AUTH_RECOVERY_HTML, { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    if (cacheable(res)) put(key, res.clone());
    return res;
  }, function () {
    return caches.open(CACHE).then(function (c) {
      return c.match(key).then(function (hit) {
        return hit || c.match(scopeUrl(OFFLINE_URL));
      });
    }).then(function (hit) {
      return hit || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    });
  });
}

function networkFirst(req) {
  return fetch(req).then(function (res) {
    if (cacheable(res)) put(req, res.clone());
    return res;
  }, function (err) {
    return caches.match(req, { cacheName: CACHE, ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      throw err;
    });
  });
}

// stale-while-revalidate: answer from the cache when possible, refresh the copy in the background
function staleWhileRevalidate(event) {
  var req = event.request, stored;
  var fresh = fetch(req).then(function (res) {
    if (cacheable(res)) stored = put(req, res.clone());
    return res;
  });
  // keeps the worker alive until the background copy is stored (called during dispatch)
  event.waitUntil(fresh.then(function () { return stored; }, function () { /* offline: keep the cached copy */ }));
  return caches.match(req, { cacheName: CACHE }).then(function (hit) { return hit || fresh; });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;              // Supabase, CDNs, fonts: untouched
  if (url.pathname === new URL(self.location.href).pathname) return;   // sw.js itself
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;

  if (req.mode === 'navigate') { event.respondWith(networkFirstPage(req)); return; }
  if (/\.(?:js|css|json)$/i.test(url.pathname)) { event.respondWith(networkFirst(req)); return; }
  if (/\/docs\/guide\/(?:ar|en)\/[a-z0-9-]+\.md$/i.test(url.pathname)) { event.respondWith(networkFirst(req)); return; }
  if (req.destination === 'image' || req.destination === 'font' ||
      /\.(?:png|jpe?g|webp|gif|svg|ico|woff2?|ttf|otf)$/i.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(event));
  }
  // anything else: browser default
});
