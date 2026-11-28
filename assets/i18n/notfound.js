/* =====================================================================
   404.html — page dictionary (owner review 26 Nov 2026: a custom «page not found» page instead of the host default).
   The platform name only through '{brand}' (MarsaI18n.brand); the office name comes from site-profile.js.
   ===================================================================== */
(function () {
  'use strict';
  if (!window.MarsaI18n) return;
  window.MarsaI18n.register('nf', {
    ar: {
      eyebrow: 'خطأ 404',
      title: 'الصفحة غير موجودة',
      text: 'ربما تغيّر الرابط أو حُذفت الصفحة. تأكد من الرابط، أو انتقل إلى إحدى الصفحتين التاليتين.',
      officeHome: 'الصفحة الرئيسية للمكتب',
      platformHome: 'صفحة منصة {brand}',
      footClients: 'للعملاء',
      docTitle: 'الصفحة غير موجودة | {brand}'
    },
    en: {
      eyebrow: 'Error 404',
      title: 'Page not found',
      text: 'The link may have changed or the page was removed. Check the link, or go to one of the pages below.',
      officeHome: 'Office home page',
      platformHome: '{brand} platform page',
      footClients: 'For clients',
      docTitle: 'Page not found | {brand}'
    }
  });
  // <title> lives in <head>: follow the language from here (site-profile.js then names the office in it)
  function title() { document.title = window.MarsaI18n.t('nf.docTitle'); }
  title();
  window.addEventListener('marsa:langchange', title);
})();
