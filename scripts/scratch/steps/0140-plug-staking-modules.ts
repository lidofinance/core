import { ethers } from "hardhat";
import { DaoCall, executeScratchDecision } from "scripts/utils/scratch-governance";

import {
  Burner,
  ConsolidationController,
  ConsolidationMigrator,
  StakingRouter,
  TriggerableWithdrawalsGateway,
} from "typechain-types";

import { WithdrawalCredentialsType } from "lib";
import { loadContract } from "lib/contract";
import { makeTx } from "lib/deploy";
import { streccak } from "lib/keccak";
import { readNetworkState, Sk } from "lib/state-file";

const STAKING_MODULE_MANAGE_ROLE = streccak("STAKING_MODULE_MANAGE_ROLE");
const ZERO_ADDRESS = ethers.ZeroAddress;

const EXTERNAL_ACCESS_CONTROL_ABI = [
  "function RESUME_ROLE() view returns (bytes32)",
  "function PAUSE_ROLE() view returns (bytes32)",
  "function grantRole(bytes32 role, address account)",
  "function revokeRole(bytes32 role, address account)",
  "function resume()",
];

const EXTERNAL_HASH_CONSENSUS_ABI = [
  "function getChainConfig() view returns (uint256 slotsPerEpoch, uint256 secondsPerSlot, uint256 genesisTime)",
  "function getFrameConfig() view returns (uint256 initialEpoch, uint256 epochsPerFrame, uint256 fastLaneLengthSlots)",
  "function updateInitialEpoch(uint256 initialEpoch)",
];

const EXTERNAL_CIRCUIT_BREAKER_ABI = [
  "function getPauser(address _pausable) external view returns (address)",
  "function registerPauser(address _pausable, address _newPauser)",
];

const NOR_STAKING_MODULE_STAKE_SHARE_LIMIT_BP = 10000; // 100%
const NOR_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP = 10000; // 100%
const NOR_STAKING_MODULE_MODULE_FEE_BP = 500; // 5%
const NOR_STAKING_MODULE_TREASURY_FEE_BP = 500; // 5%
const NOR_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK = 150;
const NOR_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE = 25;
const NOR_WITHDRAWAL_TYPE = WithdrawalCredentialsType.WC0x01;

const SDVT_STAKING_MODULE_TARGET_SHARE_BP = 400; // 4%
const SDVT_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP = 10000; // 100%
const SDVT_STAKING_MODULE_MODULE_FEE_BP = 800; // 8%
const SDVT_STAKING_MODULE_TREASURY_FEE_BP = 200; // 2%
const SDVT_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK = 150;
const SDVT_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE = 25;
const SDVT_WITHDRAWAL_TYPE = WithdrawalCredentialsType.WC0x01;

const CSM_STAKING_MODULE_NAME = "Community Staking";
const CSM_STAKING_MODULE_TARGET_SHARE_BP = 2000; // 20%
const CSM_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP = 2500; // 25%
const CSM_STAKING_MODULE_MODULE_FEE_BP = 800; // 8%
const CSM_STAKING_MODULE_TREASURY_FEE_BP = 200; // 2%
const CSM_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK = 30;
const CSM_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE = 25;
const CSM_WITHDRAWAL_TYPE = WithdrawalCredentialsType.WC0x01;

const CSM0X02_STAKING_MODULE_NAME = "Community Staking 0x02";
const CSM0X02_STAKING_MODULE_TARGET_SHARE_BP = 1; // 0.01%
const CSM0X02_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP = 240; // 2.4%
const CSM0X02_STAKING_MODULE_MODULE_FEE_BP = 200; // 2%
const CSM0X02_STAKING_MODULE_TREASURY_FEE_BP = 800; // 8%
const CSM0X02_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK = 30;
const CSM0X02_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE = 25;
const CSM0X02_WITHDRAWAL_TYPE = WithdrawalCredentialsType.WC0x02;

const CMV2_STAKING_MODULE_NAME = "curated-onchain-v2";
const CMV2_STAKING_MODULE_TARGET_SHARE_BP = 10000; // 100%
const CMV2_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP = 10000; // 100%
const CMV2_STAKING_MODULE_MODULE_FEE_BP = 400; // 4%
const CMV2_STAKING_MODULE_TREASURY_FEE_BP = 600; // 6%
const CMV2_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK = 150;
const CMV2_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE = 25;
const CMV2_WITHDRAWAL_TYPE = WithdrawalCredentialsType.WC0x02;

type ExternalDeployArtifact = {
  Accounting?: string;
  CSModule?: string;
  CuratedModule?: string;
  CuratedVerifier?: string;
  Ejector?: string;
  FeeOracle?: string;
  HashConsensus?: string;
  IdentifiedDVTClusterGate?: string;
  Verifier?: string;
  VettedGate?: string;
};

type ExternalArtifactField = keyof ExternalDeployArtifact;

// Contracts each module puts under the CircuitBreaker, as deploy artifact keys. The modules are built from
// different contracts, so each one lists its own set, matching the CircuitBreaker registrations on mainnet.
const CSM_CIRCUIT_BREAKER_PAUSABLES: ExternalArtifactField[] = [
  "CSModule",
  "Accounting",
  "FeeOracle",
  "Verifier",
  "Ejector",
  "VettedGate",
  "IdentifiedDVTClusterGate",
];
// CMv2's verifier is added at plug time by `cmv2VerifierField`. Its curated gates are paused by their own
// pause manager.
const CMV2_CIRCUIT_BREAKER_PAUSABLES: ExternalArtifactField[] = ["CuratedModule", "Accounting", "FeeOracle", "Ejector"];
const CSM0X02_CIRCUIT_BREAKER_PAUSABLES: ExternalArtifactField[] = [
  "CSModule",
  "Accounting",
  "FeeOracle",
  "Verifier",
  "Ejector",
];

type ExternalModuleSetup = {
  accounting: string;
  ejector: string;
  hashConsensus: string;
  module: string;
  moduleLabel: string;
  pausableContracts: { address: string; label: string }[];
};

function getExternalArtifact(state: ReturnType<typeof readNetworkState>, stateKey: Sk, moduleLabel: string) {
  const artifact = state[stateKey]?.deployArtifact as ExternalDeployArtifact | undefined;
  if (!artifact) {
    throw new Error(`${moduleLabel} deploy artifact is missing in state`);
  }
  return artifact;
}

function requireArtifactAddress(
  artifact: ExternalDeployArtifact,
  field: keyof ExternalDeployArtifact,
  moduleLabel: string,
) {
  const value = artifact[field];
  if (!value || value === ZERO_ADDRESS) {
    throw new Error(`${moduleLabel} deploy artifact does not contain ${field} address`);
  }
  return value;
}

/**
 * The deploy artifact key of CMv2's verifier. The staking modules repo has two layouts:
 * - `develop` deploys a separate `CuratedVerifier` contract for CMv2 and records it as `CuratedVerifier`;
 * - `gloas` has a single `Verifier` contract for every module, CMv2 included, and records it as `Verifier`.
 * This deployment takes the modules from the `gloas` branch (see STAKING_MODULES_REPO_BRANCH), so both
 * layouts must work. Drop the fallback once `gloas` records `CuratedVerifier` too.
 */
function cmv2VerifierField(state: ReturnType<typeof readNetworkState>): ExternalArtifactField {
  const artifact = getExternalArtifact(state, Sk.sm_CM, CMV2_STAKING_MODULE_NAME);
  return artifact.CuratedVerifier ? "CuratedVerifier" : "Verifier";
}

function getExternalModuleSetup(
  state: ReturnType<typeof readNetworkState>,
  stateKey: Sk,
  moduleLabel: string,
  moduleField: "CSModule" | "CuratedModule",
  pausableFields: ExternalArtifactField[],
): ExternalModuleSetup {
  const artifact = getExternalArtifact(state, stateKey, moduleLabel);
  const module = requireArtifactAddress(artifact, moduleField, moduleLabel);
  const pausableContracts = pausableFields.map((field) => ({
    address: requireArtifactAddress(artifact, field, moduleLabel),
    label: field === moduleField ? moduleLabel : `${moduleLabel} ${field}`,
  }));

  return {
    accounting: requireArtifactAddress(artifact, "Accounting", moduleLabel),
    ejector: requireArtifactAddress(artifact, "Ejector", moduleLabel),
    hashConsensus: requireArtifactAddress(artifact, "HashConsensus", moduleLabel),
    module,
    moduleLabel,
    pausableContracts,
  };
}

function externalContract(name: string, address: string, abi: string[]) {
  const contract = new ethers.Contract(address, abi, ethers.provider);
  return Object.assign(contract, {
    name,
    address,
    contractPath: `external:staking-modules:${name}`,
  });
}

async function getCurrentEpoch(hashConsensus: ReturnType<typeof externalContract>) {
  const latestBlock = await ethers.provider.getBlock("latest");
  if (!latestBlock) throw new Error("Failed to read latest block");

  const [slotsPerEpoch, secondsPerSlot, genesisTime] = await hashConsensus.getChainConfig();
  return (BigInt(latestBlock.timestamp) - BigInt(genesisTime)) / (BigInt(slotsPerEpoch) * BigInt(secondsPerSlot));
}

async function enableExternalModule(
  setup: ExternalModuleSetup,
  state: ReturnType<typeof readNetworkState>,
  deployer: string,
  withdrawalCredentialsType: WithdrawalCredentialsType,
) {
  const agent = state[Sk.appAgent].proxy.address;
  const calls: DaoCall[] = [];
  const add = (contract: ReturnType<typeof externalContract>, method: string, args: unknown[]) => {
    calls.push({ to: contract.address, data: contract.interface.encodeFunctionData(method, args) });
  };

  const burner = await loadContract<Burner>("Burner", state[Sk.burner].proxy.address);
  const triggerableWithdrawalsGateway = await loadContract<TriggerableWithdrawalsGateway>(
    "TriggerableWithdrawalsGateway",
    state[Sk.triggerableWithdrawalsGateway].address,
  );

  await makeTx(burner, "grantRole", [await burner.REQUEST_BURN_MY_STETH_ROLE(), setup.accounting], { from: deployer });

  // The ejector is a gateway consumer: its limits depend on the module WC type, since a 0x02 validator
  // can hold up to 2048 ETH. The deployer holds TW_EXIT_LIMIT_MANAGER_ROLE since `0083`.
  const gatewayParams = state[Sk.triggerableWithdrawalsGateway].deployParameters;
  const ejectorLimits =
    withdrawalCredentialsType === WithdrawalCredentialsType.WC0x02
      ? gatewayParams.ejectorLimitsWC0x02
      : gatewayParams.ejectorLimitsWC0x01;
  await makeTx(
    triggerableWithdrawalsGateway,
    "setConsumerLimits",
    [setup.ejector, ejectorLimits.pwr, ejectorLimits.fwr],
    { from: deployer },
  );

  const module = externalContract(setup.moduleLabel, setup.module, EXTERNAL_ACCESS_CONTROL_ABI);
  const resumeRole = await module.RESUME_ROLE();
  add(module, "grantRole", [resumeRole, agent]);
  add(module, "resume", []);
  add(module, "revokeRole", [resumeRole, agent]);

  const hashConsensus = externalContract(
    `${setup.moduleLabel} HashConsensus`,
    setup.hashConsensus,
    EXTERNAL_HASH_CONSENSUS_ABI,
  );
  const [initialEpoch] = await hashConsensus.getFrameConfig();
  const currentEpoch = await getCurrentEpoch(hashConsensus);
  // Same condition as HashConsensus.updateInitialEpoch: the initial epoch must still be in the future.
  // The far-future sentinel set by the constructor depends on genesisTime, so it can't be matched by a constant.
  if (BigInt(initialEpoch) > currentEpoch) {
    add(hashConsensus, "updateInitialEpoch", [currentEpoch]);
  }

  const circuitBreakerAddress = state[Sk.circuitBreaker]?.address;
  if (circuitBreakerAddress) {
    const circuitBreakerPauser = ethers.getAddress(agent);
    const circuitBreaker = externalContract("CircuitBreaker", circuitBreakerAddress, EXTERNAL_CIRCUIT_BREAKER_ABI);

    for (const pausable of setup.pausableContracts) {
      const contract = externalContract(pausable.label, pausable.address, EXTERNAL_ACCESS_CONTROL_ABI);
      add(contract, "grantRole", [await contract.PAUSE_ROLE(), circuitBreakerAddress]);

      const currentPauser = ethers.getAddress(await circuitBreaker.getPauser(pausable.address));
      if (currentPauser !== circuitBreakerPauser) {
        add(circuitBreaker, "registerPauser", [pausable.address, circuitBreakerPauser]);
      }
    }
  }
  return calls;
}

export async function main() {
  const deployer = (await ethers.provider.getSigner()).address;
  const state = readNetworkState({ deployer });

  const agentCalls: DaoCall[] = [];

  // Get contract instances
  const stakingRouter = await loadContract<StakingRouter>("StakingRouter", state.stakingRouter.proxy.address);

  // Grant STAKING_MODULE_MANAGE_ROLE to deployer
  await makeTx(stakingRouter, "grantRole", [STAKING_MODULE_MANAGE_ROLE, deployer], { from: deployer });

  // Add staking module to StakingRouter
  await makeTx(
    stakingRouter,
    "addStakingModule",
    [
      state.nodeOperatorsRegistry.deployParameters.stakingModuleName,
      state[Sk.appNodeOperatorsRegistry].proxy.address,
      {
        stakeShareLimit: NOR_STAKING_MODULE_STAKE_SHARE_LIMIT_BP,
        priorityExitShareThreshold: NOR_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP,
        stakingModuleFee: NOR_STAKING_MODULE_MODULE_FEE_BP,
        treasuryFee: NOR_STAKING_MODULE_TREASURY_FEE_BP,
        maxDepositsPerBlock: NOR_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK,
        minDepositBlockDistance: NOR_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE,
        withdrawalCredentialsType: NOR_WITHDRAWAL_TYPE,
      },
    ],
    { from: deployer },
  );

  // Add simple DVT module to StakingRouter
  await makeTx(
    stakingRouter,
    "addStakingModule",
    [
      state.simpleDvt.deployParameters.stakingModuleName,
      state[Sk.appSimpleDvt].proxy.address,
      {
        stakeShareLimit: SDVT_STAKING_MODULE_TARGET_SHARE_BP,
        priorityExitShareThreshold: SDVT_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP,
        stakingModuleFee: SDVT_STAKING_MODULE_MODULE_FEE_BP,
        treasuryFee: SDVT_STAKING_MODULE_TREASURY_FEE_BP,
        maxDepositsPerBlock: SDVT_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK,
        minDepositBlockDistance: SDVT_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE,
        withdrawalCredentialsType: SDVT_WITHDRAWAL_TYPE,
      },
    ],
    { from: deployer },
  );

  if (state[Sk.sm_CSM]?.proxy?.address) {
    const setup = getExternalModuleSetup(
      state,
      Sk.sm_CSM,
      CSM_STAKING_MODULE_NAME,
      "CSModule",
      CSM_CIRCUIT_BREAKER_PAUSABLES,
    );
    await makeTx(
      stakingRouter,
      "addStakingModule",
      [
        CSM_STAKING_MODULE_NAME,
        state[Sk.sm_CSM].proxy.address,
        {
          stakeShareLimit: CSM_STAKING_MODULE_TARGET_SHARE_BP,
          priorityExitShareThreshold: CSM_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP,
          stakingModuleFee: CSM_STAKING_MODULE_MODULE_FEE_BP,
          treasuryFee: CSM_STAKING_MODULE_TREASURY_FEE_BP,
          maxDepositsPerBlock: CSM_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK,
          minDepositBlockDistance: CSM_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE,
          withdrawalCredentialsType: CSM_WITHDRAWAL_TYPE,
        },
      ],
      { from: deployer },
    );
    agentCalls.push(...(await enableExternalModule(setup, state, deployer, CSM_WITHDRAWAL_TYPE)));
  }

  if (state[Sk.sm_CM]?.proxy?.address) {
    const setup = getExternalModuleSetup(state, Sk.sm_CM, CMV2_STAKING_MODULE_NAME, "CuratedModule", [
      ...CMV2_CIRCUIT_BREAKER_PAUSABLES,
      cmv2VerifierField(state),
    ]);
    await makeTx(
      stakingRouter,
      "addStakingModule",
      [
        CMV2_STAKING_MODULE_NAME,
        state[Sk.sm_CM].proxy.address,
        {
          stakeShareLimit: CMV2_STAKING_MODULE_TARGET_SHARE_BP,
          priorityExitShareThreshold: CMV2_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP,
          stakingModuleFee: CMV2_STAKING_MODULE_MODULE_FEE_BP,
          treasuryFee: CMV2_STAKING_MODULE_TREASURY_FEE_BP,
          maxDepositsPerBlock: CMV2_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK,
          minDepositBlockDistance: CMV2_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE,
          withdrawalCredentialsType: CMV2_WITHDRAWAL_TYPE,
        },
      ],
      { from: deployer },
    );
    agentCalls.push(...(await enableExternalModule(setup, state, deployer, CMV2_WITHDRAWAL_TYPE)));

    // ConsolidationMigrator is deployed earlier (0083) with an immutable target module id
    // predicted from deploy params. Verify the id actually assigned to CMv2 matches it.
    const consolidationMigrator = await loadContract<ConsolidationMigrator>(
      "ConsolidationMigrator",
      state[Sk.consolidationMigrator].proxy.address,
    );
    const expectedTargetModuleId = await consolidationMigrator.targetModuleId();
    const cmv2ModuleId = (await stakingRouter.getStakingModuleIds()).at(-1)!;
    const cmv2Module = await stakingRouter.getStakingModule(cmv2ModuleId);
    if (
      cmv2ModuleId !== expectedTargetModuleId ||
      cmv2Module.stakingModuleAddress !== state[Sk.sm_CM].proxy.address ||
      cmv2Module.name !== CMV2_STAKING_MODULE_NAME
    ) {
      throw new Error(
        `CMv2 module id mismatch: assigned id ${cmv2ModuleId} (${cmv2Module.name} at ${cmv2Module.stakingModuleAddress}), ` +
          `but ConsolidationMigrator.targetModuleId() is ${expectedTargetModuleId}. ` +
          `Update [consolidationMigrator].targetModuleId in the scratch deploy params.`,
      );
    }

    // ConsolidationController is deployed in 0083 with an immutable module id as well
    const consolidationController = await loadContract<ConsolidationController>(
      "ConsolidationController",
      state[Sk.consolidationController].proxy.address,
    );
    const controllerModuleId = await consolidationController.moduleId();
    if (cmv2ModuleId !== controllerModuleId) {
      throw new Error(
        `CMv2 module id mismatch: assigned id ${cmv2ModuleId}, ` +
          `but ConsolidationController.moduleId() is ${controllerModuleId}. ` +
          `Update [consolidationController].moduleId in the scratch deploy params.`,
      );
    }

    // LIP-38: CMv2 is the only module with partial withdrawals allowed
    await makeTx(stakingRouter, "setStakingModulePartialWithdrawalsAllowed", [cmv2ModuleId, true], { from: deployer });
  }

  // Keep CMv2 at module ID 4: CSM 0x02 must be plugged after it.
  if (state[Sk.sm_CSM0x02]?.proxy?.address) {
    const setup = getExternalModuleSetup(
      state,
      Sk.sm_CSM0x02,
      CSM0X02_STAKING_MODULE_NAME,
      "CSModule",
      CSM0X02_CIRCUIT_BREAKER_PAUSABLES,
    );
    await makeTx(
      stakingRouter,
      "addStakingModule",
      [
        CSM0X02_STAKING_MODULE_NAME,
        state[Sk.sm_CSM0x02].proxy.address,
        {
          stakeShareLimit: CSM0X02_STAKING_MODULE_TARGET_SHARE_BP,
          priorityExitShareThreshold: CSM0X02_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP,
          stakingModuleFee: CSM0X02_STAKING_MODULE_MODULE_FEE_BP,
          treasuryFee: CSM0X02_STAKING_MODULE_TREASURY_FEE_BP,
          maxDepositsPerBlock: CSM0X02_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK,
          minDepositBlockDistance: CSM0X02_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE,
          withdrawalCredentialsType: CSM0X02_WITHDRAWAL_TYPE,
        },
      ],
      { from: deployer },
    );
    agentCalls.push(...(await enableExternalModule(setup, state, deployer, CSM0X02_WITHDRAWAL_TYPE)));
  }

  await executeScratchDecision({ description: "Scratch module activation", agent: agentCalls }, state);

  // Renounce STAKING_MODULE_MANAGE_ROLE from deployer
  await makeTx(stakingRouter, "renounceRole", [STAKING_MODULE_MANAGE_ROLE, deployer], { from: deployer });

  // assert
  if (await stakingRouter.hasRole(STAKING_MODULE_MANAGE_ROLE, deployer)) {
    throw new Error("Failed to renounce STAKING_MODULE_MANAGE_ROLE");
  }
}
