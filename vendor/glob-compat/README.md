# glob-compat

`package.json` overrides every `glob` in the dependency tree with this
folder. It is glob 14 (`>=14.0.6`, the first version with the fix for
GHSA-c6wh-w8c3-cv3g, which was not backported to glob 7) plus the old
callable/callback export that `@electron/asar` 3 and `rimraf` 2 (via `temp`)
still rely on.

Remove it (and the `glob` override) once `npm ls glob` shows nothing asking
for a version below 14.0.6.
