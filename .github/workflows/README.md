# Release automation

Release workflows must build or receive verified installer artifacts, calculate SHA-256 from final bytes, validate signing status and publisher policy, create GitHub Releases, upload assets, and publish channel manifests only after all validations pass. Never store signing private keys in the repository.
