import type { xdr } from '@stellar/stellar-sdk';

/**
 * The address credentials of an auth entry, in either wire format.
 *
 * Stellar RPC returns `SOROBAN_CREDENTIALS_ADDRESS_V2` from simulation when asked for the
 * upgraded format, which @stellar/stellar-sdk 17 does by default (and the network makes the
 * default from protocol 28). V1 and V2 carry the same `SorobanAddressCredentials`; only the
 * signature preimage differs, which smart-account-kit handles when it signs. Credentials
 * with delegates and source-account credentials return null: FOSAY never signs those.
 */
export function addressCredentials(c: xdr.SorobanCredentials): xdr.SorobanAddressCredentials | null {
  if (c.type === 'sorobanCredentialsAddress') return c.address;
  if (c.type === 'sorobanCredentialsAddressV2') return c.addressV2;
  return null;
}

/** True for address credentials in V1 or V2 format. */
export function isAddressCredentials(c: xdr.SorobanCredentials): boolean {
  return addressCredentials(c) !== null;
}
