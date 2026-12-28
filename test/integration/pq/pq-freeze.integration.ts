import { expect } from "chai";
import { concat, ZeroHash } from "ethers";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { ICircuitBreaker, PQConsolidationAdapter, PQRegistrationAdapter, PQRequestGateway } from "typechain-types";

import {
  advanceChainTime,
  ether,
  getAddress,
  impersonate,
  loadContract,
  readNetworkState,
  readPQRegistrationRequests,
  Sk,
} from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { cmv2EnsureDepositedOperatorKeys, CMv2OperatorKeys } from "lib/protocol/helpers";
import { LoadedContract } from "lib/protocol/types";

import { Snapshot } from "test/suite";

import {
  ensurePQRegistrationRequest,
  getCircuitBreakerCommittee,
  getCommittee,
  getRoleSigner,
  getStakingModule,
  PQ_REGISTRATION_ADAPTERS,
  signRegistration,
} from "./setup";

const PAUSE_DURATION = 3600n;

describe("Integration: PQ registration freeze", () => {
  let ctx: ProtocolContext;
  let snapshot: string;
  let testSnapshot: string;

  let gateway: LoadedContract<PQRequestGateway>;
  let pqConsolidationAdapter: LoadedContract<PQConsolidationAdapter>;
  let adapters: LoadedContract<PQRegistrationAdapter>[];
  let cmAdapter: LoadedContract<PQRegistrationAdapter>;

  let committee: HardhatEthersSigner;
  let consolidator: HardhatEthersSigner;
  let owner: HardhatEthersSigner;

  let cmv2: CMv2OperatorKeys;
  let registration: { keyIndex: bigint; pqData: string; signature: string };

  before(async function () {
    ctx = await getProtocolContext();
    snapshot = await Snapshot.take();
    if (!ctx.contracts.pqConsolidationAdapter) return this.skip();
    await ensurePQRegistrationRequest(ctx);

    gateway = ctx.contracts.pqRequestGateway!;
    pqConsolidationAdapter = ctx.contracts.pqConsolidationAdapter;
    adapters = PQ_REGISTRATION_ADAPTERS.flatMap(({ contract }) => ctx.contracts[contract] ?? []);
    expect(adapters).to.not.be.empty;
    cmAdapter = ctx.contracts.pqRegistrationAdapterCM!;

    committee = await impersonate(await getCommittee(ctx), ether("100"));
    consolidator = await getRoleSigner(
      pqConsolidationAdapter,
      await pqConsolidationAdapter.REGISTER_PQ_CONSOLIDATION_ROLE(),
    );

    cmv2 = await cmv2EnsureDepositedOperatorKeys(ctx, 2n);
    const module = getStakingModule(ctx, "curated-onchain-v2");
    owner = await impersonate(await module.getNodeOperatorOwner(cmv2.operatorId), ether("100"));
    registration = { keyIndex: cmv2.keyIndices[0], ...(await signRegistration(cmv2.pubkeys[0])) };
  });

  after(async () => await Snapshot.restore(snapshot));

  beforeEach(async () => (testSnapshot = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(testSnapshot));

  const register = () => cmAdapter.connect(owner).registerPQMaterial(cmv2.operatorId, [registration]);

  const consolidate = () =>
    pqConsolidationAdapter.connect(consolidator).registerPQConsolidations([
      {
        sourceNodeOperatorId: cmv2.operatorId,
        sourceKeyIndex: cmv2.keyIndices[0],
        targetNodeOperatorId: cmv2.operatorId,
        targetKeyIndex: cmv2.keyIndices[1],
      },
    ]);

  const pause = async (contracts: (typeof gateway | (typeof adapters)[number])[]) => {
    const pauseUntil = BigInt((await ethers.provider.getBlock("latest"))!.timestamp) + PAUSE_DURATION;
    for (const contract of contracts) await contract.connect(committee).pauseUntil(pauseUntil);
  };

  const queuedPQData = async () => (await readPQRegistrationRequests()).map(({ pqData }) => pqData);

  const consolidationPQData = () => concat([ZeroHash, cmv2.pubkeys[1]]);

  it("stops the registrations first and the fork-consolidations with the gateway", async () => {
    await pause(adapters);

    for (const adapter of adapters) {
      await expect(
        adapter.registerPQMaterial(0n, [{ keyIndex: 0n, pqData: "0x", signature: "0x" }]),
      ).to.be.revertedWithCustomError(adapter, "ResumedExpected");
    }
    await consolidate();
    expect(await queuedPQData()).to.deep.equal([consolidationPQData()]);

    await pause([gateway]);

    await expect(consolidate()).to.be.revertedWithCustomError(gateway, "ResumedExpected");
  });

  it("stops the unpaused adapters with the gateway alone, until a RESUME_ROLE holder resumes it", async () => {
    await pause([gateway]);
    expect(await cmAdapter.isPaused()).to.be.false;
    expect(await pqConsolidationAdapter.isPaused()).to.be.false;

    await expect(register()).to.be.revertedWithCustomError(gateway, "ResumedExpected");
    await expect(consolidate()).to.be.revertedWithCustomError(gateway, "ResumedExpected");

    const agent = await ctx.getSigner("agent");
    await gateway.connect(agent).resume();

    await register();
    await consolidate();
    expect(await queuedPQData()).to.deep.equal([registration.pqData, consolidationPQData()]);
  });

  it("lets the requests through again when the pauses expire", async () => {
    await pause([...adapters, gateway]);

    await expect(register()).to.be.revertedWithCustomError(cmAdapter, "ResumedExpected");
    await expect(consolidate()).to.be.revertedWithCustomError(gateway, "ResumedExpected");

    await advanceChainTime(PAUSE_DURATION);
    expect(await cmAdapter.isPaused()).to.be.false;
    expect(await gateway.isPaused()).to.be.false;

    await register();
    await consolidate();
    expect(await queuedPQData()).to.deep.equal([registration.pqData, consolidationPQData()]);
  });

  it("lets the registered pauser pause each PQ contract through CircuitBreaker", async () => {
    const state = readNetworkState();
    const circuitBreaker = await loadContract<ICircuitBreaker>("ICircuitBreaker", getAddress(Sk.circuitBreaker, state));
    const pauserAddress = ctx.isScratch ? (await ctx.getSigner("agent")).address : state[Sk.gateSeal].sealingCommittee;
    const pauser = await impersonate(pauserAddress, ether("100"));

    for (const contract of [gateway, ...adapters, pqConsolidationAdapter]) {
      expect(await circuitBreaker.getPauser(contract.address), contract.address).to.equal(pauserAddress);
      await circuitBreaker.connect(pauser).pause(contract.address);
      expect(await contract.isPaused(), contract.address).to.be.true;
    }
  });

  it("lets the CircuitBreaker committee shut the gateway down, and a resume does not undo it", async () => {
    const circuitBreakerCommittee = await impersonate(await getCircuitBreakerCommittee(ctx), ether("100"));

    await pause([gateway]);
    await expect(gateway.connect(circuitBreakerCommittee).shutdown()).to.emit(gateway, "Shutdown");

    const agent = await ctx.getSigner("agent");
    await gateway.connect(agent).resume();
    expect(await gateway.isPaused()).to.be.false;

    await expect(register()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");
    await expect(consolidate()).to.be.revertedWithCustomError(gateway, "GatewayShutdown");
  });
});
