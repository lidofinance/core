import { ethers } from "hardhat";
import { isSRPhase2UpgradeEnacted, PROPOSAL_ID, VOTE_ID } from "scripts/utils/sr-phase-2-enacted";
import { getStakingModulesUpgradeParameters } from "scripts/utils/staking-modules-upgrade";
import { mockEnactOmnibus, txWaitAndLog } from "scripts/utils/upgrade";

import { SRPhase2UpgradeVoteScript } from "typechain-types";

import { getAddress, getDeployerSigner, loadContract, readNetworkState, Sk } from "lib";

async function getUpgradedCMv2() {
  return new ethers.Contract(
    getStakingModulesUpgradeParameters(readNetworkState()).curated.upgrade.module,
    [
      "function getNodeOperatorsCount() view returns (uint256)",
      "function getNodeOperatorDepositInfoToUpdateCount() view returns (uint256)",
      "function batchDepositInfoUpdate(uint256 maxCount) returns (uint256)",
    ],
    await getDeployerSigner(),
  );
}

export async function skip(): Promise<boolean> {
  if (!(await isSRPhase2UpgradeEnacted())) return false;
  return (await (await getUpgradedCMv2()).getNodeOperatorDepositInfoToUpdateCount()) === 0n;
}

export async function main() {
  if (!(await isSRPhase2UpgradeEnacted())) {
    const state = readNetworkState();
    const voteScript = await loadContract<SRPhase2UpgradeVoteScript>(
      "SRPhase2UpgradeVoteScript",
      getAddress(Sk.srPhase2UpgradeVoteScript, state),
      await getDeployerSigner(),
    );

    await mockEnactOmnibus(state, voteScript, { voteId: VOTE_ID, proposalId: PROPOSAL_ID });
    if (!(await isSRPhase2UpgradeEnacted())) throw new Error("The proposal did not finish the SR phase 2 upgrade");
  }

  // The CMv2 upgrade resets the deposit info of every node operator. Until someone makes this permissionless call, CMv2
  // takes no deposits and top-ups, and the oracle cannot read the operator weights. It is needed on a live network too,
  // and it is not in the vote because the proposal would come too close to the gas cap of one transaction.
  const cmv2 = await getUpgradedCMv2();
  await txWaitAndLog(await cmv2.batchDepositInfoUpdate(await cmv2.getNodeOperatorsCount()));
}
