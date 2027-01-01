# Publishing Friday Harness

The public packages are `@kinyo/harness` and `friday-harness`. Both install `friday`. Install one name per global prefix. The scoped package contains the implementation. The other package forwards the command and any SDK exports to that exact version. Switching package names leaves local profiles, keys and databases in place.

## Configure npm once

1. Confirm publishing rights for both names and the `@kinyo` scope. Protect `v*` tags and restrict workflow changes to trusted maintainers.
2. In each package’s npm settings, register a [GitHub Actions trusted publisher](https://docs.npmjs.com/trusted-publishers/). Use owner `yamiyang`, repository `friday-harness`, file `publish.yml` and no environment. This workflow uses a GitHub-hosted runner with OIDC. Configure both packages independently.
3. If a new package cannot be registered before its first publish, use a short-lived granular npm write token with automation permission for the required packages and scope. Store it as the GitHub Actions repository secret `NPM_BOOTSTRAP_TOKEN` for the first run only. Never put it in source, a workflow input or an issue. Remove the secret and revoke the token after bootstrapping. Configure the new package’s trusted publisher before the next release.

## Release a version

Update the root version in `package.json`. Keep the versions in `packages/agent/package.json` and `packages/cli/package.json` identical to the root version.
Use `X.Y.Z` for the npm `latest` channel and `X.Y.Z-alpha.N`, `X.Y.Z-beta.N` or `X.Y.Z-rc.N` for `next`. Review dependency archives and their checksums before merging. Run the following from a clean checkout using the pinned toolchain.

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm test:release
pnpm pack:npm
npm install --global --offline --ignore-scripts ./dist/npm/kinyo-harness.tgz
friday --help
```

A push to main verifies the build without publishing. To release, tag the reviewed commit on main and push only that tag.

```sh
version=$(node -p "require('./package.json').version")
git tag "v$version"
git push origin "refs/tags/v$version"
```

[Publish npm pair](../.github/workflows/publish.yml) runs the full verification workflow. The publish job downloads its two verified archives without rebuilding. It checks main ancestry, the tag, both manifests, channel ordering and existing npm versions before publishing the implementation followed by its forwarding package. Only this job receives publish credentials. GitHub Actions retains both archives as `npm-pair`. The scoped archive works offline. The forwarding archive needs its pinned dependency.

## Verify availability

An accepted upload can take several minutes to appear in npm. Check the public tags and try both names in separate disposable prefixes. For previews, specify `@next` explicitly. The first public version of a new scoped package may also receive `latest` from the registry. Compare existing stable tags before and after every release. If a download temporarily returns 404, wait for registry processing before considering a retry.

## Recover a partial publication

npm publishes each package separately. If a run stops after publishing one name, rerun the failed job with the original artifacts. An existing version is skipped only if its SHA-512 integrity matches. A different archive or a newer version on that channel stops the run. Investigate discrepancies and use a new version for changes. Never move a published release tag. Check both names with `npm view PACKAGE dist-tags` after release.
