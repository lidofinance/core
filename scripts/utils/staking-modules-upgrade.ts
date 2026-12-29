import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

import { DeploymentState, Sk } from "lib/state-file";

import { getPrivateKey, getRpcUrl, prepareExternalProject, RPC_GAS_ARGS } from "./external-project";

const STAKING_MODULES_REPO = "https://github.com/lidofinance/staking-modules.git";
// TODO: pin a commit of `phase-2` once https://github.com/lidofinance/staking-modules/pull/962 is merged
const STAKING_MODULES_UPGRADE_COMMIT = "595a1d03ab732532412396716485337d2dd84889";

/** One module of the vote file, the fields of `StakingModuleUpgrade` in `SRPhase2StakingModulesUpgrade.sol`. */
export type StakingModuleUpgradeParams = {
  module: string;
  moduleImpl: string;
  parametersRegistry: string;
  parametersRegistryImpl: string;
  accounting: string;
  accountingImpl: string;
  feeOracle: string;
  exitPenalties: string;
  exitPenaltiesImpl: string;
  strikes: string;
  circuitBreaker: string;
  resealManager: string;
  oldVerifier: string;
  newVerifier: string;
  verifierPauser: string;
  oldEjector: string;
  newEjector: string;
  ejectorPauser: string;
  slashedWithdrawnReporter: string;
  slashingPenalty: string;
  livenessThreshold: number;
  consensusVersion: number;
};

/** `artifacts/<chain>/votes/phase-2-upgrade.json` of the staking-modules repo. */
export type StakingModulesUpgradeParams = {
  csm: { upgrade: StakingModuleUpgradeParams };
  csm0x02: { upgrade: StakingModuleUpgradeParams };
  curated: {
    upgrade: StakingModuleUpgradeParams;
    metaRegistry: { metaRegistry: string; metaRegistryImpl: string; nodeOperatorStrikes: string };
  };
};

/** The staking module contracts the vote switches to, from the `parameters` of the state file entry. */
export function getStakingModulesUpgradeParams(state: DeploymentState): StakingModulesUpgradeParams {
  const parameters = state[Sk.srPhase2StakingModulesUpgrade]?.parameters;
  if (!parameters) {
    throw new Error(
      `No ${Sk.srPhase2StakingModulesUpgrade}.parameters in the state file: copy there the vote file ` +
        `votes/phase-2-upgrade.json that the staking-modules repo writes when it deploys the upgrade`,
    );
  }
  return parameters as StakingModulesUpgradeParams;
}

/** Deploys the new staking module contracts on a fork with the scripts of the staking-modules repo. */
export function deployStakingModulesUpgrade(chain: string): StakingModulesUpgradeParams {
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

  const voteFile = fs.readFileSync(
    path.join(directory, "artifacts/local", chain, "votes/phase-2-upgrade.json"),
    "utf8",
  );
  // Amounts in wei are above the safe integers of JSON.parse
  return JSON.parse(voteFile.replace(/:\s*(\d{16,})/g, ': "$1"')) as StakingModulesUpgradeParams;
}
