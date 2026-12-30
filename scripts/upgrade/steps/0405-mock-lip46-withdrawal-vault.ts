import { WithdrawalVault } from "typechain-types";

import { deployImplementation, getAddress, getDeployerSigner, loadContract, log, readNetworkState, Sk } from "lib";

// For forks only. LIP-46 deploys its vault from its own release, while the source here is already version 5,
// so the vault that step 0400 deploys cannot be finalized to version 4. This step replaces it in the state file.
export async function skip(): Promise<boolean> {
  const withdrawalVault = await loadContract<WithdrawalVault>(
    "WithdrawalVault",
    getAddress(Sk.withdrawalVault, readNetworkState()),
  );
  const isEnacted = (await withdrawalVault.getContractVersion()) >= 4n;
  if (isEnacted) log("The LIP-46 vault is already installed");
  return isEnacted;
}

export async function main() {
  const { constructorArgs } = readNetworkState()[Sk.withdrawalVault].implementation;
  const deployer = (await getDeployerSigner()).address;

  await deployImplementation(Sk.withdrawalVault, "WithdrawalVault__LIP46", deployer, constructorArgs);
}
