import hre from "hardhat";

import {
  AccountingOracle,
  IStakingModule,
  Lido,
  LidoLocator,
  NodeOperatorsRegistry,
  StakingRouter,
  WithdrawalQueueERC721,
} from "typechain-types";

import { batch, log } from "lib";

import { getNetworkConfig, ProtocolNetworkConfig } from "./networks";
import {
  AragonContracts,
  ContractName,
  ContractType,
  CoreContracts,
  HashConsensusContracts,
  LoadedContract,
  PQContracts,
  ProtocolContracts,
  ProtocolSigners,
  StakingModuleContracts,
  StakingModules,
  VaultsContracts,
  WstETHContracts,
} from "./types";

const guard = (address: string, env: string) => {
  if (!address) throw new Error(`${address} address is not set, please set it in the environment variables: ${env}`);
};

const getDiscoveryConfig = async () => {
  const config = await getNetworkConfig(hre.network.name);
  if (!config) {
    throw new Error(`Network ${hre.network.name} is not supported`);
  }

  const locatorAddress = config.get("locator");
  const agentAddress = config.get("agentAddress");
  const votingAddress = config.get("votingAddress");
  const easyTrackExecutorAddress = config.get("easyTrackAddress");

  guard(locatorAddress, config.env.locator);
  guard(agentAddress, config.env.agentAddress);
  guard(votingAddress, config.env.votingAddress);
  guard(easyTrackExecutorAddress, config.env.easyTrackAddress);

  log.debug("Discovery config", {
    "Network": hre.network.name,
    "Source": config.source,
    "Locator address": locatorAddress,
    "Agent address": agentAddress,
    "Voting address": votingAddress,
    "Easy track executor address": easyTrackExecutorAddress,
  });

  return config;
};

/**
 * Load contract by name and address.
 */
const loadContract = async <Name extends ContractName>(name: Name, address: string) => {
  const contract = (await hre.ethers.getContractAt(name, address)) as unknown as LoadedContract<ContractType<Name>>;
  contract.address = address;
  return contract;
};

/**
 * Load all Lido protocol foundation contracts.
 */
const getCoreContracts = async (
  locator: LoadedContract<LidoLocator>,
  config: ProtocolNetworkConfig,
  skipV3AndTwContracts: boolean,
) => {
  const withdrawalVault = await loadContract(
    "WithdrawalVault",
    config.get("withdrawalVault") || (await locator.withdrawalVault()),
  );

  return (await batch({
    accountingOracle: loadContract(
      "AccountingOracle",
      config.get("accountingOracle") || (await locator.accountingOracle()),
    ),
    depositSecurityModule: loadContract(
      "DepositSecurityModule",
      config.get("depositSecurityModule") || (await locator.depositSecurityModule()),
    ),
    elRewardsVault: loadContract(
      "LidoExecutionLayerRewardsVault",
      config.get("elRewardsVault") || (await locator.elRewardsVault()),
    ),
    lido: loadContract("Lido", config.get("lido") || (await locator.lido())),
    oracleReportSanityChecker: loadContract(
      "OracleReportSanityChecker",
      config.get("oracleReportSanityChecker") || (await locator.oracleReportSanityChecker()),
    ),
    burner: loadContract("Burner", config.get("burner") || (await locator.burner())),
    stakingRouter: loadContract("StakingRouter", config.get("stakingRouter") || (await locator.stakingRouter())),
    validatorsExitBusOracle: loadContract(
      "ValidatorsExitBusOracle",
      config.get("validatorsExitBusOracle") || (await locator.validatorsExitBusOracle()),
    ),
    withdrawalQueue: loadContract(
      "WithdrawalQueueERC721",
      config.get("withdrawalQueue") || (await locator.withdrawalQueue()),
    ),
    withdrawalVault: new Promise((resolve) => resolve(withdrawalVault)), // Avoiding double loading
    oracleDaemonConfig: loadContract(
      "OracleDaemonConfig",
      config.get("oracleDaemonConfig") || (await locator.oracleDaemonConfig()),
    ),
    ...(skipV3AndTwContracts
      ? {}
      : {
          validatorExitDelayVerifier: loadContract(
            "ValidatorExitDelayVerifier",
            config.get("validatorExitDelayVerifier") || (await locator.validatorExitDelayVerifier()),
          ),
          triggerableWithdrawalsGateway: loadContract(
            "TriggerableWithdrawalsGateway",
            // The vault decides which gateway works: on mainnet the locator keeps the previous one
            config.get("triggerableWithdrawalsGateway") || (await withdrawalVault.TRIGGERABLE_WITHDRAWALS_GATEWAY()),
          ),
          consolidationGateway: loadContract(
            "ConsolidationGateway",
            config.get("consolidationGateway") || (await locator.consolidationGateway()),
          ),
          consolidationBus: loadContract("ConsolidationBus", config.get("consolidationBus")),
          consolidationMigrator: loadContract("ConsolidationMigrator", config.get("consolidationMigrator")),
          topUpGateway: loadContract("TopUpGateway", config.get("topUpGateway") || (await locator.topUpGateway())),
          accounting: loadContract("Accounting", config.get("accounting") || (await locator.accounting())),
        }),
  })) as CoreContracts;
};

/**
 * Load Aragon contracts required for protocol.
 */
const getAragonContracts = async (lido: LoadedContract<Lido>, config: ProtocolNetworkConfig) => {
  const kernelAddress = config.get("kernel") || (await lido.kernel());
  const kernel = await loadContract("Kernel", kernelAddress);
  return (await batch({
    kernel: new Promise((resolve) => resolve(kernel)), // Avoiding double loading
    acl: loadContract("ACL", config.get("acl") || (await kernel.acl())),
  })) as AragonContracts;
};

/**
 * Load staking modules contracts registered in the staking router.
 */
const getStakingModules = async (stakingRouter: LoadedContract<StakingRouter>, config: ProtocolNetworkConfig) => {
  const modules = await stakingRouter.getStakingModules();
  // Keep every registered module for tests that check the whole protocol.
  const all = await Promise.all(
    modules.map(async ({ id, name, stakingModuleAddress }) => {
      const contract = await loadContract("IStakingModule", stakingModuleAddress);
      return { id, name, stakingModuleAddress, type: await contract.getType() };
    }),
  );
  const nor = modules[0];
  const sdvt = modules.find((m) => m.name === "SimpleDVT")!;

  const promises: { [key: string]: Promise<LoadedContract<NodeOperatorsRegistry | IStakingModule>> } = {
    nor: loadContract("NodeOperatorsRegistry", config.get("nor") || nor.stakingModuleAddress),
    sdvt: loadContract("NodeOperatorsRegistry", config.get("sdvt") || sdvt.stakingModuleAddress),
  };

  const csm = modules.find((m) => m.name === "Community Staking");
  if (csm) {
    promises.csm = loadContract("IStakingModule", config.get("csm") || csm.stakingModuleAddress);
  }

  const cmv2 = modules.find((m) => m.name === "curated-onchain-v2");
  if (cmv2) {
    promises.cmv2 = loadContract("IStakingModule", config.get("cmv2") || cmv2.stakingModuleAddress);
  }

  return {
    contracts: (await batch(promises)) as StakingModuleContracts,
    modules: { all, nor, sdvt, csm, cmv2 } as StakingModules,
  };
};

/**
 * Load HashConsensus contract for accounting oracle.
 */
const getHashConsensusContract = async (
  accountingOracle: LoadedContract<AccountingOracle>,
  config: ProtocolNetworkConfig,
) => {
  const hashConsensusAddress = config.get("hashConsensus") || (await accountingOracle.getConsensusContract());
  return (await batch({
    hashConsensus: loadContract("HashConsensus", hashConsensusAddress),
  })) as HashConsensusContracts;
};

/**
 * Load wstETH contracts.
 * @notice https://github.com/lidofinance/core/issues/163 – wstETH contract should be a part of the CoreContracts
 */
const getWstEthContract = async (
  withdrawalQueue: LoadedContract<WithdrawalQueueERC721>,
  config: ProtocolNetworkConfig,
) => {
  const wstETHAddress = config.get("wstETH") || (await withdrawalQueue.WSTETH());
  return (await batch({
    wstETH: loadContract("WstETH", wstETHAddress),
  })) as WstETHContracts;
};

/**
 * Load all required vaults contracts.
 */
const getVaultsContracts = async (config: ProtocolNetworkConfig, locator: LoadedContract<LidoLocator>) => {
  return (await batch({
    stakingVaultFactory: loadContract("VaultFactory", config.get("stakingVaultFactory")),
    stakingVaultBeacon: loadContract("UpgradeableBeacon", config.get("stakingVaultBeacon")),
    vaultHub: loadContract("VaultHub", config.get("vaultHub") || (await locator.vaultHub())),
    predepositGuarantee: loadContract(
      "PredepositGuarantee",
      config.get("predepositGuarantee") || (await locator.predepositGuarantee()),
    ),
    operatorGrid: loadContract("OperatorGrid", config.get("operatorGrid") || (await locator.operatorGrid())),
    lazyOracle: loadContract("LazyOracle", config.get("lazyOracle") || (await locator.lazyOracle())),
    validatorConsolidationRequests: loadContract(
      "ValidatorConsolidationRequests",
      config.get("validatorConsolidationRequests"),
    ),
  })) as VaultsContracts;
};

const PQ_CONTRACTS = {
  pqRequestGateway: "PQRequestGateway",
  pqRegistrationAdapterCSM: "PQRegistrationAdapter",
  pqRegistrationAdapterCSM0x02: "PQRegistrationAdapter",
  pqRegistrationAdapterCM: "PQRegistrationAdapter",
  pqConsolidationAdapter: "PQConsolidationAdapter",
} as const satisfies Record<keyof PQContracts, ContractName>;

/**
 * Load the PQ contracts that have a configured address.
 */
const getPQContracts = async (config: ProtocolNetworkConfig) => {
  const promises: { [key: string]: Promise<LoadedContract> } = {};
  for (const [key, name] of Object.entries(PQ_CONTRACTS)) {
    const address = config.get(key as keyof PQContracts);
    if (address) promises[key] = loadContract(name, address);
  }
  return (await batch(promises)) as PQContracts;
};

export async function discover(skipV3Contracts: boolean) {
  const networkConfig = await getDiscoveryConfig();
  const locator = await loadContract("LidoLocator", networkConfig.get("locator"));
  const foundationContracts = await getCoreContracts(locator, networkConfig, skipV3Contracts);

  const { contracts: modulesContracts, modules } = await getStakingModules(
    foundationContracts.stakingRouter,
    networkConfig,
  );
  const contracts = {
    locator,
    ...foundationContracts,
    ...(await getAragonContracts(foundationContracts.lido, networkConfig)),
    ...modulesContracts,
    ...(await getHashConsensusContract(foundationContracts.accountingOracle, networkConfig)),
    ...(await getWstEthContract(foundationContracts.withdrawalQueue, networkConfig)),
    ...(skipV3Contracts ? {} : await getVaultsContracts(networkConfig, locator)),
    ...(await getPQContracts(networkConfig)),
  } as ProtocolContracts;

  log.debug("Contracts discovered", {
    "Locator": locator.address,
    "Lido": foundationContracts.lido.address,
    "Accounting": foundationContracts.accounting?.address,
    "Accounting Oracle": foundationContracts.accountingOracle.address,
    "Hash Consensus": contracts.hashConsensus.address,
    "Execution Layer Rewards Vault": foundationContracts.elRewardsVault.address,
    "Withdrawal Queue": foundationContracts.withdrawalQueue.address,
    "Withdrawal Vault": foundationContracts.withdrawalVault.address,
    "Validator Exit Delay Verifier": foundationContracts.validatorExitDelayVerifier?.address,
    "Validators Exit Bus Oracle": foundationContracts.validatorsExitBusOracle.address,
    "Oracle Daemon Config": foundationContracts.oracleDaemonConfig.address,
    "Oracle Report Sanity Checker": foundationContracts.oracleReportSanityChecker.address,
    "Staking Router": foundationContracts.stakingRouter.address,
    "Deposit Security Module": foundationContracts.depositSecurityModule.address,
    "NOR": contracts.nor.address,
    "sDVT": contracts.sdvt.address,
    "Kernel": contracts.kernel.address,
    "ACL": contracts.acl.address,
    "Burner": foundationContracts.burner.address,
    "wstETH": contracts.wstETH.address,
    "Triggered Withdrawal Gateway": contracts.triggerableWithdrawalsGateway?.address,
    "Consolidation Gateway": contracts.consolidationGateway?.address,
    "Consolidation Bus": contracts.consolidationBus?.address,
    "Consolidation Migrator": contracts.consolidationMigrator?.address,
    // Vaults
    "Staking Vault Factory": contracts.stakingVaultFactory?.address,
    "Staking Vault Beacon": contracts.stakingVaultBeacon?.address,
    "Vault Hub": contracts.vaultHub?.address,
    "Predeposit Guarantee": contracts.predepositGuarantee?.address,
    "Operator Grid": contracts.operatorGrid?.address,
    "Lazy Oracle": contracts.lazyOracle?.address,
    "Validator Consolidation Requests": contracts.validatorConsolidationRequests?.address,
    // PQ registration
    "PQ Request Gateway": contracts.pqRequestGateway?.address ?? "",
    "PQ Registration Adapter CSM": contracts.pqRegistrationAdapterCSM?.address ?? "",
    "PQ Registration Adapter CSM 0x02": contracts.pqRegistrationAdapterCSM0x02?.address ?? "",
    "PQ Registration Adapter CMv2": contracts.pqRegistrationAdapterCM?.address ?? "",
    "PQ Consolidation Adapter": contracts.pqConsolidationAdapter?.address ?? "",
  });

  const signers = {
    agent: networkConfig.get("agentAddress"),
    voting: networkConfig.get("votingAddress"),
    easyTrack: networkConfig.get("easyTrackAddress"),
  } as ProtocolSigners;

  log.debug("Signers discovered", signers);

  return { contracts, signers, modules };
}
