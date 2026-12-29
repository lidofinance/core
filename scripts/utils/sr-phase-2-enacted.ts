import { SRPhase2UpgradeTemplate } from "typechain-types";

import { getAddressValidated, isContractDeployed, loadContract, log, readNetworkState, Sk } from "lib";

// Ids of the real SR phase 2 vote and DG proposal once they exist on-chain (see `mockEnactOmnibus`)
export const VOTE_ID = BigInt(process.env.SR_PHASE_2_VOTE_ID || "0");
export const PROPOSAL_ID = BigInt(process.env.SR_PHASE_2_PROPOSAL_ID || "0");

/** Whether the template of the state file has finished the SR phase 2 upgrade on this chain. */
export async function isSRPhase2UpgradeEnacted(): Promise<boolean> {
  const address = getAddressValidated(Sk.srPhase2UpgradeTemplate, readNetworkState());
  if (!address || !(await isContractDeployed(address))) return false;

  const template = await loadContract<SRPhase2UpgradeTemplate>("SRPhase2UpgradeTemplate", address);
  const isFinished = await template.isUpgradeFinished();
  log(`SRPhase2UpgradeTemplate at ${address}: isUpgradeFinished is ${isFinished}`);
  return isFinished;
}

/** The deployment steps skip an enacted upgrade, and a real vote or proposal, which runs the contracts it names. */
export async function isSRPhase2Deployed(): Promise<boolean> {
  return !!VOTE_ID || !!PROPOSAL_ID || (await isSRPhase2UpgradeEnacted());
}
