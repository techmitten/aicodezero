'use strict'
// glob 7 consumers (@electron/asar 3, rimraf 2 via temp) call require('glob')
// as a function or pass a callback (directly or via util.promisify(glob.glob)).
// glob 14 only exports an async/Promise-returning named function. Expose a
// dual callback/Promise wrapper as both the callable default and .glob, with
// all other glob 14 named exports hung off it.
const real = require('glob-real')

function globCompat(pattern, options, cb) {
  if (typeof options === 'function') {
    cb = options
    options = undefined
  }
  if (typeof cb === 'function') {
    real.glob(pattern, options).then(
      (res) => cb(null, res),
      (err) => cb(err),
    )
    return
  }
  return real.glob(pattern, options)
}

for (const key of Object.keys(real)) {
  if (key !== 'glob') globCompat[key] = real[key]
}
globCompat.glob = globCompat
globCompat.default = globCompat

module.exports = globCompat
