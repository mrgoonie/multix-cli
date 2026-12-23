# OpenRouter video documentation

## Outcome

Updated the English/Vietnamese command docs and agent skills for issue #714.
The docs now distinguish frame mode from ordered reference mode, describe the
hosted `inputs["ref-image"]` contract, and document model-dependent audio flags
without promising provider eligibility.

## Updated references

- `README.md`
- `docs-site/src/content/docs/reference/for-ai-agents.md`
- `docs-site/src/content/docs/vi/reference/for-ai-agents.md`

- `docs-site/src/content/docs/commands/openrouter.md`
- `docs-site/src/content/docs/vi/commands/openrouter.md`
- `docs-site/src/content/docs/commands/generate.md`
- `docs-site/src/content/docs/vi/commands/generate.md`
- `docs-site/src/content/docs/guides/mcp-server.md`
- `docs-site/src/content/docs/vi/guides/mcp-server.md`
- `skill/SKILL.md`
- `skill/video-production/SKILL.md`

## Evidence used

- CLI command registration and request construction in
  `src/providers/openrouter/commands/image-to-video.ts` and
  `src/providers/openrouter/video-guidance.ts` establish the mutually exclusive
  frame/reference modes, ordered `input_references`, and tri-state audio body.
- Generic OpenRouter routing in `src/commands/generate/generate-adapters.ts`
  establishes one HTTPS first frame, optional end frame, and no reference
  inference.
- Hosted input policy and argv validation in
  `worker/src/jobs/cli-command-policy.ts` and
  `worker/src/jobs/run-argv-builder.ts` establish ordered
  `inputs["ref-image"]` URLs and named boolean options.
- Provider behavior caveat follows the verified OpenRouter video-generation
  reference: <https://openrouter.ai/docs/guides/overview/multimodal/video-generation>.

## Validation

The final English and Vietnamese references describe Muse pricing for 720p image guidance and distinguish missing silent pricing from a free soundtrack. The updated provider row in the README identifies both input modes. The integrated check passed lint, type checking, build, 3,760 CLI tests, 862 worker tests, the worker bundle check and all 34 documentation tests. Twenty CLI tests were skipped by configuration.
