import { expect } from "chai";
import { ethers } from "hardhat";

import { anyValue } from "@nomicfoundation/hardhat-chai-matchers/withArgs";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import {
  HashConsensus,
  TriggerableWithdrawalsBus,
  TriggerableWithdrawalsGateway,
  WithdrawalsOracle,
  WithdrawalVault,
} from "typechain-types";

import { ether, impersonate, readWithdrawalRequests } from "lib";
import { randomValidatorPubkey } from "lib/pdg";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import {
  cmv2EnsureDepositedOperatorKeys,
  cmv2SuiteEnabled,
  drainWithdrawalRequestsQueue,
  ensureHashConsensusInitialEpoch,
  ensureOracleCommitteeMembers,
  ensureRoleFromAgent,
  fixedTriggerableWithdrawalsLimit,
  getCMv2ModuleId,
  norEnsureDepositedOperatorKeys,
  reachConsensus,
  setTriggerableWithdrawalsConsumerLimits,
  updateOracleReportLimits,
  waitNextAvailableReportTime,
} from "lib/protocol/helpers";
import { NOR_MODULE_ID, SDVT_MODULE_ID } from "lib/protocol/helpers/staking-module";
import { LoadedContract } from "lib/protocol/types";

import { encodeEIP7002Payload } from "test/0.8.9/withdrawalVault/eip7002Mock";
import { calcWithdrawalsOracleReportDataHash, encodeWithdrawalRequests, WithdrawalRequest } from "test/deploy";
import { Snapshot } from "test/suite";

const GWEI_PER_ETH = 10n ** 9n;
const MAX_PWR_AMOUNT_GWEI = 2016n * GWEI_PER_ETH;

/** The WithdrawalsOracle version that publishes its reports to the bus (LIP-38) */
const WITHDRAWALS_ORACLE_BUS_CONTRACT_VERSION = 4n;

/**
 * Oracle withdrawals flow of LIP-38 on the deployed protocol:
 * WithdrawalsOracle -> TriggerableWithdrawalsBus -> TriggerableWithdrawalsGateway -> WithdrawalVault -> EIP-7002.
 * The bus tests publish as the impersonated oracle; the report tests go through the oracle's consensus.
 */
describe("Integration: TriggerableWithdrawalsBus flow", () => {
  let ctx: ProtocolContext;

  let bus: TriggerableWithdrawalsBus;
  let gateway: TriggerableWithdrawalsGateway;
  let withdrawalVault: WithdrawalVault;

  let oracle: HardhatEthersSigner;
  let executor: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  let globalSnapshot: string;
  let testSnapshot: string;

  before(async () => {
    ctx = await getProtocolContext();
    globalSnapshot = await Snapshot.take();

    bus = ctx.contracts.triggerableWithdrawalsBus;
    gateway = ctx.contracts.triggerableWithdrawalsGateway;
    withdrawalVault = ctx.contracts.withdrawalVault;

    [, executor, stranger] = await ethers.getSigners();
    oracle = await impersonate(await ctx.contracts.withdrawalsOracle.getAddress(), ether("10"));
  });

  beforeEach(async () => {
    testSnapshot = await Snapshot.take();
    await drainWithdrawalRequestsQueue();
  });

  afterEach(async () => await Snapshot.restore(testSnapshot));

  after(async () => await Snapshot.restore(globalSnapshot));

  const fullWithdrawal = () => ({ amount: 0n, pubkey: randomValidatorPubkey() });
  const partialWithdrawal = (amount: bigint) => ({ amount, pubkey: randomValidatorPubkey() });

  /** Processes anything queued before a test, so the test sees only its own intents. */
  const processQueued = async () => {
    const queued = await bus.unprocessedIntentsCount();
    if (queued === 0n) return;

    const fee = await withdrawalVault.getWithdrawalRequestFee();
    await bus.connect(executor).processWithdrawalIntents(queued, executor.address, { value: fee * queued });
    await drainWithdrawalRequestsQueue();
  };

  it("is wired into the protocol", async () => {
    expect(await ctx.contracts.locator.triggerableWithdrawalsBus()).to.equal(await bus.getAddress());
    expect(await bus.LOCATOR()).to.equal(await ctx.contracts.locator.getAddress());
    expect(await withdrawalVault.TRIGGERABLE_WITHDRAWALS_GATEWAY()).to.equal(await gateway.getAddress());

    // The bus is a gateway consumer: both quotas are enabled, and a max partial withdrawal fits the PWR one
    const { pwrLimit, fwrLimit } = await gateway.getConsumerLimitsFullInfo(await bus.getAddress());
    expect(pwrLimit.maxLimit).to.be.gte(MAX_PWR_AMOUNT_GWEI);
    expect(fwrLimit.maxLimit).to.be.gt(0n);

    const publisherRole = await bus.ADD_WITHDRAWAL_INTENTS_ROLE();
    expect(await bus.getRoleMemberCount(publisherRole)).to.equal(1);
    expect(await bus.hasRole(publisherRole, oracle.address)).to.be.true;

    expect(await bus.getRoleMemberCount(await bus.CLEAR_WITHDRAWAL_INTENTS_ROLE())).to.equal(0);
  });

  it("accepts intents only from the oracle", async () => {
    await expect(bus.connect(stranger).addWithdrawalIntents([fullWithdrawal()]))
      .to.be.revertedWithCustomError(bus, "AccessControlUnauthorizedAccount")
      .withArgs(stranger.address, await bus.ADD_WITHDRAWAL_INTENTS_ROLE());
  });

  it("queues the oracle's intents and executes them as EIP-7002 requests", async () => {
    await processQueued();

    const intents = [
      fullWithdrawal(),
      partialWithdrawal(2n * GWEI_PER_ETH),
      partialWithdrawal(32n * GWEI_PER_ETH + 1n),
    ];

    await expect(bus.connect(oracle).addWithdrawalIntents(intents))
      .to.emit(bus, "WithdrawalIntentsAdded")
      .withArgs(anyValue, intents.length);
    expect(await bus.unprocessedIntentsCount()).to.equal(intents.length);

    const fee = await withdrawalVault.getWithdrawalRequestFee();
    const totalFee = fee * BigInt(intents.length);
    const tx = bus.connect(executor).processWithdrawalIntents(intents.length, ethers.ZeroAddress, {
      value: totalFee + ether("0.01"),
    });

    await expect(tx).to.emit(bus, "WithdrawalIntentsProcessed").withArgs(anyValue, intents.length);
    // The bus is the consumer: two partial withdrawals by their amounts, one full withdrawal
    await expect(tx)
      .to.emit(gateway, "WithdrawalsTriggered")
      .withArgs(await bus.getAddress(), 2, 34n * GWEI_PER_ETH + 1n, 1);
    for (const intent of intents) {
      await expect(tx)
        .to.emit(withdrawalVault, "WithdrawalRequestAdded")
        .withArgs(encodeEIP7002Payload(intent.pubkey, intent.amount));
    }
    // The excess fee is refunded to the caller
    await expect(tx).to.changeEtherBalance(executor, -totalFee);

    expect(await bus.unprocessedIntentsCount()).to.equal(0);

    const vaultAddress = (await withdrawalVault.getAddress()).toLowerCase();
    const requests = await readWithdrawalRequests();
    expect(
      requests.map(({ address, pubkey, amount }) => ({ address: address.toLowerCase(), pubkey, amount })),
    ).to.deep.equal(intents.map(({ pubkey, amount }) => ({ address: vaultAddress, pubkey, amount })));
  });

  it("processes exactly the requested count", async () => {
    await processQueued();
    await bus.connect(oracle).addWithdrawalIntents([fullWithdrawal(), fullWithdrawal()]);
    const fee = await withdrawalVault.getWithdrawalRequestFee();

    await expect(bus.connect(executor).processWithdrawalIntents(3, executor.address, { value: fee * 3n }))
      .to.be.revertedWithCustomError(bus, "InsufficientWithdrawalIntents")
      .withArgs(3, 2);

    expect(await bus.unprocessedIntentsCount()).to.equal(2);
  });

  it("keeps the head of the queue until its quota allows it, holding back the intents behind it", async () => {
    await processQueued();
    await setTriggerableWithdrawalsConsumerLimits(
      ctx,
      await bus.getAddress(),
      fixedTriggerableWithdrawalsLimit(MAX_PWR_AMOUNT_GWEI),
      fixedTriggerableWithdrawalsLimit(1n),
    );

    const intents = [fullWithdrawal(), fullWithdrawal(), partialWithdrawal(GWEI_PER_ETH)];
    await bus.connect(oracle).addWithdrawalIntents(intents);
    const fee = await withdrawalVault.getWithdrawalRequestFee();

    await expect(bus.connect(executor).processWithdrawalIntents(2, executor.address, { value: fee * 2n }))
      .to.be.revertedWithCustomError(gateway, "FwrLimitExceeded")
      .withArgs(2, 1);
    expect(await bus.unprocessedIntentsCount()).to.equal(3);

    await expect(bus.connect(executor).processWithdrawalIntents(1, executor.address, { value: fee }))
      .to.emit(gateway, "WithdrawalsTriggered")
      .withArgs(await bus.getAddress(), 0, 0, 1);

    // The PWR quota is full, but the partial withdrawal waits behind a full withdrawal with no FWR quota left
    await expect(bus.connect(executor).processWithdrawalIntents(2, executor.address, { value: fee * 2n }))
      .to.be.revertedWithCustomError(gateway, "FwrLimitExceeded")
      .withArgs(1, 0);

    expect(await bus.unprocessedIntentsCount()).to.equal(2);
    expect((await bus.getWithdrawalIntents(0, 1))[0].pubkey).to.equal(intents[1].pubkey);
  });

  it("lets the DAO drop the whole queue", async () => {
    await bus.connect(oracle).addWithdrawalIntents([fullWithdrawal(), partialWithdrawal(GWEI_PER_ETH)]);
    const queued = await bus.unprocessedIntentsCount();

    const agent = await ctx.getSigner("agent");
    const clearRole = await bus.CLEAR_WITHDRAWAL_INTENTS_ROLE();
    await bus.connect(agent).grantRole(clearRole, agent.address);

    await expect(bus.connect(agent).clearWithdrawalIntents()).to.emit(bus, "WithdrawalIntentsCleared").withArgs(queued);

    await bus.connect(agent).revokeRole(clearRole, agent.address);

    expect(await bus.unprocessedIntentsCount()).to.equal(0);
    expect(await readWithdrawalRequests()).to.deep.equal([]);

    // New intents are processed as usual
    const intent = fullWithdrawal();
    await bus.connect(oracle).addWithdrawalIntents([intent]);
    const fee = await withdrawalVault.getWithdrawalRequestFee();

    await expect(bus.connect(executor).processWithdrawalIntents(1, executor.address, { value: fee }))
      .to.emit(withdrawalVault, "WithdrawalRequestAdded")
      .withArgs(encodeEIP7002Payload(intent.pubkey, intent.amount));
  });

  describe("WithdrawalsOracle reports", () => {
    let withdrawalsOracle: LoadedContract<WithdrawalsOracle>;
    let withdrawalsOracleConsensus: HashConsensus;

    before(async function () {
      withdrawalsOracle = ctx.contracts.withdrawalsOracle;
      // On a fork the live WithdrawalsOracle does not publish to the bus until the vote upgrades it
      if ((await withdrawalsOracle.getContractVersion()) < WITHDRAWALS_ORACLE_BUS_CONTRACT_VERSION) this.skip();

      withdrawalsOracleConsensus = await ethers.getContractAt(
        "HashConsensus",
        await withdrawalsOracle.getConsensusContract(),
      );
      await ensureHashConsensusInitialEpoch(ctx, withdrawalsOracleConsensus);
      await ensureOracleCommitteeMembers(ctx, 5n, 4n, withdrawalsOracleConsensus);

      // The scratch deploy leaves the WithdrawalsOracle paused
      if (await withdrawalsOracle.isPaused()) {
        const agent = await ctx.getSigner("agent");
        await ensureRoleFromAgent(ctx, withdrawalsOracle, await withdrawalsOracle.RESUME_ROLE(), agent);
        await withdrawalsOracle.connect(agent).resume();
      }
    });

    const moduleById = (moduleId: number) =>
      BigInt(moduleId) === NOR_MODULE_ID ? ctx.contracts.nor : ctx.contracts.sdvt;

    const pubkeyOf = async ({ moduleId, nodeOpId, keyIndex }: WithdrawalRequest) =>
      (await moduleById(moduleId).getSigningKey(nodeOpId, keyIndex)).key;

    /** Reaches consensus on a report of `requests` at the start of the next frame, then submits it. */
    const submitReport = async (requests: WithdrawalRequest[]) => {
      // A new frame is not processed yet and leaves the whole frame before the processing deadline:
      // on a fork a large report reads its keys from the remote node and takes minutes
      const { reportRefSlot: refSlot } = await waitNextAvailableReportTime(ctx, withdrawalsOracleConsensus);

      const report = {
        consensusVersion: await withdrawalsOracle.getConsensusVersion(),
        refSlot,
        requestsCount: requests.length,
        data: encodeWithdrawalRequests(requests),
      };
      const submitter = await reachConsensus(
        ctx,
        { refSlot, reportHash: calcWithdrawalsOracleReportDataHash(report), consensusVersion: report.consensusVersion },
        withdrawalsOracleConsensus,
      );

      return withdrawalsOracle
        .connect(submitter)
        .submitReportData(report, await withdrawalsOracle.getContractVersion());
    };

    it("queues a consensus report in its order, and the bus executes it as EIP-7002 requests", async () => {
      await processQueued();

      // The WithdrawalsOracle accepts only deposited keys
      const norKeys = await norEnsureDepositedOperatorKeys(ctx, ctx.contracts.nor, NOR_MODULE_ID, 2n);
      const sdvtKeys = await norEnsureDepositedOperatorKeys(ctx, ctx.contracts.sdvt, SDVT_MODULE_ID, 1n, {
        name: "bus-flow-sdvt",
      });

      // NOR, SDVT, NOR: the report order is kept across modules
      const requests: WithdrawalRequest[] = [
        { moduleId: Number(NOR_MODULE_ID), nodeOpId: norKeys.operatorId, keyIndex: norKeys.keyIndices[0], amount: 0n },
        {
          moduleId: Number(SDVT_MODULE_ID),
          nodeOpId: sdvtKeys.operatorId,
          keyIndex: sdvtKeys.keyIndices[0],
          amount: 0n,
        },
        { moduleId: Number(NOR_MODULE_ID), nodeOpId: norKeys.operatorId, keyIndex: norKeys.keyIndices[1], amount: 0n },
      ];
      const pubkeys = await Promise.all(requests.map(pubkeyOf));

      const tx = submitReport(requests);
      for (const [i, { moduleId, nodeOpId, keyIndex }] of requests.entries()) {
        await expect(tx)
          .to.emit(withdrawalsOracle, "WithdrawalRequested")
          .withArgs(moduleId, nodeOpId, keyIndex, pubkeys[i], 0);
      }
      await expect(tx).to.emit(bus, "WithdrawalIntentsAdded").withArgs(anyValue, requests.length);

      // The WithdrawalsOracle reads every pubkey from its module and keeps the report order
      const queued = await bus.getWithdrawalIntents(0, requests.length);
      expect(queued.map(({ amount, pubkey }) => ({ amount, pubkey }))).to.deep.equal(
        pubkeys.map((pubkey) => ({ amount: 0n, pubkey })),
      );

      const fee = await withdrawalVault.getWithdrawalRequestFee();
      await bus
        .connect(executor)
        .processWithdrawalIntents(requests.length, executor.address, { value: fee * BigInt(requests.length) });

      const vaultAddress = (await withdrawalVault.getAddress()).toLowerCase();
      const executed = await readWithdrawalRequests();
      expect(
        executed.map(({ address, pubkey, amount }) => ({ address: address.toLowerCase(), pubkey, amount })),
      ).to.deep.equal(pubkeys.map((pubkey) => ({ address: vaultAddress, pubkey, amount: 0n })));
    });

    it("rejects a partial withdrawal for a module without partial withdrawals", async () => {
      const { operatorId, keyIndices } = await norEnsureDepositedOperatorKeys(
        ctx,
        ctx.contracts.nor,
        NOR_MODULE_ID,
        1n,
      );
      const request = {
        moduleId: Number(NOR_MODULE_ID),
        nodeOpId: operatorId,
        keyIndex: keyIndices[0],
        amount: GWEI_PER_ETH,
      };

      await expect(submitReport([request]))
        .to.be.revertedWithCustomError(withdrawalsOracle, "PartialWithdrawalsNotAllowed")
        .withArgs(NOR_MODULE_ID);
    });

    it("carries a partial withdrawal of a CMv2 validator to EIP-7002", async function () {
      if (!cmv2SuiteEnabled(ctx, "the CMv2 partial withdrawal report")) this.skip();
      await processQueued();

      const moduleId = getCMv2ModuleId(ctx);
      const { operatorId, keyIndices, pubkeys } = await cmv2EnsureDepositedOperatorKeys(ctx, 1n, {
        name: "bus-flow-pwr",
      });
      const amount = GWEI_PER_ETH;

      await expect(
        submitReport([{ moduleId: Number(moduleId), nodeOpId: operatorId, keyIndex: keyIndices[0], amount }]),
      )
        .to.emit(withdrawalsOracle, "WithdrawalRequested")
        .withArgs(moduleId, operatorId, keyIndices[0], pubkeys[0], amount);

      const fee = await withdrawalVault.getWithdrawalRequestFee();
      await expect(bus.connect(executor).processWithdrawalIntents(1, executor.address, { value: fee }))
        .to.emit(withdrawalVault, "WithdrawalRequestAdded")
        .withArgs(encodeEIP7002Payload(pubkeys[0], amount));
    });

    it("takes a report of MAX_REQUESTS_PER_REPORT full withdrawals of distinct keys", async () => {
      await processQueued();
      const { nor, oracleReportSanityChecker } = ctx.contracts;
      const maxRequests = await withdrawalsOracle.MAX_REQUESTS_PER_REPORT();

      // With the LIP-38 sanity limit a report of WC 0x01 full withdrawals holds fewer records than the cap,
      // which only PWRs reach. Raise the limit to load the cap with NOR keys: NOR returns the signature
      // together with the key, so these are the costliest records.
      const limits = await oracleReportSanityChecker.getOracleReportLimits();
      const exitBalanceEth = maxRequests * limits.maxEffectiveBalanceWeightWCType01;
      if (limits.maxBalanceExitRequestedPerReportInEth < exitBalanceEth) {
        await updateOracleReportLimits(ctx, { maxBalanceExitRequestedPerReportInEth: exitBalanceEth });
      }

      // Distinct deposited keys spread over the operators, so the WithdrawalsOracle reads every key and
      // most operator summaries cold, as in a real report
      const operatorIds: bigint[] = [];
      for (let operatorId = 0n; operatorId < (await nor.getNodeOperatorsCount()); ++operatorId) {
        if (await nor.getNodeOperatorIsActive(operatorId)) operatorIds.push(operatorId);
      }
      const keysPerOperator = (maxRequests + BigInt(operatorIds.length) - 1n) / BigInt(operatorIds.length);

      const requests: WithdrawalRequest[] = [];
      const usedOperatorIds: bigint[] = [];
      for (const operatorId of operatorIds) {
        const { totalDepositedValidators } = await nor.getNodeOperator(operatorId, false);
        const keysCount = totalDepositedValidators < keysPerOperator ? totalDepositedValidators : keysPerOperator;
        if (keysCount > 0n) usedOperatorIds.push(operatorId);
        for (let keyIndex = 0n; keyIndex < keysCount && requests.length < maxRequests; ++keyIndex) {
          requests.push({ moduleId: Number(NOR_MODULE_ID), nodeOpId: operatorId, keyIndex, amount: 0n });
        }
      }
      // Too few deposited keys on the existing operators: deposit the rest to another operator
      if (BigInt(requests.length) < maxRequests) {
        const { operatorId, keyIndices } = await norEnsureDepositedOperatorKeys(
          ctx,
          nor,
          NOR_MODULE_ID,
          maxRequests - BigInt(requests.length),
          { excludeOperatorIds: usedOperatorIds },
        );
        for (const keyIndex of keyIndices) {
          requests.push({ moduleId: Number(NOR_MODULE_ID), nodeOpId: operatorId, keyIndex, amount: 0n });
        }
      }
      expect(BigInt(requests.length)).to.equal(maxRequests);

      const tx = await submitReport(requests);
      const receipt = await tx.wait();

      await expect(tx).to.emit(bus, "WithdrawalIntentsAdded").withArgs(anyValue, maxRequests);
      expect(await bus.unprocessedIntentsCount()).to.equal(maxRequests);

      // The node runs Prague gas rules: every intent writes new bus slots at 22,100 gas each, and the
      // EIP-7825 cap of 16,777,216 does not apply. The numbers are for comparison with other gas rules.
      console.log(`\n  WithdrawalsOracle submitReportData with ${maxRequests} NOR full withdrawals:`);
      console.log(`    Total gas:  ${Number(receipt!.gasUsed).toLocaleString()}`);
      console.log(`    Per record: ${Number(receipt!.gasUsed / maxRequests).toLocaleString()}`);
    });
  });
});
