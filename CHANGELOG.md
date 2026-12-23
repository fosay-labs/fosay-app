# Changelog

All notable changes to this project. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Changed

- Testnet now uses the mandate policy with per-recipient budgets,
  `CB7D533QIWR2NEJ4OPZWDK4ZDNT5EI5EZ2MYCZVW2Y3ZA4PSBWCBOWTR` (fosay-contract, 23 Dec 2026).
  Agents connected earlier stay on `CABMDEJE…WWQ5` until they are reconnected.
- The agent's x402 preflight checks a recipient's own budget (`remaining_for`) when the mandate
  has one, so a payment over it becomes an approval request (`over_recipient_budget`).
- The daily live demo also caps the merchant at 1 FUSD a day and shows the agent asking once
  that cap is used.

### Added

- SDK: `remainingFor`, `setRecipientLimitsInvoke`, `validateRecipientLimits`,
  `recipientLimitsToScVal`, `Mandate.recipientLimits`, error 4111 `RecipientLimitExceeded`.

### Added

- Keeper workflow and `keeper:once`: renews contract and wallet TTLs daily from GitHub Actions,
  with no database or server, so a stopped hosted API can no longer let entries be archived.
- `apps/demo` and the daily Live demo workflow: a paid x402 API on testnet that a FOSAY agent pays
  within its mandate, asks to exceed, and is approved for, with every transaction linked.
- `@fosay/tools`: the five FOSAY wallet tools for the Vercel AI SDK (`@fosay/tools/ai-sdk`),
  the OpenAI Agents SDK (`@fosay/tools/openai-agents`, strict schemas) and LangChain.js
  (`@fosay/tools/langchain`), from one shared definition. Each adapter is tested by running the
  framework's own tool loop.
- Budgets in more than one asset: the agent can carry extra `:pay` rules, one per token
  (`assets` in the identity and pairing code, or `FOSAY_ASSET_RULES`). `fosayFetch` pays in
  the asset the API asks for from that asset's budget, approval requests keep the asset,
  `status()` lists every asset, and the signing allowlist only signs a token's transfer under
  its own rule. Contracts unchanged (they already allowed this).

### Changed

- `@fosay/mcp` now registers its tools from the shared `@fosay/tools` definitions. Tool names,
  inputs and outputs are unchanged.

## [0.1.0-testnet] - 2026-11-09

First testnet release, against `fosay-contract` v0.1.0-testnet.

### Added

- `@fosay/sdk`: contract clients, x402 payer scheme for OZ smart accounts, agent auth-entry
  signing with an allowlist, simulation error decoding, mandate hashing, pairing codes.
- `@fosay/agent`: key file handling, pay-or-ask `fosayFetch`, `fosay-agent` CLI.
- `@fosay/mcp`: MCP server with five wallet tools.
- `@fosay/api`: event indexer with payment attribution, Web Push, fee-sponsoring relayer with
  a FOSAY-only guard, TTL keeper, read API, pairing.
- `@fosay/web`: passkey wallet, connect agent, dashboard, approvals with auth-entry decoding,
  pause / edit / revoke.
- Hosting: static export for GitHub Pages, Render Blueprint, keep-alive workflow, secrets
  generator, [`docs/HOSTING.md`](docs/HOSTING.md).
- 102 tests; full testnet walkthrough in a real browser, locally and in the production layout.

[Unreleased]: https://github.com/fosay-labs/fosay-app/compare/v0.1.0-testnet...HEAD
[0.1.0-testnet]: https://github.com/fosay-labs/fosay-app/releases/tag/v0.1.0-testnet
