import { ZeroAddress } from "ethers";
import { readUpgradeParameters } from "scripts/utils/upgrade";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { WithdrawalVault } from "typechain-types";

import { ether, getAddress, impersonate, loadContract, makeTx, readNetworkState, Sk } from "lib";

const loadWithdrawalVault = (signer?: HardhatEthersSigner) =>
  loadContract<WithdrawalVault>("WithdrawalVault", getAddress(Sk.withdrawalVault, readNetworkState()), signer);

export async function skip(): Promise<boolean> {
  const withdrawalVault = await loadWithdrawalVault();
  return (await withdrawalVault.getPQRegistrationRequest()) !== ZeroAddress;
}

// Stands in for the committee on forks: the real call is a separate transaction after the upgrade vote
export async function main() {
  const { pqRegistrationRequestContract } = readUpgradeParameters().withdrawalVault;

  const setterAddress = await (await loadWithdrawalVault()).PQ_REGISTRATION_REQUEST_SETTER();
  const setter = await impersonate(setterAddress, ether("100"));
  const withdrawalVault = await loadWithdrawalVault(setter);

  await makeTx(withdrawalVault, "setPQRegistrationRequest", [pqRegistrationRequestContract], { from: setter.address });
}
