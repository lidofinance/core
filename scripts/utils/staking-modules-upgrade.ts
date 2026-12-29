import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

import { StakingModulesUpgradeParameters, StakingModulesUpgradeSchema } from "lib/config-schemas";
import { DeploymentState, Sk } from "lib/state-file";

import { getPrivateKey, getRpcUrl, prepareExternalProject, RPC_GAS_ARGS } from "./external-project";

const STAKING_MODULES_REPO = "https://github.com/lidofinance/staking-modules.git";
// TODO: pin a commit of `phase-2` once https://github.com/lidofinance/staking-modules/pull/962 is merged
const STAKING_MODULES_UPGRADE_COMMIT = "595a1d03ab732532412396716485337d2dd84889";

/** Reads `artifacts/<chain>/votes/phase-2-upgrade.json` that the deploy scripts of the staking-modules repo write. */
export function readStakingModulesVoteFile(filePath: string): StakingModulesUpgradeParameters {
  // Amounts in wei are above the safe integers of JSON.parse
  const quoted = fs.readFileSync(filePath, "utf8").replace(/:\s*(\d{16,})/g, ': "$1"');
  return StakingModulesUpgradeSchema.parse(JSON.parse(quoted));
}

/** The staking module contracts the vote switches to, written to the state file by step 0590. */
export function getStakingModulesUpgradeParameters(state: DeploymentState): StakingModulesUpgradeParameters {
  const parameters = state[Sk.srPhase2StakingModulesUpgrade]?.parameters;
  if (!parameters) throw new Error(`No ${Sk.srPhase2StakingModulesUpgrade}.parameters in the state file, run 0590`);
  return StakingModulesUpgradeSchema.parse(parameters);
}

/** Deploys the new staking module contracts on a fork with the scripts of the staking-modules repo. */
export function deployStakingModulesUpgrade(chain: string): StakingModulesUpgradeParameters {
  const rpcUrl = getRpcUrl();
  const { hostname, port } = new URL(rpcUrl);
  const directory = prepareExternalProject("staking-modules", STAKING_MODULES_REPO, STAKING_MODULES_UPGRADE_COMMIT, [
    ["just", "deps"],
  ]);
  execFileSync("just", ["deploy-phase2-upgrade", `--private-key=${getPrivateKey()}`, ...RPC_GAS_ARGS], {
    cwd: directory,
    env: {
      ...process.env,
      CHAIN: chain,
      RPC_URL: rpcUrl,
      ANVIL_IP_ADDR: hostname,
      ANVIL_PORT: port || "80",
      YARN_IGNORE_NODE: "1",
    } as unknown as NodeJS.ProcessEnv,
    stdio: "inherit",
  });

  return readStakingModulesVoteFile(path.join(directory, "artifacts/local", chain, "votes/phase-2-upgrade.json"));
}
