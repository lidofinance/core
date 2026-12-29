import { decodeBytes32String, Interface, isHexString } from "ethers";
import { ethers } from "hardhat";
import { isSRPhase2Deployed } from "scripts/utils/sr-phase-2-enacted";
import { getStakingModulesUpgradeParameters } from "scripts/utils/staking-modules-upgrade";
import { readUpgradeParameters } from "scripts/utils/upgrade";

import {
  ConsolidationMigrator__factory,
  LidoLocator,
  OssifiableProxy__factory,
  SRPhase2PreUpgradeChecks__factory,
  SRPhase2StakingModulesChecks__factory,
  SRPhase2StakingModulesUpgrade__factory,
  SRPhase2UpgradeTemplate__factory,
  SRPhase2UpgradeVoteScript__factory,
} from "typechain-types";
import {
  GatewayConsumerLimitsStruct,
  SRPhase2UpgradeParametersStruct,
} from "typechain-types/contracts/upgrade/sr-phase-2/SRPhase2UpgradeTemplate";
import { SRPhase2UpgradeVoteScript } from "typechain-types/contracts/upgrade/sr-phase-2/SRPhase2UpgradeVoteScript";

import {
  ConstructorArgs,
  deployWithoutProxy,
  en0x,
  getAddress,
  getContractPath,
  getDeployerSigner,
  loadContract,
  log,
  logArgs,
  logConfirmReview,
  logScriptHeader,
  logStartReview,
  readNetworkState,
  Sk,
  updateObjectInState,
} from "lib";

function nonZeroAddress(value: string | undefined, field: string): string {
  if (!value || /^0x0{40}$/i.test(value)) throw new Error(`${field} is missing or zero`);
  return value;
}

/**
 * Deploys the pre/post upgrade checks, `SRPhase2UpgradeTemplate` (which builds `SRPhase2UpgradeConfig` in its
 * constructor), `SRPhase2StakingModulesUpgrade` with the actions and the checks of CSM, CSM 0x02 and CMv2, and the
 * `SRPhase2UpgradeVoteScript` omnibus on top of them.
 *
 * @dev The outgoing gateway, verifier, DSM, TopUpGateway, sanity checker and locator implementation are read from the live
 *      locator, not from the state file: `0600` has already overwritten those entries with the incoming addresses.
 */
export const skip = isSRPhase2Deployed;

export async function main() {
  const state = readNetworkState();
  const parameters = readUpgradeParameters();
  const deployer = (await getDeployerSigner()).address;

  await logScriptHeader("SR phase 2 (LIP-38) — Deploy upgrade template and vote script", deployer);

  const locatorAddress = getAddress(Sk.lidoLocator, state);
  const locator = await loadContract<LidoLocator>("LidoLocator", locatorAddress);
  const locatorProxy = OssifiableProxy__factory.connect(locatorAddress, await getDeployerSigner());
  // The live locator still lists the verifier and the TopUpGateway this upgrade removes
  const liveLocator = new ethers.Contract(
    locatorAddress,
    ["function validatorExitDelayVerifier() view returns (address)", "function topUpGateway() view returns (address)"],
    ethers.provider,
  );

  // The template's constructor rejects a mismatch against `block.chainid`; ask the node rather than the config
  const { chainId } = await ethers.provider.getNetwork();

  // The vote sets these limits on the new gateway in the order of its items, each naming its consumer,
  // so the ejectors are picked by name rather than by their order in the parameters file
  const triggerableWithdrawalsBusAddress = getAddress(Sk.triggerableWithdrawalsBus, state);
  const { busLimits, ejectors } = parameters.triggerableWithdrawalsGateway;
  // The vote replaces the ejectors together with the staking modules, so the consumers are the new ones
  const { csm, csm0x02, curated } = getStakingModulesUpgradeParameters(state);
  const newEjectors: Record<string, string> = {
    "CSM": csm.upgrade.newEjector,
    "CSM 0x02": csm0x02.upgrade.newEjector,
    "CMv2": curated.upgrade.newEjector,
  };
  const ejectorNames = Object.keys(newEjectors);
  if (ejectors.length !== ejectorNames.length) {
    throw new Error(`Expected ejectors ${ejectorNames.join(", ")}, got ${ejectors.map((e) => e.name).join(", ")}`);
  }
  const ejectorLimits = (name: string): GatewayConsumerLimitsStruct => {
    const ejector = ejectors.find((e) => e.name === name);
    if (!ejector) throw new Error(`Missing ejector "${name}" in the upgrade parameters`);
    return { consumer: newEjectors[name], pwrLimit: ejector.pwr, fwrLimit: ejector.fwr };
  };
  const gatewayConsumers: GatewayConsumerLimitsStruct[] = [
    { consumer: triggerableWithdrawalsBusAddress, pwrLimit: busLimits.pwr, fwrLimit: busLimits.fwr },
    ...ejectorNames.map(ejectorLimits),
  ];

  // The Aragon Voting removes these factories before the template runs, so the template cannot vet them:
  // check here that each one is live in Easy Track and submits hashes to this WithdrawalsOracle
  const withdrawalsOracle = await locator.validatorsExitBusOracle();
  const easyTrackAddress = nonZeroAddress(getAddress(Sk.easyTrack, state), "easyTrack");
  const easyTrack = new ethers.Contract(
    easyTrackAddress,
    ["function evmScriptExecutor() view returns (address)", "function isEVMScriptFactory(address) view returns (bool)"],
    ethers.provider,
  );
  const { curatedSubmitExitRequestHashesFactory, sdvtSubmitExitRequestHashesFactory } =
    parameters.srPhase2UpgradeVoteScript;
  for (const factory of [curatedSubmitExitRequestHashesFactory, sdvtSubmitExitRequestHashesFactory]) {
    if (!(await easyTrack.isEVMScriptFactory(factory))) {
      throw new Error(`${factory} is not an Easy Track factory`);
    }
    const hashFactory = new ethers.Contract(
      factory,
      ["function validatorsExitBusOracle() view returns (address)"],
      ethers.provider,
    );
    if ((await hashFactory.validatorsExitBusOracle()).toLowerCase() !== withdrawalsOracle.toLowerCase()) {
      throw new Error(`Easy Track factory ${factory} does not submit exit request hashes to the WithdrawalsOracle`);
    }
  }

  // The vote sets the frame of the HashConsensus the live oracle reports through
  const withdrawalsOracleHashConsensus = await new ethers.Contract(
    withdrawalsOracle,
    ["function getConsensusContract() view returns (address)"],
    ethers.provider,
  ).getConsensusContract();
  const withdrawalsOracleFrame = parameters.hashConsensusForWithdrawalsOracle;

  // The vote moves both oracles to new consensus versions, and setting the live version reverts. On a live network
  // the Gloas vote (LIP-43) bumps them first, so the targets must be above the versions it leaves.
  const accountingOracle = await locator.accountingOracle();
  const consensusVersionAbi = ["function getConsensusVersion() view returns (uint256)"];
  for (const [name, oracle, target] of [
    ["AccountingOracle", accountingOracle, parameters.accountingOracle.consensusVersion],
    ["WithdrawalsOracle", withdrawalsOracle, parameters.withdrawalsOracle.consensusVersion],
  ] as const) {
    const live = await new ethers.Contract(oracle, consensusVersionAbi, ethers.provider).getConsensusVersion();
    if (BigInt(target) <= live) throw new Error(`${name} consensus version ${target} is not above the live ${live}`);
  }

  // The post-upgrade checks require every AO reference slot to be a WO one. `setFrameConfig` starts the new WO grid
  // at the start of the current WO frame, so the vote passes them only in a live WO frame that starts on the AO grid
  // modulo the new frame. The TimeConstraints item allows a daily UTC window, so that window must lie inside one such
  // WO frame on every day. Otherwise the vote would revert at any time.
  const hashConsensusAbi = [
    "function getFrameConfig() view returns (uint256 initialEpoch, uint256 epochsPerFrame, uint256 fastLaneLengthSlots)",
    "function getChainConfig() view returns (uint256 slotsPerEpoch, uint256 secondsPerSlot, uint256 genesisTime)",
  ];
  const accountingOracleHashConsensus = await new ethers.Contract(
    accountingOracle,
    ["function getConsensusContract() view returns (address)"],
    ethers.provider,
  ).getConsensusContract();
  const [woFrame, aoFrame] = await Promise.all(
    [withdrawalsOracleHashConsensus, accountingOracleHashConsensus].map(async (hashConsensus) => {
      const frame = await new ethers.Contract(hashConsensus, hashConsensusAbi, ethers.provider).getFrameConfig();
      return { initialEpoch: BigInt(frame.initialEpoch), epochsPerFrame: BigInt(frame.epochsPerFrame) };
    }),
  );
  const chainConfig = await new ethers.Contract(
    accountingOracleHashConsensus,
    hashConsensusAbi,
    ethers.provider,
  ).getChainConfig();
  const secondsPerEpoch = BigInt(chainConfig.slotsPerEpoch) * BigInt(chainConfig.secondsPerSlot);
  const day = 24n * 3600n;
  const newEpochsPerFrame = BigInt(withdrawalsOracleFrame.epochsPerFrame);
  if (aoFrame.epochsPerFrame % newEpochsPerFrame !== 0n) {
    throw new Error(`WO frame ${newEpochsPerFrame} does not divide the AO frame ${aoFrame.epochsPerFrame}`);
  }
  if (aoFrame.epochsPerFrame * secondsPerEpoch !== day || aoFrame.epochsPerFrame % woFrame.epochsPerFrame !== 0n) {
    throw new Error("A daily window needs a one-day AO frame that the live WO frame divides");
  }
  const { timeConstraintsContract, enabledDaySpanStart, enabledDaySpanEnd } = parameters.srPhase2UpgradeVoteScript;
  const windowStart = BigInt(enabledDaySpanStart);
  const windowEnd = BigInt(enabledDaySpanEnd);
  const mod = (a: bigint, m: bigint): bigint => ((a % m) + m) % m;
  const aoFrameStartDayTime = mod(BigInt(chainConfig.genesisTime) + aoFrame.initialEpoch * secondsPerEpoch, day);
  const firstWoFrameOffset = mod(woFrame.initialEpoch - aoFrame.initialEpoch, woFrame.epochsPerFrame);
  let windowFits = false;
  for (let offset = firstWoFrameOffset; offset < aoFrame.epochsPerFrame; offset += woFrame.epochsPerFrame) {
    if (offset % newEpochsPerFrame !== 0n) continue;
    // The window end is inclusive, so it must come before the start of the next WO frame
    const fromFrameStart = mod(windowStart - (aoFrameStartDayTime + offset * secondsPerEpoch), day);
    if (fromFrameStart + (windowEnd - windowStart) < woFrame.epochsPerFrame * secondsPerEpoch) windowFits = true;
  }
  if (!windowFits) {
    throw new Error(
      `The daily window ${windowStart}..${windowEnd} s is not inside a WO frame that starts on the AO grid modulo ` +
        `${newEpochsPerFrame}: the vote could never execute`,
    );
  }
  const timeConstraints = new ethers.Contract(
    timeConstraintsContract,
    ["function DAY_DURATION() view returns (uint32)"],
    ethers.provider,
  );
  if ((await timeConstraints.DAY_DURATION()) !== day) {
    throw new Error(`${timeConstraintsContract} is not the Dual Governance TimeConstraints`);
  }

  // Two migrators publish to the bus: the vote retires the CMv2 to CMv2 one and must not touch the CMv1 to CMv2 one
  const consolidationMigratorCMv2 = getAddress(Sk.consolidationMigratorCMv2, state);
  const migratorSourceModuleId = await ConsolidationMigrator__factory.connect(
    consolidationMigratorCMv2,
    ethers.provider,
  ).sourceModuleId();
  if (migratorSourceModuleId !== BigInt(parameters.srPhase2UpgradeVoteScript.cmv2StakingModuleId)) {
    throw new Error(`${consolidationMigratorCMv2} moves stake from module ${migratorSourceModuleId}, not from CMv2`);
  }

  const upgradeParams: SRPhase2UpgradeParametersStruct = {
    chainId,

    voting: getAddress(Sk.appVoting, state),
    agent: getAddress(Sk.appAgent, state),
    dualGovernance: nonZeroAddress(getAddress(Sk.dgDualGovernance, state), "dualGovernance"),

    locator: locatorAddress,
    oldLocatorImplementation: await locatorProxy.proxy__getImplementation(),
    newLocatorImplementation: state[Sk.lidoLocator].implementation.address,

    withdrawalsOracle,
    newWithdrawalsOracleImpl: state[Sk.withdrawalsOracle].implementation.address,
    withdrawalsOracleConsensusVersion: parameters.withdrawalsOracle.consensusVersion,
    withdrawalsOracleMaxRequestsPerReport: parameters.withdrawalsOracle.maxRequestsPerReport,
    withdrawalsOracleHashConsensus,
    withdrawalsOracleEpochsPerFrame: withdrawalsOracleFrame.epochsPerFrame,
    withdrawalsOracleFastLaneLengthSlots: withdrawalsOracleFrame.fastLaneLengthSlots,
    oldOracleReportSanityChecker: await locator.oracleReportSanityChecker(),
    newOracleReportSanityChecker: getAddress(Sk.oracleReportSanityChecker, state),
    secondOpinionOracle: getAddress(Sk.secondOpinionOracle, state),
    secondOpinionCommittee: parameters.secondOpinionOracle.committee,
    accounting: await locator.accounting(),
    newAccountingImpl: state[Sk.accounting].implementation.address,
    accountingOracle,
    accountingOracleConsensusVersion: parameters.accountingOracle.consensusVersion,
    oracleDaemonConfig: await locator.oracleDaemonConfig(),
    circuitBreaker: nonZeroAddress(getAddress(Sk.circuitBreaker, state), "circuitBreaker"),
    circuitBreakerCommittee: nonZeroAddress(state[Sk.gateSeal].sealingCommittee, "circuitBreakerCommittee"),
    resealManager: nonZeroAddress(getAddress(Sk.resealManager, state), "resealManager"),

    stakingRouter: getAddress(Sk.stakingRouter, state),
    newStakingRouterImpl: state[Sk.stakingRouter].implementation.address,
    withdrawalVault: getAddress(Sk.withdrawalVault, state),
    newWithdrawalVaultImpl: state[Sk.withdrawalVault].implementation.address,
    withdrawalQueue: getAddress(Sk.withdrawalQueueERC721, state),
    newWithdrawalQueueImpl: state[Sk.withdrawalQueueERC721].implementation.address,

    oldTriggerableWithdrawalsGateway: await locator.triggerableWithdrawalsGateway(),
    newTriggerableWithdrawalsGateway: getAddress(Sk.triggerableWithdrawalsGateway, state),
    triggerableWithdrawalsBus: triggerableWithdrawalsBusAddress,

    validatorExitDelayVerifier: await liveLocator.validatorExitDelayVerifier(),

    oldDepositSecurityModule: await locator.depositSecurityModule(),
    newDepositSecurityModule: getAddress(Sk.depositSecurityModule, state),
    topUpDepositor: parameters.depositSecurityModule.topUpDepositor,
    topUpGateway: await liveLocator.topUpGateway(),

    easyTrack: easyTrackAddress,
    easyTrackEvmScriptExecutor: await easyTrack.evmScriptExecutor(),
    curatedSubmitExitRequestHashesFactory,
    sdvtSubmitExitRequestHashesFactory,

    gatewayConsumers,
    cmv2StakingModuleId: parameters.srPhase2UpgradeVoteScript.cmv2StakingModuleId,
    ...parameters.oracleReportSanityChecker,
    exitIterationChunk: en0x(parameters.srPhase2UpgradeVoteScript.oracleDaemonConfig.EXIT_ITERATION_CHUNK),
    curatedModuleCommittee: nonZeroAddress(
      parameters.consolidationMigrator.consolidationCommittee,
      "consolidationMigrator.consolidationCommittee",
    ),

    consolidationBus: getAddress(Sk.consolidationBus, state),
    consolidationController: getAddress(Sk.consolidationController, state),
    consolidationMigratorCMv2,
  };

  const preUpgradeChecks = await deployWithoutProxy(
    Sk.srPhase2PreUpgradeChecks,
    "SRPhase2PreUpgradeChecks",
    deployer,
    [],
  );
  const postUpgradeChecks = await deployWithoutProxy(
    Sk.srPhase2PostUpgradeChecks,
    "SRPhase2PostUpgradeChecks",
    deployer,
    [],
  );

  const stakingModulesUpgradeArgs: ConstructorArgs<SRPhase2StakingModulesUpgrade__factory> = [
    upgradeParams.agent,
    [csm.upgrade, csm0x02.upgrade, curated.upgrade],
    curated.metaRegistry,
  ];

  logStartReview();
  await logArgs("SRPhase2StakingModulesUpgrade", stakingModulesUpgradeArgs);
  await logConfirmReview();

  const stakingModulesUpgrade = await deployWithoutProxy(
    Sk.srPhase2StakingModulesUpgrade,
    "SRPhase2StakingModulesUpgrade",
    deployer,
    stakingModulesUpgradeArgs,
  );
  const stakingModulesChecks = await deployWithoutProxy(
    Sk.srPhase2StakingModulesChecks,
    "SRPhase2StakingModulesChecks",
    deployer,
    [stakingModulesUpgrade.address],
  );

  const templateConstructorArgs: ConstructorArgs<SRPhase2UpgradeTemplate__factory> = [
    upgradeParams,
    preUpgradeChecks.address,
    postUpgradeChecks.address,
    stakingModulesChecks.address,
    parameters.srPhase2UpgradeVoteScript.expiryTimestamp,
  ];

  logStartReview();
  await logArgs("SRPhase2UpgradeTemplate", templateConstructorArgs);
  await logConfirmReview();

  const template = await deployWithoutProxy(
    Sk.srPhase2UpgradeTemplate,
    "SRPhase2UpgradeTemplate",
    deployer,
    templateConstructorArgs,
  );

  const configAddress = await template.getFunction("CONFIG")();
  updateObjectInState(Sk.srPhase2UpgradeConfig, {
    contract: await getContractPath("SRPhase2UpgradeConfig"),
    address: configAddress,
    constructorArgs: [upgradeParams],
  });

  const scriptParams: SRPhase2UpgradeVoteScript.ScriptParamsStruct = {
    upgradeTemplate: template.address,
    timeConstraints: timeConstraintsContract,
    enabledDaySpanStart,
    enabledDaySpanEnd,
  };
  const voteScriptConstructorArgs: ConstructorArgs<SRPhase2UpgradeVoteScript__factory> = [scriptParams];

  logStartReview();
  await logArgs("SRPhase2UpgradeVoteScript", voteScriptConstructorArgs);
  await logConfirmReview();

  await deployWithoutProxy(
    Sk.srPhase2UpgradeVoteScript,
    "SRPhase2UpgradeVoteScript",
    deployer,
    voteScriptConstructorArgs,
  );

  // The checks `startUpgrade` runs, against the current state: a wrong address, or a state file mixed from two runs of
  // 0600, stops here and not at the execution of the proposal
  const modulesChecks = SRPhase2StakingModulesChecks__factory.connect(stakingModulesChecks.address, ethers.provider);
  await modulesChecks.validateBefore
    .staticCall(configAddress)
    .catch((error) => throwCheckError(error, modulesChecks.interface));
  const coreChecks = SRPhase2PreUpgradeChecks__factory.connect(preUpgradeChecks.address, ethers.provider);
  await coreChecks.validate.staticCall(configAddress).catch((error) => throwCheckError(error, coreChecks.interface));
  log.success("Ran the pre-upgrade checks of the vote on the current state");
}

/** The revert data of a failed call: a live node returns it in `data`, the Hardhat node only in the message. */
function getRevertData(error: unknown): string | undefined {
  const { data, message } = error as { data?: unknown; message?: string };
  // "0x" is a call to a contract without the getter: there is no reason to decode
  return isHexString(data) && data !== "0x" ? data : message?.match(/return data: (0x[0-9a-fA-F]+)/)?.[1];
}

function throwCheckError(error: unknown, checks: Interface): never {
  const data = getRevertData(error);
  const reason = data ? checks.parseError(data) : null;
  if (!reason) throw error;

  const [subject, ...details] = [...reason.args];
  const field = isHexString(subject, 32) ? decodeBytes32String(subject) : subject;
  throw new Error(`The pre-upgrade checks of the vote fail: ${reason.name}(${[field, ...details]})`);
}
