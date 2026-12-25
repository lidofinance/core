import { concat, id, toBeHex, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { certainAddress, EIP7002_ADDRESS, EIP7251_ADDRESS, EIP8483_ADDRESS, proxify, signPQRegistration } from "lib";

export type SignedPQRegistration = { blsPubkey: string; pqData: string; signature: string };

const signed: SignedPQRegistration[] = [];

// A proof does not cover the sender or the sweep threshold, so tests share the signatures.
export async function getSignedRegistration(index: number): Promise<SignedPQRegistration> {
  if (!signed[index]) {
    const { chainId } = await ethers.provider.getNetwork();
    const blsPubkey = toBeHex(index + 1, 48);
    const { xmssPubkey, signature } = signPQRegistration(chainId, blsPubkey, id(`pq-registration-${index}`));
    signed[index] = { blsPubkey, pqData: concat([xmssPubkey, "0x" + "b1".repeat(40)]), signature };
  }
  return signed[index];
}

export const registrationArgs = (registrations: SignedPQRegistration[], sweepThresholds: number[]) =>
  [
    registrations.map((r) => r.blsPubkey),
    registrations.map((r) => r.pqData),
    sweepThresholds,
    registrations.map((r) => r.signature),
  ] as const;

export const registrationPayload = ({ blsPubkey, pqData, signature }: SignedPQRegistration, sweepThreshold: number) =>
  concat([blsPubkey, pqData, toBeHex(sweepThreshold, 2), signature]);

export const consolidationPayload = (source: string, target: string) => concat([source, ZeroHash, target]);

export const deployPQVault = async (pqRequestGateway: string, pqRegistrationRequest = EIP8483_ADDRESS) => {
  const [admin] = await ethers.getSigners();
  const impl = await ethers.deployContract("WithdrawalVault", [
    certainAddress("lido"),
    certainAddress("treasury"),
    certainAddress("triggerableWithdrawalsGateway"),
    certainAddress("consolidationGateway"),
    pqRequestGateway,
    EIP7002_ADDRESS,
    EIP7251_ADDRESS,
    pqRegistrationRequest,
  ]);
  const [vault] = await proxify({ impl, admin });
  return vault;
};
