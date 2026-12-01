#!/usr/bin/env node
/* Prepares a release:  npm run release -- 2.1.0
   Sets the version in package.json, package-lock.json and compose.yaml (the image tags it pulls), and turns the
   CHANGELOG's "Unreleased" section into this version's, dated today. It only edits files: commit them, then push a
   tag v<version> and the Release workflow tests, builds and publishes the images and the GitHub release. */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = (f) => path.join(root, f);
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) fail('Give the new version, like: npm run release -- 2.1.0');

const changelog = readFileSync(file('CHANGELOG.md'), 'utf8');
if (new RegExp(`^## ${version.replace(/\./g, '\\.')}\\b`, 'm').test(changelog)) fail(`CHANGELOG.md already has a section for ${version}: it was released.`);
const unreleased = changelog.match(/^## Unreleased\n([\s\S]*?)(?=^## |(?![\s\S]))/m);
if (!unreleased || !unreleased[1].trim()) fail('CHANGELOG.md has nothing under "## Unreleased" to release. Write down what changed first.');

const today = new Date().toISOString().slice(0, 10);
writeFileSync(file('CHANGELOG.md'), changelog.replace(/^## Unreleased\n/m, `## Unreleased\n\n## ${version} - ${today}\n`));

const pkg = JSON.parse(readFileSync(file('package.json'), 'utf8'));
const was = pkg.version;
pkg.version = version;
writeFileSync(file('package.json'), JSON.stringify(pkg, null, 2) + '\n');

const lock = JSON.parse(readFileSync(file('package-lock.json'), 'utf8'));
lock.version = version;
if (lock.packages?.['']) lock.packages[''].version = version;
writeFileSync(file('package-lock.json'), JSON.stringify(lock, null, 2) + '\n');

const compose = readFileSync(file('compose.yaml'), 'utf8');
const tags = compose.match(/\$\{MBOUX_VERSION:-[^}]+\}/g) ?? [];
if (!tags.length) fail('compose.yaml has no ${MBOUX_VERSION:-…} image tags to update.');
writeFileSync(file('compose.yaml'), compose.replace(/\$\{MBOUX_VERSION:-[^}]+\}/g, `\${MBOUX_VERSION:-${version}}`));

console.log(`Mboux ${was} → ${version}: package.json, package-lock.json, compose.yaml (${tags.length} images) and CHANGELOG.md.

Next:
  git diff                                   check it
  git commit -am "Release ${version}"
  git tag v${version} && git push origin HEAD v${version}
The Release workflow then runs the tests, publishes the images to ghcr.io and makes the GitHub release.`);
