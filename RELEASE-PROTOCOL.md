# Ayatrisya Desktop Release Protocol

This repository is the public binary distribution origin for Ayatrisya Desktop. It is not a source repository.

## Public release discovery

Repository: `ametesxtech-arch/Ayatrisya-Downloads`

GitHub Releases API:
`https://api.github.com/repos/ametesxtech-arch/Ayatrisya-Downloads/releases`

Latest stable release API:
`https://api.github.com/repos/ametesxtech-arch/Ayatrisya-Downloads/releases/latest`

The desktop updater must query this public repository, not the private source repository. It must handle pagination and rate-limit responses, and must reject malformed release metadata.

## Channel rules

### Stable
- Tag format: `vMAJOR.MINOR.PATCH`
- GitHub prerelease: `false`
- Windows primary asset: `Ayatrisya-x64.msi`
- Required sidecar: `SHA256SUMS.txt`
- Stable MSI must have a publicly trusted Authenticode chain and signer subject `CN=Ametesx`.
- Never publish beta/development builds as stable.

### Beta
- Tag format: `vMAJOR.MINOR.PATCH-beta.N`
- GitHub prerelease: `true`
- Windows primary asset: `Ayatrisya-x64-beta.msi`
- Required sidecar: `SHA256SUMS.txt`
- Windows must report the Authenticode signature as `Valid`; publisher and thumbprint must match the pinned beta policy.
- Beta must be opt-in and must never be offered to stable installations.

### Development
- Internal builds only. Do not publish as stable or beta. Do not expose development manifests to ordinary users.

## Release asset policy

A Windows release must include:
1. The MSI installer for the correct channel.
2. `SHA256SUMS.txt`, computed from the final uploaded MSI bytes.
3. `release.json` with version, channel, platform, architecture, filename, SHA-256, publication timestamp, and signature policy identifier.
4. Release notes describing changes and known issues.

Optional platform assets may be added only after they are built and tested for their declared OS and architecture. macOS remains Coming Soon until a supported build is ready.

Do not commit installer binaries to Git. Attach them to GitHub Releases.

## Release JSON example

This is a schema example, not a published release manifest:

```json
{
  "schemaVersion": 1,
  "product": "Ayatrisya Desktop",
  "version": "1.2.3",
  "channel": "stable",
  "platform": "windows",
  "architecture": "x64",
  "asset": "Ayatrisya-x64.msi",
  "sha256": "<64-character lowercase SHA-256 digest>",
  "signature": {
    "required": true,
    "publisher": "CN=Ametesx",
    "policy": "public-ca"
  }
}
```

For beta, use the beta asset name, `channel: "beta"`, and the pinned local beta certificate policy identifier. Never copy a placeholder digest into a release.

## Publication gates

Do not create or publish a release until:
- The MSI build has completed and passed release-security checks.
- The actual installer signature is valid under the target channel policy.
- SHA-256 has been calculated from the final installer bytes.
- The package version and MSI UpgradeCode are verified.
- The release metadata points to an asset that exists in this repository.
- An anonymous HTTP download check succeeds.
- The update feed returns the correct channel and version.

## Secrets and history

Never commit signing private keys, PFX/P12 files, PATs, API keys, Firebase service-account credentials, environment files, or user data. Use narrowly scoped CI secrets in the private source repository when publishing here.
