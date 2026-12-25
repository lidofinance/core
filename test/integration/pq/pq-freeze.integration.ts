import { expect } from "chai";
import { concat, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { ICircuitBreaker } from "typechain-types";

import {
  ensureEIP8483PQRegistrationRequestContractPresent,
  ether,
  getAddress,
  impersonate,
  loadContract,
  readNetworkState,
  readPQRegistrationRequests,
  Sk,
} from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { cmv2EnsureDepositedOperatorKeys } from "lib/protocol/helpers";

import { Snapshot } from "test/suite";

import { getCommittee, getRoleSigner, PQ_REGISTRATION_ADAPTERS } from "./setup";

describe("Integration: PQ registration freeze", () => {
  let ctx: ProtocolContext;
  let snapshot: string;
  let testSnapshot: string;

  before(async function () {
    ctx = await getProtocolContext();
    snapshot = await Snapshot.take();
    if (!ctx.contracts.pqConsolidationAdapter) return this.skip();
    await ensureEIP8483PQRegistrationRequestContractPresent();
  });

  after(async () => await Snapshot.restore(snapshot));

  beforeEach(async () => (testSnapshot = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testSnapshot));

  it("stops the registrations first and the fork-consolidations with the gateway", async () => {
    const gateway = ctx.contracts.pqRequestGateway!;
    const pqConsolidationAdapter = ctx.contracts.pqConsolidationAdapter!;
    const adapters = PQ_REGISTRATION_ADAPTERS.flatMap(({ contract }) => ctx.contracts[contract] ?? []);
    expect(adapters).to.not.be.empty;

    const { operatorId, keyIndices, pubkeys: blsPubkeys } = await cmv2EnsureDepositedOperatorKeys(ctx, 2n);
    const consolidator = await getRoleSigner(
      pqConsolidationAdapter,
      await pqConsolidationAdapter.REGISTER_PQ_CONSOLIDATION_ROLE(),
    );
    const consolidate = () =>
      pqConsolidationAdapter.connect(consolidator).registerPQConsolidations([
        {
          sourceNodeOperatorId: operatorId,
          sourceKeyIndex: keyIndices[0],
          targetNodeOperatorId: operatorId,
          targetKeyIndex: keyIndices[1],
        },
      ]);

    const pauseUntil = (await ethers.provider.getBlock("latest"))!.timestamp + 3600;
    const committee = await impersonate(await getCommittee(ctx), ether("100"));
    const pause = async (contract: typeof gateway | (typeof adapters)[number]) => {
      await contract.connect(committee).pauseUntil(pauseUntil);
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

  it("lets the registered pauser pause each PQ contract through CircuitBreaker", async () => {
    const { pqRequestGateway, pqConsolidationAdapter } = ctx.contracts;
    const adapters = PQ_REGISTRATION_ADAPTERS.flatMap(({ contract }) => ctx.contracts[contract] ?? []);
    const state = readNetworkState();
    const circuitBreaker = await loadContract<ICircuitBreaker>("ICircuitBreaker", getAddress(Sk.circuitBreaker, state));
    const pauserAddress = ctx.isScratch ? (await ctx.getSigner("agent")).address : state[Sk.gateSeal].sealingCommittee;
    const pauser = await impersonate(pauserAddress, ether("100"));

    for (const contract of [pqRequestGateway!, ...adapters, pqConsolidationAdapter!]) {
      expect(await circuitBreaker.getPauser(contract.address), contract.address).to.equal(pauserAddress);
      await circuitBreaker.connect(pauser).pause(contract.address);
      expect(await contract.isPaused(), contract.address).to.be.true;
    }
  });
});
