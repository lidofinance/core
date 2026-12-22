import { z } from "zod";

// Common schemas
const EthereumAddressSchema = z.string().regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address");
const NonZeroEthereumAddressSchema = EthereumAddressSchema.refine(
  (address) => !/^0x0{40}$/i.test(address),
  "Ethereum address cannot be zero",
);
const HexStringSchema = z.string().regex(/^0x[a-fA-F0-9]+$/, "Invalid hex string");
const BigIntStringSchema = z.string().regex(/^\d+$/, "Invalid BigInt string");
const BasisPointsSchema = z.number().int().min(0).max(10000);
const PositiveIntSchema = z.number().int().positive();
const NonNegativeIntSchema = z.number().int().nonnegative();
const Uint64Schema = z
  .union([NonNegativeIntSchema.max(Number.MAX_SAFE_INTEGER), BigIntStringSchema])
  .refine((value) => BigInt(value) <= (1n << 64n) - 1n, "Value exceeds uint64");
const PercentSchema = z.number().int().min(0).max(100);

// Chain specification schema
const ChainSpecSchema = z.object({
  slotsPerEpoch: PositiveIntSchema,
  secondsPerSlot: PositiveIntSchema,
  genesisTime: z.number().int().optional(),
  depositContract: EthereumAddressSchema.optional(),
  capellaSlot: NonNegativeIntSchema.optional(),
});

// Validator exit delay verifier schema
const ValidatorExitDelayVerifierSchema = z.object({
  firstSupportedSlot: NonNegativeIntSchema,
  gloasSlot: Uint64Schema,
  capellaSlot: NonNegativeIntSchema,
  slotsPerHistoricalRoot: PositiveIntSchema,
  shardCommitteePeriodInSeconds: PositiveIntSchema,
});

// Vault hub schema
const VaultHubSchema = z.object({
  relativeShareLimitBP: BasisPointsSchema.optional(),
  maxRelativeShareLimitBP: BasisPointsSchema.optional(),
});

// Lazy oracle schema
const LazyOracleSchema = z.object({
  quarantinePeriod: PositiveIntSchema,
  maxRewardRatioBP: BasisPointsSchema,
  maxLidoFeeRatePerSecond: BigIntStringSchema,
});

// Predeposit guarantee schema
const PredepositGuaranteeSchema = z.object({
  genesisForkVersion: HexStringSchema.optional(),
  gloasSlot: Uint64Schema,
});

// Operator grid schema
const OperatorGridSchema = z.object({
  defaultTierParams: z.object({
    shareLimitInEther: BigIntStringSchema,
    reserveRatioBP: BasisPointsSchema,
    forcedRebalanceThresholdBP: BasisPointsSchema,
    infraFeeBP: BasisPointsSchema,
    liquidityFeeBP: BasisPointsSchema,
    reservationFeeBP: BasisPointsSchema,
  }),
});

// Burner schema
const BurnerSchema = z.object({
  isMigrationAllowed: z.boolean(),
  totalCoverSharesBurnt: BigIntStringSchema.optional(),
  totalNonCoverSharesBurnt: BigIntStringSchema.optional(),
});

const WithdrawalVaultSchema = z.object({
  withdrawalRequestContract: EthereumAddressSchema,
  consolidationRequestContract: EthereumAddressSchema,
});

// A quota of the triggerable withdrawals gateway (`LimitConfig`): all zero disables it
const TriggerableWithdrawalsLimitSchema = z
  .object({
    maxLimit: NonNegativeIntSchema,
    limitPerFrame: NonNegativeIntSchema,
    frameDurationInSec: NonNegativeIntSchema,
  })
  .refine(
    ({ maxLimit, limitPerFrame, frameDurationInSec }) =>
      maxLimit === 0
        ? limitPerFrame === 0 && frameDurationInSec === 0
        : limitPerFrame > 0 && limitPerFrame <= maxLimit && frameDurationInSec > 0,
    { message: "a limit is either all zero (disabled) or has 0 < limitPerFrame <= maxLimit and a non-zero frame" },
  );

// Max partial withdrawal amount in gwei (LIP-38 MAX_PWR_AMOUNT): an enabled PWR limit must hold it
const MAX_PWR_AMOUNT_GWEI = 2016 * 1e9;

// Limits of one gateway consumer: partial withdrawals in gwei, full withdrawals in validators (LIP-38)
const TriggerableWithdrawalsConsumerLimitsSchema = z.object({
  pwr: TriggerableWithdrawalsLimitSchema.refine(({ maxLimit }) => maxLimit === 0 || maxLimit >= MAX_PWR_AMOUNT_GWEI, {
    message: "an enabled PWR limit must be at least 2016 ETH in gwei",
  }),
  fwr: TriggerableWithdrawalsLimitSchema,
});

// Scratch: gateway limits of the bus, and default limits of a staking module ejector by WC type
const TriggerableWithdrawalsGatewaySchema = z.object({
  busLimits: TriggerableWithdrawalsConsumerLimitsSchema,
  ejectorLimitsWC0x01: TriggerableWithdrawalsConsumerLimitsSchema,
  ejectorLimitsWC0x02: TriggerableWithdrawalsConsumerLimitsSchema,
});

// Upgrade: gateway limits the vote sets for the bus and each staking module ejector (LIP-38 "Initial limits")
const TriggerableWithdrawalsGatewayUpgradeSchema = z.object({
  busLimits: TriggerableWithdrawalsConsumerLimitsSchema,
  ejectors: z.array(
    TriggerableWithdrawalsConsumerLimitsSchema.extend({
      name: z.string(),
      address: EthereumAddressSchema,
    }),
  ),
});

// Consolidation gateway schema
const ConsolidationGatewaySchema = z.object({
  maxConsolidationRequestsLimit: PositiveIntSchema,
  consolidationsPerFrame: PositiveIntSchema,
  frameDurationInSec: PositiveIntSchema,
  gloasSlot: Uint64Schema,
  pauser: EthereumAddressSchema.optional(),
});

const ConsolidationBusSchema = z.object({
  initialBatchSize: PositiveIntSchema,
  initialMaxGroupsInBatch: PositiveIntSchema,
  initialExecutionDelay: NonNegativeIntSchema,
});

const ConsolidationMigratorSchema = z.object({
  sourceModuleId: PositiveIntSchema,
  targetModuleId: PositiveIntSchema,
  consolidationCommittee: EthereumAddressSchema.optional(),
});

// Consolidation controller schema: intra-module consolidations for CMv2 (LIP-42).
// Scratch: no CMC exists, so the operator roles are granted only when a committee is given
const ConsolidationControllerSchema = z.object({
  moduleId: PositiveIntSchema,
  committee: EthereumAddressSchema.optional(),
});

// Top-up gateway schema
const TopUpGatewaySchema = z.object({
  maxValidatorsPerTopUp: PositiveIntSchema,
  minBlockDistance: PositiveIntSchema,
  maxRootAge: PositiveIntSchema,
  targetBalanceGwei: PositiveIntSchema,
  minTopUpGwei: PositiveIntSchema,
  gloasSlot: Uint64Schema,
  depositor: EthereumAddressSchema.optional(),
});

const StakingRouterSchema = z.object({
  maxEBType1: BigIntStringSchema,
});

// Easy track schema
const EasyTrackSchema = z.object({
  trustedCaller: EthereumAddressSchema.optional(),
  newFactories: z.object({
    // v3
    // AlterTiersInOperatorGrid: EthereumAddressSchema,
    // RegisterGroupsInOperatorGrid: EthereumAddressSchema,
    // RegisterTiersInOperatorGrid: EthereumAddressSchema,
    // SetJailStatusInOperatorGrid: EthereumAddressSchema,
    // SocializeBadDebtInVaultHub: EthereumAddressSchema,
    // ForceValidatorExitsInVaultHub: EthereumAddressSchema,
    // UpdateGroupsShareLimitInOperatorGrid: EthereumAddressSchema,
    // UpdateVaultsFeesInOperatorGrid: EthereumAddressSchema,
    // v4
    UpdateStakingModuleShareLimits: EthereumAddressSchema,
    AllowConsolidationPair: EthereumAddressSchema,
    SetMerkleGateTreeForCSM: EthereumAddressSchema,
    ReportWithdrawalsForSlashedValidatorsForCSM: EthereumAddressSchema,
    SettleGeneralDelayedPenaltyForCSM: EthereumAddressSchema,
    SetMerkleGateTreeForCM: EthereumAddressSchema,
    ReportWithdrawalsForSlashedValidatorsForCM: EthereumAddressSchema,
    SettleGeneralDelayedPenaltyForCM: EthereumAddressSchema,
    CreateOrUpdateOperatorGroupForCM: EthereumAddressSchema,
  }),
  oldFactories: z.object({
    CSMSettleElStealingPenalty: EthereumAddressSchema,
    CSMSetVettedGateTree: EthereumAddressSchema,
  }),
});

// Oracle versions schema
const OracleVersionsSchema = z.object({
  ao_consensus_version: PositiveIntSchema,
});

// V3 vote script params
// const V3VoteScriptSchema = z.object({
//   expiryTimestamp: NonNegativeIntSchema,
//   initialMaxExternalRatioBP: BasisPointsSchema,
//   timeConstraintsContract: EthereumAddressSchema,
//   odcSlashingReserveWeRightShiftEpochs: NonNegativeIntSchema,
//   odcSlashingReserveWeLeftShiftEpochs: NonNegativeIntSchema,
// });

// Aragon app versions schema
const AragonAppVersionsSchema = z.object({
  nor_version: z.array(z.number()).length(3),
  sdvt_version: z.array(z.number()).length(3),
});

const CSMUpgradeConfigSchema = z.object({
  csmProxy: EthereumAddressSchema,
  csmImpl: EthereumAddressSchema,
  vettedGateProxy: EthereumAddressSchema,
  identifiedDVTClusterGate: EthereumAddressSchema,
  identifiedDVTClusterCurveSetup: EthereumAddressSchema,
  identifiedDVTClusterBondCurveId: NonNegativeIntSchema,
  parametersRegistryImpl: EthereumAddressSchema,
  feeOracleImpl: EthereumAddressSchema,
  feeOracleConsensusVersion: NonNegativeIntSchema,
  vettedGateImpl: EthereumAddressSchema,
  accountingImpl: EthereumAddressSchema,
  feeDistributorImpl: EthereumAddressSchema,
  exitPenaltiesImpl: EthereumAddressSchema,
  strikesImpl: EthereumAddressSchema,
  oldPermissionlessGate: EthereumAddressSchema,
  oldVerifier: EthereumAddressSchema,
  newVerifier: EthereumAddressSchema,
  newPermissionlessGate: EthereumAddressSchema,
  newEjector: EthereumAddressSchema,
  csmCommittee: EthereumAddressSchema,
});

const CuratedModuleConfigSchema = z.object({
  module: EthereumAddressSchema,
  curatedGates: z.array(EthereumAddressSchema),
  verifier: EthereumAddressSchema,
  circuitBreakerPauser: EthereumAddressSchema,
  moduleName: z.string().min(1),
  stakeShareLimit: NonNegativeIntSchema,
  priorityExitShareThreshold: NonNegativeIntSchema,
  stakingModuleFee: NonNegativeIntSchema,
  treasuryFee: NonNegativeIntSchema,
  maxDepositsPerBlock: NonNegativeIntSchema,
  minDepositBlockDistance: NonNegativeIntSchema,
  feeOracleConsensusVersion: NonNegativeIntSchema,
  hashConsensusInitialEpoch: NonNegativeIntSchema,
});

const UpgradeVoteScriptSchema = z.object({
  timeConstraintsContract: EthereumAddressSchema.optional(),
  enabledDaySpanStart: NonNegativeIntSchema.optional(),
  enabledDaySpanEnd: NonNegativeIntSchema.optional(),
});

// Keys LIP-38 adds to the OracleDaemonConfig; ACTIVE_REBALANCING_ENABLED is 0 or 1
const LIP38OracleDaemonConfigSchema = z.object({
  EXIT_ITERATION_CHUNK: PositiveIntSchema,
  ACTIVE_REBALANCING_ENABLED: z.number().int().min(0).max(1),
  ACTIVE_REBALANCING_RATE_LIMIT: NonNegativeIntSchema,
  ACTIVE_REBALANCING_OPERATOR_EXCESS_BP: NonNegativeIntSchema,
  ACTIVE_REBALANCING_MODULE_EXCESS_BP: NonNegativeIntSchema,
  ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS: NonNegativeIntSchema,
  ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT: NonNegativeIntSchema,
});

// Inclusive bounds of one ACTIVE_REBALANCING_* key
const ActiveRebalancingBoundsSchema = z
  .object({ min: NonNegativeIntSchema, max: NonNegativeIntSchema })
  .refine(({ min, max }) => min <= max, { message: "min must not exceed max" });

// ActiveRebalancingConfigManager: the bounds within which the CMC updates the ACTIVE_REBALANCING_* keys (LIP-38)
const ActiveRebalancingConfigManagerBoundsSchema = z.object({
  rateLimit: ActiveRebalancingBoundsSchema,
  operatorExcessBP: ActiveRebalancingBoundsSchema,
  moduleExcessBP: ActiveRebalancingBoundsSchema,
  gracePeriodEpochs: ActiveRebalancingBoundsSchema,
  maxEthInTransit: ActiveRebalancingBoundsSchema,
});

// Scratch: no CMC exists, so the Agent is the immutable manager unless a committee is given
const ActiveRebalancingConfigManagerSchema = z.object({
  committee: EthereumAddressSchema.optional(),
  bounds: ActiveRebalancingConfigManagerBoundsSchema,
});

// Upgrade: the CMC multisig is the immutable manager
const ActiveRebalancingConfigManagerUpgradeSchema = ActiveRebalancingConfigManagerSchema.extend({
  committee: NonZeroEthereumAddressSchema,
});

// SR phase 2 (LIP-38) vote script params: also removes the Easy Track factories of the exit request hash delivery
const SRPhase2UpgradeVoteScriptSchema = UpgradeVoteScriptSchema.extend({
  // Unix time from which the SR phase 2 upgrade template reverts
  expiryTimestamp: NonNegativeIntSchema,
  // The daily UTC window of the Dual Governance proposal execution, checked by the TimeConstraints contract
  timeConstraintsContract: NonZeroEthereumAddressSchema,
  enabledDaySpanStart: NonNegativeIntSchema,
  enabledDaySpanEnd: NonNegativeIntSchema,
  curatedSubmitExitRequestHashesFactory: EthereumAddressSchema,
  sdvtSubmitExitRequestHashesFactory: EthereumAddressSchema,
  cmv2StakingModuleId: PositiveIntSchema,
  oracleDaemonConfig: LIP38OracleDaemonConfigSchema,
});

// CircuitBreaker schema (for scratch deployment)
const CircuitBreakerSchema = z.object({
  minPauseDuration: PositiveIntSchema,
  maxPauseDuration: PositiveIntSchema,
  minHeartbeatInterval: PositiveIntSchema,
  maxHeartbeatInterval: PositiveIntSchema,
  initialPauseDuration: PositiveIntSchema,
  initialHeartbeatInterval: PositiveIntSchema,
});

// Dual Governance schema (optional, for scratch deployment).
// Durations are in seconds; rage quit support values are PercentD16 (1e16 = 1%).
const DualGovernanceSchema = z.object({
  tiebreakerActivationTimeout: PositiveIntSchema,
  sanityCheckParams: z.object({
    minWithdrawalsBatchSize: PositiveIntSchema,
    minTiebreakerActivationTimeout: PositiveIntSchema,
    maxTiebreakerActivationTimeout: PositiveIntSchema,
    maxSealableWithdrawalBlockersCount: PositiveIntSchema,
    maxMinAssetsLockDuration: PositiveIntSchema,
  }),
  configProvider: z.object({
    firstSealRageQuitSupport: BigIntStringSchema,
    secondSealRageQuitSupport: BigIntStringSchema,
    minAssetsLockDuration: PositiveIntSchema,
    vetoSignallingMinDuration: PositiveIntSchema,
    vetoSignallingMinActiveDuration: PositiveIntSchema,
    vetoSignallingMaxDuration: PositiveIntSchema,
    vetoSignallingDeactivationMaxDuration: PositiveIntSchema,
    vetoCooldownDuration: PositiveIntSchema,
    rageQuitExtensionPeriodDuration: PositiveIntSchema,
    rageQuitEthWithdrawalsMinDelay: PositiveIntSchema,
    rageQuitEthWithdrawalsMaxDelay: PositiveIntSchema,
    rageQuitEthWithdrawalsDelayGrowth: PositiveIntSchema,
  }),
  timelock: z.object({
    afterSubmitDelay: NonNegativeIntSchema,
    afterScheduleDelay: NonNegativeIntSchema,
    sanityCheckParams: z.object({
      minExecutionDelay: NonNegativeIntSchema,
      maxAfterSubmitDelay: PositiveIntSchema,
      maxAfterScheduleDelay: PositiveIntSchema,
      maxEmergencyModeDuration: PositiveIntSchema,
      maxEmergencyProtectionDuration: PositiveIntSchema,
    }),
    emergencyModeDuration: PositiveIntSchema,
    // The emergency protection end date is the deploy block timestamp plus this duration
    emergencyProtectionDuration: PositiveIntSchema,
  }),
  tiebreaker: z.object({
    executionDelay: PositiveIntSchema,
  }),
});

// DAO schema
const DaoSchema = z.object({
  aragonId: z.string().min(1),
  aragonEnsLabelName: z.string().min(1),
  initialSettings: z.object({
    voting: z.object({
      minSupportRequired: BigIntStringSchema,
      minAcceptanceQuorum: BigIntStringSchema,
      voteDuration: PositiveIntSchema,
      objectionPhaseDuration: PositiveIntSchema,
    }),
    fee: z.object({
      totalPercent: PercentSchema,
      treasuryPercent: PercentSchema,
      nodeOperatorsPercent: PercentSchema,
    }),
    token: z.object({
      name: z.string().min(1),
      symbol: z.string().min(1),
    }),
  }),
});

// Vesting schema
const VestingSchema = z.object({
  unvestedTokensAmount: BigIntStringSchema,
  start: NonNegativeIntSchema,
  cliff: NonNegativeIntSchema,
  end: NonNegativeIntSchema,
  revokable: z.boolean(),
  holders: z.any(),
});

// Oracle configuration schemas
const HashConsensusSchema = z.object({
  fastLaneLengthSlots: PositiveIntSchema,
  epochsPerFrame: PositiveIntSchema,
});

const OracleSchema = z.object({
  consensusVersion: PositiveIntSchema,
});

// LIP-38: the exit limits moved to the TriggerableWithdrawalsGateway; the record cap is a constructor immutable
const WithdrawalsOracleSchema = OracleSchema.extend({
  maxRequestsPerReport: PositiveIntSchema,
});

// Deposit security module schema
const DepositSecurityModuleSchema = z.object({
  maxOperatorsPerUnvetting: PositiveIntSchema,
  pauseIntentValidityPeriodBlocks: PositiveIntSchema,
  usePredefinedAddressInstead: z.string().optional(),
});

// Oracle report sanity checker schema
export const OracleReportSanityCheckerBaseScheme = z.object({
  simulatedShareRateDeviationBPLimit: BasisPointsSchema,
  maxItemsPerExtraDataTransaction: PositiveIntSchema,
  maxNodeOperatorsPerExtraDataItem: PositiveIntSchema,
  requestTimestampMargin: PositiveIntSchema,
});

export const OracleReportSanityCheckerUpgradeScheme = z.object({
  exitedEthAmountPerDayLimit: PositiveIntSchema,
  maxEffectiveBalanceWeightWCType01: PositiveIntSchema,
  maxEffectiveBalanceWeightWCType02: PositiveIntSchema,
  maxBalanceWithdrawalRequestedPerReportInEth: PositiveIntSchema,
  externalPendingBalanceCapEth: NonNegativeIntSchema,
  consolidationEthAmountPerDayLimit: NonNegativeIntSchema,
  exitedValidatorEthAmountLimit: PositiveIntSchema,
  annualCLRebaseIncreaseSoftBPLimit: BasisPointsSchema,
  annualCLRebaseIncreaseHardBPLimit: BasisPointsSchema,
  clRebaseDecreaseSoftBPLimit: BasisPointsSchema,
  dailyCLRebaseDecreaseHardBPLimit: BasisPointsSchema,
  clRebaseDecreaseHardBPLimit: BasisPointsSchema,
});

export const OracleReportSanityCheckerSchema = z.object({
  ...OracleReportSanityCheckerBaseScheme.shape,
  ...OracleReportSanityCheckerUpgradeScheme.shape,
});

const SecondOpinionOracleSchema = z.object({
  committee: NonZeroEthereumAddressSchema,
});

// Oracle daemon config schema
const OracleDaemonConfigSchema = z.object({
  NORMALIZED_CL_REWARD_PER_EPOCH: PositiveIntSchema,
  NORMALIZED_CL_REWARD_MISTAKE_RATE_BP: BasisPointsSchema,
  REBASE_CHECK_NEAREST_EPOCH_DISTANCE: PositiveIntSchema,
  REBASE_CHECK_DISTANT_EPOCH_DISTANCE: PositiveIntSchema,
  VALIDATOR_DELAYED_TIMEOUT_IN_SLOTS: PositiveIntSchema,
  VALIDATOR_DELINQUENT_TIMEOUT_IN_SLOTS: PositiveIntSchema,
  NODE_OPERATOR_NETWORK_PENETRATION_THRESHOLD_BP: BasisPointsSchema,
  PREDICTION_DURATION_IN_SLOTS: PositiveIntSchema,
  FINALIZATION_MAX_NEGATIVE_REBASE_EPOCH_SHIFT: PositiveIntSchema,
  EXIT_EVENTS_LOOKBACK_WINDOW_IN_SLOTS: PositiveIntSchema,
  ...LIP38OracleDaemonConfigSchema.shape,
});

// Staking module schema
const StakingModuleSchema = z.object({
  stakingModuleName: z.string().min(1),
  stakingModuleTypeId: z.string().min(1),
  stuckPenaltyDelay: PositiveIntSchema,
});

// Withdrawal queue ERC721 schema
const WithdrawalQueueERC721Schema = z.object({
  name: z.string().min(1),
  symbol: z.string().min(1),
});

// Lido APM schema
const LidoApmSchema = z.object({
  ensName: z.string().min(1),
  ensRegDurationSec: PositiveIntSchema,
});

const LidoSchema = z.object({
  depositsReserveTarget: BigIntStringSchema,
});

// Scratch parameters schema
export const ScratchParametersSchema = z.object({
  chainSpec: ChainSpecSchema.omit({ genesisTime: true, depositContract: true }),
  circuitBreaker: CircuitBreakerSchema,
  dualGovernance: DualGovernanceSchema.optional(),
  lidoApm: LidoApmSchema,
  lido: LidoSchema.optional(),
  dao: DaoSchema,
  vesting: VestingSchema,
  burner: BurnerSchema.extend({
    totalCoverSharesBurnt: BigIntStringSchema,
    totalNonCoverSharesBurnt: BigIntStringSchema,
  }),
  hashConsensusForAccountingOracle: HashConsensusSchema,
  vaultHub: z.object({
    maxRelativeShareLimitBP: BasisPointsSchema,
  }),
  lazyOracle: LazyOracleSchema,
  accountingOracle: OracleSchema,
  hashConsensusForWithdrawalsOracle: HashConsensusSchema,
  withdrawalsOracle: WithdrawalsOracleSchema,
  depositSecurityModule: DepositSecurityModuleSchema,
  oracleReportSanityChecker: OracleReportSanityCheckerSchema,
  oracleDaemonConfig: OracleDaemonConfigSchema,
  activeRebalancingConfigManager: ActiveRebalancingConfigManagerSchema,
  nodeOperatorsRegistry: StakingModuleSchema,
  simpleDvt: StakingModuleSchema,
  withdrawalQueueERC721: WithdrawalQueueERC721Schema,
  triggerableWithdrawalsGateway: TriggerableWithdrawalsGatewaySchema,
  consolidationGateway: ConsolidationGatewaySchema,
  consolidationBus: ConsolidationBusSchema,
  consolidationMigrator: ConsolidationMigratorSchema,
  consolidationController: ConsolidationControllerSchema,
  predepositGuarantee: PredepositGuaranteeSchema.omit({ genesisForkVersion: true }),
  operatorGrid: OperatorGridSchema,
  stakingRouter: StakingRouterSchema,
});

// Upgrade parameters schema
export const UpgradeParametersSchema = z.object({
  lido: LidoSchema,
  easyTrack: EasyTrackSchema,
  // The SR phase 2 upgrade deploys a new DSM; only the upgrade sets its top-up depositor
  depositSecurityModule: DepositSecurityModuleSchema.extend({ topUpDepositor: EthereumAddressSchema }),
  oracleReportSanityChecker: OracleReportSanityCheckerUpgradeScheme,
  // Optional until the committee address is approved. The deployment step refuses to proceed without it.
  secondOpinionOracle: SecondOpinionOracleSchema.optional(),
  consolidationGateway: ConsolidationGatewaySchema,
  consolidationBus: ConsolidationBusSchema,
  consolidationMigrator: ConsolidationMigratorSchema,

  topUpGateway: TopUpGatewaySchema,
  stakingRouter: StakingRouterSchema,
  withdrawalVault: WithdrawalVaultSchema,
  triggerableWithdrawalsGateway: TriggerableWithdrawalsGatewayUpgradeSchema,
  accountingOracle: OracleSchema,
  withdrawalsOracle: WithdrawalsOracleSchema,
  // The frame the SR phase 2 vote sets on the live WithdrawalsOracle HashConsensus (LIP-38: 9 reports a day)
  hashConsensusForWithdrawalsOracle: HashConsensusSchema,
  validatorExitDelayVerifier: ValidatorExitDelayVerifierSchema,
  predepositGuarantee: PredepositGuaranteeSchema.extend({
    genesisForkVersion: HexStringSchema,
  }),

  // csm
  csmUpgrade: CSMUpgradeConfigSchema,
  curatedModule: CuratedModuleConfigSchema,

  upgradeVoteScript: UpgradeVoteScriptSchema,
  srPhase2UpgradeVoteScript: SRPhase2UpgradeVoteScriptSchema,
  activeRebalancingConfigManager: ActiveRebalancingConfigManagerUpgradeSchema,

  // old and optional
  vaultHub: VaultHubSchema.optional(),
  chainSpec: ChainSpecSchema.extend({
    genesisTime: z.number().int(),
    depositContract: EthereumAddressSchema,
  }).optional(),
  burner: BurnerSchema.optional(),
  oracleVersions: OracleVersionsSchema.optional(),
  aragonAppVersions: AragonAppVersionsSchema.optional(),
});

// Inferred types from zod schemas
export type UpgradeParameters = z.infer<typeof UpgradeParametersSchema>;
export type ScratchParameters = z.infer<typeof ScratchParametersSchema>;

// Configuration validation functions
export function validateUpgradeParameters(data: unknown): UpgradeParameters {
  return UpgradeParametersSchema.parse(data);
}

export function validateScratchParameters(data: unknown): ScratchParameters {
  return ScratchParametersSchema.parse(data);
}

// Safe parsing functions that return either success or error
export function safeValidateUpgradeParameters(data: unknown) {
  return UpgradeParametersSchema.safeParse(data);
}

export function safeValidateScratchParameters(data: unknown) {
  return ScratchParametersSchema.safeParse(data);
}
