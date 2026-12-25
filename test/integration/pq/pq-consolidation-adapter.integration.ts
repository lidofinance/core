import { expect } from "chai";
import { concat, ZeroHash } from "ethers";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { PQConsolidationAdapter } from "typechain-types";

import { ensureEIP8483PQRegistrationRequestContractPresent, readPQRegistrationRequests } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { cmv2CreateOperatorWithKeys, cmv2EnsureDepositedOperatorKeys, CMv2OperatorKeys } from "lib/protocol/helpers";
import { LoadedContract } from "lib/protocol/types";

import { Snapshot } from "test/suite";

import { getRoleSigner } from "./setup";

describe("Integration: PQ consolidation adapter", () => {
  let ctx: ProtocolContext;
  let adapter: LoadedContract<PQConsolidationAdapter>;
  let consolidator: HardhatEthersSigner;

  let cmv2: CMv2OperatorKeys;

  let snapshot: string;

  before(async function () {
    ctx = await getProtocolContext();
    snapshot = await Snapshot.take();

    const deployed = ctx.contracts.pqConsolidationAdapter;
    if (!deployed) return this.skip();
    adapter = deployed;
    await ensureEIP8483PQRegistrationRequestContractPresent();

    consolidator = await getRoleSigner(adapter, await adapter.REGISTER_PQ_CONSOLIDATION_ROLE());
    cmv2 = await cmv2EnsureDepositedOperatorKeys(ctx, 3n);
  });

  after(async () => await Snapshot.restore(snapshot));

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
    const tx = adapter.connect(consolidator).registerPQConsolidations([item(0), item(1)]);

    await expect(tx)
      .to.emit(adapter, "PQConsolidationRequested")
      .withArgs(cmv2.operatorId, cmv2.keyIndices[0], cmv2.operatorId, cmv2.keyIndices[2])
      .and.to.emit(adapter, "PQConsolidationRequested")
      .withArgs(cmv2.operatorId, cmv2.keyIndices[1], cmv2.operatorId, cmv2.keyIndices[2]);
    expect(await readPQRegistrationRequests()).to.deep.equal([queuedRecord(0), queuedRecord(1)]);
  });

  it("reverts with KeyNotDeposited for a source or a target that is added but not deposited", async () => {
    const undeposited = await cmv2CreateOperatorWithKeys(ctx, { name: "pq-undeposited-key", keysCount: 1n });
    const undepositedSource = {
      ...item(0),
      sourceNodeOperatorId: undeposited.operatorId,
      sourceKeyIndex: undeposited.keyIndices[0],
    };
    const undepositedTarget = {
      ...item(0),
      targetNodeOperatorId: undeposited.operatorId,
      targetKeyIndex: undeposited.keyIndices[0],
    };

    for (const pqConsolidation of [undepositedSource, undepositedTarget]) {
      await expect(adapter.connect(consolidator).registerPQConsolidations([pqConsolidation]))
        .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
        .withArgs(undeposited.operatorId, undeposited.keyIndices[0]);
    }
  });
});
