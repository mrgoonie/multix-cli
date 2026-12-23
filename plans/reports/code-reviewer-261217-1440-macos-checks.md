# Review of macOS checks for #715

No blocking findings in the reviewed diff. The rebinding fixture now sends both CONNECT requests to the exact same authority, so a future cache keyed by host and port would fail the second request assertion.

- The lock path separates a live owner from a stale socket after either bind collision code. The takeover branch checks liveness again under the marker and compares device and inode before removing the socket. An existing file or dangling symlink fails before bind, and the test verifies that each remains present. See `worker/container/local-executor.mjs:186–258` and `worker/test/local-executor.test.ts:257–361`.
- The executor validates the full UTF-8 socket path before binding, with a limit of 104 bytes on macOS and 107 bytes on Linux. The implementation session measured Node 24 listening and connecting at 103 and 104 bytes and returning `EINVAL` at 105 and 107 bytes on macOS. The new test exercises a multibyte 104-byte path, active-owner detection at that path, and the explicit rejection at 105 bytes. See `worker/container/local-executor.mjs:76–77`, `worker/container/local-executor.mjs:217–224`, and `worker/test/local-executor.test.ts:344–352`.
- The proxy fixture stays on loopback, observes the accepted connection before continuing, then checks that the second CONNECT is rejected without a second upstream connection. The rejection reason is included in the status line, so the assertion works even when the body arrives separately. See `worker/test/egress-proxy.test.ts:174–204` and `worker/container/egress-proxy.mjs:134–145`.
- The Codex smoke test makes both redacted URLs visible in the shortened preview and records the only actual child command, `login status`. See `tests/smoke/agent-mode.test.ts:166–205` and `src/agent/agent-runtime.ts:542–550`.

Independent static verification on macOS with Node v24.19.0 included a clean `git diff --check`. Test results and socket boundary measurements come from the implementation session. I did not rerun them.

Follow-up from the implementer. A custom long `TMPDIR` could leave too little room for the multibyte fixture. The test now creates a unique short base under `/tmp` with the existing cleanup hook. The exact-boundary test passed again, as did the integrated worker suite.
