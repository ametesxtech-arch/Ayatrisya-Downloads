# Ayatrisya Desktop — Official Downloads

Official installer distribution for **Ayatrisya Desktop** by Ametesx.

> **Current release status:** The historical `v0.0.0` release is obsolete and must not be used for new installations. Fresh Windows MSI and Linux AppImage packages will be published as new releases after signature, checksum, and installation validation. No current verified replacement release is published yet.

## Supported release targets

| Platform | Package | Status |
|---|---|---|
| Windows x64 | `Ayatrisya-x64.msi` | Primary installer; fresh release pending |
| Linux x64 | `Ayatrisya-linux-x64.AppImage` | Fresh release pending validation |
| Linux ARM64 | `Ayatrisya-linux-arm64.AppImage` | Fresh release pending validation |
| macOS | — | **Coming Soon** |

Only newly built packages from a new versioned release are to be published. Do not reuse the historical `v0.0.0` EXE, DMG, or AppImage assets.

## Release channels

- **Stable:** public production releases. Windows MSI must have a publicly trusted Authenticode chain and signer subject `CN=Ametesx`.
- **Beta:** opt-in prereleases. Windows MSI must be Windows-valid and satisfy the pinned beta certificate policy.
- **Development:** internal builds only; never offered to stable users.

Stable and beta channels must never select each other's packages. A release is not valid merely because its GitHub release page exists.

## Integrity and authenticity

Every release must include:
- The newly built installer(s) for its declared platforms.
- `SHA256SUMS.txt` generated from the final uploaded bytes.
- `release.json` with version, channel, platform/architecture, filenames, SHA-256 digests, and signature policy.
- Release notes with changes and known issues.

SHA-256 detects corruption; it does not prove publisher identity. Windows signature verification remains mandatory.

## Download location

[GitHub Releases](https://github.com/ametesxtech-arch/Ayatrisya-Downloads/releases)

Do not install the old `v0.0.0` packages. Wait for a new verified release.

## Repository security

This repository is distribution-only. It must never contain application source, model source or weights, training data, private signing keys, PFX/P12 files, API keys, personal access tokens, Firebase service-account credentials, `.env` files, agent memory, logs, or user data.

Report security issues to `ametesxsupport@gmail.com`.
