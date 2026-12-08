#!/usr/bin/env node
// CI / pre-push backstop for the QA immutability rule (decision D6).
// Fails when the branch modifies, deletes or renames a test file that exists on the base branch.
// This catches human edits and anything the session hook's Bash parsing missed.
// Exception: a change spec that this branch adds or changes, with status approved or implemented,
// may list existing tests under "## Tests changed or retired"; changes to exactly those files pass
// and are reported for the reviewer.
//
// Usage: node ci/check-test-immutability.mjs [--repo <path>] [--base <ref>]
//   --repo  repository to check (default: current directory)
//   --base  base ref (default: config baseRef, else origin/HEAD, origin/main, origin/master)
// In GitHub Actions on a pull request, check out with fetch-depth: 0 and pass
//   --base origin/${{ github.base_ref }}
//
// This file is self-contained (Node.js 18+, no imports outside node:) so a product repo can copy it
// into its own CI: this repo is private, so other repos' workflows cannot fetch it. Copy it verbatim
// and re-copy after it changes here. Its helpers mirror plugins/gw/hooks/scripts/lib/common.mjs, and
// packOf() is the same as in check-spec.mjs; ci-check.test.mjs and java-pack.test.mjs fail if they
// drift apart. Metadata files under a test path (.project, pom.xml, ...) are exempt only when the
// repo's stack pack guards them (issue #59): the session hook asks about those instead. A pack with its
// own test paths (PACK_TESTS, the node pack, issue #62) replaces the default globs unless the config sets
// its own, and the failure message names its kind of test file.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const VERSION = '0.5.0';

const DEFAULT_TESTS = {
  bundleSegmentPatterns: ['\\.tests?$', '\\.tests?\\.'],
  pathGlobs: ['**/src/test/**', '**/testdata/**', '**/test-data/**', '**/resources/test/**',
    '**/src/testFixtures/**', '**/src/integrationTest/**', '**/src/it/**'],
  metadataExempt: true,
  allowDisabledRemoval: true,
};
/**
 * Test paths of packs with their own "tests" block (issue #62): they replace the default pathGlobs and
 * bundleSegmentPatterns unless the config sets its own. Equal to tests in plugins/gw/packs/<pack>/pack.json
 * (newTests equals its tests.ciNewTests).
 */
export const PACK_TESTS = {
  node: {
    pathGlobs: [
      '**/test/**', '**/tests/**', '**/__tests__/**', '**/testdata/**', '**/test-data/**', '**/fixtures/**',
      '**/*.test.js', '**/*.test.mjs', '**/*.test.cjs', '**/*.test.ts', '**/*.test.mts', '**/*.test.cts',
      '**/*.test.jsx', '**/*.test.tsx', '**/*.spec.js', '**/*.spec.mjs', '**/*.spec.cjs', '**/*.spec.ts',
      '**/*.spec.mts', '**/*.spec.cts', '**/*.spec.jsx', '**/*.spec.tsx',
    ],
    bundleSegmentPatterns: [], newTests: 'new <feature>.test.<ext> files (for example <feature>.test.mjs)',
  },
};
export const METADATA_NAMES = new Set(['.project', '.classpath', 'MANIFEST.MF', 'build.properties', 'pom.xml']);
/**
 * The metadata files each pack's guard asks about (issue #59, decision D49): under a test path these
 * are exempt from the lock, since the session hook asks instead. Equal to metadata.fileNames in
 * plugins/gw/packs/<pack>/pack.json, plus pom.xml for eclipse-osgi's Tycho POMs.
 */
export const PACK_METADATA = {
  'eclipse-osgi': ['.project', '.classpath', 'MANIFEST.MF', 'build.properties', 'pom.xml'],
  java: ['.project', '.classpath', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts',
    'gradle.properties', 'libs.versions.toml', 'mvnw', 'mvnw.cmd', 'gradlew', 'gradlew.bat'],
  node: ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', '.npmrc', '.nvmrc'],
};
/** Stack IDs and aliases, as the pack each one uses. */
const STACK_PACKS = { 'eclipse-osgi': 'eclipse-osgi', osgi: 'eclipse-osgi', java: 'java', 'spring-boot': 'java', spring: 'java', jee: 'java', node: 'node' };

export function git(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    }).trim();
  } catch {
    return null;
  }
}

/** baseRef, tests and specs settings from .claude/genuitec-workflow.json, over the defaults. */
export function loadConfig(root) {
  const cfg = { baseRef: null, stack: null, tests: { ...DEFAULT_TESTS }, ownTests: {}, specs: { dir: 'docs/specs' }, metadata: { fileNames: null } };
  const f = path.join(root, '.claude', 'genuitec-workflow.json');
  if (existsSync(f)) {
    try {
      const json = JSON.parse(readFileSync(f, 'utf8'));
      if (json.baseRef) cfg.baseRef = json.baseRef;
      Object.assign(cfg.tests, json.tests || {});
      for (const k of ['pathGlobs', 'bundleSegmentPatterns']) cfg.ownTests[k] = Boolean(json.tests && Array.isArray(json.tests[k]));
      if (json.specs && typeof json.specs.dir === 'string') cfg.specs.dir = json.specs.dir;
      if (typeof json.stack === 'string') cfg.stack = json.stack;
      if (json.metadata && Array.isArray(json.metadata.fileNames)) cfg.metadata.fileNames = json.metadata.fileNames;
    } catch {
      /* a broken config falls back to defaults */
    }
  }
  return cfg;
}

export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + re + '$');
}

export function isTestPath(rel, cfg) {
  const folders = rel.split('/').slice(0, -1);
  const segRes = cfg.tests.bundleSegmentPatterns.map((s) => new RegExp(s));
  if (folders.some((f) => segRes.some((r) => r.test(f)))) return true;
  return cfg.tests.pathGlobs.some((g) => globToRegex(g).test(rel) || globToRegex(g).test('/' + rel));
}

export function resolveBaseRef(root, cfg) {
  const candidates = [];
  if (cfg.baseRef) candidates.push(cfg.baseRef);
  const head = git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (head) candidates.push(head);
  candidates.push('origin/main', 'origin/master', 'main', 'master');
  for (const ref of candidates) {
    if (git(root, ['rev-parse', '--verify', '--quiet', ref + '^{commit}'])) return ref;
  }
  return null;
}

const DISABLED_LINE = /^\s*@Disabled\b.*$/;

// ---- Approved test changes: copies of the helpers in plugins/gw/hooks/scripts/lib/common.mjs ----
const APPROVED_STATUSES = new Set(['approved', 'implemented']);
const TESTS_SECTION = /^##\s+Tests changed or retired\s*$/i;
const STATUS_LINE = /^\s*(?:[-*]\s+)?\**Status\**\s*:\s*\**\s*`?([A-Za-z]+)/im;

/** The spec's status word in lower case ("draft", "approved", ...), or null. */
export function specStatus(text) {
  const m = STATUS_LINE.exec(text || '');
  return m ? m[1].toLowerCase() : null;
}

/** A backticked path from the spec, normalized to repo-relative posix form; null if not a plain path. */
function listedPath(s) {
  const p = s.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p.includes('/') || /[\s*?<>[\]{}]/.test(p) || p.startsWith('/') || p.split('/').includes('..')) return null;
  return p;
}

/** Paths listed (in backticks, on list items) under "## Tests changed or retired". */
export function listedTests(text) {
  const out = [];
  let inSection = false;
  let fence = false;
  for (const line of (text || '').split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) continue;
    if (/^##\s/.test(line)) inSection = TESTS_SECTION.test(line.trim());
    else if (inSection && /^\s*[-*]\s/.test(line)) {
      for (const m of line.matchAll(/`([^`]+)`/g)) {
        const p = listedPath(m[1]);
        if (p && !out.includes(p)) out.push(p);
      }
    }
  }
  return out;
}

/**
 * Tests that change specs on the branch list, as of HEAD: Map path -> {spec, approved}.
 * Only specs this branch adds or changes count, so an approved spec merged earlier unlocks nothing.
 */
export function specListedTests(root, base, cfg) {
  const dir = cfg.specs.dir.replace(/\\/g, '/').replace(/\/+$/, '');
  const out = git(root, ['diff', '--name-only', '--diff-filter=AMR', `${base}...HEAD`, '--', dir]) || '';
  const listed = new Map();
  for (const spec of out.split('\n').filter((f) => f.startsWith(dir + '/') && f.endsWith('-spec.md'))) {
    const text = git(root, ['show', `HEAD:${spec}`]) || '';
    const approved = APPROVED_STATUSES.has(specStatus(text));
    for (const rel of listedTests(text)) {
      const prev = listed.get(rel);
      if (!prev || (approved && !prev.approved)) listed.set(rel, { spec, approved });
    }
  }
  return listed;
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/** True when the file's diff only deletes @Disabled lines (re-enabling a fixed known-bug test). */
function onlyDisabledRemoved(root, base, rel) {
  const diff = git(root, ['diff', '-U0', '--ignore-cr-at-eol', `${base}...HEAD`, '--', rel]) || '';
  const body = diff.split('\n').filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l));
  return body.length > 0 && body.every((l) => l.startsWith('-') && DISABLED_LINE.test(l.slice(1)));
}

/** The first tracked file in the list whose text contains one of the words, or null. */
function firstNaming(root, files, words) {
  for (const f of files) {
    let text = '';
    try {
      text = readFileSync(path.join(root, ...f.split('/')), 'utf8');
    } catch {
      continue;
    }
    if (words.some((w) => text.includes(w))) return f;
  }
  return null;
}

/** Words in a pom.xml or Gradle build that make the session hooks detect spring-boot, spring or jee (lib/stack.mjs). */
const JAVA_FRAMEWORK_WORDS = ['spring-boot-starter-parent', 'spring-boot-dependencies', 'spring-boot-maven-plugin', 'org.springframework.boot',
  'spring-context', 'spring-webmvc', 'spring-web', 'jakarta.servlet', 'javax.servlet', 'jakarta.ejb', 'javax.ejb', 'jakarta.platform', 'javaee-api'];
const ROOT_JAVA_BUILDS = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'];

/**
 * True for a node repo (issue #62): a root package.json, no Java build file at the root, and none of the
 * spring-boot, spring or jee markers the session hooks check before node, so CI and the hooks agree.
 */
function isNodeRoot(root, files) {
  if (!files.includes('package.json') || files.some((f) => ROOT_JAVA_BUILDS.includes(f))) return false;
  const base = (f) => f.split('/').pop();
  const builds = files.filter((f) => ['pom.xml', 'build.gradle', 'build.gradle.kts'].includes(base(f)));
  if (firstNaming(root, builds, JAVA_FRAMEWORK_WORDS) || files.some((f) => base(f) === 'web.xml')) return false;
  return !git(root, ['grep', '-l', '-F', '@SpringBootApplication', '--', '*.java', '*.kt']);
}

/** The config with the pack's own test paths (PACK_TESTS), unless the config sets its own (issue #62). */
export function withPackTests(cfg, pack) {
  const t = PACK_TESTS[pack];
  if (!t) return cfg;
  const tests = { ...cfg.tests };
  for (const k of ['pathGlobs', 'bundleSegmentPatterns']) if (!cfg.ownTests[k]) tests[k] = t[k];
  return { ...cfg, tests };
}

/** The repo's pack: the configured stack's, else eclipse-osgi when Eclipse bundle files are tracked, else node or java. */
export function packOf(root, cfg) {
  const id = typeof cfg.stack === 'string' ? STACK_PACKS[cfg.stack.trim().toLowerCase()] : null;
  if (id) return id;
  const out = git(root, ['ls-files', '--', '*META-INF/MANIFEST.MF', '*plugin.xml', '*pom.xml', '*build.gradle', '*build.gradle.kts',
    '*web.xml', 'package.json', 'settings.gradle', 'settings.gradle.kts']);
  const files = out ? out.split('\n').filter(Boolean) : [];
  const base = (f) => f.split('/').pop();
  if (firstNaming(root, files.filter((f) => f.endsWith('META-INF/MANIFEST.MF')), ['Bundle-SymbolicName'])) return 'eclipse-osgi';
  if (files.some((f) => base(f) === 'plugin.xml')) return 'eclipse-osgi';
  const poms = files.filter((f) => base(f) === 'pom.xml');
  if (firstNaming(root, poms, ['org.eclipse.tycho', '<packaging>eclipse-plugin'])) return 'eclipse-osgi';
  return isNodeRoot(root, files) ? 'node' : 'java';
}

/** The file names exempt from the lock under a test path: metadata.fileNames from the config, else the pack's. */
export function exemptNames(root, cfg) {
  return new Set(cfg.metadata.fileNames || PACK_METADATA[packOf(root, cfg)]);
}

export function findViolations(root, baseArg) {
  const raw = loadConfig(root);
  const pack = packOf(root, raw);
  const cfg = withPackTests(raw, pack);
  const base = baseArg || resolveBaseRef(root, cfg);
  if (!base) throw new Error('No base ref found; pass --base <ref> (fetch the base branch first).');
  const out = git(root, ['diff', '--name-status', '--find-renames', `${base}...HEAD`]);
  if (out === null) throw new Error(`git diff against ${base} failed.`);
  const listed = specListedTests(root, base, cfg);
  const exempt = cfg.tests.metadataExempt ? exemptNames(root, cfg) : new Set();
  const violations = [];
  const approved = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const [status, from] = line.split('\t');
    const kind = status[0];
    if (!['M', 'D', 'R', 'T'].includes(kind)) continue;
    if (!isTestPath(from, cfg)) continue;
    if (exempt.has(path.posix.basename(from))) continue;
    if (kind === 'M' && cfg.tests.allowDisabledRemoval && onlyDisabledRemoved(root, base, from)) continue;
    const what = `${kind === 'M' ? 'modified' : kind === 'D' ? 'deleted' : 'renamed/retyped'}: ${from}`;
    const entry = listed.get(from);
    if (entry && entry.approved) approved.push(`${what} (approved in ${entry.spec})`);
    else violations.push(entry ? `${what} (listed in ${entry.spec}, whose status isn't approved)` : what);
  }
  return { base, pack, violations, approved };
}

/** What to add instead of changing an existing test, in the pack's words. */
export function newTestsAdvice(pack) {
  return (PACK_TESTS[pack] && PACK_TESTS[pack].newTests) || 'new *RegressionTest.java classes';
}

const isMain = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isMain) {
  const root = path.resolve(arg('--repo') || process.cwd());
  try {
    const { base, pack, violations, approved } = findViolations(root, arg('--base'));
    if (approved.length) {
      console.log(`QA immutability: ${approved.length} existing test file(s) changed as an approved spec lists ` +
        'under "Tests changed or retired" (reviewer: check the reasons there):');
      approved.forEach((a) => console.log(`  - ${a}`));
    }
    if (violations.length) {
      console.error(`QA immutability: this branch changes ${violations.length} existing test file(s) on ${base}:`);
      violations.forEach((v) => console.error(`  - ${v}`));
      console.error(`Add ${newTestsAdvice(pack)} instead. If an existing test truly has to change or be ` +
        'retired, list it under "Tests changed or retired" in the change spec with the reason, and approve the spec.');
      process.exit(1);
    }
    if (!approved.length) console.log(`QA immutability: no existing test files changed relative to ${base}.`);
    else console.log(`QA immutability: no other existing test files changed relative to ${base}.`);
  } catch (e) {
    console.error(`QA immutability check could not run: ${e.message}`);
    process.exit(2);
  }
}
