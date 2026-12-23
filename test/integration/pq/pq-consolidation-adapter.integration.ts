import { expect } from "chai";
import { concat, ZeroHash } from "ethers";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { PQConsolidationAdapter } from "typechain-types";

import { ensureEIP8483PQRegistrationRequestContractPresent, readPQRegistrationRequests } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { cmv2EnsureDepositedOperatorKeys, CMv2OperatorKeys } from "lib/protocol/helpers";
import { LoadedContract } from "lib/protocol/types";

import { Snapshot } from "test/suite";

import { getRoleSigner, getStakingModule } from "./setup";

describe("Integration: PQ consolidation adapter", () => {
  let ctx: ProtocolContext;
  let adapter: LoadedContract<PQConsolidationAdapter>;
  let submitter: HardhatEthersSigner;

  let cmv2: CMv2OperatorKeys;

  let globalSnapshot: string;
  let testSnapshot: string;

  before(async function () {
    ctx = await getProtocolContext();
    globalSnapshot = await Snapshot.take();

    const deployed = ctx.contracts.pqConsolidationAdapter;
    if (!deployed) return this.skip();
    adapter = deployed;
    await ensureEIP8483PQRegistrationRequestContractPresent();

    submitter = await getRoleSigner(adapter, await adapter.REGISTER_PQ_CONSOLIDATION_ROLE());
    cmv2 = await cmv2EnsureDepositedOperatorKeys(ctx, 3n);
  });

  after(async () => await Snapshot.restore(globalSnapshot));

  beforeEach(async () => (testSnapshot = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testSnapshot));

  // Sources are the first two keys of the operator, the third one is the target
  const item = (source: number) => ({
    sourceNodeOperatorId: cmv2.operatorId,
    sourceKeyIndex: cmv2.keyIndices[source],
    targetNodeOperatorId: cmv2.operatorId,
    targetKeyIndex: cmv2.keyIndices[2],
  });

  const queuedRecord = (source: number) => ({
    address: ctx.contracts.withdrawalVault.address.toLowerCase(),
    blsPubkey: cmv2.pubkeys[source],
    pqData: concat([ZeroHash, cmv2.pubkeys[2]]),
    sweepThreshold: 0,
  });

  it("queues two CMv2 sources with a CMv2 target", async () => {
    const tx = adapter.connect(submitter).registerPQConsolidations([item(0), item(1)]);

    await expect(tx)
      .to.emit(adapter, "PQConsolidationRequested")
      .withArgs(cmv2.operatorId, cmv2.keyIndices[0], cmv2.operatorId, cmv2.keyIndices[2])
      .and.to.emit(adapter, "PQConsolidationRequested")
      .withArgs(cmv2.operatorId, cmv2.keyIndices[1], cmv2.operatorId, cmv2.keyIndices[2]);
    expect(await readPQRegistrationRequests()).to.deep.equal([queuedRecord(0), queuedRecord(1)]);
  });

  it("reverts on a source key or a target key that is not deposited", async () => {
    const module = getStakingModule(ctx, "curated-onchain-v2");
    const { totalDepositedValidators } = await module.getNodeOperatorSummary(cmv2.operatorId);

    for (const invalid of [
      { ...item(1), sourceKeyIndex: totalDepositedValidators },
      { ...item(1), targetKeyIndex: totalDepositedValidators },
    ]) {
      // The invalid item follows a valid one to show that nothing is sent
      await expect(adapter.connect(submitter).registerPQConsolidations([item(0), invalid]))
        .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
        .withArgs(cmv2.operatorId, totalDepositedValidators);
    }
  });
});
