# Changelog

## [1.4.1](https://github.com/XiamiYoung/ClanKit/compare/v1.4.0...v1.4.1) (2026-12-08)


### Bug Fixes

* **ci:** recover release uploads ([77c6290](https://github.com/XiamiYoung/ClanKit/commit/77c62906d5d8f09e0419ec910cf2e2dda4ad3954))

## [1.4.0](https://github.com/XiamiYoung/ClanKit/compare/v1.3.2...v1.4.0) (2026-12-07)


### Features

* improve chat folders and local file handling ([ca723e8](https://github.com/XiamiYoung/ClanKit/commit/ca723e8278778f99f76f58d88310f9f84bd058f6))

## [1.3.2](https://github.com/XiamiYoung/ClanKit/compare/v1.3.1...v1.3.2) (2026-12-04)


### Bug Fixes

* preserve external context and recover terminal sessions ([9b2df9c](https://github.com/XiamiYoung/ClanKit/commit/9b2df9c3e5514f1ff9b992c4bde8edbc201493ea))

## [1.3.1](https://github.com/XiamiYoung/ClanKit/compare/v1.3.0...v1.3.1) (2026-12-04)


### Bug Fixes

* price long-context tiers instead of showing no cost estimate ([#72](https://github.com/XiamiYoung/ClanKit/issues/72)) ([8aae5f3](https://github.com/XiamiYoung/ClanKit/commit/8aae5f32c00c5e6c27d15c785502daf7bdbeb078))


### Documentation

* add worktree and release hygiene rules ([#70](https://github.com/XiamiYoung/ClanKit/issues/70)) ([f072548](https://github.com/XiamiYoung/ClanKit/commit/f0725483bc9b989b753f76af882c63c8794dca19))

## [1.3.0](https://github.com/XiamiYoung/ClanKit/compare/v1.2.0...v1.3.0) (2026-12-04)


### Features

* show subscription usage, view images in the app and send image-only messages ([#68](https://github.com/XiamiYoung/ClanKit/issues/68)) ([f3708d2](https://github.com/XiamiYoung/ClanKit/commit/f3708d216d5e0910f14cd43647e287bcd430431e))


### Bug Fixes

* release the Codex thread before terminating the adapter so the session lease is freed ([f3708d2](https://github.com/XiamiYoung/ClanKit/commit/f3708d216d5e0910f14cd43647e287bcd430431e))

## [1.2.0](https://github.com/XiamiYoung/ClanKit/compare/v1.1.1...v1.2.0) (2026-12-03)


### Features

* per-chat settings for external members, thinking effort and round cost ([#65](https://github.com/XiamiYoung/ClanKit/issues/65)) ([447f8dd](https://github.com/XiamiYoung/ClanKit/commit/447f8dd174ff1607698a30b8f6293e6a049d2e6e))


### Bug Fixes

* apply chat overrides of an agent on every send path, including group ([447f8dd](https://github.com/XiamiYoung/ClanKit/commit/447f8dd174ff1607698a30b8f6293e6a049d2e6e))
* running an additional agent no longer fails on a missing sandbox default ([447f8dd](https://github.com/XiamiYoung/ClanKit/commit/447f8dd174ff1607698a30b8f6293e6a049d2e6e))

## [1.1.1](https://github.com/XiamiYoung/ClanKit/compare/v1.1.0...v1.1.1) (2026-12-03)


### Bug Fixes

* **chat:** stop logging a missing translation warning for old error messages ([bd7f95f](https://github.com/XiamiYoung/ClanKit/commit/bd7f95f562aa7d6750e79969d5e645f1e7c25928))
* **evals:** delete the native sessions of evaluation items that must resume them ([bd7f95f](https://github.com/XiamiYoung/ClanKit/commit/bd7f95f562aa7d6750e79969d5e645f1e7c25928))
* start Claude Code in the packaged app and keep background sessions out of external tool history ([#63](https://github.com/XiamiYoung/ClanKit/issues/63)) ([bd7f95f](https://github.com/XiamiYoung/ClanKit/commit/bd7f95f562aa7d6750e79969d5e645f1e7c25928))

## [1.1.0](https://github.com/XiamiYoung/ClanKit/compare/v1.0.0...v1.1.0) (2026-12-03)


### Features

* **agents:** add more people avatars ([0271a0c](https://github.com/XiamiYoung/ClanKit/commit/0271a0cbb4ae29cfe2a618f48746448a37d2d3a4))
* **chat:** delegate and hand off work with [@mentions](https://github.com/mentions), follow-ups and in-chat permission requests ([0271a0c](https://github.com/XiamiYoung/ClanKit/commit/0271a0cbb4ae29cfe2a618f48746448a37d2d3a4))
* **providers:** use Claude Code, Codex and ChatGPT subscriptions as providers ([0271a0c](https://github.com/XiamiYoung/ClanKit/commit/0271a0cbb4ae29cfe2a618f48746448a37d2d3a4))
* run Claude Code and Codex as agents alongside built-in ones ([#61](https://github.com/XiamiYoung/ClanKit/issues/61)) ([0271a0c](https://github.com/XiamiYoung/ClanKit/commit/0271a0cbb4ae29cfe2a618f48746448a37d2d3a4))
* **setup:** ask for a chat model and a utility model during first-run setup ([0271a0c](https://github.com/XiamiYoung/ClanKit/commit/0271a0cbb4ae29cfe2a618f48746448a37d2d3a4))


### Bug Fixes

* **external:** read skill resources under Windows short paths ([0271a0c](https://github.com/XiamiYoung/ClanKit/commit/0271a0cbb4ae29cfe2a618f48746448a37d2d3a4))
* **voice:** restore Edge voice preview and playback ([0271a0c](https://github.com/XiamiYoung/ClanKit/commit/0271a0cbb4ae29cfe2a618f48746448a37d2d3a4))

## [1.0.0](https://github.com/XiamiYoung/ClanKit/compare/v0.5.1...v1.0.0) (2026-11-25)


### Features

* **aidoc:** add a Wiki window with topics and a 2D/3D knowledge graph ([#56](https://github.com/XiamiYoung/ClanKit/issues/56)) ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))
* **aidoc:** generate a linked wiki from source documents with background sync ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))
* **aidoc:** generate one independent wiki per language ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))
* **aidoc:** organize documents into general, kb_source and wiki folders ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))
* **aidoc:** process source batches in parallel ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))
* **chat:** add a per-chat switch for AI Doc ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))
* **tools:** run code tools as sandboxed JavaScript ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))


### Bug Fixes

* **chat:** move the chat settings buttons to the bottom right ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))
* **startup:** stop the app freezing while it loads ([1e49210](https://github.com/XiamiYoung/ClanKit/commit/1e492105bcef85760042184be2e6440fd2e0eb6d))

## [0.5.1](https://github.com/XiamiYoung/ClanKit/compare/v0.5.0...v0.5.1) (2026-08-12)


### Miscellaneous Chores

* **data:** refresh litellm model catalog ([#54](https://github.com/XiamiYoung/ClanKit/issues/54)) ([c1aa0f8](https://github.com/XiamiYoung/ClanKit/commit/c1aa0f8c488c59b6ada4bfdd4d98cf4f3d34403b))

## [0.5.0](https://github.com/XiamiYoung/ClanKit/compare/v0.4.1...v0.5.0) (2026-06-17)


### Features

* **memory:** smarter dedup with Jaccard similarity and revision tracking ([d774b25](https://github.com/XiamiYoung/ClanKit/commit/d774b2540c05f378a121a9d0957ba8c181b580b9))

## [0.4.1](https://github.com/XiamiYoung/ClanKit/compare/v0.4.0...v0.4.1) (2026-06-14)


### Miscellaneous Chores

* **data:** refresh litellm model catalog and add AGENTS.md guide ([#50](https://github.com/XiamiYoung/ClanKit/issues/50)) ([3738654](https://github.com/XiamiYoung/ClanKit/commit/373865448fb30e74d4035e88d5c4e8aefcb0b4b8))

## [0.4.0](https://github.com/XiamiYoung/ClanKit/compare/v0.3.0...v0.4.0) (2026-06-14)


### Features

* **voice:** share live chat history with the voice agent and let it delegate ClanKit persona/agent/config creation via `<task>`


### Bug Fixes

* **voice:** stop silently dropping the AI reply when residual mic noise triggers a premature barge-in during the TTS fetch window
* **voice:** read prior chat content as real text instead of a lossy, often-empty status digest

## [0.3.0](https://github.com/XiamiYoung/ClanKit/compare/v0.1.2...v0.3.0) (2026-06-14)


### Miscellaneous Chores

* **license:** relicense project under Apache License 2.0 ([#46](https://github.com/XiamiYoung/ClanKit/issues/46)) ([737003a](https://github.com/XiamiYoung/ClanKit/commit/737003a49e3b63113f1fcc624cb10463b6e4b902))

## [0.1.2](https://github.com/XiamiYoung/ClanKit/compare/v0.1.1...v0.1.2) (2026-06-09)


### Bug Fixes

* **skills:** fall back to api.skillhub.cn when lightmake.site mirror is unreachable ([#44](https://github.com/XiamiYoung/ClanKit/issues/44)) ([514ab65](https://github.com/XiamiYoung/ClanKit/commit/514ab65d82dedaef6f244c8154f197773f1d70a5))

## [0.1.1](https://github.com/XiamiYoung/ClanKit/compare/v0.1.0...v0.1.1) (2026-05-29)


### Code Refactoring

* **agent:** unify AgentLoop entry points via withIsolatedAgentLoop helper ([#42](https://github.com/XiamiYoung/ClanKit/issues/42)) ([4df73bc](https://github.com/XiamiYoung/ClanKit/commit/4df73bc23198ec36e04437eb35c55523c64d545b))

## [0.1.0](https://github.com/XiamiYoung/ClanKit/compare/v0.0.20...v0.1.0) (2026-05-26)


### Features

* **compact:** manual compaction for OpenAI + Google, Claude Code / Codex style ([#39](https://github.com/XiamiYoung/ClanKit/issues/39)) ([2d42cc6](https://github.com/XiamiYoung/ClanKit/commit/2d42cc6f7f83c8530b47896860db161bd1bdb1ea))

## [0.0.20](https://github.com/XiamiYoung/ClanKit/compare/v0.0.19...v0.0.20) (2026-05-26)


### Features

* **context:** token-aware history assembly (recent verbatim + summary + FTS retrieval) ([#36](https://github.com/XiamiYoung/ClanKit/issues/36)) ([b23684d](https://github.com/XiamiYoung/ClanKit/commit/b23684dc86e0fab9dd5fcfc3e4901d00b9e0e20b))


### Bug Fixes

* **context+memory:** context-assembly runtime fixes + vectra index self-heal ([#38](https://github.com/XiamiYoung/ClanKit/issues/38)) ([7459533](https://github.com/XiamiYoung/ClanKit/commit/7459533ed1fb192c96432261841cc37c8c502377))

## [0.0.19](https://github.com/XiamiYoung/ClanKit/compare/v0.0.18...v0.0.19) (2026-05-16)


### Bug Fixes

* **chat:** runaway cap + oversize defense + focus bulbs + skill tool ergonomics ([#33](https://github.com/XiamiYoung/ClanKit/issues/33)) ([2766653](https://github.com/XiamiYoung/ClanKit/commit/2766653cf684e56ec71350b87509140a2abeaedc))

## [0.0.18](https://github.com/XiamiYoung/ClanKit/compare/v0.0.17...v0.0.18) (2026-05-15)


### Features

* **chat:** per-agent context bars + scroll-to-bottom alert pulse ([#30](https://github.com/XiamiYoung/ClanKit/issues/30)) ([bd140df](https://github.com/XiamiYoung/ClanKit/commit/bd140dfefb6c0e863d3b3d7c337f73392075df83))
* context bars, focus polish, max_tokens banner, 1MB file-read cap ([#32](https://github.com/XiamiYoung/ClanKit/issues/32)) ([fcd0c74](https://github.com/XiamiYoung/ClanKit/commit/fcd0c743b53a4ee93944f124d5cbeef529037448))

## [0.0.17](https://github.com/XiamiYoung/ClanKit/compare/v0.0.16...v0.0.17) (2026-05-14)


### Features

* **focus:** draggable hamburger toggles + bar centers over docs header ([#28](https://github.com/XiamiYoung/ClanKit/issues/28)) ([ecd878f](https://github.com/XiamiYoung/ClanKit/commit/ecd878f9ee3e5e6c53735254b370ae8890b7cec2))

## [0.0.16](https://github.com/XiamiYoung/ClanKit/compare/v0.0.15...v0.0.16) (2026-05-12)


### Features

* **agent:** Anthropic prompt caching + accurate context token accounting ([#23](https://github.com/XiamiYoung/ClanKit/issues/23)) ([1fb6f1a](https://github.com/XiamiYoung/ClanKit/commit/1fb6f1adb229a92a337eb5319ac0096715ac98f6))

## [0.0.15](https://github.com/XiamiYoung/ClanKit/compare/v0.0.14...v0.0.15) (2026-05-11)


### Features

* **agent:** Anthropic thinking effort tiers + family-heuristic max_tokens fallback ([#21](https://github.com/XiamiYoung/ClanKit/issues/21)) ([47fcbc8](https://github.com/XiamiYoung/ClanKit/commit/47fcbc8b821e74f9cdf1cdc8e97c5df5d71da8b5))


### Bug Fixes

* **ci:** dispatch ci.yml on release-please PRs to bypass anti-recursion ([#22](https://github.com/XiamiYoung/ClanKit/issues/22)) ([a354638](https://github.com/XiamiYoung/ClanKit/commit/a3546389a90c769bcd20ac6b2c2534368c9c516b))
* **manage-tasks:** add missing items schema to plan.allowList ([#14](https://github.com/XiamiYoung/ClanKit/issues/14)) ([58fba2f](https://github.com/XiamiYoung/ClanKit/commit/58fba2f6d84f871634146f17f84833b6b8497403))

## [0.0.14](https://github.com/XiamiYoung/ClanKit/compare/v0.0.13...v0.0.14) (2026-05-10)


### Bug Fixes

* **chat:** render error tooltip via v-tooltip to escape overflow ancestors ([#16](https://github.com/XiamiYoung/ClanKit/issues/16)) ([f9e2b32](https://github.com/XiamiYoung/ClanKit/commit/f9e2b32a801612e4a9c89f73c3a35db71b2d32c6))
* **ci:** pass --repo to gh workflow run in release-please ([#12](https://github.com/XiamiYoung/ClanKit/issues/12)) ([02ab40f](https://github.com/XiamiYoung/ClanKit/commit/02ab40f16a52e1fe36c90c185033affebb1429ac))

## [0.0.13](https://github.com/XiamiYoung/ClanKit/compare/v0.0.12...v0.0.13) (2026-05-09)


### Features

* **updater:** manual check-for-updates button with R2/GitHub mirror race ([#8](https://github.com/XiamiYoung/ClanKit/issues/8)) ([24da1b6](https://github.com/XiamiYoung/ClanKit/commit/24da1b662679b6018af51ddc0a6260b8a2eefbd7))


### Documentation

* **zh:** add first-chat screenshot as the opening feature ([#10](https://github.com/XiamiYoung/ClanKit/issues/10)) ([f2b54f5](https://github.com/XiamiYoung/ClanKit/commit/f2b54f51752936d45debfd2231007b2f24a21a3e))
