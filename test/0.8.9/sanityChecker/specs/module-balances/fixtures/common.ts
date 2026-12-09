import { ether } from "lib";

import { DAY, HOUR, MAX_VALIDATOR_EFFECTIVE_BALANCE, ModuleBalanceFixtureSet, moduleReport } from "../lib";

const ZERO_ANNUAL_INCREASE_LIMITS = { annualCLRebaseIncreaseSoftBPLimit: 0n, annualCLRebaseIncreaseHardBPLimit: 0n };
// The activation churn of 256 ETH per epoch, 57_600 ETH per day. Honest reports can exceed it, because
// deposits to withdrawable validators are credited without the churn.
const DAILY_ACTIVATION_CHURN = ether("57600");

export const commonModuleBalanceFixtureSet: ModuleBalanceFixtureSet = {
  title: "current module-growth formula",
  limits: {
    exitedEthAmountPerDayLimit: 100n,
    appearedEthAmountPerDayLimit: 0n,
    annualCLRebaseIncreaseSoftBPLimit: 1_000n,
    simulatedShareRateDeviationBPLimit: 250n,
    maxBalanceExitRequestedPerReportInEth: 65_000n,
    maxEffectiveBalanceWeightWCType01: 32n,
    maxEffectiveBalanceWeightWCType02: 2_048n,
    maxItemsPerExtraDataTransaction: 15n,
    maxNodeOperatorsPerExtraDataItem: 16n,
    requestTimestampMargin: 128n,
    annualCLRebaseIncreaseHardBPLimit: 2_000n,
    clRebaseDecreaseSoftBPLimit: 100n,
    dailyCLRebaseDecreaseHardBPLimit: 500n,
    clRebaseDecreaseHardBPLimit: 500n,
    consolidationEthAmountPerDayLimit: 10n,
    exitedValidatorEthAmountLimit: 32n,
    externalPendingBalanceCapEth: 5n,
  },
  cases: [
    {
      title: "skips the first positive balance of a newly registered empty module",
      rationale: "An empty module has no previous accounting baseline, so its first delta is not aggregated.",
      report: moduleReport({
        preCLValidatorsBalance: 0n,
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: 0n,
            postValidatorsBalance: ether("120"),
            hasPreviousAccounting: false,
          },
        ],
      }),
      expected: {
        outcome: "accepted",
        formula: {
          annualHardAllowance: 547_945n,
          grossPositiveModuleDeltas: 0n,
        },
      },
    },
    {
      title: "funds activation from deposits and calculates rewards on the activated balance",
      rationale:
        "Deposits join pending before activation, and the annual hard allowance uses validators plus activation.",
      limits: {
        consolidationEthAmountPerDayLimit: 0n,
      },
      report: moduleReport({
        deposits: ether("50"),
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: ether("3600"),
            postValidatorsBalance: ether("3652"),
          },
        ],
      }),
      expected: {
        outcome: "accepted",
        formula: {
          fundedPendingBalance: ether("50"),
          activatedBalance: ether("50"),
          annualHardAllowance: ether("2"),
          grossPositiveModuleDeltas: ether("52"),
          moduleGrowthLimit: ether("52"),
        },
      },
    },
    {
      title: "accepts pending exactly at funded pending plus the external cap",
      rationale: "The external-pending allowance extends the pending corridor inclusively.",
      report: moduleReport({
        preCLPendingBalance: ether("10"),
        postCLPendingBalance: ether("17"),
        deposits: ether("2"),
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: ether("1000"),
            postValidatorsBalance: ether("1000"),
          },
        ],
      }),
      expected: {
        outcome: "accepted",
        formula: {
          fundedPendingBalance: ether("12"),
          pendingBalanceCap: ether("17"),
        },
      },
    },
    {
      title: "rejects pending above funded pending plus the external cap",
      rationale: "The external-pending allowance is a cap and does not fund module growth.",
      report: moduleReport({
        preCLPendingBalance: ether("10"),
        postCLPendingBalance: ether("17") + 1n,
        deposits: ether("2"),
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: ether("1000"),
            postValidatorsBalance: ether("1000"),
          },
        ],
      }),
      expected: {
        outcome: "IncorrectTotalPendingBalance",
        formula: {
          fundedPendingBalance: ether("12"),
          pendingBalanceCap: ether("17"),
        },
      },
    },
    {
      title: "treats only the consumed pending balance as activation",
      rationale: "Only consumed pending is activation; unactivated deposits remain in the bounded pending balance.",
      limits: {
        ...ZERO_ANNUAL_INCREASE_LIMITS,
        consolidationEthAmountPerDayLimit: 0n,
      },
      report: moduleReport({
        deposits: ether("2200"),
        postCLPendingBalance: ether("52"),
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: ether("1000"),
            postValidatorsBalance: ether("3148"),
          },
        ],
      }),
      expected: {
        outcome: "accepted",
        formula: {
          fundedPendingBalance: ether("2200"),
          activatedBalance: ether("2148"),
          grossPositiveModuleDeltas: ether("2148"),
          moduleGrowthLimit: ether("2148"),
        },
      },
    },
    {
      title: "accepts activation above the daily churn plus one 2048 ETH validator",
      rationale: "The funded pending balance is the only bound on the activated balance.",
      report: moduleReport({
        preCLPendingBalance: DAILY_ACTIVATION_CHURN + MAX_VALIDATOR_EFFECTIVE_BALANCE + 1n,
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: ether("1000"),
            postValidatorsBalance: ether("1000") + DAILY_ACTIVATION_CHURN + MAX_VALIDATOR_EFFECTIVE_BALANCE + 1n,
          },
        ],
      }),
      expected: {
        outcome: "accepted",
        formula: {
          activatedBalance: DAILY_ACTIVATION_CHURN + MAX_VALIDATOR_EFFECTIVE_BALANCE + 1n,
          grossPositiveModuleDeltas: DAILY_ACTIVATION_CHURN + MAX_VALIDATOR_EFFECTIVE_BALANCE + 1n,
        },
      },
    },
    {
      title: "accepts redistribution exactly at the consolidation allowance",
      rationale: "A flat aggregate balance may move between modules up to the consolidation throughput budget.",
      limits: ZERO_ANNUAL_INCREASE_LIMITS,
      report: moduleReport({
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: ether("1000"),
            postValidatorsBalance: ether("990"),
          },
          {
            moduleId: 2n,
            previousValidatorsBalance: ether("1000"),
            postValidatorsBalance: ether("1010"),
          },
        ],
      }),
      expected: {
        outcome: "accepted",
        formula: {
          consolidationAllowance: ether("10"),
          grossPositiveModuleDeltas: ether("10"),
          moduleGrowthLimit: ether("10"),
        },
      },
    },
    {
      title: "rejects redistribution one wei above the consolidation allowance",
      rationale: "Only positive module deltas count, even when another module offsets the increase.",
      limits: ZERO_ANNUAL_INCREASE_LIMITS,
      report: moduleReport({
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: ether("1000"),
            postValidatorsBalance: ether("990") - 1n,
          },
          {
            moduleId: 2n,
            previousValidatorsBalance: ether("1000"),
            postValidatorsBalance: ether("1010") + 1n,
          },
        ],
      }),
      expected: {
        outcome: "IncorrectTotalModuleValidatorsBalanceIncrease",
        formula: {
          grossPositiveModuleDeltas: ether("10") + 1n,
          moduleGrowthLimit: ether("10"),
        },
      },
    },
    {
      title: "aggregates simultaneous positive deltas across modules",
      rationale: "Splitting growth across modules cannot bypass the shared gross-positive budget.",
      limits: ZERO_ANNUAL_INCREASE_LIMITS,
      report: moduleReport({
        modules: [
          {
            moduleId: 1n,
            previousValidatorsBalance: ether("100"),
            postValidatorsBalance: ether("106"),
          },
          {
            moduleId: 2n,
            previousValidatorsBalance: ether("100"),
            postValidatorsBalance: ether("105"),
          },
          {
            moduleId: 3n,
            previousValidatorsBalance: ether("100"),
            postValidatorsBalance: ether("89"),
          },
        ],
      }),
      expected: {
        outcome: "IncorrectTotalModuleValidatorsBalanceIncrease",
        formula: {
          grossPositiveModuleDeltas: ether("11"),
          moduleGrowthLimit: ether("10"),
        },
      },
    },
    {
      title: "uses a one-hour allowance window when elapsed time is zero",
      rationale: "Scratch-deploy reports use a bounded effective interval for the consolidation limit.",
      limits: ZERO_ANNUAL_INCREASE_LIMITS,
      report: (() => {
        const consolidationAllowance = (ether("10") * HOUR) / DAY;
        const activatedBalance = MAX_VALIDATOR_EFFECTIVE_BALANCE;

        return moduleReport({
          timeElapsed: 0n,
          preCLPendingBalance: activatedBalance,
          modules: [
            {
              moduleId: 1n,
              previousValidatorsBalance: ether("5000"),
              postValidatorsBalance: ether("5000") + activatedBalance + consolidationAllowance,
            },
            {
              moduleId: 2n,
              previousValidatorsBalance: ether("5000"),
              postValidatorsBalance: ether("5000") - consolidationAllowance,
            },
          ],
        });
      })(),
      expected: {
        outcome: "accepted",
        formula: {
          effectiveTimeElapsed: HOUR,
          activatedBalance: MAX_VALIDATOR_EFFECTIVE_BALANCE,
          consolidationAllowance: (ether("10") * HOUR) / DAY,
        },
      },
    },
    {
      title: "accepts activation above the daily churn with zero elapsed time",
      rationale: "The one-hour effective interval bounds the consolidation allowance, not the activated balance.",
      limits: ZERO_ANNUAL_INCREASE_LIMITS,
      report: (() => {
        const activatedBalance = DAILY_ACTIVATION_CHURN + MAX_VALIDATOR_EFFECTIVE_BALANCE + 1n;

        return moduleReport({
          timeElapsed: 0n,
          preCLPendingBalance: activatedBalance,
          modules: [
            {
              moduleId: 1n,
              previousValidatorsBalance: ether("5000"),
              postValidatorsBalance: ether("5000") + activatedBalance,
            },
          ],
        });
      })(),
      expected: {
        outcome: "accepted",
        formula: {
          effectiveTimeElapsed: HOUR,
          activatedBalance: DAILY_ACTIVATION_CHURN + MAX_VALIDATOR_EFFECTIVE_BALANCE + 1n,
          grossPositiveModuleDeltas: DAILY_ACTIVATION_CHURN + MAX_VALIDATOR_EFFECTIVE_BALANCE + 1n,
        },
      },
    },
  ],
};
