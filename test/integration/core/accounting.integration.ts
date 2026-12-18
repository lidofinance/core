import { expect } from "chai";
import {
  ContractTransactionReceipt,
  encodeBytes32String,
  LogDescription,
  TransactionResponse,
  ZeroAddress,
} from "ethers";
import { ethers } from "hardhat";

import { setBalance } from "@nomicfoundation/hardhat-network-helpers";

import { advanceChainTime, ether, impersonate, ONE_GWEI, updateBalance } from "lib";
import {
  csm0x02EnsureValidatorsBalance,
  finalizeWQViaElVault,
  getProtocolContext,
  getReportTimeElapsed,
  ProtocolContext,
  queueBadDebtInternalization,
  removeStakingLimit,
  report,
  reportWithoutClActivation,
  seedProtocolPendingBaseline,
  setupLidoForVaults,
  setupVaultWithBadDebt,
  setWithdrawalVaultBalance,
  submitReportDataWithConsensusAndEmptyExtraData,
  updateOracleReportLimits,
  upDefaultTierShareLimit,
  waitNextAvailableReportTime,
} from "lib/protocol";
import { NOR_MODULE_ID } from "lib/protocol/helpers/staking-module";

import { Snapshot } from "test/suite";
import { MAX_BASIS_POINTS, ONE_DAY, SHARE_RATE_PRECISION } from "test/suite/constants";

const FORMER_PRODUCTION_MAX_POSITIVE_TOKEN_REBASE = 750_000n;
const FORMER_REBASE_PRECISION_BASE = 1_000_000_000n;

describe("Integration: Accounting", () => {
  let ctx: ProtocolContext;

  let snapshot: string;
  let originalState: string;

  before(async () => {
    ctx = await getProtocolContext();
    snapshot = await Snapshot.take();

    await reportWithoutClActivation(ctx, { reportElVault: false, skipWithdrawals: true });
    await setWithdrawalVaultBalance(ctx, 0n);
  });

  beforeEach(async () => (originalState = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(originalState));

  after(async () => await Snapshot.restore(snapshot)); // Rollback to the initial state pre deployment

  const getFirstEvent = (receipt: ContractTransactionReceipt, eventName: string) => {
    const events = ctx.getEvents(receipt, eventName);
    return events[0];
  };

  const shareRateFromEvent = (tokenRebasedEvent: LogDescription) => {
    const sharesRateBefore =
      (tokenRebasedEvent.args.preTotalEther * SHARE_RATE_PRECISION) / tokenRebasedEvent.args.preTotalShares;
    const sharesRateAfter =
      (tokenRebasedEvent.args.postTotalEther * SHARE_RATE_PRECISION) / tokenRebasedEvent.args.postTotalShares;
    return { sharesRateBefore, sharesRateAfter };
  };

  const roundToGwei = (value: bigint) => {
    return (value / ONE_GWEI) * ONE_GWEI;
  };

  const formerPositiveRebaseLimitWei = async () => {
    const { lido } = ctx.contracts;
    const internalEther = (await lido.getTotalPooledEther()) - (await lido.getExternalEther());

    return (FORMER_PRODUCTION_MAX_POSITIVE_TOKEN_REBASE * internalEther) / FORMER_REBASE_PRECISION_BASE;
  };

  const sharesToReachFormerPositiveRebaseLimit = async () => {
    const { lido } = ctx.contracts;
    const internalShares = (await lido.getTotalShares()) - (await lido.getExternalShares());

    // Derived from:
    // rebaseLimit = (postShareRate - preShareRate) / preShareRate
    return (
      (internalShares * FORMER_PRODUCTION_MAX_POSITIVE_TOKEN_REBASE) /
      (FORMER_REBASE_PRECISION_BASE + FORMER_PRODUCTION_MAX_POSITIVE_TOKEN_REBASE)
    );
  };

  function getWithdrawalParamsFromEvent(tx: ContractTransactionReceipt): {
    amountOfETHLocked: bigint;
    sharesBurntAmount: bigint;
    sharesToBurn: bigint;
  } {
    const withdrawalsFinalized = getFirstEvent(tx, "WithdrawalsFinalized")?.args;
    const amountOfETHLocked = withdrawalsFinalized?.amountOfETHLocked ?? 0n;
    const sharesToBurn = withdrawalsFinalized?.sharesToBurn ?? 0n;

    const sharesBurnt = getFirstEvent(tx, "SharesBurnt")?.args;
    const sharesBurntAmount = sharesBurnt?.sharesAmount ?? 0n;

    return { amountOfETHLocked, sharesBurntAmount, sharesToBurn };
  }

  const sharesRateFromEvent = (tx: ContractTransactionReceipt) => {
    const tokenRebasedEvent = getFirstEvent(tx, "TokenRebased");
    expect(tokenRebasedEvent.args.preTotalEther).to.be.greaterThanOrEqual(0);
    expect(tokenRebasedEvent.args.postTotalEther).to.be.greaterThanOrEqual(0);
    return [
      (tokenRebasedEvent.args.preTotalEther * SHARE_RATE_PRECISION) / tokenRebasedEvent.args.preTotalShares,
      (tokenRebasedEvent.args.postTotalEther * SHARE_RATE_PRECISION) / tokenRebasedEvent.args.postTotalShares,
    ];
  };

  async function readState() {
    const { lido, accountingOracle, elRewardsVault, withdrawalVault, burner, withdrawalQueue } = ctx.contracts;

    const lastProcessingRefSlot = await accountingOracle.getLastProcessingRefSlot();
    const totalELRewardsCollected = await lido.getTotalELRewardsCollected();
    const internalEther = (await lido.getTotalPooledEther()) - (await lido.getExternalEther());
    const internalShares = (await lido.getTotalShares()) - (await lido.getExternalShares());
    const lidoBalance = await ethers.provider.getBalance(lido);
    const elRewardsVaultBalance = await ethers.provider.getBalance(elRewardsVault);
    const withdrawalVaultBalance = await ethers.provider.getBalance(withdrawalVault);
    const burnerShares = await lido.sharesOf(burner);
    const bufferedEther = await lido.getBufferedEther();
    const depositsReserveTarget = await lido.getDepositsReserveTarget();
    const depositsReserve = await lido.getDepositsReserve();
    const withdrawalsReserve = await lido.getWithdrawalsReserve();
    const depositableEther = await lido.getDepositableEther();
    const unfinalizedStETH = await withdrawalQueue.unfinalizedStETH();

    return {
      lastProcessingRefSlot,
      totalELRewardsCollected,
      internalEther,
      internalShares,
      lidoBalance,
      elRewardsVaultBalance,
      withdrawalVaultBalance,
      burnerShares,
      bufferedEther,
      depositsReserveTarget,
      depositsReserve,
      withdrawalsReserve,
      depositableEther,
      unfinalizedStETH,
    };
  }

  async function expectStateChanges(
    beforeState: Awaited<ReturnType<typeof readState>>,
    expectedDelta: Partial<Awaited<ReturnType<typeof readState>>>,
  ) {
    const {
      lastProcessingRefSlot,
      totalELRewardsCollected,
      internalEther,
      internalShares,
      lidoBalance,
      elRewardsVaultBalance,
      withdrawalVaultBalance,
      burnerShares,
      bufferedEther,
      depositsReserveTarget,
      depositsReserve,
      withdrawalsReserve,
      depositableEther,
      unfinalizedStETH,
    } = await readState();

    expect(lastProcessingRefSlot).to.be.greaterThan(
      beforeState.lastProcessingRefSlot,
      "Last processing ref slot mismatch",
    );

    expect(totalELRewardsCollected).to.equal(
      beforeState.totalELRewardsCollected + (expectedDelta.totalELRewardsCollected ?? 0n),
      "Total EL rewards collected mismatch",
    );
    expect(internalEther).to.equal(
      beforeState.internalEther + (expectedDelta.internalEther ?? 0n),
      "Internal ether mismatch",
    );
    expect(lidoBalance).to.equal(beforeState.lidoBalance + (expectedDelta.lidoBalance ?? 0n), "Lido balance mismatch");
    expect(elRewardsVaultBalance).to.equal(
      beforeState.elRewardsVaultBalance + (expectedDelta.elRewardsVaultBalance ?? 0n),
      "El rewards vault balance mismatch",
    );
    expect(withdrawalVaultBalance).to.equal(
      beforeState.withdrawalVaultBalance + (expectedDelta.withdrawalVaultBalance ?? 0n),
      "Withdrawal vault balance mismatch",
    );
    expect(burnerShares).to.equal(
      beforeState.burnerShares + (expectedDelta.burnerShares ?? 0n),
      "Burner shares mismatch",
    );
    expect(internalShares).to.equal(
      beforeState.internalShares + (expectedDelta.internalShares ?? 0n),
      "Internal shares mismatch",
    );

    expect(depositsReserveTarget).to.equal(
      beforeState.depositsReserveTarget,
      "Deposits reserve target should not change during report processing",
    );
    const expectedDepositsReserve = bufferedEther < depositsReserveTarget ? bufferedEther : depositsReserveTarget;
    expect(depositsReserve).to.equal(
      expectedDepositsReserve,
      "Deposits reserve should be synced to min(buffered ether, deposits reserve target)",
    );
    expect(depositsReserve).to.be.lte(depositsReserveTarget, "Deposits reserve should not exceed target");
    expect(depositsReserve).to.be.lte(bufferedEther, "Deposits reserve should not exceed buffered ether");
    expect(depositableEther).to.equal(
      bufferedEther - withdrawalsReserve,
      "Depositable should equal buffered minus withdrawals reserve",
    );
    expect(withdrawalsReserve).to.be.lte(unfinalizedStETH, "Withdrawals reserve should not exceed demand");
    expect(withdrawalsReserve).to.be.lte(bufferedEther, "Withdrawals reserve should not exceed buffered ether");
  }

  async function expectTransferFeesEvents(
    reportTxReceipt: ContractTransactionReceipt,
    noRewards: boolean = false,
  ): Promise<bigint> {
    const { stakingRouter } = ctx.contracts;

    const { amountOfETHLocked } = getWithdrawalParamsFromEvent(reportTxReceipt);
    const hasWithdrawals = amountOfETHLocked !== 0n;

    const transferSharesEvents = ctx.getEvents(reportTxReceipt, "TransferShares");
    let expectedRewardsDistributionEventsCount = 0n;

    if (!noRewards) {
      const stakingModules = ctx.modules.all;
      expectedRewardsDistributionEventsCount = BigInt(stakingModules.length) + 2n; // +1 initial mint, +1 for the treasury
      for (const { id, type } of stakingModules) {
        if (
          type !== encodeBytes32String("community-onchain-v1") &&
          type !== encodeBytes32String("curated-onchain-v2")
        ) {
          continue;
        }
        // Each CSM or CMv2 sends its rewards to a fee distributor.
        if ((await stakingRouter.getModuleValidatorsBalance(id)) > 0) {
          expectedRewardsDistributionEventsCount += 1n;
        } else {
          // no reward transfer to modules with 0 validators balance
          expectedRewardsDistributionEventsCount -= 1n;
        }
      }
    }
    const expectedWithdrawalsTransferEventCount = hasWithdrawals ? 1n : 0n;
    expect(transferSharesEvents.length).to.equal(
      expectedWithdrawalsTransferEventCount + expectedRewardsDistributionEventsCount,
      "Expected transfer of shares to treasury, WQ and staking modules",
    );

    const mintedSharesSum = transferSharesEvents
      .slice(hasWithdrawals ? 1 : 0) // skip burner if withdrawals processed
      .filter(({ args }) => args.from === ZeroAddress) // only minted shares
      .reduce((acc, { args }) => acc + args.sharesValue, 0n);

    const tokenRebasedEvent = getFirstEvent(reportTxReceipt, "TokenRebased");
    expect(tokenRebasedEvent.args.sharesMintedAsFees).to.equal(mintedSharesSum);

    return mintedSharesSum;
  }

  // Ensure the whale can request a burn above the former production smoother limit,
  // including on scratch deployments where it starts without enough shares.
  async function ensureWhaleCanCoverFormerLimit() {
    const { lido, wstETH } = ctx.contracts;
    const requiredShares = (await sharesToReachFormerPositiveRebaseLimit()) + ether("10");
    const currentShares = await lido.sharesOf(wstETH);
    if (currentShares < requiredShares) {
      await removeStakingLimit(ctx);
      const internalShares = (await lido.getTotalShares()) - (await lido.getExternalShares());
      const sharesToMint = requiredShares - currentShares + internalShares / 100n;
      const etherToSubmit = (await lido.getPooledEthByShares(sharesToMint)) + ether("1");
      const wstEthSigner = await impersonate(wstETH.address, etherToSubmit + ether("1"));
      await lido.connect(wstEthSigner).submit(ZeroAddress, { value: etherToSubmit });
    }
  }

  it("Should revert with IncorrectTotalPendingBalance when reported pending exceeds funded pending + external cap", async () => {
    const { lido, oracleReportSanityChecker } = ctx.contracts;

    // Zero the external cap so pendingBalanceCap == fundedPendingBalance exactly.
    await updateOracleReportLimits(ctx, { externalPendingBalanceCapEth: 0n });

    // Align to the next frame before reading `depositedForCurrentReport`. This matches
    // the value Accounting.sol picks up for `_pre.depositedBalance` on real submission.
    await waitNextAvailableReportTime(ctx);

    const { clPendingBalanceAtLastReport, depositedForCurrentReport } = await lido.getBalanceStats();
    const fundedPendingWei = clPendingBalanceAtLastReport + depositedForCurrentReport;

    // Grow total CL by exactly 1 gwei, allocated entirely to pending. Validators stay flat:
    //   postCLBalance = preCLBalance + clDiff = preValidators + prePending + deposits + 1 gwei
    //   postCLPending = fundedPending + 1 gwei                             (from clPendingBalanceGwei)
    //   postCLValidators = postCLBalance - postCLPending = preValidators   (unchanged)
    // fundedPending + 1 gwei > pendingBalanceCap (== fundedPending), so the check reverts.
    const overshootWei = ONE_GWEI;
    const clDiffWei = depositedForCurrentReport + overshootWei;
    const postCLPendingGwei = (fundedPendingWei + overshootWei) / ONE_GWEI;

    await expect(
      report(ctx, {
        clDiff: clDiffWei,
        clPendingBalanceGwei: postCLPendingGwei,
        reportElVault: false,
        skipWithdrawals: true,
        waitNextReportTime: false,
      }),
    ).to.be.revertedWithCustomError(oracleReportSanityChecker, "IncorrectTotalPendingBalance");
  });

  it("Should revert when the annualized CL rebase exceeds the hard limit", async () => {
    const { lido, oracleReportSanityChecker } = ctx.contracts;

    // With both annual limits at zero, any positive accounting CL rebase is a hard failure.
    // Keep validators flat and put a one-gwei increase into pending so no module growth
    // check can shadow the aggregate classification.
    await updateOracleReportLimits(ctx, {
      annualCLRebaseIncreaseSoftBPLimit: 0n,
      annualCLRebaseIncreaseHardBPLimit: 0n,
      externalPendingBalanceCapEth: 65535n,
      consolidationEthAmountPerDayLimit: 100_000n,
      exitedEthAmountPerDayLimit: 100_000n,
    });

    await waitNextAvailableReportTime(ctx);

    const { clPendingBalanceAtLastReport, depositedForCurrentReport } = await lido.getBalanceStats();
    const fundedPendingWei = clPendingBalanceAtLastReport + depositedForCurrentReport;
    const clDiffWei = depositedForCurrentReport + ONE_GWEI;
    const postCLPendingGwei = (fundedPendingWei + ONE_GWEI) / ONE_GWEI;

    await expect(
      report(ctx, {
        clDiff: clDiffWei,
        clPendingBalanceGwei: postCLPendingGwei,
        reportElVault: false,
        skipWithdrawals: true,
        waitNextReportTime: false,
      }),
    ).to.be.revertedWithCustomError(oracleReportSanityChecker, "AnnualCLRebaseIncreaseAboveHardLimit");
  });

  it("Should revert with ExitedEthAmountPerDayLimitExceeded when newly exited validators exceed the exit + consolidation per-day limit", async () => {
    const { oracleReportSanityChecker, stakingRouter } = ctx.contracts;

    // The combined limit is `(exitedEthAmountPerDayLimit + consolidationEthAmountPerDayLimit) * 2 * 1e18`.
    // Setting both to zero makes the limit == 0, so any newly exited validator with a positive
    // exitedValidatorEthAmountLimit trips the check.
    await updateOracleReportLimits(ctx, {
      exitedEthAmountPerDayLimit: 0n,
      consolidationEthAmountPerDayLimit: 0n,
    });

    // Precondition: NOR must have at least one deposited-but-not-exited validator, otherwise
    // `stakingRouter.updateExitedValidatorsCountByStakingModule` reverts earlier and the test
    // fails with an unrelated error. On hoodi/mainnet forks this always holds; on scratch it
    // depends on whether operators have been seeded before this test runs.
    const norSummary = await stakingRouter.getStakingModuleSummary(NOR_MODULE_ID);
    expect(norSummary.totalDepositedValidators).to.be.greaterThan(
      norSummary.totalExitedValidators,
      "test requires NOR to have at least one non-exited deposited validator",
    );

    // `reportWithoutClActivation` reports pending unchanged (postPending == fundedPending) and
    // no validators balance growth, so `checkModuleAndCLBalancesChangeRates` passes. The exited
    // validators update is then validated by `checkExitedValidatorsCount`: one newly exited
    // validator against the zeroed combined per-day limit reverts.
    await expect(
      reportWithoutClActivation(ctx, {
        stakingModuleIdsWithNewlyExitedValidators: [NOR_MODULE_ID],
        numExitedValidatorsByStakingModule: [norSummary.totalExitedValidators + 1n],
        reportElVault: false,
        skipWithdrawals: true,
      }),
    ).to.be.revertedWithCustomError(oracleReportSanityChecker, "ExitedEthAmountPerDayLimitExceeded");
  });

  it("Should account correctly with no CL rebase", async () => {
    const beforeState = await readState();

    // Report
    const { reportTx } = await reportWithoutClActivation(ctx, { reportElVault: false });

    const reportTxReceipt = (await reportTx!.wait())!;
    const { amountOfETHLocked, sharesBurntAmount } = getWithdrawalParamsFromEvent(reportTxReceipt);

    await expectStateChanges(beforeState, {
      totalELRewardsCollected: 0n,
      internalEther: amountOfETHLocked * -1n,
      internalShares: sharesBurntAmount * -1n,
      lidoBalance: amountOfETHLocked * -1n,
    });

    const tokenRebasedEvent = ctx.getEvents(reportTxReceipt, "TokenRebased");
    const { sharesRateBefore, sharesRateAfter } = shareRateFromEvent(tokenRebasedEvent[0]);
    expect(sharesRateBefore).to.be.lessThanOrEqual(sharesRateAfter);
  });

  it("Should account correctly with non-zero deposits and withdrawals reserves", async () => {
    const { lido, withdrawalQueue } = ctx.contracts;
    const agent = await ctx.getSigner("agent");

    // WQ finalization is FIFO. Forks can start with live unfinalized requests,
    // so clear pre-existing queue items before creating the request under test.
    if ((await withdrawalQueue.getLastFinalizedRequestId()) !== (await withdrawalQueue.getLastRequestId())) {
      await finalizeWQViaElVault(ctx);
    }

    await lido.connect(agent).setDepositsReserveTarget(ether("10"));
    await lido.connect(agent).submit(ZeroAddress, { value: ether("90") });
    await lido.connect(agent).approve(withdrawalQueue, ether("5"));
    await withdrawalQueue.connect(agent).requestWithdrawals([ether("5")], agent.address);
    await reportWithoutClActivation(ctx, {
      reportElVault: false,
      reportBurner: false,
      skipWithdrawals: true,
      dryRun: false,
    });

    const beforeState = await readState();
    expect(beforeState.depositsReserveTarget).to.equal(ether("10"));
    expect(beforeState.depositsReserve).to.equal(ether("10"));
    expect(beforeState.withdrawalsReserve).to.be.gt(0n);
    const expectedWithdrawalsReserve =
      beforeState.unfinalizedStETH < beforeState.bufferedEther - beforeState.depositsReserve
        ? beforeState.unfinalizedStETH
        : beforeState.bufferedEther - beforeState.depositsReserve;
    expect(beforeState.withdrawalsReserve).to.equal(expectedWithdrawalsReserve);
    expect(beforeState.depositableEther).to.equal(beforeState.bufferedEther - beforeState.withdrawalsReserve);

    // Deferred target increase must not change effective reserves before report processing.
    const increasedTarget = beforeState.bufferedEther + ether("1000");
    await lido.connect(agent).setDepositsReserveTarget(increasedTarget);
    expect(await lido.getDepositsReserve()).to.equal(beforeState.depositsReserve);
    expect(await lido.getWithdrawalsReserve()).to.equal(beforeState.withdrawalsReserve);
    const beforeStateAfterTargetUpdate = await readState();
    expect(beforeStateAfterTargetUpdate.depositsReserveTarget).to.equal(increasedTarget);

    const requestTimestampMargin = (await ctx.contracts.oracleReportSanityChecker.getOracleReportLimits())
      .requestTimestampMargin;
    await advanceChainTime(requestTimestampMargin + 1n);

    await setWithdrawalVaultBalance(ctx, 0n);
    // The request must be older than the margin at the refSlot, as the sanity checker requires.
    await waitNextAvailableReportTime(ctx);
    const refSlot = (await ctx.contracts.hashConsensus.getCurrentFrame()).refSlot;

    const dryRunParams = {
      refSlot,
      waitNextReportTime: false,
      dryRun: true,
      reportElVault: false,
      reportWithdrawalsVault: false,
      reportBurner: false,
      excludeVaultsBalances: true,
    } as const;

    const dryRunBefore = await reportWithoutClActivation(ctx, dryRunParams);
    expect(dryRunBefore.data.withdrawalFinalizationBatches.length).to.be.gt(
      0,
      "Expected non-empty withdrawal finalization batches in dry-run report",
    );
    const [lockBefore] = await withdrawalQueue.prefinalize(
      dryRunBefore.data.withdrawalFinalizationBatches,
      dryRunBefore.data.simulatedShareRate,
    );
    expect(lockBefore).to.be.lte(beforeStateAfterTargetUpdate.withdrawalsReserve);

    const { reportTx } = await reportWithoutClActivation(ctx, { reportElVault: false, reportBurner: false });
    const reportTxReceipt = (await reportTx!.wait())!;
    const { amountOfETHLocked, sharesBurntAmount } = getWithdrawalParamsFromEvent(reportTxReceipt);

    await expectStateChanges(beforeStateAfterTargetUpdate, {
      totalELRewardsCollected: 0n,
      internalEther: amountOfETHLocked * -1n,
      internalShares: sharesBurntAmount * -1n,
      lidoBalance: amountOfETHLocked * -1n,
    });

    const afterState = await readState();
    expect(afterState.depositsReserveTarget).to.equal(increasedTarget);
    expect(afterState.depositsReserve).to.equal(afterState.bufferedEther);
    expect(afterState.withdrawalsReserve).to.equal(0n);
    expect(afterState.depositableEther).to.equal(afterState.bufferedEther);
  });

  it("Should account correctly with negative CL rebase", async () => {
    const { lido, oracleReportSanityChecker } = ctx.contracts;
    await updateOracleReportLimits(ctx, {
      clRebaseDecreaseSoftBPLimit: 100n,
      dailyCLRebaseDecreaseHardBPLimit: 500n,
      clRebaseDecreaseHardBPLimit: 500n,
    });
    const { clRebaseDecreaseSoftBPLimit } = await oracleReportSanityChecker.getOracleReportLimits();
    const { clValidatorsBalanceAtLastReport, clPendingBalanceAtLastReport } = await lido.getBalanceStats();
    const maxDecrease =
      ((clValidatorsBalanceAtLastReport + clPendingBalanceAtLastReport) * clRebaseDecreaseSoftBPLimit) /
      MAX_BASIS_POINTS;
    const CL_REBASE_AMOUNT = -roundToGwei(maxDecrease / 2n);

    const beforeState = await readState();

    // Report
    const { reportTx } = await reportWithoutClActivation(ctx, {
      effectiveClDiff: CL_REBASE_AMOUNT,
      reportElVault: false,
      skipWithdrawals: true,
    });
    const reportTxReceipt = (await reportTx!.wait())!;
    const { amountOfETHLocked, sharesBurntAmount } = getWithdrawalParamsFromEvent(reportTxReceipt);

    await expectStateChanges(beforeState, {
      totalELRewardsCollected: 0n,
      internalEther: amountOfETHLocked * -1n + CL_REBASE_AMOUNT,
      internalShares: sharesBurntAmount * -1n,
      lidoBalance: amountOfETHLocked * -1n,
    });

    const tokenRebasedEvent = ctx.getEvents(reportTxReceipt, "TokenRebased");
    const { sharesRateBefore, sharesRateAfter } = shareRateFromEvent(tokenRebasedEvent[0]);
    expect(sharesRateAfter).to.be.lessThan(sharesRateBefore);

    const ethDistributedEvent = ctx.getEvents(reportTxReceipt, "ETHDistributed");
    expect(ethDistributedEvent[0].args.preCLBalance).to.equal(
      ethDistributedEvent[0].args.postCLBalance - CL_REBASE_AMOUNT,
    );
  });

  it("Should account correctly with positive CL rebase close to the limits", async () => {
    const { lido, oracleReportSanityChecker } = ctx.contracts;

    // Exercise the existing fee-distribution checks with a non-empty CSM 0x02.
    await csm0x02EnsureValidatorsBalance(ctx);

    const { clPendingBalanceAtLastReport: carriedPendingBeforeSeed } = await lido.getBalanceStats();
    await seedProtocolPendingBaseline(ctx, NOR_MODULE_ID);

    const { annualCLRebaseIncreaseSoftBPLimit } = await oracleReportSanityChecker.getOracleReportLimits();
    const { clValidatorsBalanceAtLastReport, clPendingBalanceAtLastReport } = await lido.getBalanceStats();

    const { timeElapsed } = await getReportTimeElapsed(ctx);
    const activatedPendingBalance = clPendingBalanceAtLastReport - carriedPendingBeforeSeed;

    // `report()` submits the raw post-vs-pre CL delta. In this seeded scenario the
    // seeded pending baseline is activated inside the same report, while migrated
    // pending remains pending. The raw boundary is the aggregate soft increase
    // allowance on the post-activation validators base. The module budget uses
    // the hard limit, so it is not the binding bound here.
    let rebaseAmount =
      ((clValidatorsBalanceAtLastReport + activatedPendingBalance) * annualCLRebaseIncreaseSoftBPLimit * timeElapsed) /
      (365n * ONE_DAY) /
      MAX_BASIS_POINTS;
    rebaseAmount = roundToGwei(rebaseAmount);

    const beforeState = await readState();

    // Report
    const { reportTx } = (await report(ctx, {
      clDiff: rebaseAmount,
      clPendingBalanceGwei: carriedPendingBeforeSeed / ONE_GWEI,
      reportElVault: false,
    })) as {
      reportTx: TransactionResponse;
      extraDataTx: TransactionResponse;
    };

    const reportTxReceipt = (await reportTx.wait()) as ContractTransactionReceipt;
    const { amountOfETHLocked, sharesBurntAmount } = getWithdrawalParamsFromEvent(reportTxReceipt);

    const mintedSharesSum = await expectTransferFeesEvents(reportTxReceipt);

    await expectStateChanges(beforeState, {
      totalELRewardsCollected: 0n,
      internalEther: amountOfETHLocked * -1n + rebaseAmount,
      internalShares: sharesBurntAmount * -1n + mintedSharesSum,
      lidoBalance: amountOfETHLocked * -1n,
    });

    const [sharesRateBefore, sharesRateAfter] = sharesRateFromEvent(reportTxReceipt);
    expect(sharesRateAfter).to.be.greaterThan(sharesRateBefore, "Shares rate has not increased");

    const ethDistributedEvent = ctx.getEvents(reportTxReceipt, "ETHDistributed");
    expect(ethDistributedEvent[0].args.preCLBalance + rebaseAmount).to.equal(
      ethDistributedEvent[0].args.postCLBalance,
      "ETHDistributed: CL balance has not increased",
    );
  });

  it("Should account correctly if no EL rewards", async () => {
    const beforeState = await readState();

    const params = { reportElVault: false };
    const { reportTx } = (await reportWithoutClActivation(ctx, params)) as {
      reportTx: TransactionResponse;
      extraDataTx: TransactionResponse;
    };

    const reportTxReceipt = (await reportTx.wait()) as ContractTransactionReceipt;
    const { amountOfETHLocked, sharesBurntAmount } = getWithdrawalParamsFromEvent(reportTxReceipt);

    await expectStateChanges(beforeState, {
      totalELRewardsCollected: 0n,
      internalEther: amountOfETHLocked * -1n,
      internalShares: sharesBurntAmount * -1n,
      lidoBalance: amountOfETHLocked * -1n,
    });

    expect(ctx.getEvents(reportTxReceipt, "WithdrawalsReceived")).to.be.empty;
    expect(ctx.getEvents(reportTxReceipt, "ELRewardsReceived")).to.be.empty;
  });

  it("Should account correctly normal EL rewards", async () => {
    const { elRewardsVault } = ctx.contracts;

    await updateBalance(elRewardsVault.address, ether("1"));

    const elRewards = await ethers.provider.getBalance(elRewardsVault.address);
    expect(elRewards).to.be.greaterThan(0, "Expected EL vault to be non-empty");

    const beforeState = await readState();

    const params = { reportElVault: true };
    const { reportTx } = (await reportWithoutClActivation(ctx, params)) as {
      reportTx: TransactionResponse;
      extraDataTx: TransactionResponse;
    };

    const reportTxReceipt = (await reportTx.wait()) as ContractTransactionReceipt;
    const { amountOfETHLocked, sharesBurntAmount } = getWithdrawalParamsFromEvent(reportTxReceipt);

    await expectStateChanges(beforeState, {
      totalELRewardsCollected: elRewards,
      internalEther: amountOfETHLocked * -1n + elRewards,
      internalShares: sharesBurntAmount * -1n,
      lidoBalance: amountOfETHLocked * -1n + elRewards,
      elRewardsVaultBalance: elRewards * -1n,
    });

    const elRewardsReceivedEvent = getFirstEvent(reportTxReceipt, "ELRewardsReceived");
    expect(elRewardsReceivedEvent.args.amount).to.equal(elRewards);
  });

  it("Should collect EL rewards above the former positive-rebase limit in full", async () => {
    const { elRewardsVault } = ctx.contracts;

    // The outgoing production configuration allowed a 7.5 BP positive token rebase.
    // Use a larger balance to prove that the removed smoother no longer clips settlement.
    const formerLimit = await formerPositiveRebaseLimitWei();
    const elRewards = formerLimit + ether("10");
    await setBalance(elRewardsVault.address, elRewards);

    const beforeState = await readState();
    const { reportTx } = (await reportWithoutClActivation(ctx, { reportElVault: true })) as {
      reportTx: TransactionResponse;
      extraDataTx: TransactionResponse;
    };
    const reportTxReceipt = (await reportTx.wait()) as ContractTransactionReceipt;
    const { amountOfETHLocked, sharesBurntAmount } = getWithdrawalParamsFromEvent(reportTxReceipt);

    await expectStateChanges(beforeState, {
      totalELRewardsCollected: elRewards,
      internalEther: amountOfETHLocked * -1n + elRewards,
      internalShares: sharesBurntAmount * -1n,
      lidoBalance: amountOfETHLocked * -1n + elRewards,
      elRewardsVaultBalance: elRewards * -1n,
    });

    expect(await ethers.provider.getBalance(elRewardsVault)).to.equal(0n);
    expect(getFirstEvent(reportTxReceipt, "ELRewardsReceived").args.amount).to.equal(elRewards);
  });

  it("Should account correctly with no elRewards and no withdrawals accounted for", async () => {
    const beforeState = await readState();

    // Report
    const params = { reportElVault: false };
    const { reportTx } = (await reportWithoutClActivation(ctx, params)) as {
      reportTx: TransactionResponse;
      extraDataTx: TransactionResponse;
    };

    const reportTxReceipt = (await reportTx.wait()) as ContractTransactionReceipt;
    const { amountOfETHLocked, sharesBurntAmount } = getWithdrawalParamsFromEvent(reportTxReceipt);

    await expectStateChanges(beforeState, {
      internalEther: 0n - amountOfETHLocked,
      internalShares: 0n - sharesBurntAmount,
      lidoBalance: 0n - amountOfETHLocked,
    });

    expect(ctx.getEvents(reportTxReceipt, "WithdrawalsReceived")).to.be.empty;
    expect(ctx.getEvents(reportTxReceipt, "ELRewardsReceived")).to.be.empty;
  });

  it("Should settle the full reported Withdrawal Vault balance", async () => {
    // CL balances are reported in gwei. Keep the vault balance gwei-aligned so
    // subtracting it from CL and adding it back in the aggregate check is exactly neutral.
    const withdrawals = roundToGwei((await formerPositiveRebaseLimitWei()) + ether("10"));
    await setWithdrawalVaultBalance(ctx, withdrawals);

    const beforeState = await readState();

    const params = {
      reportElVault: false,
      reportWithdrawalsVault: true,
      reportBurner: false,
      skipWithdrawals: true,
    };
    const { reportTx } = (await reportWithoutClActivation(ctx, params)) as {
      reportTx: TransactionResponse;
      extraDataTx: TransactionResponse;
    };

    const reportTxReceipt = (await reportTx.wait()) as ContractTransactionReceipt;

    await expectStateChanges(beforeState, {
      lidoBalance: withdrawals,
      withdrawalVaultBalance: -withdrawals,
    });

    const withdrawalsReceivedEvent = getFirstEvent(reportTxReceipt, "WithdrawalsReceived");
    expect(withdrawalsReceivedEvent.args.amount).to.equal(withdrawals);
  });

  it("Should burn all shares requested above the former positive-rebase limit", async () => {
    const { lido, burner, wstETH: whale, accounting } = ctx.contracts;
    await ensureWhaleCanCoverFormerLimit();

    const formerLimit = await sharesToReachFormerPositiveRebaseLimit();
    const sharesToRequest = formerLimit + ether("10");
    expect(await lido.sharesOf(whale)).to.be.greaterThanOrEqual(sharesToRequest);
    const initialBurnerBalance = await lido.sharesOf(burner);

    const whaleSigner = await impersonate(whale, ether("1"));
    await lido.connect(whaleSigner).approve(burner, await lido.getPooledEthByShares(sharesToRequest));

    const coverShares = sharesToRequest / 3n;
    const noCoverShares = sharesToRequest - coverShares;

    const accountingSigner = await impersonate(accounting.address, ether("1"));
    await expect(burner.connect(accountingSigner).requestBurnShares(whale, noCoverShares))
      .to.emit(burner, "StETHBurnRequested")
      .withArgs(false, accountingSigner, await lido.getPooledEthByShares(noCoverShares), noCoverShares);

    await expect(burner.connect(accountingSigner).requestBurnSharesForCover(whale, coverShares))
      .to.emit(burner, "StETHBurnRequested")
      .withArgs(true, accountingSigner, await lido.getPooledEthByShares(coverShares), coverShares);

    expect(await lido.sharesOf(burner)).to.equal(sharesToRequest + initialBurnerBalance, "Burner shares mismatch");

    const stateBefore = await readState();

    // Report
    const { reportTx } = await reportWithoutClActivation(ctx, { reportElVault: false, skipWithdrawals: true });
    const reportTxReceipt = (await reportTx!.wait()) as ContractTransactionReceipt;

    const { sharesBurntAmount, sharesToBurn, amountOfETHLocked } = getWithdrawalParamsFromEvent(reportTxReceipt);

    await expectStateChanges(stateBefore, {
      internalShares: -1n * sharesBurntAmount,
      burnerShares: sharesToBurn - sharesBurntAmount,
      internalEther: -1n * amountOfETHLocked,
      lidoBalance: -1n * amountOfETHLocked,
    });

    const burntDueToWithdrawals = sharesToBurn - (await lido.sharesOf(burner)) + initialBurnerBalance;
    expect(burntDueToWithdrawals).to.be.greaterThanOrEqual(0);
    expect(sharesBurntAmount - burntDueToWithdrawals).to.equal(sharesToRequest, "SharesBurnt: sharesAmount mismatch");

    const [sharesRateBefore, sharesRateAfter] = sharesRateFromEvent(reportTxReceipt);
    expect(sharesRateAfter).to.be.greaterThan(sharesRateBefore, "Shares rate has not increased");
  });

  describe("Combined settlement", () => {
    // Finalization is FIFO. Forks can start with live requests, so finalize them first.
    beforeEach(async () => {
      const { withdrawalQueue } = ctx.contracts;
      if ((await withdrawalQueue.getLastFinalizedRequestId()) !== (await withdrawalQueue.getLastRequestId())) {
        await finalizeWQViaElVault(ctx);
      }
    });

    // The next reference slot can fall up to one slot before the current time, so wait one slot past the margin.
    const waitRequestTimestampMargin = async () => {
      const { requestTimestampMargin } = await ctx.contracts.oracleReportSanityChecker.getOracleReportLimits();
      const { secondsPerSlot } = await ctx.contracts.hashConsensus.getChainConfig();
      await advanceChainTime(requestTimestampMargin + secondsPerSlot + 1n);
    };

    // A stranger stakes and files withdrawal requests. Accounting's burn role moves the stranger's shares to the Burner.
    const requestWithdrawalsAndBurns = async ({
      requests,
      coverShares,
      nonCoverShares,
    }: {
      requests: bigint[];
      coverShares: bigint;
      nonCoverShares: bigint;
    }) => {
      const { lido, burner, withdrawalQueue, accounting } = ctx.contracts;
      const [, , , , , stranger] = await ethers.getSigners();
      const requested = requests.reduce((sum, amount) => sum + amount, 0n);
      const burnEther = await lido.getPooledEthByShares(coverShares + nonCoverShares);

      await removeStakingLimit(ctx);
      await setBalance(stranger.address, requested + burnEther + ether("2"));
      await lido.connect(stranger).submit(ZeroAddress, { value: requested + burnEther + ether("1") });
      await lido.connect(stranger).approve(withdrawalQueue, requested);
      await withdrawalQueue.connect(stranger).requestWithdrawals(requests, stranger);
      await lido.connect(stranger).approve(burner, burnEther);

      const accountingSigner = await impersonate(accounting.address, ether("1"));
      if (nonCoverShares > 0n) await burner.connect(accountingSigner).requestBurnShares(stranger, nonCoverShares);
      if (coverShares > 0n) await burner.connect(accountingSigner).requestBurnSharesForCover(stranger, coverShares);
    };

    const WITHDRAWAL_VAULT_BALANCE = ether("7");
    const EL_REWARDS = ether("3");
    const WITHDRAWAL_REQUEST = ether("1.5");
    const COVER_SHARES = ether("0.4");
    const NON_COVER_SHARES = ether("0.6");

    for (const [clRebase, effectiveClDiff] of [
      ["negative", -ether("0.001")],
      ["zero", 0n],
      ["positive", ether("0.001")],
    ] as const) {
      it(`Should settle both vaults, cover and non-cover burns and a withdrawal in one report with a ${clRebase} CL rebase`, async () => {
        const { elRewardsVault } = ctx.contracts;
        if (effectiveClDiff < 0n) {
          await updateOracleReportLimits(ctx, {
            clRebaseDecreaseSoftBPLimit: 100n,
            dailyCLRebaseDecreaseHardBPLimit: 500n,
            clRebaseDecreaseHardBPLimit: 500n,
          });
        }
        await requestWithdrawalsAndBurns({
          requests: [WITHDRAWAL_REQUEST],
          coverShares: COVER_SHARES,
          nonCoverShares: NON_COVER_SHARES,
        });
        await setWithdrawalVaultBalance(ctx, WITHDRAWAL_VAULT_BALANCE);
        await setBalance(elRewardsVault.address, EL_REWARDS);
        await waitRequestTimestampMargin();
        const beforeState = await readState();

        const { reportTx } = await reportWithoutClActivation(ctx, { effectiveClDiff });
        const reportTxReceipt = (await reportTx!.wait()) as ContractTransactionReceipt;
        const { amountOfETHLocked, sharesBurntAmount, sharesToBurn } = getWithdrawalParamsFromEvent(reportTxReceipt);
        // EL rewards pay no fee on a zero or negative CL rebase.
        const mintedShares = await expectTransferFeesEvents(reportTxReceipt, effectiveClDiff <= 0n);

        await expectStateChanges(beforeState, {
          totalELRewardsCollected: EL_REWARDS,
          internalEther: effectiveClDiff + EL_REWARDS - amountOfETHLocked,
          internalShares: mintedShares - sharesBurntAmount,
          lidoBalance: WITHDRAWAL_VAULT_BALANCE + EL_REWARDS - amountOfETHLocked,
          elRewardsVaultBalance: -EL_REWARDS,
          withdrawalVaultBalance: -WITHDRAWAL_VAULT_BALANCE,
          burnerShares: sharesToBurn - sharesBurntAmount,
        });
        expect(amountOfETHLocked).to.equal(WITHDRAWAL_REQUEST);
        expect(
          ctx.getEvents(reportTxReceipt, "StETHBurnt").map(({ args }) => [args.isCover, args.amountOfShares]),
        ).to.deep.equal([
          [true, COVER_SHARES],
          [false, NON_COVER_SHARES + sharesToBurn],
        ]);
      });
    }

    it("Should mint fees on the internal shares before it internalizes queued bad debt", async () => {
      const { stakingRouter, vaultHub } = ctx.contracts;
      const [, owner, nodeOperator] = await ethers.getSigners();
      await setupLidoForVaults(ctx);
      await upDefaultTierShareLimit(ctx, ether("1000"));
      const { stakingVault, badDebtShares } = await setupVaultWithBadDebt(ctx, owner, nodeOperator);
      await queueBadDebtInternalization(ctx, stakingVault, badDebtShares);
      const queuedBadDebt = await vaultHub.badDebtToInternalize();
      const clRewards = ether("0.001");
      const beforeState = await readState();

      const { reportTx } = await reportWithoutClActivation(ctx, { effectiveClDiff: clRewards, reportElVault: false });
      const reportTxReceipt = (await reportTx!.wait()) as ContractTransactionReceipt;
      const mintedShares = await expectTransferFeesEvents(reportTxReceipt);

      await expectStateChanges(beforeState, {
        internalEther: clRewards,
        internalShares: mintedShares + queuedBadDebt,
      });
      // AccountingOracle stores the module balances before Accounting mints the fees, so read the fee at the report block.
      const { totalFee, precisionPoints } = await stakingRouter.getStakingRewardsDistribution({
        blockTag: reportTxReceipt.blockNumber,
      });
      const feeEther = (clRewards * totalFee) / precisionPoints;
      expect(mintedShares).to.equal(
        (feeEther * beforeState.internalShares) / (beforeState.internalEther + clRewards - feeEther),
      );
    });

    it("Should carry vault inflows, Burner requests and withdrawal requests that arrive after the reference slot to the next report", async () => {
      const { burner, elRewardsVault, withdrawalQueue } = ctx.contracts;
      const withdrawals = ether("10");
      const lateWithdrawals = ether("3");
      const elRewards = ether("4");
      const lateElRewards = ether("2");
      const nonCoverShares = ether("0.5");
      const lateCoverShares = ether("0.3");

      await requestWithdrawalsAndBurns({ requests: [ether("1")], coverShares: 0n, nonCoverShares });
      await setWithdrawalVaultBalance(ctx, withdrawals);
      await setBalance(elRewardsVault.address, elRewards);
      await waitRequestTimestampMargin();
      const { data } = await reportWithoutClActivation(ctx, { dryRun: true });

      // Ether, a cover burn and a withdrawal request arrive after the reference slot.
      await requestWithdrawalsAndBurns({ requests: [ether("2")], coverShares: lateCoverShares, nonCoverShares: 0n });
      await setWithdrawalVaultBalance(ctx, withdrawals + lateWithdrawals);
      await setBalance(elRewardsVault.address, elRewards + lateElRewards);
      const lateRequestId = await withdrawalQueue.getLastRequestId();

      const beforeState = await readState();
      const { reportTx } = await submitReportDataWithConsensusAndEmptyExtraData(ctx, data);
      const reported = getWithdrawalParamsFromEvent((await reportTx.wait()) as ContractTransactionReceipt);

      await expectStateChanges(beforeState, {
        totalELRewardsCollected: elRewards,
        internalEther: elRewards - reported.amountOfETHLocked,
        internalShares: -reported.sharesBurntAmount,
        lidoBalance: withdrawals + elRewards - reported.amountOfETHLocked,
        elRewardsVaultBalance: -elRewards,
        withdrawalVaultBalance: -withdrawals,
        burnerShares: reported.sharesToBurn - reported.sharesBurntAmount,
      });
      expect(reported.sharesBurntAmount).to.equal(nonCoverShares + reported.sharesToBurn);
      // Cover requests burn first, so the late cover burn takes the place of a reported non-cover share.
      expect(await burner.getSharesRequestedToBurn()).to.deep.equal([0n, lateCoverShares]);
      expect(await withdrawalQueue.getLastFinalizedRequestId()).to.equal(lateRequestId - 1n);

      const nextState = await readState();
      const { reportTx: nextReportTx } = await reportWithoutClActivation(ctx);
      const next = getWithdrawalParamsFromEvent((await nextReportTx!.wait()) as ContractTransactionReceipt);

      await expectStateChanges(nextState, {
        totalELRewardsCollected: lateElRewards,
        internalEther: lateElRewards - next.amountOfETHLocked,
        internalShares: -next.sharesBurntAmount,
        lidoBalance: lateWithdrawals + lateElRewards - next.amountOfETHLocked,
        elRewardsVaultBalance: -lateElRewards,
        withdrawalVaultBalance: -lateWithdrawals,
        burnerShares: next.sharesToBurn - next.sharesBurntAmount,
      });
      expect(next.sharesBurntAmount).to.equal(lateCoverShares + next.sharesToBurn);
      expect(await withdrawalQueue.getLastFinalizedRequestId()).to.equal(lateRequestId);
    });
  });
});
