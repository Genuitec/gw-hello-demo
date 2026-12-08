<!-- gw PR template. /gw:pr fills this in from the spec and the branch; edit before opening. -->

## Spec
<!-- Link the change spec, or write the exemption and why. Delete the line that does not apply. -->
- Spec: `docs/specs/<ticket>-<slug>-spec.md` (status: approved / implemented)
- Trivial-fix exemption: <reason>
- Closes #<issue> <!-- when the repo uses GitHub Issues; delete otherwise -->
- Spec sign-off: approved in the session / PR #<n>, approved by @<reviewer> at <sha> <!-- the spec's Spec review line -->

## What changes
<!-- The spec's To-be in 2-5 lines. Name only what changes. -->

## Acceptance criteria
| AC | Covered by |
| --- | --- |
| AC1 | `<Feature>RegressionTest#ac1_...` |
| AC2 | manual (see checklist) |

## Tests run
- Tier 1 (headless): <pass/fail, count>
- Tier 2 (workbench): <pass/fail, count, or not run and why>

## Manual regression checklist
<!-- From the spec, plus the repo CLAUDE.md "always" items. Tick what you ran in a PDE launch. -->
- [ ] <scenario>

## Metadata, versions and existing tests
- Metadata changed (`MANIFEST.MF`, `pom.xml`, `build.properties`, `.project`, `.classpath`, `.settings/`): none / <file: why, plan step>
- Bundle versions changed: none / <bundle: old -> new, why>
- Existing tests changed: none / removed `@Disabled("Known bug: ...")` from <test> (this PR fixes it)
- Existing tests changed or retired by the spec (its "Tests changed or retired" section): none / <test: modified, deleted or renamed; reason>

## User docs / release notes
<!-- From the spec. -->
- User docs / release notes: none / <what and where>

## Notes for reviewers
<!-- Risky spots, files outside the plan and why, open questions. -->
