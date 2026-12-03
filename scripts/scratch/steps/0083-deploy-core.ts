import { ethers } from "hardhat";

import {
  ActiveRebalancingConfigManager,
  ActiveRebalancingConfigManager__factory,
  ConsolidationBus,
  ConsolidationController,
  ConsolidationGateway,
  ConsolidationMigrator,
  StakingRouter,
  TriggerableWithdrawalsBus,
  TriggerableWithdrawalsGateway,
} from "typechain-types";

import { ConstructorArgs, encodeFunctionCall, getContractPath, InitializeArgs, loadContract } from "lib/contract";
import {
  deployBehindOssifiableProxy,
  deployContract,
  deployImplementation,
  deployWithoutProxy,
  makeTx,
} from "lib/deploy";
import { EIP7002_ADDRESS } from "lib/eips/eip7002";
import { EIP7251_ADDRESS } from "lib/eips/eip7251";
import { log } from "lib/log";
import { readNetworkState, Sk, updateObjectInState } from "lib/state-file";
import { en0x } from "lib/string";

const ZERO_LAST_PROCESSING_REF_SLOT = 0;

export async function main() {
  const deployer = (await ethers.provider.getSigner()).address;
  let state = readNetworkState({ deployer });

  // Extract necessary addresses and parameters from the state
  const lidoAddress = state[Sk.appLido].proxy.address;
  const agentAddress = state[Sk.appAgent].proxy.address;
  const treasuryAddress = state[Sk.appAgent].proxy.address;
  const chainSpec = state[Sk.chainSpec];
  const depositSecurityModuleParams = state[Sk.depositSecurityModule].deployParameters;
  const hashConsensusForAccountingParams = state[Sk.hashConsensusForAccountingOracle].deployParameters;
  const hashConsensusForWithdrawalsOracleParams = state[Sk.hashConsensusForWithdrawalsOracle].deployParameters;
  const withdrawalQueueERC721Params = state[Sk.withdrawalQueueERC721].deployParameters;

  const proxyContractsOwner = deployer;
  const admin = deployer;

  if (!chainSpec.depositContract) {
    throw new Error(`please specify deposit contract address in state file at /chainSpec/depositContract`);
  }

  const depositContract = state.chainSpec.depositContract;

  //
  // Deploy dummy implementation

  const dummyContract = await deployWithoutProxy(Sk.dummyEmptyContract, "DummyEmptyContract", deployer);

  //
  // Deploy LidoLocator with dummy implementation
  //

  const locator = await deployBehindOssifiableProxy(
    Sk.lidoLocator,
    "DummyEmptyContract",
    proxyContractsOwner,
    deployer,
    [],
    dummyContract.address,
  );

  //
  // Deploy EIP712StETH
  //

  await deployWithoutProxy(Sk.eip712StETH, "EIP712StETH", deployer, [lidoAddress]);

  //
  // Deploy OracleDaemonConfig
  //

  const oracleDaemonConfig_ = await deployWithoutProxy(Sk.oracleDaemonConfig, "OracleDaemonConfig", deployer, [
    admin,
    [],
  ]);
  const oracleDaemonConfig = await loadContract("OracleDaemonConfig", oracleDaemonConfig_.address);
  const CONFIG_MANAGER_ROLE = await oracleDaemonConfig.getFunction("CONFIG_MANAGER_ROLE")();

  await makeTx(oracleDaemonConfig, "grantRole", [CONFIG_MANAGER_ROLE, deployer], { from: deployer });
  for (const [key, value] of Object.entries(state.oracleDaemonConfig.deployParameters)) {
    await makeTx(oracleDaemonConfig, "set", [key, en0x(value as number)], { from: deployer });
  }
  await makeTx(oracleDaemonConfig, "renounceRole", [CONFIG_MANAGER_ROLE, deployer], { from: deployer });

  //
  // Deploy ActiveRebalancingConfigManager: the only path to the ACTIVE_REBALANCING_* keys (LIP-38)
  //

  const activeRebalancingParams = state[Sk.activeRebalancingConfigManager].deployParameters;
  const activeRebalancingConfigManagerArgs: ConstructorArgs<ActiveRebalancingConfigManager__factory> = [
    admin,
    oracleDaemonConfig_.address,
    activeRebalancingParams.bounds,
  ];
  const activeRebalancingConfigManager_ = await deployWithoutProxy(
    Sk.activeRebalancingConfigManager,
    "ActiveRebalancingConfigManager",
    deployer,
    activeRebalancingConfigManagerArgs,
  );
  await makeTx(oracleDaemonConfig, "grantRole", [CONFIG_MANAGER_ROLE, activeRebalancingConfigManager_.address], {
    from: deployer,
  });
  // A scratch deploy has no CMC: the manager role is granted only when a committee is configured
  if (activeRebalancingParams.committee) {
    const activeRebalancingConfigManager = await loadContract<ActiveRebalancingConfigManager>(
      "ActiveRebalancingConfigManager",
      activeRebalancingConfigManager_.address,
    );
    await makeTx(
      activeRebalancingConfigManager,
      "grantRole",
      [await activeRebalancingConfigManager.ACTIVE_REBALANCING_MANAGER_ROLE(), activeRebalancingParams.committee],
      { from: deployer },
    );
  }

  //
  // Deploy WstETH
  //

  const wstETH = await deployWithoutProxy(Sk.wstETH, "WstETH", deployer, [lidoAddress]);

  //
  // Deploy WithdrawalQueueERC721
  //

  const withdrawalQueue_ = await deployBehindOssifiableProxy(
    Sk.withdrawalQueueERC721,
    "WithdrawalQueueERC721",
    proxyContractsOwner,
    deployer,
    [wstETH.address, withdrawalQueueERC721Params.name, withdrawalQueueERC721Params.symbol],
  );
  const withdrawalQueue = await loadContract("WithdrawalQueueERC721", withdrawalQueue_.address);
  await makeTx(withdrawalQueue, "initialize", [admin], { from: deployer });

  const withdrawalQueueBaseUri = state["withdrawalQueueERC721"].deployParameters.baseUri;
  if (withdrawalQueueBaseUri !== null && withdrawalQueueBaseUri !== "") {
    const MANAGE_TOKEN_URI_ROLE = await withdrawalQueue.getFunction("MANAGE_TOKEN_URI_ROLE")();
    await makeTx(withdrawalQueue, "grantRole", [MANAGE_TOKEN_URI_ROLE, deployer], { from: deployer });
    await makeTx(withdrawalQueue, "setBaseURI", [withdrawalQueueBaseUri], { from: deployer });
    await makeTx(withdrawalQueue, "renounceRole", [MANAGE_TOKEN_URI_ROLE, deployer], { from: deployer });
  }

  //
  // Deploy LidoExecutionLayerRewardsVault
  //

  await deployWithoutProxy(Sk.executionLayerRewardsVault, "LidoExecutionLayerRewardsVault", deployer, [
    lidoAddress,
    treasuryAddress,
  ]);

  // TODO: modify WMP to remove LIDO_VOTING
  const withdrawalsManagerProxyConstructorArgs = [deployer, dummyContract.address];
  const withdrawalsManagerProxy = await deployContract(
    "WithdrawalsManagerProxy",
    withdrawalsManagerProxyConstructorArgs,
    deployer,
  );

  state = updateObjectInState(Sk.withdrawalVault, {
    proxy: {
      contract: await getContractPath("WithdrawalsManagerProxy"),
      address: withdrawalsManagerProxy.address,
      constructorArgs: withdrawalsManagerProxyConstructorArgs,
    },
    address: withdrawalsManagerProxy.address,
  });

  //
  // Deploy StakingRouter
  //

  // deploy beacon chain depositor
  const beaconChainDepositor = await deployWithoutProxy(Sk.beaconChainDepositor, "BeaconChainDepositor", deployer);

  // deploy SRLib
  const minFirstAllocationStrategy = await deployWithoutProxy(
    Sk.minFirstAllocationStrategy,
    "MinFirstAllocationStrategy",
    deployer,
  );

  const srLib = await deployWithoutProxy(Sk.srLib, "SRLib", deployer, [], "address", true, {
    libraries: {
      MinFirstAllocationStrategy: minFirstAllocationStrategy.address,
    },
  });

  const stakingRouterParams = state[Sk.stakingRouter].deployParameters;
  const withdrawalCredentials = `0x010000000000000000000000${withdrawalsManagerProxy.address.slice(2)}`;

  const stakingRouter_ = await deployBehindOssifiableProxy(
    Sk.stakingRouter,
    "StakingRouter",
    proxyContractsOwner,
    deployer,
    [depositContract, lidoAddress, locator.address, stakingRouterParams.maxEBType1, stakingRouterParams.maxEBType2],
    null,
    true,
    {
      libraries: {
        BeaconChainDepositor: beaconChainDepositor.address,
        SRLib: srLib.address,
      },
    },
    await encodeFunctionCall<InitializeArgs<StakingRouter>>("StakingRouter", "initialize", [
      admin,
      withdrawalCredentials,
    ]),
  );

  //
  // Deploy or use predefined DepositSecurityModule
  //

  let depositSecurityModuleAddress = depositSecurityModuleParams.usePredefinedAddressInstead;
  if (depositSecurityModuleAddress === null) {
    depositSecurityModuleAddress = (
      await deployWithoutProxy(Sk.depositSecurityModule, "DepositSecurityModule", deployer, [
        depositContract,
        stakingRouter_.address,
        depositSecurityModuleParams.pauseIntentValidityPeriodBlocks,
        depositSecurityModuleParams.maxOperatorsPerUnvetting,
        // Devnet activation sets the top-up depositor, as it sets the guardians
        ethers.ZeroAddress,
      ])
    ).address;
  } else {
    log(
      `NB: skipping deployment of DepositSecurityModule - using the predefined address ${depositSecurityModuleAddress} instead`,
    );
  }

  //
  // Deploy Accounting
  //

  const accounting = await deployBehindOssifiableProxy(
    Sk.accounting,
    "Accounting",
    proxyContractsOwner,
    deployer,
    [locator.address, lidoAddress],
    null,
    true,
  );

  //
  // Deploy AccountingOracle and its HashConsensus
  //

  const accountingOracleParams = state[Sk.accountingOracle].deployParameters;

  const accountingOracle = await deployBehindOssifiableProxy(
    Sk.accountingOracle,
    "AccountingOracle",
    proxyContractsOwner,
    deployer,
    [locator.address, Number(chainSpec.secondsPerSlot), Number(chainSpec.genesisTime)],
  );

  const hashConsensusForAO = await deployWithoutProxy(Sk.hashConsensusForAccountingOracle, "HashConsensus", deployer, [
    chainSpec.slotsPerEpoch,
    chainSpec.secondsPerSlot,
    chainSpec.genesisTime,
    hashConsensusForAccountingParams.epochsPerFrame,
    hashConsensusForAccountingParams.fastLaneLengthSlots,
    admin, // admin
    accountingOracle.address, // reportProcessor
  ]);

  await makeTx(
    await loadContract("AccountingOracle", accountingOracle.address),
    "initialize",
    [admin, hashConsensusForAO.address, accountingOracleParams.consensusVersion, ZERO_LAST_PROCESSING_REF_SLOT],
    { from: deployer },
  );

  //
  // Deploy WithdrawalsOracle and its HashConsensus
  //

  const withdrawalsOracleParams = state[Sk.withdrawalsOracle].deployParameters;
  const withdrawalsOracle = await deployBehindOssifiableProxy(
    Sk.withdrawalsOracle,
    "WithdrawalsOracle",
    proxyContractsOwner,
    deployer,
    [chainSpec.secondsPerSlot, chainSpec.genesisTime, locator.address, withdrawalsOracleParams.maxRequestsPerReport],
  );

  const hashConsensusForWithdrawalsOracle = await deployWithoutProxy(
    Sk.hashConsensusForWithdrawalsOracle,
    "HashConsensus",
    deployer,
    [
      chainSpec.slotsPerEpoch,
      chainSpec.secondsPerSlot,
      chainSpec.genesisTime,
      hashConsensusForWithdrawalsOracleParams.epochsPerFrame,
      hashConsensusForWithdrawalsOracleParams.fastLaneLengthSlots,
      admin, // admin
      withdrawalsOracle.address, // reportProcessor
    ],
  );

  await makeTx(
    await loadContract("WithdrawalsOracle", withdrawalsOracle.address),
    "initialize",
    [
      admin,
      hashConsensusForWithdrawalsOracle.address,
      withdrawalsOracleParams.consensusVersion,
      ZERO_LAST_PROCESSING_REF_SLOT,
    ],
    { from: deployer },
  );

  //
  // Deploy Triggerable Withdrawals Gateway
  //

  const triggerableWithdrawalsGatewayParams = state[Sk.triggerableWithdrawalsGateway].deployParameters;
  const triggerableWithdrawalsGateway_ = await deployWithoutProxy(
    Sk.triggerableWithdrawalsGateway,
    "TriggerableWithdrawalsGateway",
    deployer,
    [admin, locator.address],
  );
  const triggerableWithdrawalsGateway = await loadContract<TriggerableWithdrawalsGateway>(
    "TriggerableWithdrawalsGateway",
    triggerableWithdrawalsGateway_.address,
  );

  //
  // Deploy Triggerable Withdrawals Bus
  //

  const triggerableWithdrawalsBus_ = await deployBehindOssifiableProxy(
    Sk.triggerableWithdrawalsBus,
    "TriggerableWithdrawalsBus",
    proxyContractsOwner,
    deployer,
    [locator.address],
  );
  const triggerableWithdrawalsBus = await loadContract<TriggerableWithdrawalsBus>(
    "TriggerableWithdrawalsBus",
    triggerableWithdrawalsBus_.address,
  );

  await makeTx(triggerableWithdrawalsBus, "initialize", [admin], { from: deployer });

  // The deployer sets the consumer limits until `0150` hands TW_EXIT_LIMIT_MANAGER_ROLE over to the Agent.
  // A consumer without limits cannot submit requests, so this also lets the bus call the gateway.
  await makeTx(
    triggerableWithdrawalsGateway,
    "grantRole",
    [await triggerableWithdrawalsGateway.TW_EXIT_LIMIT_MANAGER_ROLE(), deployer],
    { from: deployer },
  );
  const { busLimits } = triggerableWithdrawalsGatewayParams;
  await makeTx(
    triggerableWithdrawalsGateway,
    "setConsumerLimits",
    [triggerableWithdrawalsBus_.address, busLimits.pwr, busLimits.fwr],
    { from: deployer },
  );
  await makeTx(
    triggerableWithdrawalsBus,
    "grantRole",
    [await triggerableWithdrawalsBus.ADD_WITHDRAWAL_INTENTS_ROLE(), withdrawalsOracle.address],
    { from: deployer },
  );

  //
  // Deploy Consolidation Gateway
  //

  const consolidationGatewayParams = state[Sk.consolidationGateway].deployParameters;
  const consolidationGateway_ = await deployWithoutProxy(Sk.consolidationGateway, "ConsolidationGateway", deployer, [
    admin,
    locator.address,
    consolidationGatewayParams.maxConsolidationRequestsLimit,
    consolidationGatewayParams.consolidationsPerFrame,
    consolidationGatewayParams.frameDurationInSec,
    consolidationGatewayParams.gloasSlot,
  ]);

  const consolidationGateway = await loadContract<ConsolidationGateway>(
    "ConsolidationGateway",
    consolidationGateway_.address,
  );

  //
  // Deploy Consolidation Bus
  //

  const consolidationBusParams = state[Sk.consolidationBus].deployParameters;
  const consolidationBus_ = await deployBehindOssifiableProxy(
    Sk.consolidationBus,
    "ConsolidationBus",
    proxyContractsOwner,
    deployer,
    [consolidationGateway_.address],
  );

  const consolidationBus = await loadContract<ConsolidationBus>("ConsolidationBus", consolidationBus_.address);

  await makeTx(
    consolidationBus,
    "initialize",
    [
      admin,
      consolidationBusParams.initialBatchSize,
      consolidationBusParams.initialMaxGroupsInBatch,
      consolidationBusParams.initialExecutionDelay,
    ],
    { from: deployer },
  );

  // Grant MANAGE_ROLE to deployer for testing
  await makeTx(consolidationBus, "grantRole", [await consolidationBus.MANAGE_ROLE(), deployer], { from: deployer });

  // Grant ADD_CONSOLIDATION_REQUEST_ROLE on Gateway to Bus
  await makeTx(
    consolidationGateway,
    "grantRole",
    [await consolidationGateway.ADD_CONSOLIDATION_REQUEST_ROLE(), consolidationBus_.address],
    { from: deployer },
  );

  // Also grant ADD_CONSOLIDATION_REQUEST_ROLE to deployer for direct testing
  await makeTx(
    consolidationGateway,
    "grantRole",
    [await consolidationGateway.ADD_CONSOLIDATION_REQUEST_ROLE(), deployer],
    { from: deployer },
  );

  //
  // Deploy Consolidation Migrator
  //
  const consolidationMigratorParams = state[Sk.consolidationMigrator].deployParameters;

  const consolidationMigrator_ = await deployBehindOssifiableProxy(
    Sk.consolidationMigrator,
    "ConsolidationMigrator",
    proxyContractsOwner,
    deployer,
    [
      stakingRouter_.address,
      consolidationBus_.address,
      consolidationMigratorParams.sourceModuleId,
      consolidationMigratorParams.targetModuleId,
    ],
  );

  const consolidationMigrator = await loadContract<ConsolidationMigrator>(
    "ConsolidationMigrator",
    consolidationMigrator_.address,
  );

  await makeTx(consolidationMigrator, "initialize", [admin], { from: deployer });

  // Grant ALLOW_PAIR_ROLE to deployer for testing
  await makeTx(consolidationMigrator, "grantRole", [await consolidationMigrator.ALLOW_PAIR_ROLE(), deployer], {
    from: deployer,
  });

  // Register ConsolidationMigrator as publisher on ConsolidationBus

  await makeTx(consolidationBus, "grantRole", [await consolidationBus.PUBLISH_ROLE(), consolidationMigrator_.address], {
    from: deployer,
  });

  //
  // Deploy Consolidation Controller: intra-module consolidations for CMv2 (LIP-42)
  //
  const consolidationControllerParams = state[Sk.consolidationController].deployParameters;

  const consolidationController_ = await deployBehindOssifiableProxy(
    Sk.consolidationController,
    "ConsolidationController",
    proxyContractsOwner,
    deployer,
    [stakingRouter_.address, consolidationBus_.address, consolidationControllerParams.moduleId],
  );

  const consolidationController = await loadContract<ConsolidationController>(
    "ConsolidationController",
    consolidationController_.address,
  );

  await makeTx(consolidationController, "initialize", [admin], { from: deployer });

  // Grant the operator roles to deployer for testing: there is no CMC on scratch, so the deployer stands in for it
  await makeTx(consolidationController, "grantRole", [await consolidationController.ALLOW_OPERATOR_ROLE(), deployer], {
    from: deployer,
  });
  await makeTx(
    consolidationController,
    "grantRole",
    [await consolidationController.DISALLOW_OPERATOR_ROLE(), deployer],
    { from: deployer },
  );

  // Register ConsolidationController as publisher on ConsolidationBus
  await makeTx(
    consolidationBus,
    "grantRole",
    [await consolidationBus.PUBLISH_ROLE(), consolidationController_.address],
    { from: deployer },
  );

  //
  // Deploy WithdrawalVault
  //

  const withdrawalVaultImpl = await deployImplementation(Sk.withdrawalVault, "WithdrawalVault", deployer, [
    lidoAddress,
    treasuryAddress,
    triggerableWithdrawalsGateway_.address,
    consolidationGateway.address,
    EIP7002_ADDRESS,
    EIP7251_ADDRESS,
  ]);

  await makeTx(withdrawalsManagerProxy, "proxy_upgradeTo", [withdrawalVaultImpl.address, "0x"], { from: deployer });

  //
  // Deploy Burner
  //

  const burner_ = await deployBehindOssifiableProxy(Sk.burner, "Burner", proxyContractsOwner, deployer, [
    locator.address,
    lidoAddress,
  ]);
  const isMigrationAllowed = false;
  const burner = await loadContract("Burner", burner_.address);
  await makeTx(burner, "initialize", [deployer, isMigrationAllowed], { from: deployer });

  //
  // Deploy SecondOpinionOracle and OracleReportSanityChecker
  //

  // Scratch uses the DAO Agent for both roles so no transient deployer privilege remains.
  // Production deployments require an explicitly configured independent committee.
  const secondOpinionOracle = await deployWithoutProxy(Sk.secondOpinionOracle, "SecondOpinionOracle", deployer, [
    agentAddress,
    agentAddress,
  ]);

  const sanityCheckerParams = state["oracleReportSanityChecker"].deployParameters;
  // TODO: set final NEW sanity limits in deploy params before release deployment:
  // - exitedEthAmountPerDayLimit
  // - appearedEthAmountPerDayLimit
  // - consolidationEthAmountPerDayLimit
  // - exitedValidatorEthAmountLimit
  const sanityLimits = {
    exitedEthAmountPerDayLimit: sanityCheckerParams.exitedEthAmountPerDayLimit,
    appearedEthAmountPerDayLimit: sanityCheckerParams.appearedEthAmountPerDayLimit,
    annualCLRebaseIncreaseSoftBPLimit: sanityCheckerParams.annualCLRebaseIncreaseSoftBPLimit,
    simulatedShareRateDeviationBPLimit: sanityCheckerParams.simulatedShareRateDeviationBPLimit,
    maxBalanceExitRequestedPerReportInEth: sanityCheckerParams.maxBalanceExitRequestedPerReportInEth,
    maxEffectiveBalanceWeightWCType01: sanityCheckerParams.maxEffectiveBalanceWeightWCType01,
    maxEffectiveBalanceWeightWCType02: sanityCheckerParams.maxEffectiveBalanceWeightWCType02,
    maxItemsPerExtraDataTransaction: sanityCheckerParams.maxItemsPerExtraDataTransaction,
    maxNodeOperatorsPerExtraDataItem: sanityCheckerParams.maxNodeOperatorsPerExtraDataItem,
    requestTimestampMargin: sanityCheckerParams.requestTimestampMargin,
    annualCLRebaseIncreaseHardBPLimit: sanityCheckerParams.annualCLRebaseIncreaseHardBPLimit,
    clRebaseDecreaseSoftBPLimit: sanityCheckerParams.clRebaseDecreaseSoftBPLimit,
    dailyCLRebaseDecreaseHardBPLimit: sanityCheckerParams.dailyCLRebaseDecreaseHardBPLimit,
    clRebaseDecreaseHardBPLimit: sanityCheckerParams.clRebaseDecreaseHardBPLimit,
    consolidationEthAmountPerDayLimit: sanityCheckerParams.consolidationEthAmountPerDayLimit,
    exitedValidatorEthAmountLimit: sanityCheckerParams.exitedValidatorEthAmountLimit,
    externalPendingBalanceCapEth: sanityCheckerParams.externalPendingBalanceCapEth,
  };

  const oracleReportSanityCheckerArgs = [locator.address, admin, sanityLimits, secondOpinionOracle.address];

  await deployWithoutProxy(
    Sk.oracleReportSanityChecker,
    "OracleReportSanityChecker",
    deployer,
    oracleReportSanityCheckerArgs,
  );

  //
  // Deploy new TokenRateNotifier (non-upgradeable). Constructor takes the initial owner (agent)
  // and the token rate provider (accounting); both are baked in at deployment.
  //

  await deployWithoutProxy(Sk.tokenRebaseNotifier, "TokenRateNotifier", deployer, [agentAddress, accounting.address]);
}
