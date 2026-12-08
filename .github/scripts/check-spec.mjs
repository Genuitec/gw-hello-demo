#!/usr/bin/env node
// CI check for the spec-first rule (decision D3, issue #42): the /gw:pr C1 check, run on every PR.
// A branch that changes gated files should add or change a change spec in docs/specs/, or say
// "Trivial-fix exemption: <reason>" in a commit message. Which files are gated depends on the repo's
// stack pack (issue #58, decision D48): for eclipse-osgi, production Java, plugin.xml, fragment.xml,
// .exsd, and the dependency headers of a MANIFEST.MF; for java (and the spring-boot, spring and jee
// placeholders), production Java and build files (pom.xml, Gradle build and settings files,
// libs.versions.toml) whose dependency set changes (issue #59, decision D49); for node, JavaScript and
// TypeScript sources and a package.json whose dependency set changes (issue #62, decision D50). The pack is the "stack" key in .claude/genuitec-workflow.json, else
// eclipse-osgi when a tracked plugin.xml, bundle MANIFEST.MF or Tycho pom.xml exists, else node when the
// root has a package.json and no Java build (and no Spring or JEE markers), else java. A pack's own test
// paths (PACK_TESTS) are never gated.
// "specs": { "gated": [globs] } in the config replaces the pack's list.
//
// By default it only warns (a GitHub annotation; the job passes), since spec-first is a strong
// guideline, not a gate. A repo makes it fail by setting "specs": { "ci": "fail" } in
// .claude/genuitec-workflow.json.
//
// Usage: node ci/check-spec.mjs [--repo <path>] [--base <ref>]
//   --repo  repository to check (default: current directory)
//   --base  base ref (default: config baseRef, else origin/HEAD, origin/main, origin/master)
// In GitHub Actions on a pull request, check out with fetch-depth: 0 and pass
//   --base origin/${{ github.base_ref }}
// Exit codes: 0 pass or warning, 1 missing spec in fail mode, 2 the check could not run.
//
// This file is self-contained (Node.js 18+, no imports outside node:) so a product repo can copy it
// into its own CI, like check-test-immutability.mjs. Copy it verbatim and re-copy after it changes
// here. Its helpers mirror plugins/gw/hooks/scripts/lib/common.mjs, lib/pack.mjs and spec-reminder.mjs;
// ci-spec-check.test.mjs and stack-pack.test.mjs fail if they drift apart.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const VERSION = '1.3.0';

const DEFAULT_TESTS = {
  bundleSegmentPatterns: ['\\.tests?$', '\\.tests?\\.'],
  pathGlobs: ['**/src/test/**', '**/testdata/**', '**/test-data/**', '**/resources/test/**',
    '**/src/testFixtures/**', '**/src/integrationTest/**', '**/src/it/**'],
};
/**
 * Test paths of packs with their own "tests" block (issue #62): they replace the default pathGlobs and
 * bundleSegmentPatterns unless the config sets its own. Equal to tests in plugins/gw/packs/<pack>/pack.json.
 */
export const PACK_TESTS = {
  node: {
    pathGlobs: [
      '**/test/**', '**/tests/**', '**/__tests__/**', '**/testdata/**', '**/test-data/**', '**/fixtures/**',
      '**/*.test.js', '**/*.test.mjs', '**/*.test.cjs', '**/*.test.ts', '**/*.test.mts', '**/*.test.cts',
      '**/*.test.jsx', '**/*.test.tsx', '**/*.spec.js', '**/*.spec.mjs', '**/*.spec.cjs', '**/*.spec.ts',
      '**/*.spec.mts', '**/*.spec.cts', '**/*.spec.jsx', '**/*.spec.tsx',
    ],
    bundleSegmentPatterns: [],
  },
};
const MODES = ['warn', 'fail'];
/** MANIFEST.MF headers that are dependencies; other headers (Bundle-Version, ...) aren't gated. */
export const DEPENDENCY_HEADERS = ['Require-Bundle', 'Import-Package', 'DynamicImport-Package', 'Fragment-Host', 'Require-Capability'];
const EXEMPTION = /Trivial-fix exemption:\s*\S/i;

/** Each pack's spec gate; equal to specGate in plugins/gw/packs/<pack>/pack.json. */
export const PACK_GATES = {
  'eclipse-osgi': { globs: ['**/*.java', '**/*.exsd', '**/plugin.xml', '**/fragment.xml', '**/MANIFEST.MF'], manifestDependencyHeaders: true },
  java: {
    globs: ['**/*.java', '**/pom.xml', '**/build.gradle', '**/build.gradle.kts', '**/settings.gradle',
      '**/settings.gradle.kts', '**/libs.versions.toml'],
    manifestDependencyHeaders: false,
  },
  node: {
    globs: ['**/*.js', '**/*.mjs', '**/*.cjs', '**/*.ts', '**/*.mts', '**/*.cts', '**/*.jsx', '**/*.tsx', '**/package.json'],
    manifestDependencyHeaders: false,
  },
};
/** Packs whose build files are gated only when their dependency set changes (specGate.buildDependencies). */
export const BUILD_DEPENDENCY_PACKS = new Set(['java']);
/** Packs whose package.json is gated only when its dependency set changes (the node pack's specGate.buildDependencies). */
export const PACKAGE_DEPENDENCY_PACKS = new Set(['node']);
const BUILD_FILES = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'libs.versions.toml'];
const GATE_LABELS = {
  'eclipse-osgi': 'production Java, plugin.xml, .exsd, MANIFEST.MF dependencies', java: 'production Java, build-file dependencies',
  node: 'JavaScript or TypeScript sources, package.json dependencies',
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
  const cfg = { baseRef: null, stack: null, tests: { ...DEFAULT_TESTS }, ownTests: {}, specs: { dir: 'docs/specs', ci: 'warn', gated: null } };
  const f = path.join(root, '.claude', 'genuitec-workflow.json');
  if (existsSync(f)) {
    try {
      const json = JSON.parse(readFileSync(f, 'utf8'));
      if (json.baseRef) cfg.baseRef = json.baseRef;
      Object.assign(cfg.tests, json.tests || {});
      for (const k of ['pathGlobs', 'bundleSegmentPatterns']) cfg.ownTests[k] = Boolean(json.tests && Array.isArray(json.tests[k]));
      if (json.specs && typeof json.specs.dir === 'string') cfg.specs.dir = json.specs.dir;
      if (json.specs && MODES.includes(json.specs.ci)) cfg.specs.ci = json.specs.ci;
      if (json.specs && Array.isArray(json.specs.gated)) cfg.specs.gated = json.specs.gated;
      if (typeof json.stack === 'string') cfg.stack = json.stack;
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

const STATUS_LINE = /^\s*(?:[-*]\s+)?\**Status\**\s*:\s*\**\s*`?([A-Za-z]+)/im;

/** The spec's status word in lower case ("draft", "approved", ...), or null. */
export function specStatus(text) {
  const m = STATUS_LINE.exec(text || '');
  return m ? m[1].toLowerCase() : null;
}

/** True for a file the spec gate covers, by path alone (as the spec-reminder hook decides). */
export function isGated(rel, cfg, gate = PACK_GATES['eclipse-osgi']) {
  if (isTestPath(rel, cfg)) return false;
  return gate.globs.some((g) => globToRegex(g).test(rel));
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

/** The spec gate for the repo: its pack's, with "specs.gated" from the config replacing the globs. */
export function gateFor(root, cfg) {
  const pack = packOf(root, cfg);
  const gate = PACK_GATES[pack];
  return { pack, ...gate, globs: cfg.specs.gated || gate.globs };
}

/** A manifest's dependency headers, continuation lines joined and whitespace removed: {header: value}. */
export function dependencyHeaders(text) {
  const out = {};
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z0-9_-]+):\s?(.*)$/.exec(lines[i]);
    if (!m) continue;
    let value = m[2];
    while (i + 1 < lines.length && lines[i + 1].startsWith(' ')) value += lines[++i].slice(1);
    if (DEPENDENCY_HEADERS.includes(m[1])) out[m[1]] = value.replace(/\s+/g, '');
  }
  return out;
}

/** True when a MANIFEST.MF change touches a dependency header (added, deleted or changed file). */
function manifestDependenciesChanged(root, base, from, to) {
  const before = from ? git(root, ['show', `${base}:${from}`]) : null;
  const after = to ? git(root, ['show', `HEAD:${to}`]) : null;
  const a = dependencyHeaders(before);
  const b = dependencyHeaders(after);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].some((k) => a[k] !== b[k]);
}

const squash = (s) => s.replace(/\s+/g, '');

/** A POM's <dependency> and <parent> blocks, comments and whitespace removed, sorted. */
export function pomDependencies(text) {
  const t = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  return [...t.matchAll(/<(dependency|parent)>[\s\S]*?<\/\1>/g)].map((m) => squash(m[0])).sort();
}

const GRADLE_DEP = /^(implementation|api|compileOnly|runtimeOnly|annotationProcessor|classpath|test\w*|integrationTest\w*|alias)\b|\b(enforcedPlatform|platform|id)\(|\bid\s+['"]/;

/** A Gradle script's dependency, platform and plugin lines (every line of a plugins block), trimmed, sorted. */
export function gradleDependencies(text) {
  const out = [];
  let inPlugins = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith('//')) continue;
    if (/^plugins\s*\{/.test(l)) inPlugins = !l.includes('}');
    else if (inPlugins && l.startsWith('}')) inPlugins = false;
    if (inPlugins || GRADLE_DEP.test(l)) out.push(squash(l));
  }
  return out.sort();
}

const PACKAGE_DEPENDENCY_KEYS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides', 'engines'];

/** A package.json's dependency entries as stable text, or null when it doesn't parse (counts as changed). */
export function packageDependencies(text) {
  let json;
  try {
    json = JSON.parse(String(text));
  } catch {
    return null;
  }
  const out = {};
  for (const k of PACKAGE_DEPENDENCY_KEYS) if (json && json[k] !== undefined) out[k] = json[k];
  return JSON.stringify(out, (key, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((x) => [x, v[x]])) : v));
}

/** The part of a build file that counts as its dependencies: the whole text for a version catalog. */
export function buildDependencies(name, text) {
  if (text === null) return null;
  if (name === 'package.json') return packageDependencies(text);
  if (name === 'pom.xml') return pomDependencies(text).join('\n');
  if (name === 'libs.versions.toml') return String(text);
  return gradleDependencies(text).join('\n');
}

/** True when a build file's dependencies differ between the base and HEAD (added or deleted counts). */
function buildDependenciesChanged(root, base, from, to) {
  const name = path.posix.basename(to || from);
  const before = buildDependencies(name, from ? git(root, ['show', `${base}:${from}`]) : null);
  const after = buildDependencies(name, to ? git(root, ['show', `HEAD:${to}`]) : null);
  return before === null || after === null || before !== after;
}

/**
 * What the branch does against the spec-first rule:
 * {base, mode, gated: [paths], specs: [{spec, status}], exemption: string|null, ok}
 * ok is true when nothing gated changed, or a change spec or an exemption covers it.
 */
export function checkSpec(root, baseArg) {
  const gate = gateFor(root, loadConfig(root));
  const cfg = withPackTests(loadConfig(root), gate.pack);
  const base = baseArg || resolveBaseRef(root, cfg);
  if (!base) throw new Error('No base ref found; pass --base <ref> (fetch the base branch first).');
  const out = git(root, ['diff', '--name-status', '--find-renames', `${base}...HEAD`]);
  if (out === null) throw new Error(`git diff against ${base} failed.`);
  const dir = cfg.specs.dir.replace(/\\/g, '/').replace(/\/+$/, '');
  const gated = [];
  const specs = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const [status, a, b] = line.split('\t');
    const kind = status[0];
    const rel = b || a;
    if (rel.startsWith(dir + '/') && rel.endsWith('-spec.md') && kind !== 'D') {
      specs.push({ spec: rel, status: specStatus(git(root, ['show', `HEAD:${rel}`]) || '') });
      continue;
    }
    const paths = [...new Set([a, b].filter(Boolean))];
    const hit = paths.find((p) => isGated(p, cfg, gate));
    if (!hit) continue;
    if (gate.manifestDependencyHeaders && path.posix.basename(hit) === 'MANIFEST.MF') {
      const from = kind === 'A' ? null : a;
      const to = kind === 'D' ? null : rel;
      if (!manifestDependenciesChanged(root, base, from, to)) continue;
    }
    const name = path.posix.basename(hit);
    if ((BUILD_DEPENDENCY_PACKS.has(gate.pack) && BUILD_FILES.includes(name)) || (PACKAGE_DEPENDENCY_PACKS.has(gate.pack) && name === 'package.json')) {
      const from = kind === 'A' ? null : a;
      const to = kind === 'D' ? null : rel;
      if (!buildDependenciesChanged(root, base, from, to)) continue;
    }
    gated.push(rel);
  }
  const log = git(root, ['log', '--format=%B', `${base}..HEAD`]) || '';
  const ex = log.split('\n').find((l) => EXEMPTION.test(l));
  const exemption = ex ? ex.trim() : null;
  const ok = !gated.length || specs.length > 0 || exemption !== null;
  return { base, mode: cfg.specs.ci, pack: gate.pack, globs: gate.globs, gatedOverride: Boolean(cfg.specs.gated), gated, specs, exemption, ok };
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const isMain = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isMain) {
  const root = path.resolve(arg('--repo') || process.cwd());
  try {
    const r = checkSpec(root, arg('--base'));
    if (!r.gated.length) {
      const what = r.gatedOverride ? r.globs.join(', ') : GATE_LABELS[r.pack];
      console.log(`Spec check: no gated files (${what}) changed relative to ${r.base}.`);
    } else if (r.specs.length) {
      console.log(`Spec check: ${r.gated.length} gated file(s) changed; change spec(s) on this branch:`);
      r.specs.forEach((s) => console.log(`  - ${s.spec} (status: ${s.status || 'none'})`));
      if (r.specs.every((s) => s.status === 'draft')) {
        console.log('::warning title=gw spec check::The change spec is still draft: approve it before this merges.');
      }
    } else if (r.exemption) {
      console.log(`Spec check: ${r.gated.length} gated file(s) changed under a trivial-fix exemption: ${r.exemption}`);
    } else {
      const level = r.mode === 'fail' ? 'error' : 'warning';
      const msg = `This branch changes ${r.gated.length} gated file(s) with no change spec in docs/specs/ and no ` +
        '"Trivial-fix exemption: <reason>" in a commit message. Add a spec (/gw:plan), or, for a trivial fix, ' +
        'say why in a commit message.';
      console.log(`::${level} title=gw spec check::${msg}`);
      r.gated.forEach((g) => console.log(`  - ${g}`));
      if (r.mode === 'fail') process.exit(1);
      console.log('Spec check: warning only. Set "specs": { "ci": "fail" } in .claude/genuitec-workflow.json to fail instead.');
    }
  } catch (e) {
    console.error(`Spec check could not run: ${e.message}`);
    process.exit(2);
  }
}
