# Ayatrisya Desktop Downloads

Official public release distribution for **Ayatrisya Desktop** by Ametesx.

This repository contains release metadata, checksums, release notes, and published installer links only. Application source code, model source, training data, credentials, signing keys, and development configuration belong elsewhere.

## Download Ayatrisya

Downloads are published through [GitHub Releases](https://github.com/ametesxtech-arch/Ayatrisya-Downloads/releases).

- **Windows x64:** MSI installer (primary Windows installer)
- **Linux ARM64:** AppImage when a verified build is published
- **macOS:** Coming soon

Only use release assets published by this repository. Verify SHA-256 checksums before installation.

## Release channels

- **Stable:** production releases only. Stable updates require a publicly trusted Authenticode signature with publisher `CN=Ametesx`.
- **Beta:** prerelease builds for opted-in testers. Beta updates require a Windows-valid signature matching the explicitly pinned beta certificate.
- **Development:** internal test builds; never offered by the stable channel.

A channel manifest is published only when its referenced installer exists, its checksum is verified, and the channel's signature policy is satisfied. No placeholder manifest should be treated as a release.

## Integrity

Each published release includes:
- SHA-256 digest for every installer
- Version, channel, platform, architecture, and release date
- Release notes and known issues
- Signature/publisher verification status

The SHA-256 checksum detects corruption; it does not replace Authenticode publisher verification.

## Security

Never commit:
- Private signing keys, PFX/P12 files, tokens, API keys, Firebase service-account credentials, or `.env` files
- Application source code or model/training assets
- User data, agent memory, logs, or private configuration

Report security issues privately to `ametesxsupport@gmail.com`.

## Repository purpose

This is a **distribution-only** repository. Source development remains in the private Ayatrisya source repository.
