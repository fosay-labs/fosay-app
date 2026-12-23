import { Address, Keypair, StrKey, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { TESTNET } from '../config';
import { classifyAgentEntry } from '../auth';
import { addressCredentials, isAddressCredentials } from '../credentials';
import { addressAuthEntries } from '../simulate';

const wallet = StrKey.encodeContract(Buffer.alloc(32, 9));
const creds = () =>
  new xdr.SorobanAddressCredentials({
    address: new Address(wallet).toScAddress(),
    nonce: 7n,
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
const transferRoot = () =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(TESTNET.usdcId).toScAddress(),
        functionName: 'transfer',
        args: [
          new Address(wallet).toScVal(),
          new Address(Keypair.random().publicKey()).toScVal(),
          xdr.ScVal.scvVoid(),
        ],
      }),
    ),
    subInvocations: [],
  });
const v1 = () =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(creds()),
    rootInvocation: transferRoot(),
  });
const v2 = () =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(creds()),
    rootInvocation: transferRoot(),
  });
const source = () =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: transferRoot(),
  });

describe('address credentials, V1 and V2', () => {
  it('reads the same address credentials from both formats', () => {
    for (const e of [v1(), v2()]) {
      const c = addressCredentials(e.credentials);
      expect(c && Address.fromScAddress(c.address).toString()).toBe(wallet);
      expect(isAddressCredentials(e.credentials)).toBe(true);
    }
    expect(addressCredentials(source().credentials)).toBeNull();
  });

  it('keeps V2 entries from a simulation, as stellar-sdk 17 returns them', () => {
    const sim = { result: { auth: [v2(), source(), v1()] } } as never;
    expect(addressAuthEntries(sim)).toHaveLength(2);
  });

  it('lets the agent sign a V2 transfer from its own wallet under the pay rule', () => {
    const r = classifyAgentEntry(TESTNET, { wallet, payRule: 1, askRule: 2 }, v2());
    expect(r).toEqual({ action: 'transfer', contextRuleIds: [1] });
  });
});
