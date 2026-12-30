# Hosted video analysis in D1

Status: Implemented. The rollout and verification results are tracked in [#807](https://github.com/mrgoonie/multix-cli/issues/807) and its pull request.

Keep one library API for the CLI, REST and MCP. On Cloudflare, use the D1 database bound to the existing Worker. Keep object permissions, versions, backup and deletion under the account library. The self-hosted runtime must continue working on SQLite.

1. [Store and recover analyses](phase-01-storage.md). Verify existing data, version selection and account isolation before enabling hosted reads.
2. [Check clients and deploy](phase-02-rollout.md). Require cross-client reads, independent review, CI and a live binding check.
