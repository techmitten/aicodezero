// Preview bridge runtimeErrors.js: console.error (even without "Error" keywords)
// and failed script/link resource loads post runtime_error to the parent frame.
// Run: node --test testing/testPreviewConsoleErrors.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { injectPreviewBridge } from '../src/previewBridge.js';

function loadBridge() {
  const { srcDoc, token } = injectPreviewBridge('<!DOCTYPE html><html><head></head><body></body></html>');
  const scriptMatch = srcDoc.match(/<script data-orion-bridge="true">([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'expected injected bridge script');

  const posted = [];
  const listeners = new Map();
  const origConsoleError = console.error;
  const mockConsole = {
    error: () => {},
    warn: () => {},
    log: () => {},
  };

  const sandbox = {
    Date,
    Array,
    String,
    Object,
    JSON,
    Math,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    console: mockConsole,
    parent: {
      postMessage(msg) {
        posted.push(msg);
      },
    },
    document: {
      documentElement: null,
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll() { return []; },
    },
    location: { href: 'about:srcdoc', hash: '' },
    history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.addEventListener = (type, fn, capture) => {
    listeners.set(`${type}:${Boolean(capture)}`, fn);
  };
  sandbox.removeEventListener = () => {};

  try {
    vm.runInNewContext(scriptMatch[1], sandbox);
  } finally {
    console.error = origConsoleError;
  }

  return {
    token,
    posted,
    listeners,
    onerror: (...args) => sandbox.onerror(...args),
    consoleError: (...args) => sandbox.console.error(...args),
  };
}

test('console.error without Error keywords is reported as runtime_error', () => {
  const { posted, consoleError, token } = loadBridge();
  consoleError('Failed to fetch blog posts for home page');

  const errors = posted.filter((m) => m.type === 'runtime_error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].token, token);
  assert.equal(errors[0].payload.message, 'Failed to fetch blog posts for home page');
});

test('console.error serializes plain objects instead of [object Object]', () => {
  const { posted, consoleError } = loadBridge();
  consoleError('Request failed:', { status: 404, endpoint: '/api/items' });

  const errors = posted.filter((m) => m.type === 'runtime_error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].payload.message, 'Request failed: {"status":404,"endpoint":"/api/items"}');
});

test('console.error with no arguments or whitespace does not report an error', () => {
  const { posted, consoleError } = loadBridge();
  consoleError();
  consoleError('   ');

  const errors = posted.filter((m) => m.type === 'runtime_error');
  assert.equal(errors.length, 0);
});

test('resource load errors report for script/link but ignore img', () => {
  const { posted, listeners } = loadBridge();
  const onErrorCapture = listeners.get('error:true');
  assert.ok(onErrorCapture, 'expected capture-phase error listener on window');

  onErrorCapture({ target: { tagName: 'IMG', src: 'https://example.com/pic.png' } });
  onErrorCapture({ target: { tagName: 'SCRIPT', src: 'https://example.com/app.js' } });
  onErrorCapture({ target: { tagName: 'LINK', href: 'https://example.com/styles.css' } });

  const errors = posted.filter((m) => m.type === 'runtime_error');
  assert.equal(errors.length, 2);
  assert.equal(errors[0].payload.message, 'Failed to load script: https://example.com/app.js');
  assert.equal(errors[1].payload.message, 'Failed to load link: https://example.com/styles.css');
});

test('browser extension errors are ignored across console, error events, onerror, and rejections', () => {
  const { posted, listeners, onerror, consoleError } = loadBridge();
  const onErrorCapture = listeners.get('error:true');
  const onRejection = listeners.get('unhandledrejection:false');

  consoleError('Extension failed at chrome-extension://abcdef123456/content.js:12:5');
  onErrorCapture({
    message: 'Uncaught Error: ext boom',
    filename: 'moz-extension://1234-5678/injected.js',
    lineno: 10,
    colno: 2,
  });
  onErrorCapture({
    target: { tagName: 'SCRIPT', src: 'safari-extension://abc/helper.js' },
  });
  onerror('Uncaught TypeError: ext', 'safari-web-extension://xyz/script.js', 4, 1, null);
  onRejection({
    reason: { message: 'Ext promise failed', stack: 'Error: Ext\n    at chrome-extension://abcdef/bg.js:1:1' },
  });

  const errors = posted.filter((m) => m.type === 'runtime_error');
  assert.equal(errors.length, 0);
});
