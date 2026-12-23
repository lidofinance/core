import { BaseContract as EthersBaseContract, ContractTransactionReceipt, Interface, LogDescription } from "ethers";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  Accounting,
  AccountingOracle,
  ACL,
  Burner,
  ConsolidationBus,
  ConsolidationGateway,
  ConsolidationMigrator,
  DepositSecurityModule,
  HashConsensus,
  IStakingModule,
  Kernel,
  LazyOracle,
  Lido,
  LidoExecutionLayerRewardsVault,
  LidoLocator,
  NodeOperatorsRegistry,
  OperatorGrid,
  OracleDaemonConfig,
  OracleReportSanityChecker,
  PQConsolidationAdapter,
  PQRegistrationAdapter,
  PQRequestGateway,
  PredepositGuarantee,
  StakingRouter,
  TopUpGateway,
  TriggerableWithdrawalsGateway,
  UpgradeableBeacon,
  ValidatorConsolidationRequests,
  ValidatorExitDelayVerifier,
  ValidatorsExitBusOracle,
  VaultFactory,
  VaultHub,
  WithdrawalQueueERC721,
  WithdrawalVault,
  WstETH,
} from "typechain-types";
import { StakingModuleStructOutput } from "typechain-types/contracts/0.8.25/sr/StakingRouter";

export type LogDescriptionExtended = LogDescription & {
  address?: string;
};

export type ProtocolNetworkItems = {
  locator: string;
  // signers
  agentAddress: string;
  votingAddress: string;
  easyTrackAddress: string;
  // foundation contracts
  accountingOracle: string;
  depositSecurityModule: string;
  elRewardsVault: string;
  lido: string;
  accounting: string;
  oracleReportSanityChecker: string;
  burner: string;
  stakingRouter: string;
  validatorExitDelayVerifier: string;
  validatorsExitBusOracle: string;
  triggerableWithdrawalsGateway: string;
  consolidationGateway: string;
  consolidationBus: string;
  consolidationMigrator: string;
  topUpGateway: string;
  withdrawalQueue: string;
  withdrawalVault: string;
  oracleDaemonConfig: string;
  wstETH: string;
  // aragon contracts
  kernel: string;
  acl: string;
  // stacking modules
  nor: string;
  sdvt: string;
  csm: string;
  cmv2: string;
  // hash consensus
  hashConsensus: string;
  // vaults
  stakingVaultFactory: string;
  stakingVaultBeacon: string;
  vaultHub: string;
  predepositGuarantee: string;
  operatorGrid: string;
  validatorConsolidationRequests: string;
  lazyOracle: string;
  // PQ registration
  pqRequestGateway: string;
  pqRegistrationAdapterCSM: string;
  pqRegistrationAdapterCSM0x02: string;
  pqRegistrationAdapterCM: string;
  pqConsolidationAdapter: string;
};

export interface ContractTypes {
  LidoLocator: LidoLocator;
  AccountingOracle: AccountingOracle;
  DepositSecurityModule: DepositSecurityModule;
  LidoExecutionLayerRewardsVault: LidoExecutionLayerRewardsVault;
  Lido: Lido;
  Accounting: Accounting;
  OracleReportSanityChecker: OracleReportSanityChecker;
  Burner: Burner;
  StakingRouter: StakingRouter;
  ValidatorExitDelayVerifier: ValidatorExitDelayVerifier;
  ValidatorsExitBusOracle: ValidatorsExitBusOracle;
  WithdrawalQueueERC721: WithdrawalQueueERC721;
  WithdrawalVault: WithdrawalVault;
  OracleDaemonConfig: OracleDaemonConfig;
  Kernel: Kernel;
  ACL: ACL;
  HashConsensus: HashConsensus;
  PredepositGuarantee: PredepositGuarantee;
  NodeOperatorsRegistry: NodeOperatorsRegistry;
  WstETH: WstETH;
  TriggerableWithdrawalsGateway: TriggerableWithdrawalsGateway;
  ConsolidationGateway: ConsolidationGateway;
  ConsolidationBus: ConsolidationBus;
  ConsolidationMigrator: ConsolidationMigrator;
  TopUpGateway: TopUpGateway;
  VaultFactory: VaultFactory;
  UpgradeableBeacon: UpgradeableBeacon;
  VaultHub: VaultHub;
  OperatorGrid: OperatorGrid;
  IStakingModule: IStakingModule;
  ValidatorConsolidationRequests: ValidatorConsolidationRequests;
  LazyOracle: LazyOracle;
  PQRequestGateway: PQRequestGateway;
  PQRegistrationAdapter: PQRegistrationAdapter;
  PQConsolidationAdapter: PQConsolidationAdapter;
}

export type ContractName = keyof ContractTypes;
export type ContractType<Name extends ContractName> = ContractTypes[Name];

export type BaseContract = EthersBaseContract;

export type LoadedContract<T extends BaseContract = BaseContract> = T & {
  address: string;
};

export type CoreContracts = {
  accountingOracle: LoadedContract<AccountingOracle>;
  depositSecurityModule: LoadedContract<DepositSecurityModule>;
  elRewardsVault: LoadedContract<LidoExecutionLayerRewardsVault>;
  lido: LoadedContract<Lido>;
  accounting: LoadedContract<Accounting>;
  oracleReportSanityChecker: LoadedContract<OracleReportSanityChecker>;
  burner: LoadedContract<Burner>;
  stakingRouter: LoadedContract<StakingRouter>;
  validatorExitDelayVerifier: LoadedContract<ValidatorExitDelayVerifier>;
  validatorsExitBusOracle: LoadedContract<ValidatorsExitBusOracle>;
  withdrawalQueue: LoadedContract<WithdrawalQueueERC721>;
  withdrawalVault: LoadedContract<WithdrawalVault>;
  oracleDaemonConfig: LoadedContract<OracleDaemonConfig>;
  wstETH: LoadedContract<WstETH>;
  triggerableWithdrawalsGateway: LoadedContract<TriggerableWithdrawalsGateway>;
  consolidationGateway: LoadedContract<ConsolidationGateway>;
  consolidationBus: LoadedContract<ConsolidationBus>;
  consolidationMigrator: LoadedContract<ConsolidationMigrator>;
  topUpGateway: LoadedContract<TopUpGateway>;
};

export type AragonContracts = {
  kernel: LoadedContract<Kernel>;
  acl: LoadedContract<ACL>;
};

export type StakingModuleContracts = {
  nor: LoadedContract<NodeOperatorsRegistry>;
  sdvt: LoadedContract<NodeOperatorsRegistry>;
  csm?: LoadedContract<IStakingModule>;
  cmv2?: LoadedContract<IStakingModule>;
};

export type StakingModules = {
  all: Array<{
    id: bigint;
    name: string;
    stakingModuleAddress: string;
    type: string;
  }>;
  nor: StakingModuleStructOutput;
  sdvt: StakingModuleStructOutput;
  csm?: StakingModuleStructOutput;
  cmv2?: StakingModuleStructOutput;
};

export type StakingModuleName = "nor" | "sdvt" | "csm";

export type HashConsensusContracts = {
  hashConsensus: LoadedContract<HashConsensus>;
};

export type WstETHContracts = {
  wstETH: LoadedContract<WstETH>;
};

export type VaultsContracts = {
  stakingVaultFactory: LoadedContract<VaultFactory>;
  stakingVaultBeacon: LoadedContract<UpgradeableBeacon>;
  vaultHub: LoadedContract<VaultHub>;
  predepositGuarantee: LoadedContract<PredepositGuarantee>;
  operatorGrid: LoadedContract<OperatorGrid>;
  validatorConsolidationRequests: LoadedContract<ValidatorConsolidationRequests>;
  lazyOracle: LoadedContract<LazyOracle>;
};

// Absent where LIP-46 is not enacted; an adapter is also absent without its staking module
export type PQRegistrationContracts = {
  pqRequestGateway?: LoadedContract<PQRequestGateway>;
  pqRegistrationAdapterCSM?: LoadedContract<PQRegistrationAdapter>;
  pqRegistrationAdapterCSM0x02?: LoadedContract<PQRegistrationAdapter>;
  pqRegistrationAdapterCM?: LoadedContract<PQRegistrationAdapter>;
  pqConsolidationAdapter?: LoadedContract<PQConsolidationAdapter>;
};

export type ProtocolContracts = { locator: LoadedContract<LidoLocator> } & CoreContracts &
  AragonContracts &
  StakingModuleContracts &
  HashConsensusContracts &
  WstETHContracts &
  VaultsContracts &
  PQRegistrationContracts;

export type ProtocolSigners = {
  agent: string;
  voting: string;
  easyTrack: string;
};

export type Signer = keyof ProtocolSigners;

export type ProtocolContextFlags = {
  withCSM: boolean;
  withCMv2: boolean;
};

export type ProtocolContext = {
  contracts: ProtocolContracts;
  modules: StakingModules;
  signers: ProtocolSigners;
  interfaces: Array<BaseContract["interface"]>;
  flags: ProtocolContextFlags;
  isScratch: boolean;
  isMainnet: boolean;
  getSigner: (signer: Signer, balance?: bigint) => Promise<HardhatEthersSigner>;
  getEvents: (
    receipt: ContractTransactionReceipt,
    eventName: string,
    extraInterfaces?: Interface[], // additional interfaces to parse
  ) => LogDescriptionExtended[];
};

export type RequireAllKeys<O, A extends readonly (keyof O)[]> =
  Exclude<keyof O, A[number]> extends never // ← nothing missing?
    ? A[number] extends keyof O
      ? A
      : never //   and nothing extra?
    : never;

/**
 * Helper function to ensure all keys of an object are present in an array
 * @param arr - The array of keys to check
 * @returns The array of keys
 */
export function keysOf<O>() {
  return <const A extends readonly (keyof O)[]>(arr: RequireAllKeys<O, A>) => arr;
}
