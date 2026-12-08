# CLAUDE.md

Repo-specific guidance for coding agents. The org-wide workflow rules come from the `gw` plugin
(spec before code, simplicity, metadata hygiene, QA immutability); this file adds what is specific
to this repo and wins where it is more specific.

## Claude workflow (gw plugin)
This repo uses the `gw` plugin (enabled in `.claude/settings.json`; needs Node.js 22+ and command-line
git). Run `/gw:next` for the next step, `/gw:help <question>` to ask about gw. Don't list the gw
commands here: the plugin names them at every session start, so a list here only goes stale.
- Hook settings: `.claude/genuitec-workflow.json` (base branch `main`). Specs: `docs/specs/`.
- <Repo-specific gw facts only, e.g. a test folder the default test globs miss, or a dependency
  policy that the metadata guard will ask about.>

## What is here
- <The application or library, and the modules (Maven `<modules>` / Gradle `include`) that make it up.>
- <Dependency direction rules between modules, and which packages are public API.>

## Build and test
Use the Maven Wrapper (`./mvnw`, or `mvnw.cmd` in a Windows shell).

| Tier | Command | Time |
| --- | --- | --- |
| 1 | `./mvnw -B -q test -pl <module> -am -Dtest=<Class> -Dsurefire.failIfNoSpecifiedTests=false` | <~1 min> |
| 2 | `./mvnw -B verify -pl <module> -am` | <~3 min> |
| 3 full | `./mvnw -B verify` | <time; CI only if long> |

- In a single-module build, drop `-pl <module> -am`.
- JDK: <version the build needs>. The first run downloads Maven and the dependencies.

## Repo guardrails
- <Public API or file formats other code depends on, and the compatibility promise.>
- <Dependency policy: who approves a new or upgraded dependency (the metadata guard asks before build-file edits).>
- <Java release the code targets; line endings and formatting conventions.>

## Manual regression checklist (always)
- [ ] <Run the application (or a scratch caller of the library) on a realistic input before merging.>
