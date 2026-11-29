// Preview bridge source, part 17 of 18. Reporting AI-generated images.
//
// Plain text, not a module of its own: ./index.js joins every part in order
// into one IIFE that runs inside the preview frame, so all parts share one
// closure scope (a var or function here is visible in the others). Same rules
// as the rest of the bridge: ES5-ish, no backtick, no "</", and no "${" except
// the protocol constants in the prelude.
export default `  // ------------------------------------------------------------------
  // Report an AI image (lib/aiImageReport.js). A right-click, or a long
  // press on a phone, on an AI-made image asks the parent to open the
  // Report dialog. AI-made means: a Pollinations image (its URLs, or an
  // object URL Pollinations.image() returned), or a My images picture made
  // with AI Images (the parent marks those URLs with #aicodezero-ai). Other
  // images keep the browser's own menu. In edit mode the image menu opens
  // instead, and carries the same report data (aiImageReportFor).
  // ------------------------------------------------------------------
  var AI_REPORT_SIZE = 512;
  var POLLINATIONS_IMAGE_RE = /^https:[/][/](media|gen|image)[.]pollinations[.]ai[/]/;

  function isAiImageSrc(src) {
    if (!src) return false;
    if (/#aicodezero-ai$/.test(src)) return true;
    try { if (window.__aicodezeroAiImages && window.__aicodezeroAiImages[src]) return true; } catch (err) { /* page replaced it */ }
    return POLLINATIONS_IMAGE_RE.test(src);
  }

  // inside: also look within el (the edit menu's subject can be a wrapper).
  function aiImageIn(el, inside) {
    if (!el || el.nodeType !== 1) return null;
    var img = el.tagName === 'IMG' ? el : (el.closest ? el.closest('img') : null);
    if (!img && inside && el.querySelector) img = el.querySelector('img');
    return img && isAiImageSrc(img.currentSrc || img.src) ? img : null;
  }

  // The image fitted into 512x512 on white, as a JPEG data URL; '' when the
  // canvas is tainted (a cross-origin image without CORS).
  function aiReportImageData(img) {
    try {
      var w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) return '';
      var canvas = document.createElement('canvas');
      canvas.width = AI_REPORT_SIZE;
      canvas.height = AI_REPORT_SIZE;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, AI_REPORT_SIZE, AI_REPORT_SIZE);
      var scale = Math.min(AI_REPORT_SIZE / w, AI_REPORT_SIZE / h);
      var dw = Math.round(w * scale), dh = Math.round(h * scale);
      ctx.drawImage(img, Math.round((AI_REPORT_SIZE - dw) / 2), Math.round((AI_REPORT_SIZE - dh) / 2), dw, dh);
      return canvas.toDataURL('image/jpeg', 0.82);
    } catch (err) { return ''; }
  }

  function aiImageReportFor(el, inside) {
    var img = aiImageIn(el, inside);
    if (!img) return null;
    var src = String(img.currentSrc || img.src || '');
    // A Pollinations image is already public: its address is enough. The
    // rest (My images, Pollinations.image() object URLs) exist only here,
    // so they go as a 512x512 copy.
    var isPublic = POLLINATIONS_IMAGE_RE.test(src) && src.length <= 2000;
    return {
      image: isPublic ? '' : aiReportImageData(img),
      url: isPublic ? src : '',
      alt: String(img.getAttribute('alt') || '').slice(0, 300)
    };
  }

  document.addEventListener('contextmenu', function (e) {
    // The edit-mode menu already took it (and carries aiImage itself).
    if (e.defaultPrevented) return;
    var report = aiImageReportFor(e.target);
    if (!report) return;
    e.preventDefault();
    post('report-ai-image', report);
  }, true);

`;
