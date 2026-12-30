import { expect } from "chai";
import { concat, randomBytes, ZeroAddress } from "ethers";
import { ethers } from "hardhat";
import { readUpgradeParameters } from "scripts/utils/upgrade";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { setBalance } from "@nomicfoundation/hardhat-network-helpers";

import { ICircuitBreaker, TriggerableWithdrawalsGateway, WithdrawalVault } from "typechain-types";

import {
  ether,
  getAddress,
  impersonate,
  loadContract,
  readNetworkState,
  readWithdrawalRequests,
  Sk,
  toBool,
} from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { report } from "lib/protocol/helpers";

import { encodeEIP7002Payload } from "test/0.8.9/withdrawalVault/eip7002Mock";
import { Snapshot } from "test/suite";

import { getCommittee } from "./pq/setup";

const GWEI_PER_ETH = 10n ** 9n;

// After Izar a request names a validator by 8 zero bytes and its 40-byte leanXMSS public key
const leanXMSSPubkey = () => concat([new Uint8Array(8), randomBytes(40)]);
const blsPubkey = () => concat(["0x80", randomBytes(47)]);

const fullWithdrawal = (pubkey: string) => ({ amount: 0n, pubkey });
const partialWithdrawal = (pubkey: string, eth: bigint) => ({ amount: eth * GWEI_PER_ETH, pubkey });

describe("Integration: TriggerableWithdrawalsGateway of the Curated Module Committee", () => {
  let ctx: ProtocolContext;
  let globalSnapshot: string;
  let testSnapshot: string;

  let gateway: TriggerableWithdrawalsGateway;
  let withdrawalVault: WithdrawalVault;
  let circuitBreaker: ICircuitBreaker;
  let committee: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;
  let fee: bigint;

  const currentLimits = async () => {
    const { pwrLimit, fwrLimit } = await gateway.getConsumerLimitsFullInfo(committee);
    return { pwr: pwrLimit.currentLimit, fwr: fwrLimit.currentLimit };
  };

  before(async function () {
    ctx = await getProtocolContext();
    withdrawalVault = ctx.contracts.withdrawalVault;
    if ((await withdrawalVault.getContractVersion()) < 5n) return this.skip();

    globalSnapshot = await Snapshot.take();
    gateway = ctx.contracts.triggerableWithdrawalsGateway;
    circuitBreaker = await loadContract<ICircuitBreaker>(
      "ICircuitBreaker",
      getAddress(Sk.circuitBreaker, readNetworkState()),
    );
    committee = await impersonate(await getCommittee(ctx), ether("10"));
    [stranger] = await ethers.getSigners();
  });

  after(async () => {
    if (globalSnapshot) await Snapshot.restore(globalSnapshot);
  });

  beforeEach(async () => {
    testSnapshot = await Snapshot.take();
    // The requests of other suites
    while ((await readWithdrawalRequests()).length > 0) {
      /* empty */
    }
    fee = await withdrawalVault.getWithdrawalRequestFee();
  });

  afterEach(async () => await Snapshot.restore(testSnapshot));

  it("gives every role to exactly its holders", async () => {
    const agent = (await ctx.getSigner("agent")).address;
    // Scratch deployments have no ResealManager
    const resealManagers = ctx.isScratch ? [] : [getAddress(Sk.resealManager, readNetworkState())];
    const expectHolders = async (role: string, holders: string[]) =>
      expect([...(await gateway.getRoleMembers(role))], role).to.have.members(holders);

    await expectHolders(await gateway.DEFAULT_ADMIN_ROLE(), [agent]);
    await expectHolders(await gateway.TW_EXIT_LIMIT_MANAGER_ROLE(), [agent]);
    await expectHolders(await gateway.PAUSE_ROLE(), [await circuitBreaker.getAddress(), ...resealManagers]);
    await expectHolders(await gateway.RESUME_ROLE(), resealManagers);
  });

  it("has the configured limits for the committee and none for the previous callers", async function () {
    const { pwrLimit, fwrLimit } = await gateway.getConsumerLimitsFullInfo(committee);
    const vebLimits = await gateway.getConsumerLimitsFullInfo(ctx.contracts.validatorsExitBusOracle);
    expect(vebLimits.pwrLimit.maxLimit).to.equal(0n);
    expect(vebLimits.fwrLimit.maxLimit).to.equal(0n);

    // On a plain fork the DAO can have changed them since the deployment
    if (!ctx.isScratch && !toBool(process.env.UPGRADE)) return;

    const { committeeLimits } = ctx.isScratch
      ? readNetworkState()[Sk.triggerableWithdrawalsGateway].deployParameters
      : readUpgradeParameters().triggerableWithdrawalsGateway;
    for (const [actual, expected] of [
      [pwrLimit, committeeLimits.pwr],
      [fwrLimit, committeeLimits.fwr],
    ]) {
      expect(actual.maxLimit).to.equal(expected.maxLimit);
      expect(actual.limitPerFrame).to.equal(expected.limitPerFrame);
      expect(actual.frameDurationInSec).to.equal(expected.frameDurationInSec);
    }
  });

  it("sends full and partial withdrawals of the committee to the EIP-7002 contract", async () => {
    const intents = [
      fullWithdrawal(leanXMSSPubkey()),
      partialWithdrawal(leanXMSSPubkey(), 500n),
      fullWithdrawal(blsPubkey()),
    ];
    const before = await currentLimits();

    const tx = gateway.connect(committee).triggerWithdrawals(intents, ZeroAddress, { value: fee * 3n });

    await expect(tx)
      .to.emit(gateway, "WithdrawalsTriggered")
      .withArgs(committee.address, 1, 500n * GWEI_PER_ETH, 2);
    for (const { pubkey, amount } of intents) {
      await expect(tx)
        .to.emit(withdrawalVault, "WithdrawalRequestAdded")
        .withArgs(encodeEIP7002Payload(pubkey, amount));
    }

    const after = await currentLimits();
    expect(before.pwr - after.pwr).to.equal(500n * GWEI_PER_ETH);
    expect(before.fwr - after.fwr).to.equal(2n);

    const requests = await readWithdrawalRequests();
    expect(requests.map(({ pubkey, amount }) => ({ pubkey, amount }))).to.deep.equal(intents);
  });

  it("keeps accounting reports passing when the ETH of a partial withdrawal arrives", async function () {
    const { lido } = ctx.contracts;
    const { clValidatorsBalanceAtLastReport } = await lido.getBalanceStats();
    // A scratch deployment has no such stake
    if (clValidatorsBalanceAtLastReport < ether("32000")) return this.skip();

    // Settles the rewards collected so far, so the next report has only the withdrawal
    await report(ctx, { clDiff: 0n, skipWithdrawals: true });
    const rateBefore = await lido.getPooledEthByShares(ether("1"));

    await gateway
      .connect(committee)
      .triggerWithdrawals([partialWithdrawal(leanXMSSPubkey(), 500n)], ZeroAddress, { value: fee });
    const vaultBalance = await ethers.provider.getBalance(withdrawalVault);
    await setBalance(await withdrawalVault.getAddress(), vaultBalance + ether("500"));

    // `report` takes the growth of the vault balance out of the consensus layer balance
    const { reportTx } = await report(ctx, { clDiff: 0n, skipWithdrawals: true });

    await expect(reportTx).to.emit(lido, "ETHDistributed");
    expect(await lido.getPooledEthByShares(ether("1"))).to.be.gte(rateBefore);
  });

  it("rejects requests above the limits of the committee", async () => {
    const { pwr } = await currentLimits();

    await expect(
      gateway
        .connect(committee)
        .triggerWithdrawals([{ amount: pwr + 1n, pubkey: leanXMSSPubkey() }], ZeroAddress, { value: fee }),
    )
      .to.be.revertedWithCustomError(gateway, "PwrLimitExceeded")
      .withArgs(pwr + 1n, pwr);
  });

  it("rejects callers without limits", async () => {
    await expect(
      gateway.connect(stranger).triggerWithdrawals([fullWithdrawal(leanXMSSPubkey())], ZeroAddress, { value: fee }),
    )
      .to.be.revertedWithCustomError(gateway, "FwrLimitExceeded")
      .withArgs(1, 0);
  });

  it("stops when the CircuitBreaker pauses it", async () => {
    const agent = await ctx.getSigner("agent");
    // Scratch deployments register no pauser. On forks the upgrade does, and the Agent renews its heartbeat
    const registered = await circuitBreaker.getPauser(gateway);
    if (!ctx.isScratch) expect(registered).to.equal(readNetworkState()[Sk.gateSeal].sealingCommittee);
    const pauser = await impersonate(ctx.isScratch ? agent.address : registered, ether("1"));
    await circuitBreaker.connect(agent).registerPauser(gateway, pauser);

    await expect(circuitBreaker.connect(pauser).pause(gateway)).to.emit(gateway, "Paused");

    await expect(
      gateway.connect(committee).triggerWithdrawals([fullWithdrawal(leanXMSSPubkey())], ZeroAddress, { value: fee }),
    ).to.be.revertedWithCustomError(gateway, "ResumedExpected");
  });

  it("leaves the previous gateway without access to the vault and without a pauser", async function () {
    const previousGateway = await ctx.contracts.locator.triggerableWithdrawalsGateway();
    // A scratch deployment has only the new gateway
    if (previousGateway === (await gateway.getAddress())) return this.skip();

    const previousGatewaySigner = await impersonate(previousGateway, ether("1"));
    await expect(
      withdrawalVault.connect(previousGatewaySigner).addWithdrawalRequests([blsPubkey()], [0n], { value: fee }),
    ).to.be.revertedWithCustomError(withdrawalVault, "NotTriggerableWithdrawalsGateway");
    expect(await circuitBreaker.getPauser(previousGateway)).to.equal(ZeroAddress);
  });
});
