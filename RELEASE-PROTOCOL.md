# Ayatrisya Desktop Release Protocol

This repository is the public binary distribution origin for Ayatrisya Desktop. It is not a source repository.

## Repository
- Public distribution repository: `ametesxtech-arch/Ayatrisya-Downloads`
- Releases API: `https://api.github.com/repos/ametesxtech-arch/Ayatrisya-Downloads/releases`
- Latest stable endpoint: `https://api.github.com/repos/ametesxtech-arch/Ayatrisya-Downloads/releases/latest`

The updater must read actual published releases from this repository. It must not use mocked releases or query the private source repository. Handle pagination, API rate limits, malformed metadata, draft releases, prereleases, and missing assets safely.

## Fresh release requirement

The old `v0.0.0` release and its EXE/DMG/AppImage assets are historical and obsolete. Do not reuse or repackage them as a current release. A fresh versioned tag and newly built assets are required. The old GitHub Release entry must be deleted or clearly retired from the Releases page before public launch; deleting tracked files from the Git tree does not delete GitHub Release assets.

## Supported platforms

| Platform | Required package | Policy |
|---|---|---|
| Windows x64 | `Ayatrisya-x64.msi` (stable), `Ayatrisya-x64-beta.msi` (beta) | MSI is the only primary Windows updater package |
| Linux x64 | `Ayatrisya-linux-x64.AppImage` | Fresh build and install test required |
| Linux ARM64 | `Ayatrisya-linux-arm64.AppImage` | Fresh build and install test required |
| macOS | None | Coming Soon; do not build, upload, or advertise a package yet |

A Linux release must contain at least one explicitly architecture-labelled AppImage that was actually built and tested. Do not label an x64 package as ARM64 or vice versa.

## Version and channel rules

- Stable tag: `vMAJOR.MINOR.PATCH`; GitHub `prerelease=false`.
- Beta tag: `vMAJOR.MINOR.PATCH-beta.N`; GitHub `prerelease=true`.
- Development builds are internal and must not be published as stable.
- Do not use `v0.0.0` again.
- Stable must only select stable releases and the exact `Ayatrisya-x64.msi` asset.
- Beta must only select beta prereleases and the exact `Ayatrisya-x64-beta.msi` asset.
- If a release has no compatible MSI for the selected channel, return an explicit `NO_COMPATIBLE_UPDATE` / `UP_TO_DATE` or error state as appropriate; never mark a nonexistent asset as downloaded, verified, or ready to install.

## Required release files

Every fresh release must include:
1. Newly built Windows MSI for the channel.
2. At least one newly built Linux AppImage with explicit architecture in the filename.
3. `SHA256SUMS.txt`, computed from the final uploaded installer bytes.
4. `release.json`, containing version, channel, platform, architecture, asset filename, SHA-256, publication timestamp, and signature policy.
5. Release notes describing changes, fixed issues, known issues, and supported platforms.

Do not commit installer binaries to Git. Attach packages to GitHub Releases.

## Windows Authenticode policy

### Stable
- Windows must report a valid Authenticode signature.
- Signer subject must equal `CN=Ametesx`.
- Certificate chain must terminate in a publicly trusted CA.
- Self-signed certificates are rejected, even if locally trusted.

### Beta
- Windows must report a valid Authenticode signature.
- Signer subject must equal `CN=Ametesx`.
- Signer thumbprint must match the exact pinned beta certificate configured in the desktop updater.
- The self-signed beta certificate is for controlled testers who explicitly trust it; it is not a publicly trusted publisher and must never be represented as one.

Linux packages must be hash-verified and packaged from the intended OS/architecture build. Do not weaken Windows signature enforcement to make Linux assets work.

## SHA-256 and anonymous-download verification

For each release:
- Calculate SHA-256 only after the final artifact is produced.
- Upload installers, `SHA256SUMS.txt`, and `release.json`.
- Download the final uploaded files anonymously.
- Recalculate SHA-256 and compare with the published sidecar and release metadata.
- Check that each advertised asset URL returns HTTP 200.
- Do not claim a real update test based on mocked release data.

## Secrets and publication

Never commit private signing keys, PFX/P12 files, PATs, API keys, Firebase service-account credentials, environment files, or user data.

The private source repository's release workflow must use a narrowly scoped token that can write Contents/Releases only to this public distribution repository. Do not embed any token in the desktop client.

## Publication gates

Do not publish until:
- Builds are newly generated for the current release version.
- Windows MSI signature is verified against the appropriate channel policy.
- Linux AppImage architecture is verified and installation smoke-tested.
- SHA-256 has been computed from final bytes.
- Package version and MSI UpgradeCode are verified.
- GitHub release channel metadata is correct.
- The release has the required assets and metadata.
- Anonymous asset downloads and checksum verification succeed.
- Live desktop updater discovery selects the correct asset for stable and beta.

## macOS

macOS is **Coming Soon**. Do not upload old or unverified DMG files. Publish macOS only after a fresh, supported build and signing/notarization readiness have been established.
