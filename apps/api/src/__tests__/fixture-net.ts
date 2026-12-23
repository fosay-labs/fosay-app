import { TESTNET } from '@fosay/sdk';

/**
 * The testnet deployment the event fixtures were recorded against (2026-11-09). The mandate
 * policy has been redeployed since, so tests that replay those events use its old ID.
 */
export const FIXTURE_NET = {
  ...TESTNET,
  mandatePolicyId: 'CABMDEJEXOIBR4F6TDIYQ7CA5GFENXAYDRA4WH7V4QR7PAMTFIEQWWQ5',
};
