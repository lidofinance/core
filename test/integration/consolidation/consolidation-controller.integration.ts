import { expect } from "chai";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { ConsolidationBus, ConsolidationController } from "typechain-types";

import { certainAddress, ether, findEventsWithInterfaces, impersonate } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import {
  calcConsolidationBatchHash,
  cmv2EnsureDepositedOperatorKeys,
  cmv2HasDepositedKeysGetter,
  CMv2OperatorKeys,
  cmv2SuiteEnabled,
  ConsolidationTargetWitness,
  decodeConsolidationRequest,
  ensureBatchNotPending,
  prepareConsolidationTargetWitnesses,
  waitUntilBatchExecutable,
} from "lib/protocol/helpers";
import { LoadedContract } from "lib/protocol/types";

import { Snapshot } from "test/suite";

/**
 * Integration test for the ConsolidationController on Curated Module v2.
 *
 * The deployment leaves the controller with PUBLISH_ROLE on the ConsolidationBus. On a fork the vote gives its operator
 * roles to the Curated Module Committee; scratch grants them to no one, so the suite uses a stand-in. The suite moves
 * stake from a validator of one CMv2 operator to a validator of another one through the controller and the bus.
 */
describe("Integration: ConsolidationController (Real CMv2 -> Real CMv2)", () => {
  let ctx: ProtocolContext;
  let consolidationBus: LoadedContract<ConsolidationBus>;
  let controller: LoadedContract<ConsolidationController>;

  let agent: HardhatEthersSigner;
  let committee: HardhatEthersSigner;
  let owner: HardhatEthersSigner;
  let submitter: HardhatEthersSigner;
  let executor: HardhatEthersSigner;

  let source: CMv2OperatorKeys;
  let target: CMv2OperatorKeys;
  let targetWitness: ConsolidationTargetWitness;
  // The controller checks deposited keys through this CMv2 getter, so a batch reverts without it
  let hasDepositedKeysGetter: boolean;

  let globalSnapshot: string;
  let testSnapshot: string;

  before(async function () {
    ctx = await getProtocolContext();
    globalSnapshot = await Snapshot.take();

    if (!cmv2SuiteEnabled(ctx, "the ConsolidationController suite")) {
      return this.skip();
    }
    hasDepositedKeysGetter = await cmv2HasDepositedKeysGetter(ctx, "the ConsolidationController batch tests");

    [submitter, executor] = await ethers.getSigners();
    consolidationBus = ctx.contracts.consolidationBus;
    controller = ctx.contracts.consolidationController;
    agent = await ctx.getSigner("agent");

    const allowOperatorRole = await controller.ALLOW_OPERATOR_ROLE();
    const operatorRoleMembers = await controller.getRoleMembers(allowOperatorRole);
    let committeeAddress: string;
    if (operatorRoleMembers.length > 0) {
      committeeAddress = operatorRoleMembers[0];
    } else {
      // Scratch grants the operator roles to no one, as it has no CMC: a stand-in gets both from the Agent
      committeeAddress = certainAddress("consolidation-controller:committee");
      await controller.connect(agent).grantRole(allowOperatorRole, committeeAddress);
      await controller.connect(agent).grantRole(await controller.DISALLOW_OPERATOR_ROLE(), committeeAddress);
    }
    committee = await impersonate(committeeAddress, ether("10"));

    const REMOVE_ROLE = await consolidationBus.REMOVE_ROLE();
    // REMOVE_ROLE lets the suite clear an identical batch left pending on a live fork block
    await consolidationBus.connect(agent).grantRole(REMOVE_ROLE, agent.address);
    // The CMC holds REMOVE_ROLE on mainnet since the SRv3 upgrade; scratch grants it to no one
    if (!(await consolidationBus.hasRole(REMOVE_ROLE, committee.address))) {
      await consolidationBus.connect(agent).grantRole(REMOVE_ROLE, committee.address);
    }

    source = await cmv2EnsureDepositedOperatorKeys(ctx, 1n, { name: "consolidation_controller_source" });
    target = await cmv2EnsureDepositedOperatorKeys(ctx, 1n, {
      name: "consolidation_controller_target",
      excludeOperatorIds: [source.operatorId],
    });

    const module = new ethers.Contract(
      ctx.modules.cmv2!.stakingModuleAddress,
      ["function getNodeOperatorOwner(uint256) view returns (address)"],
      ethers.provider,
    );
    owner = await impersonate(await module.getNodeOperatorOwner(source.operatorId), ether("10"));

    ({
      witnesses: [targetWitness],
    } = await prepareConsolidationTargetWitnesses(ctx, [target.pubkeys[0]]));

    await controller.connect(committee).allowOperator(source.operatorId);
  });

  after(async () => await Snapshot.restore(globalSnapshot));

  beforeEach(async () => (testSnapshot = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testSnapshot));

  // The source validator of one operator moves into the target validator of another operator
  const batchHash = () =>
    calcConsolidationBatchHash([{ sourcePubkeys: [source.pubkeys[0]], targetPubkey: target.pubkeys[0] }]);

  const submitBatch = (sender: HardhatEthersSigner) =>
    controller.connect(sender).submitConsolidationBatch(source.operatorId, [
      {
        sourceKeyIndices: [source.keyIndices[0]],
        targetOperatorId: target.operatorId,
        targetKeyIndex: target.keyIndices[0],
      },
    ]);

  const submit = async (sender: HardhatEthersSigner) => {
    await ensureBatchNotPending(consolidationBus, agent, batchHash());
    return submitBatch(sender);
  };

  const execute = async () => {
    const fee = await ctx.contracts.withdrawalVault.getConsolidationRequestFee();
    return consolidationBus
      .connect(executor)
      .executeConsolidation([{ sourcePubkeys: [source.pubkeys[0]], targetWitness }], { value: fee });
  };

  it("publishes to the ConsolidationBus and gives both operator roles to one committee", async () => {
    expect(await controller.moduleId()).to.equal(ctx.modules.cmv2!.id);
    expect(await controller.getConsolidationBus()).to.equal(await consolidationBus.getAddress());
    expect(await controller.getRoleMembers(await controller.ALLOW_OPERATOR_ROLE())).to.deep.equal([committee.address]);
    expect(await controller.getRoleMembers(await controller.DISALLOW_OPERATOR_ROLE())).to.deep.equal([
      committee.address,
    ]);
    // The only other publisher is the CMv1 to CMv2 migrator: on a fork the vote retired the CMv2 to CMv2 one
    const publishers = await consolidationBus.getRoleMembers(await consolidationBus.PUBLISH_ROLE());
    expect([...publishers]).to.have.members([
      await ctx.contracts.consolidationMigrator.getAddress(),
      await controller.getAddress(),
    ]);
  });

  it("moves a validator of one operator into a validator of another operator", async function () {
    if (!hasDepositedKeysGetter) this.skip();

    await expect(submit(owner))
      .to.emit(controller, "ConsolidationSubmitted")
      .and.to.emit(consolidationBus, "RequestsAdded");
    expect((await consolidationBus.getBatchInfo(batchHash())).publisher).to.equal(await controller.getAddress());

    await waitUntilBatchExecutable(consolidationBus, batchHash());
    const receipt = (await (await execute()).wait())!;
    const requests = findEventsWithInterfaces(receipt, "ConsolidationRequestAdded", [
      ctx.contracts.withdrawalVault.interface,
    ]).map((e) => decodeConsolidationRequest(e.args.request));

    expect(requests).to.deep.equal([
      { sourcePubkey: source.pubkeys[0].toLowerCase(), targetPubkey: target.pubkeys[0].toLowerCase() },
    ]);
  });

  it("accepts a batch from the submitter set by the operator owner", async function () {
    if (!hasDepositedKeysGetter) this.skip();

    await controller.connect(owner).setSubmitter(source.operatorId, submitter.address);

    await expect(submit(submitter)).to.emit(consolidationBus, "RequestsAdded");
  });

  it("lets the committee block the operator and remove its pending batch from the bus", async function () {
    if (!hasDepositedKeysGetter) this.skip();

    await submit(owner);

    await controller.connect(committee).disallowOperator(source.operatorId);
    await expect(submitBatch(owner))
      .to.be.revertedWithCustomError(controller, "OperatorNotAllowed")
      .withArgs(source.operatorId);

    await consolidationBus.connect(committee).removeBatches([batchHash()]);
    await expect(execute()).to.be.revertedWithCustomError(consolidationBus, "BatchNotFound").withArgs(batchHash());
  });
});
