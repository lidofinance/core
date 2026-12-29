import { isSRPhase2Deployed } from "scripts/utils/sr-phase-2-enacted";
import {
  deployStakingModulesUpgrade,
  getStakingModulesUpgradeParameters,
  readStakingModulesVoteFile,
} from "scripts/utils/staking-modules-upgrade";

import { isContractDeployed, log, readNetworkState, Sk, updateObjectInState, warmUpJsonRpcProvider } from "lib";

const VOTE_FILE = process.env.STAKING_MODULES_VOTE_FILE;
const FORKED_CHAINS = ["mainnet", "hoodi"];

export async function skip(): Promise<boolean> {
  if (await isSRPhase2Deployed()) return true;
  if (VOTE_FILE) return false;

  // The contracts of an earlier run on this chain; a state file from another chain or fork has none here
  const state = readNetworkState();
  if (!state[Sk.srPhase2StakingModulesUpgrade]?.parameters) return false;
  const { csm, csm0x02, curated } = getStakingModulesUpgradeParameters(state);
  for (const { upgrade } of [csm, csm0x02, curated]) {
    if (!(await isContractDeployed(upgrade.newVerifier))) return false;
  }
  log(`Using ${Sk.srPhase2StakingModulesUpgrade}.parameters of the state file`);
  return true;
}

/**
 * Writes the new CSM, CSM 0x02 and CMv2 contracts of the vote to the state file.
 *
 * On a live network the staking-modules repo deploys them, and `STAKING_MODULES_VOTE_FILE` is the path to the vote file
 * its scripts write. On a local fork node without that variable this step deploys them itself, from a pinned commit of
 * the repo. Step 0610 checks every address against the live modules.
 *
 * @dev Runs before 0600, so a missing or wrong vote file stops the run before its first transaction.
 */
export async function main() {
  const { NETWORK: chain = "", RUN_NETWORK: runNetwork } = process.env;
  // Only a node behind `--network local` is surely a fork: an in-process Hardhat fork has no URL of its own, and the
  // forge scripts would broadcast to the upstream RPC
  const isForkNode = runNetwork === "local" && FORKED_CHAINS.includes(chain);
  if (!VOTE_FILE && !isForkNode) {
    throw new Error(
      "Set STAKING_MODULES_VOTE_FILE to votes/phase-2-upgrade.json of the staking-modules deployment, " +
        "or run a mainnet or Hoodi fork node with RUN_NETWORK=local",
    );
  }

  const parameters = VOTE_FILE ? readStakingModulesVoteFile(VOTE_FILE) : deployStakingModulesUpgrade(chain);
  // The deployment blocks the event loop for longer than the node keeps an idle connection
  if (!VOTE_FILE) await warmUpJsonRpcProvider();
  updateObjectInState(Sk.srPhase2StakingModulesUpgrade, { parameters });
}
