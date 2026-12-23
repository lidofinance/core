import { expect } from "chai";
import { concat, ZeroHash } from "ethers";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { PQConsolidationAdapter } from "typechain-types";

import { ensureEIP8483PQRegistrationRequestContractPresent, readPQRegistrationRequests } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import {
  cmv2EnsureDepositedOperatorKeys,
  CMv2OperatorKeys,
  norEnsureDepositedOperatorKeys,
  NorOperatorKeys,
} from "lib/protocol/helpers";
import { LoadedContract } from "lib/protocol/types";

import { Snapshot } from "test/suite";

import { getRoleSigner, getStakingModule } from "./setup";

describe("Integration: PQ consolidation adapter", () => {
  let ctx: ProtocolContext;
  let adapter: LoadedContract<PQConsolidationAdapter>;
  let submitter: HardhatEthersSigner;

  let cmv2: CMv2OperatorKeys;
  let sdvt: NorOperatorKeys;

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
    cmv2 = await cmv2EnsureDepositedOperatorKeys(ctx, 2n);
    sdvt = await norEnsureDepositedOperatorKeys(ctx, ctx.contracts.sdvt, ctx.modules.sdvt.id, 1n);
  });

  after(async () => await Snapshot.restore(globalSnapshot));

  beforeEach(async () => (testSnapshot = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testSnapshot));

  const item = (source: CMv2OperatorKeys | NorOperatorKeys) => ({
    sourceModuleId: source.moduleId,
    sourceNodeOperatorId: source.operatorId,
    sourceKeyIndex: source.keyIndices[0],
    targetNodeOperatorId: cmv2.operatorId,
    targetKeyIndex: cmv2.keyIndices[1],
  });

  const queuedRecord = (source: CMv2OperatorKeys | NorOperatorKeys) => ({
    address: ctx.contracts.withdrawalVault.address.toLowerCase(),
    blsPubkey: source.pubkeys[0],
    pqData: concat([ZeroHash, cmv2.pubkeys[1]]),
    sweepThreshold: 0,
  });

  it("queues a CMv2 source and a Simple DVT source, both with a CMv2 target", async () => {
    const tx = adapter.connect(submitter).registerPQConsolidations([item(sdvt), item(cmv2)]);

    await expect(tx)
      .to.emit(adapter, "PQConsolidationRequested")
      .withArgs(cmv2.moduleId, cmv2.operatorId, cmv2.keyIndices[0], cmv2.operatorId, cmv2.keyIndices[1])
      .and.to.emit(adapter, "PQConsolidationRequested")
      .withArgs(sdvt.moduleId, sdvt.operatorId, sdvt.keyIndices[0], cmv2.operatorId, cmv2.keyIndices[1]);
    expect(await readPQRegistrationRequests()).to.deep.equal([queuedRecord(sdvt), queuedRecord(cmv2)]);
  });

  it("reverts on a source key or a target key that is not deposited", async () => {
    const module = getStakingModule(ctx, "curated-onchain-v2");
    const { totalDepositedValidators } = await module.getNodeOperatorSummary(cmv2.operatorId);

    for (const invalid of [
      { ...item(cmv2), sourceKeyIndex: totalDepositedValidators },
      { ...item(cmv2), targetKeyIndex: totalDepositedValidators },
    ]) {
      // The invalid item follows a valid one to show that nothing is sent
      await expect(adapter.connect(submitter).registerPQConsolidations([item(sdvt), invalid]))
        .to.be.revertedWithCustomError(adapter, "KeyNotDeposited")
        .withArgs(cmv2.moduleId, cmv2.operatorId, totalDepositedValidators);
    }
  });
});
