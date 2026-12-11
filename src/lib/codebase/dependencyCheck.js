import semver from 'semver';
import { npmLockPackages, readPackageJson } from './config.js';

function versionRange(value) {
  return typeof value === 'string' ? semver.validRange(value) : null;
}

// Check the npm lock's metadata for direct packages. When a package has
// changed version since the lock was written, its old peers no longer apply.
export function checkDependencyConflicts(files, packageManager) {
  if ((packageManager && packageManager !== 'npm') || !files['package-lock.json']) return [];
  const packages = npmLockPackages(files['package-lock.json']);
  const pkg = readPackageJson(files);
  const direct = { ...pkg.devDependencies, ...pkg.dependencies };
  const declared = { ...pkg.peerDependencies, ...direct, ...pkg.optionalDependencies };
  const errors = [];

  for (const [name, spec] of Object.entries(direct)) {
    const entry = packages[`node_modules/${name}`];
    const range = versionRange(spec);
    if (!range || typeof entry?.version !== 'string' || !semver.satisfies(entry.version, range)) continue;

    for (const [peer, required] of Object.entries(entry.peerDependencies || {})) {
      const peerRange = versionRange(required);
      const requested = Object.hasOwn(declared, peer) ? declared[peer] : undefined;
      const requestedRange = versionRange(requested);
      if (!peerRange || !requestedRange || semver.intersects(peerRange, requestedRange)) continue;

      const text = `The lockfile selects ${name}@${entry.version}, which requires ${peer} ${required}. package.json requests ${peer} ${requested}. Choose compatible versions in package.json, then run npm install to refresh the lockfile.`;
      errors.push({ file: 'package.json', text, message: `package.json: ${text}` });
    }
  }
  return errors;
}
