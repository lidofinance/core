import fs from "fs";

import * as toml from "@iarna/toml";

import { Sk } from "lib";
import { ScratchParameters, validateScratchParameters } from "lib/config-schemas";

const SCRATCH_DEPLOY_CONFIG = process.env.SCRATCH_DEPLOY_CONFIG || "scripts/scratch/deploy-params-testnet.toml";

export { ScratchParameters };

export function readScratchParameters(): ScratchParameters {
  if (!fs.existsSync(SCRATCH_DEPLOY_CONFIG)) {
    throw new Error(`Scratch parameters file not found: ${SCRATCH_DEPLOY_CONFIG}`);
  }

  const rawData = fs.readFileSync(SCRATCH_DEPLOY_CONFIG, "utf8");
  const parsedData = toml.parse(rawData);

  try {
    return validateScratchParameters(parsedData);
  } catch (error) {
    throw new Error(`Invalid scratch parameters: ${error}`);
  }
}

// Convert TOML scratch parameters to deployment state format
export function scratchParametersToDeploymentState(params: ScratchParameters): Record<string, unknown> {
  return {
    deployer: null, // Set by deployment scripts
    circuitBreaker: {
      address: null, // Set by deployment scripts
      deployParameters: params.circuitBreaker,
    },
    [Sk.delegationFactory]: {
      address: null, // Set by deployment scripts
    },
    // Optional: Dual Governance is deployed only when the parameters have a `dualGovernance` section
    ...(params.dualGovernance && {
      [Sk.dgDualGovernance]: {
        deployParameters: params.dualGovernance,
      },
    }),
    lidoApmEnsName: params.lidoApm.ensName,
    lidoApmEnsRegDurationSec: params.lidoApm.ensRegDurationSec,
    daoAragonId: params.dao.aragonId,
    daoFactory: {
      address: null, // Set by deployment scripts
    },
    ens: {
      address: null, // Set by deployment scripts
    },
    miniMeTokenFactory: {
      address: null, // Set by deployment scripts
    },
    aragonID: {
      address: null, // Set by deployment scripts
    },
    aragonEnsLabelName: params.dao.aragonEnsLabelName,
    chainSpec: {
      slotsPerEpoch: params.chainSpec.slotsPerEpoch,
      secondsPerSlot: params.chainSpec.secondsPerSlot,
      capellaSlot: params.chainSpec.capellaSlot,
      genesisTime: null, // Set via environment variables
      depositContract: null, // Set via environment variables
    },
    daoInitialSettings: params.dao.initialSettings,
    vestingParams: params.vesting,
    burner: {
      deployParameters: {
        totalCoverSharesBurnt: params.burner.totalCoverSharesBurnt,
        totalNonCoverSharesBurnt: params.burner.totalNonCoverSharesBurnt,
      },
    },
    hashConsensusForAccountingOracle: {
      deployParameters: params.hashConsensusForAccountingOracle,
    },
    vaultHub: {
      deployParameters: {
        maxRelativeShareLimitBP: params.vaultHub.maxRelativeShareLimitBP,
      },
    },
    lazyOracle: {
      deployParameters: params.lazyOracle,
    },
    accountingOracle: {
      deployParameters: params.accountingOracle,
    },
    hashConsensusForWithdrawalsOracle: {
      deployParameters: params.hashConsensusForWithdrawalsOracle,
    },
    withdrawalsOracle: {
      deployParameters: params.withdrawalsOracle,
    },
    depositSecurityModule: {
      deployParameters: {
        ...params.depositSecurityModule,
        usePredefinedAddressInstead: params.depositSecurityModule.usePredefinedAddressInstead || null,
      },
    },
    oracleReportSanityChecker: {
      deployParameters: params.oracleReportSanityChecker,
    },
    secondOpinionOracle: {
      address: null,
    },
    oracleDaemonConfig: {
      deployParameters: params.oracleDaemonConfig,
    },
    [Sk.activeRebalancingConfigManager]: {
      deployParameters: params.activeRebalancingConfigManager,
    },
    nodeOperatorsRegistry: {
      deployParameters: params.nodeOperatorsRegistry,
    },
    simpleDvt: {
      deployParameters: params.simpleDvt,
    },
    withdrawalQueueERC721: {
      deployParameters: {
        name: params.withdrawalQueueERC721.name,
        symbol: params.withdrawalQueueERC721.symbol,
        baseUri: null, // Set by deployment scripts
      },
    },
    triggerableWithdrawalsGateway: {
      deployParameters: params.triggerableWithdrawalsGateway,
    },
    consolidationGateway: {
      deployParameters: params.consolidationGateway,
    },
    consolidationBus: {
      deployParameters: params.consolidationBus,
    },
    consolidationMigrator: {
      deployParameters: params.consolidationMigrator,
    },
    consolidationController: {
      deployParameters: params.consolidationController,
    },
    predepositGuarantee: {
      deployParameters: params.predepositGuarantee,
    },
    operatorGrid: {
      deployParameters: params.operatorGrid,
    },
    [Sk.stakingRouter]: {
      deployParameters: params.stakingRouter,
    },
    [Sk.appLido]: {
      deployParameters: params.lido,
    },
  };
}
