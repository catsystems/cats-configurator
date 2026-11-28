---
name: cats-configurator-release-notes
description: Draft or review Markdown release notes for a CATS Configurator app version using the release range, changelog, and installer workflow. Use for a GitHub release body or a standalone release-notes draft.
---

# CATS Configurator release notes

Work from the Configurator checkout and follow `AGENTS.md`. Write for people deciding whether to upgrade and how to install the new version.

1. Establish the target version and source revision. Use the version in `package.json` and the current branch tip for a draft unless the user names a tag, commit, or version. Compare against the previous stable application release tag reachable from that revision. Ignore tag aliases such as `Latest` and check the range with `git log` and `git diff`.
2. Use `CHANGELOG.md` as a starting point. Confirm each highlight against changes in the range. Read `README.md`, `RELEASE-POLICY.md`, and `.github/workflows/build.yml` for installation guidance and supported packages. Read `FIRMWARE-UPDATES.md` when firmware behavior changes. For Arch packages, check the architecture and package release in `packaging/arch/PKGBUILD` before naming an asset or command.
3. Lead with the biggest user-visible changes. Use the app's exact labels when giving steps. Distinguish application updates from device firmware updates and radio firmware preparation. Include actions required to install or upgrade, compatibility changes, and relevant fixes. Summarize dependency updates when they matter to readers. Keep test runs and internal build changes for a maintainer audience when requested.
4. Write plain Markdown suitable for GitHub. Use the requested destination or save a standalone draft as `release-notes/<version>.md`. Use a date only when the release date is known. Leave publishing, tagging, and changes to the changelog or release workflow to a separate request.
5. Check the finished draft for accurate versions, package names, menu labels, and links. Treat working-tree changes as pending unless the user includes them in the release draft, and call out any included pending work in the delivery summary. Qualify verification claims by platform or device when they matter.
