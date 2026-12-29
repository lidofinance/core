import { deployStakingModulesUpgrade } from "scripts/utils/staking-modules-upgrade";

import { log, readNetworkState, Sk, updateObjectInState } from "lib";

export async function skip(): Promise<boolean> {
  const hasParameters = !!readNetworkState()[Sk.srPhase2StakingModulesUpgrade]?.parameters;
  if (hasParameters) log(`Using ${Sk.srPhase2StakingModulesUpgrade}.parameters of the state file`);
  return hasParameters;
}

/**
 * Deploys the new CSM, CSM 0x02 and CMv2 contracts on a fork.
 *
 * @dev For forks only. On a live network they are deployed from the staking-modules repo, and its vote file is copied
 *      to the state file.
 */
export async function main() {
  const chain = process.env.NETWORK;
  if (!chain) throw new Error("NETWORK is not set");
  updateObjectInState(Sk.srPhase2StakingModulesUpgrade, { parameters: deployStakingModulesUpgrade(chain) });
}
