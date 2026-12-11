// Preview bridge source, part 18 of 18. Section 6: runtime error capture, and closes the IIFE.
//
// Plain text, not a module of its own: ./index.js joins every part in order
// into one IIFE that runs inside the preview frame, so all parts share one
// closure scope (a var or function here is visible in the others). Same rules
// as the rest of the bridge: ES5-ish, no backtick, no "</", and no "${" except
// the protocol constants in the prelude.
export default `  // ------------------------------------------------------------------
  // 6. Runtime error capture
  // ------------------------------------------------------------------
  var lastReportedError = '';
  var lastReportedTime = 0;
  var EXTENSION_URL_RE = /(?:chrome-extension|moz-extension|safari-extension|safari-web-extension):\\/\\//i;

  function isExtensionSource(val) {
    return typeof val === 'string' && EXTENSION_URL_RE.test(val);
  }

  // source: the script the error came from, when the browser names one (a
  // game's inlined file carries a sourceURL such as main.js).
  function reportRuntimeError(msg, line, col, source) {
    if (!msg || isExtensionSource(msg)) return;
    if (msg === 'Script error.' || msg === 'Script error') {
      msg = 'Script execution error' + (line ? ' at line ' + line : '');
    }
    var now = Date.now();
    var key = msg + ':' + (line || 0);
    if (key === lastReportedError && (now - lastReportedTime) < 1000) {
      return;
    }
    lastReportedError = key;
    lastReportedTime = now;
    post('runtime_error', { message: msg, line: line, col: col, source: typeof source === 'string' ? source.slice(0, 200) : '' });
  }

  window.addEventListener('error', function(e) {
    if (e && e.target && e.target !== window) {
      var tag = e.target.tagName;
      if (tag === 'SCRIPT' || tag === 'LINK') {
        var url = e.target.src || e.target.href;
        if (url && !isExtensionSource(url)) reportRuntimeError('Failed to load ' + tag.toLowerCase() + ': ' + url);
      }
      return;
    }
    if (isExtensionSource(e && e.filename) || isExtensionSource(e && e.error && e.error.stack)) return;
    var msg = (e && e.message) ? e.message : '';
    if ((!msg || msg === 'Script error.' || msg === 'Script error') && e && e.error && e.error.message) {
      msg = e.error.message;
    }
    reportRuntimeError(msg || (e && e.error ? String(e.error) : 'Script error'), e && e.lineno, e && e.colno, e && e.filename);
  }, true);

  window.onerror = function(message, source, lineno, colno, error) {
    if (isExtensionSource(source) || isExtensionSource(error && error.stack)) return;
    var msg = message;
    if ((!msg || msg === 'Script error.' || msg === 'Script error') && error && error.message) {
      msg = error.message;
    }
    reportRuntimeError(msg || 'Script error', lineno, colno, source);
  };

  window.addEventListener('unhandledrejection', function(e) {
    var reason = e ? e.reason : null;
    if (isExtensionSource(reason && reason.stack)) return;
    var msg = reason ? (reason.message || String(reason)) : 'Unhandled Promise Rejection';
    reportRuntimeError(msg);
  });

  var origConsoleError = console.error;
  console.error = function() {
    try {
      var args = Array.prototype.slice.call(arguments);
      origConsoleError.apply(console, args);
      var errStr = args.map(function(a) {
        if (a && a.stack) return a.stack;
        if (a && a.message) return a.message;
        if (typeof a === 'object' && a !== null) {
          try { return JSON.stringify(a); } catch (jsonErr) {}
        }
        return String(a);
      }).join(' ').trim();
      if (errStr) {
        reportRuntimeError(errStr.slice(0, 300));
      }
    } catch (err) {}
  };

})();`;
