# Contributing to WIRELUDE

Use Node.js 22.12 or later and a desktop Chrome or Edge installation. Run `npm ci` then `npm run dev`. The default studio listens on the loopback address.

## Change the studio

1. Branch from `main`. Keep changes focused and add a regression test that shows the behavior.
2. Set a fresh `WIRELUDE_DATA_DIR` and an unused `WIRELUDE_PORT` when exercising the live API. Never include a session, private prompt, recorded audio, API key or plugin binary in a pull request.
3. Run `npm test` and `npm run build`. Run `npm run test:studio` for the full browser suite. Set both `BROWSER` and `WIRELUDE_BROWSER` to `msedge` for Edge.
4. For registry changes update the comparison and regenerate with `node scripts/parity.mjs`. Optional reference tests are documented in [verification.md](docs/verification.md).
5. Open a pull request against `main` with the steps to reproduce your change. Add release notes under Unreleased. Contributions use the [project license](LICENSE).

## Version management

`package.json` is the version source for the app and MCP server. Use semantic versions and annotated Git tags named `vMAJOR.MINOR.PATCH`. During 0.x, use a minor version for new features or breaking changes and a patch version for compatible fixes. Call out migrations for the separate project file format before release.

1. On a release branch run `npm version patch --no-git-tag-version` or substitute `minor` or `major`. Add a dated heading in [CHANGELOG.md](CHANGELOG.md), move the notes into it and add the release link.
2. Stage the package manifest, lockfile and changelog. Run `npm run release:check` and `npm run test:studio`. Merge after both CI jobs pass.
3. On the clean, updated main branch use `git tag -a vX.Y.Z -m "WIRELUDE vX.Y.Z"` and `git push origin vX.Y.Z`, replacing X.Y.Z with the version. The release workflow checks the tag and metadata, runs the full suite and publishes the notes, tracked source archive, tested standalone HTML and SHA-256 checksums.
4. Keep published tags fixed. Publish corrections as a new patch. To inspect a previous release use `git switch --detach vX.Y.Z` in a clean checkout.

The repository excludes local projects and recordings. Back those up independently before testing a migration.
