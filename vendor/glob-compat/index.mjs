// See index.cjs. ESM consumers (rimraf 6+) import named exports from glob 14;
// older ESM code may use the default import.
export * from 'glob-real'
export { glob as default } from 'glob-real'
