import { ethers } from "hardhat";
import { readUpgradeParameters } from "scripts/utils/upgrade";

import {
  ActiveRebalancingConfigManager__factory,
  ConsolidationController,
  ConsolidationController__factory,
  DepositSecurityModule,
  DepositSecurityModule__factory,
  LidoLocator,
  LidoLocator__factory,
  OracleReportSanityChecker,
  StakingRouter__factory,
  TriggerableWithdrawalsBus,
  TriggerableWithdrawalsBus__factory,
  TriggerableWithdrawalsGateway__factory,
  WithdrawalQueueERC721,
  WithdrawalQueueERC721__factory,
  WithdrawalsOracle,
  WithdrawalsOracle__factory,
  WithdrawalVault__factory,
} from "typechain-types";

import {
  ConstructorArgs,
  deployBehindOssifiableProxy,
  deployImplementation,
  deployWithoutProxy,
  getAddress,
  getDeployerSigner,
  loadContract,
  log,
  logArgs,
  logConfirmReview,
  logScriptHeader,
  logStartReview,
  makeTx,
  readNetworkState,
  Sk,
} from "lib";
import { OracleReportSanityCheckerSchema } from "lib/config-schemas";
import { encodeFunctionCall, InitializeArgs } from "lib/contract";

// The live checker predates LIP-39 and LIP-38: read it with the ABI of its own version
const LIVE_CHECKER_ABI = [
  "function getOracleReportLimits() external view returns ((uint256 exitedEthAmountPerDayLimit, uint256 appearedEthAmountPerDayLimit, uint256 annualBalanceIncreaseBPLimit, uint256 simulatedShareRateDeviationBPLimit, uint256 maxBalanceExitRequestedPerReportInEth, uint256 maxEffectiveBalanceWeightWCType01, uint256 maxEffectiveBalanceWeightWCType02, uint256 maxItemsPerExtraDataTransaction, uint256 maxNodeOperatorsPerExtraDataItem, uint256 requestTimestampMargin, uint256 maxPositiveTokenRebase, uint256 maxCLBalanceDecreaseBP, uint256 clBalanceOraclesErrorUpperBPLimit, uint256 consolidationEthAmountPerDayLimit, uint256 exitedValidatorEthAmountLimit, uint256 externalPendingBalanceCapEth))",
] as const;

// Limits the new checker copies from the live one, so earlier votes stay in force. The LIP-39 rebase limits and
// the LIP-38 maxBalanceWithdrawalRequestedPerReportInEth come from the upgrade parameters instead.
const LIVE_LIMITS = [
  "exitedEthAmountPerDayLimit",
  "simulatedShareRateDeviationBPLimit",
  "maxEffectiveBalanceWeightWCType01",
  "maxEffectiveBalanceWeightWCType02",
  "maxItemsPerExtraDataTransaction",
  "maxNodeOperatorsPerExtraDataItem",
  "requestTimestampMargin",
  "consolidationEthAmountPerDayLimit",
  "exitedValidatorEthAmountLimit",
  "externalPendingBalanceCapEth",
] as const;

/**
 * Deploys the SR phase 2 (LIP-38) contracts on top of the enacted Gloas upgrade.
 *
 * `TriggerableWithdrawalsGateway` is not upgradeable, so it gets a fresh address, and the new
 * `TriggerableWithdrawalsBus` is deployed behind a proxy. `WithdrawalVault` holds the gateway in an
 * immutable and `LidoLocator` lists it, so both get a new implementation; `StakingRouter` gets one
 * without the exit hooks, and `WithdrawalsOracle` one that publishes its reports to the bus.
 * `ActiveRebalancingConfigManager` is new: the vote makes it the CMC's only path to the ACTIVE_REBALANCING_*
 * keys of the OracleDaemonConfig. `ConsolidationController` is new too (LIP-42): the vote makes it a publisher
 * on the ConsolidationBus and grants its operator roles to the CMC.
 *
 * `WithdrawalQueueERC721` gets the implementation of LIP-45: one finalization batch per report period, priced
 * exactly. It keeps the token and the NFT metadata of the live queue.
 *
 * `OracleReportSanityChecker` is not upgradeable: the replacement of LIP-39 carries the LIP-38 names, gets a new
 * `SecondOpinionOracle` and the new `Accounting` implementation that calls it. The Agent is the admin of both.
 *
 * `DepositSecurityModule` is not upgradeable either: the new one adds optimistic top-ups. It copies the
 * guardians and the quorum of the live DSM, takes the top-up caller from the parameters, and is handed
 * to the Agent before the vote. On mainnet the operator sends these deployer transactions.
 *
 * @dev No `skip()`: the state entries touched here are already filled by earlier releases. The outgoing
 *      addresses are read from the live locator rather than from the state file, which this step overwrites.
 */
export async function main() {
  const state = readNetworkState();
  const parameters = readUpgradeParameters();
  const deployer = (await getDeployerSigner()).address;

  await logScriptHeader("SR phase 2 (LIP-38) — Deploy contracts", deployer);

  const chainSpec = state[Sk.chainSpec];
  const depositContractAddress = chainSpec.depositContract ?? chainSpec.depositContractAddress;
  if (!depositContractAddress) throw new Error("Deposit contract address is missing in the state file");

  const locatorAddress = getAddress(Sk.lidoLocator, state);
  const agentAddress = getAddress(Sk.appAgent, state);

  // Only the members both the live and the new locator share are read through this type
  const locator = await loadContract<LidoLocator>("LidoLocator", locatorAddress);
  const lidoAddress = await locator.lido();
  const treasuryAddress = await locator.treasury();
  const consolidationGatewayAddress = await locator.consolidationGateway();

  //
  // DepositSecurityModule with optimistic top-ups: a copy of the live DSM, owned by the Agent
  //
  const liveDsm = await loadContract<DepositSecurityModule>(
    "DepositSecurityModule",
    await locator.depositSecurityModule(),
  );
  // A plain copy: ethers rejects its read-only `Result` as a call argument
  const guardians = [...(await liveDsm.getGuardians())];
  const quorum = await liveDsm.getGuardianQuorum();
  const { topUpDepositor } = parameters.depositSecurityModule;

  const dsmConstructorArgs: ConstructorArgs<DepositSecurityModule__factory> = [
    await liveDsm.DEPOSIT_CONTRACT(),
    await locator.stakingRouter(),
    parameters.depositSecurityModule.pauseIntentValidityPeriodBlocks,
    parameters.depositSecurityModule.maxOperatorsPerUnvetting,
    topUpDepositor,
  ];

  logStartReview();
  await logArgs("DepositSecurityModule", dsmConstructorArgs);
  log("DepositSecurityModule guardians, copied from the live DSM:", guardians.join(", "));
  log("DepositSecurityModule quorum, copied from the live DSM:", quorum.toString());
  log("DepositSecurityModule owner after the setup:", agentAddress);
  await logConfirmReview();

  const dsmDeployment = await deployWithoutProxy(
    Sk.depositSecurityModule,
    "DepositSecurityModule",
    deployer,
    dsmConstructorArgs,
  );
  const dsm = await loadContract<DepositSecurityModule>("DepositSecurityModule", dsmDeployment.address);
  await makeTx(dsm, "addGuardians", [guardians, quorum], { from: deployer });
  await makeTx(dsm, "setOwner", [agentAddress], { from: deployer });

  //
  // TriggerableWithdrawalsGateway and TriggerableWithdrawalsBus
  //

  // The Agent is the admin from birth: the vote itself executes as the Agent, grants the remaining roles
  // and sets the consumer limits.
  const gatewayConstructorArgs: ConstructorArgs<TriggerableWithdrawalsGateway__factory> = [
    agentAddress,
    locatorAddress,
  ];
  const busConstructorArgs: ConstructorArgs<TriggerableWithdrawalsBus__factory> = [locatorAddress];

  logStartReview();
  await logArgs("TriggerableWithdrawalsGateway", gatewayConstructorArgs);
  await logArgs("TriggerableWithdrawalsBus", busConstructorArgs);
  log("TriggerableWithdrawalsBus proxy admin and DEFAULT_ADMIN_ROLE holder:", agentAddress);
  await logConfirmReview();

  const gateway = await deployWithoutProxy(
    Sk.triggerableWithdrawalsGateway,
    "TriggerableWithdrawalsGateway",
    deployer,
    gatewayConstructorArgs,
  );

  const bus = await deployBehindOssifiableProxy(
    Sk.triggerableWithdrawalsBus,
    "TriggerableWithdrawalsBus",
    agentAddress,
    deployer,
    busConstructorArgs,
    null,
    true,
    undefined,
    await encodeFunctionCall<InitializeArgs<TriggerableWithdrawalsBus>>("TriggerableWithdrawalsBus", "initialize", [
      agentAddress,
    ]),
  );

  //
  // ActiveRebalancingConfigManager: the CMC is its immutable manager, and the vote grants it CONFIG_MANAGER_ROLE
  //
  const activeRebalancingConfigManagerArgs: ConstructorArgs<ActiveRebalancingConfigManager__factory> = [
    parameters.activeRebalancingConfigManager.committee,
    await locator.oracleDaemonConfig(),
    parameters.activeRebalancingConfigManager.bounds,
  ];

  logStartReview();
  await logArgs("ActiveRebalancingConfigManager", activeRebalancingConfigManagerArgs);
  await logConfirmReview();

  await deployWithoutProxy(
    Sk.activeRebalancingConfigManager,
    "ActiveRebalancingConfigManager",
    deployer,
    activeRebalancingConfigManagerArgs,
  );

  //
  // ConsolidationController: intra-module consolidations for CMv2 (LIP-42), owned by the Agent from birth.
  // The vote grants it PUBLISH_ROLE on the bus and its operator roles to the CMC.
  //
  const consolidationControllerArgs: ConstructorArgs<ConsolidationController__factory> = [
    await locator.stakingRouter(),
    getAddress(Sk.consolidationBus, state),
    parameters.srPhase2UpgradeVoteScript.cmv2StakingModuleId,
  ];

  logStartReview();
  await logArgs("ConsolidationController", consolidationControllerArgs);
  log("ConsolidationController proxy admin and DEFAULT_ADMIN_ROLE holder:", agentAddress);
  await logConfirmReview();

  await deployBehindOssifiableProxy(
    Sk.consolidationController,
    "ConsolidationController",
    agentAddress,
    deployer,
    consolidationControllerArgs,
    null,
    true,
    undefined,
    await encodeFunctionCall<InitializeArgs<ConsolidationController>>("ConsolidationController", "initialize", [
      agentAddress,
    ]),
  );

  //
  // WithdrawalVault: only the TRIGGERABLE_WITHDRAWALS_GATEWAY immutable changes
  //
  const withdrawalVaultConstructorArgs: ConstructorArgs<WithdrawalVault__factory> = [
    lidoAddress,
    treasuryAddress,
    gateway.address,
    consolidationGatewayAddress,
    parameters.withdrawalVault.withdrawalRequestContract,
    parameters.withdrawalVault.consolidationRequestContract,
  ];

  //
  // StakingRouter without the exit hooks, linked to a fresh SRLib
  //
  const stakingRouterConstructorArgs: ConstructorArgs<StakingRouter__factory> = [
    depositContractAddress,
    lidoAddress,
    locatorAddress,
    parameters.stakingRouter.maxEBType1,
  ];
  const minFirstAllocationStrategyAddress = getAddress(Sk.minFirstAllocationStrategy, state);
  const beaconChainDepositorAddress = getAddress(Sk.beaconChainDepositor, state);

  logStartReview();
  await logArgs("WithdrawalVault", withdrawalVaultConstructorArgs);
  log.info("SRLib linked libraries", { MinFirstAllocationStrategy: minFirstAllocationStrategyAddress });
  log.info("StakingRouter linked libraries", { BeaconChainDepositor: beaconChainDepositorAddress });
  await logArgs("SRLib", []);
  await logArgs("StakingRouter", stakingRouterConstructorArgs);
  await logConfirmReview();

  await deployImplementation(Sk.withdrawalVault, "WithdrawalVault", deployer, withdrawalVaultConstructorArgs);

  const srLib = await deployWithoutProxy(Sk.srLib, "SRLib", deployer, [], "address", true, {
    libraries: { MinFirstAllocationStrategy: minFirstAllocationStrategyAddress },
  });

  await deployImplementation(Sk.stakingRouter, "StakingRouter", deployer, stakingRouterConstructorArgs, {
    libraries: { BeaconChainDepositor: beaconChainDepositorAddress, SRLib: srLib.address },
  });

  //
  // WithdrawalsOracle: the chain spec of the live oracle, the record cap in an immutable
  //
  const liveWithdrawalsOracle = await loadContract<WithdrawalsOracle>(
    "WithdrawalsOracle",
    await locator.validatorsExitBusOracle(),
  );
  const withdrawalsOracleConstructorArgs: ConstructorArgs<WithdrawalsOracle__factory> = [
    await liveWithdrawalsOracle.SECONDS_PER_SLOT(),
    await liveWithdrawalsOracle.GENESIS_TIME(),
    locatorAddress,
    parameters.withdrawalsOracle.maxRequestsPerReport,
  ];

  logStartReview();
  await logArgs("WithdrawalsOracle", withdrawalsOracleConstructorArgs);
  await logConfirmReview();

  await deployImplementation(Sk.withdrawalsOracle, "WithdrawalsOracle", deployer, withdrawalsOracleConstructorArgs);

  //
  // WithdrawalQueueERC721 of LIP-45: the token and the NFT metadata of the live queue in immutables
  //
  const liveWithdrawalQueue = await loadContract<WithdrawalQueueERC721>(
    "WithdrawalQueueERC721",
    await locator.withdrawalQueue(),
  );
  // `loadContract` keeps the artifact name in the `name` field, which hides the getter of the token name
  const withdrawalQueueConstructorArgs: ConstructorArgs<WithdrawalQueueERC721__factory> = [
    await liveWithdrawalQueue.WSTETH(),
    await liveWithdrawalQueue.getFunction("name")(),
    await liveWithdrawalQueue.getFunction("symbol")(),
  ];

  logStartReview();
  await logArgs("WithdrawalQueueERC721", withdrawalQueueConstructorArgs);
  await logConfirmReview();

  await deployImplementation(
    Sk.withdrawalQueueERC721,
    "WithdrawalQueueERC721",
    deployer,
    withdrawalQueueConstructorArgs,
  );

  //
  // OracleReportSanityChecker of LIP-39 with the LIP-38 names, its SecondOpinionOracle, and the Accounting
  // implementation that calls the new checker. The checker is not upgradeable; the new locator points to it.
  //
  const secondOpinionCommittee = parameters.secondOpinionOracle?.committee;
  if (!secondOpinionCommittee) throw new Error("secondOpinionOracle.committee is missing in the upgrade parameters");

  const liveChecker = new ethers.Contract(await locator.oracleReportSanityChecker(), LIVE_CHECKER_ABI, ethers.provider);
  const liveLimits = await liveChecker.getOracleReportLimits();
  const checkerLimits = OracleReportSanityCheckerSchema.parse({
    ...parameters.oracleReportSanityChecker,
    ...Object.fromEntries(LIVE_LIMITS.map((name) => [name, Number(liveLimits[name])])),
  });

  const secondOpinionOracleConstructorArgs = [agentAddress, secondOpinionCommittee];
  const checkerConstructorArgs = (secondOpinionOracleAddress: string) => [
    locatorAddress,
    agentAddress,
    checkerLimits,
    secondOpinionOracleAddress,
  ];
  const accountingConstructorArgs = [locatorAddress, lidoAddress];

  logStartReview();
  await logArgs("SecondOpinionOracle", secondOpinionOracleConstructorArgs);
  await logArgs("OracleReportSanityChecker", checkerConstructorArgs("<SecondOpinionOracle>"));
  await logArgs("Accounting", accountingConstructorArgs);
  await logConfirmReview();

  const secondOpinionOracle = await deployWithoutProxy(
    Sk.secondOpinionOracle,
    "SecondOpinionOracle",
    deployer,
    secondOpinionOracleConstructorArgs,
  );
  const checker = await deployWithoutProxy(
    Sk.oracleReportSanityChecker,
    "OracleReportSanityChecker",
    deployer,
    checkerConstructorArgs(secondOpinionOracle.address),
  );
  const newLimits = await (
    await loadContract<OracleReportSanityChecker>("OracleReportSanityChecker", checker.address)
  ).getOracleReportLimits();
  // Every field: the five LIP-39 rebase limits and the LIP-38 limit from the parameters, the rest from the live
  // checker. The post-upgrade checks verify only the LIP-38 limit and the live values, for lack of contract size.
  for (const [name, expected] of Object.entries(checkerLimits)) {
    const actual = newLimits[name as keyof typeof newLimits];
    if (actual !== BigInt(expected)) {
      throw new Error(`New checker ${name} is ${actual}, expected ${expected}`);
    }
  }

  await deployImplementation(Sk.accounting, "Accounting", deployer, accountingConstructorArgs);

  //
  // LidoLocator: the new DSM, gateway, bus and sanity checker, no ValidatorExitDelayVerifier, no TopUpGateway
  //
  const locatorConfig: LidoLocator.ConfigStruct = {
    accountingOracle: await locator.accountingOracle(),
    depositSecurityModule: dsm.address,
    elRewardsVault: await locator.elRewardsVault(),
    lido: lidoAddress,
    oracleReportSanityChecker: checker.address,
    postTokenRebaseReceiver: await locator.postTokenRebaseReceiver(),
    burner: await locator.burner(),
    stakingRouter: await locator.stakingRouter(),
    treasury: treasuryAddress,
    withdrawalsOracle: await locator.validatorsExitBusOracle(),
    withdrawalQueue: await locator.withdrawalQueue(),
    withdrawalVault: await locator.withdrawalVault(),
    oracleDaemonConfig: await locator.oracleDaemonConfig(),
    triggerableWithdrawalsGateway: gateway.address,
    triggerableWithdrawalsBus: bus.address,
    consolidationGateway: consolidationGatewayAddress,
    accounting: await locator.accounting(),
    predepositGuarantee: await locator.predepositGuarantee(),
    wstETH: await locator.wstETH(),
    vaultHub: await locator.vaultHub(),
    vaultFactory: await locator.vaultFactory(),
    lazyOracle: await locator.lazyOracle(),
    operatorGrid: await locator.operatorGrid(),
  };

  const lidoLocatorConstructorArgs: ConstructorArgs<LidoLocator__factory> = [locatorConfig];

  logStartReview();
  await logArgs("LidoLocator", lidoLocatorConstructorArgs);
  await logConfirmReview();

  await deployImplementation(Sk.lidoLocator, "LidoLocator", deployer, lidoLocatorConstructorArgs);
}
