import { expect } from "chai";
import { concat, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { ensureEIP8483PQRegistrationRequestContractPresent, readPQRegistrationRequests } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { cmv2EnsureDepositedOperatorKeys } from "lib/protocol/helpers";

import { Snapshot } from "test/suite";

import { getRoleSigner, PQ_ADAPTERS } from "./setup";

describe("Integration: PQ registration freeze", () => {
  let ctx: ProtocolContext;
  let snapshot: string;

  before(async function () {
    ctx = await getProtocolContext();
    snapshot = await Snapshot.take();
    if (!ctx.contracts.pqConsolidationAdapter) return this.skip();
    await ensureEIP8483PQRegistrationRequestContractPresent();
  });

  after(async () => await Snapshot.restore(snapshot));

  it("stops the registrations first and the fork-consolidations with the gateway", async () => {
    const gateway = ctx.contracts.pqRequestGateway!;
    const pqConsolidationAdapter = ctx.contracts.pqConsolidationAdapter!;
    const adapters = PQ_ADAPTERS.flatMap(({ contract }) => ctx.contracts[contract] ?? []);
    expect(adapters).to.not.be.empty;

    const { moduleId, operatorId, keyIndices, pubkeys: blsPubkeys } = await cmv2EnsureDepositedOperatorKeys(ctx, 2n);
    const submitter = await getRoleSigner(
      pqConsolidationAdapter,
      await pqConsolidationAdapter.REGISTER_PQ_CONSOLIDATION_ROLE(),
    );
    const consolidate = () =>
      pqConsolidationAdapter.connect(submitter).registerPQConsolidations([
        {
          sourceModuleId: moduleId,
          sourceNodeOperatorId: operatorId,
          sourceKeyIndex: keyIndices[0],
          targetNodeOperatorId: operatorId,
          targetKeyIndex: keyIndices[1],
        },
      ]);

    const pauseUntil = (await ethers.provider.getBlock("latest"))!.timestamp + 3600;
    const pause = async (contract: typeof gateway | (typeof adapters)[number] | typeof pqConsolidationAdapter) => {
      const pauser = await getRoleSigner(contract, await contract.PAUSE_ROLE());
      await contract.connect(pauser).pauseUntil(pauseUntil);
    };
    for (const adapter of adapters) await pause(adapter);

    for (const adapter of adapters) {
      await expect(
        adapter.registerPQMaterial(0n, [{ keyIndex: 0n, pqData: "0x", signature: "0x" }]),
      ).to.be.revertedWithCustomError(adapter, "ResumedExpected");
    }
    await consolidate();
    expect((await readPQRegistrationRequests()).map(({ pqData }) => pqData)).to.deep.equal([
      concat([ZeroHash, blsPubkeys[1]]),
    ]);

    await pause(gateway);

    await expect(consolidate()).to.be.revertedWithCustomError(gateway, "ResumedExpected");
  });
});
