import { expect } from "chai";
import { ZeroAddress, ZeroHash } from "ethers";

import { EIP7002_ADDRESS, EIP7251_ADDRESS, EIP8483_ADDRESS, getAddress, readNetworkState, Sk, toBool } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";

import { Snapshot } from "test/suite";

import { getCircuitBreakerCommittee, getCommittee, PQ_REGISTRATION_ADAPTERS } from "./setup";

describe("Integration: PQ registration deployment", () => {
  let ctx: ProtocolContext;
  let snapshot: string;

  before(async function () {
    ctx = await getProtocolContext();
    snapshot = await Snapshot.take();
    // Scratch runs, upgrade runs and a vault at version 4 come with the gateway, so its absence is a failure, not a skip
    const isGatewayExpected =
      ctx.isScratch || toBool(process.env.UPGRADE) || (await ctx.contracts.withdrawalVault.getContractVersion()) >= 4n;
    if (!isGatewayExpected && !ctx.contracts.pqRequestGateway) return this.skip();
    expect(ctx.contracts.pqRequestGateway, "PQRequestGateway is missing").to.not.be.undefined;
  });

  after(async () => await Snapshot.restore(snapshot));

  it("sets all immutables of WithdrawalVault", async () => {
    const { locator, lido, withdrawalVault, pqRequestGateway } = ctx.contracts;
    const state = readNetworkState();
    // Scratch deployments have no committee, their deployer sets the address of the registration contract
    const setter = ctx.isScratch ? state[Sk.deployer] : await getCommittee(ctx);

    expect(await withdrawalVault.LIDO()).to.equal(lido.address);
    expect(await withdrawalVault.TREASURY()).to.equal(await locator.treasury());
    // The state file has the new gateway from its deployment on, and the locator keeps the previous one
    const isGatewayReplaced = (await withdrawalVault.getContractVersion()) >= 5n;
    expect(await withdrawalVault.TRIGGERABLE_WITHDRAWALS_GATEWAY()).to.equal(
      isGatewayReplaced
        ? getAddress(Sk.triggerableWithdrawalsGateway, state)
        : await locator.triggerableWithdrawalsGateway(),
    );
    expect(await withdrawalVault.CONSOLIDATION_GATEWAY()).to.equal(await locator.consolidationGateway());
    expect(await withdrawalVault.WITHDRAWAL_REQUEST()).to.equal(EIP7002_ADDRESS);
    expect(await withdrawalVault.CONSOLIDATION_REQUEST()).to.equal(EIP7251_ADDRESS);
    expect(await withdrawalVault.PQ_REQUEST_GATEWAY()).to.equal(pqRequestGateway!.address);
    expect(await withdrawalVault.PQ_REGISTRATION_REQUEST_SETTER()).to.equal(setter);
  });

  it("has the address of the registration contract set in WithdrawalVault", async () => {
    // A scratch deployment and the upgrade steps set it. On a plain fork its setter may not have set it yet
    const mustBeSet = ctx.isScratch || toBool(process.env.UPGRADE);
    const allowed = mustBeSet ? [EIP8483_ADDRESS] : [EIP8483_ADDRESS, ZeroAddress];

    expect(allowed).to.include(await ctx.contracts.withdrawalVault.getPQRegistrationRequest());
  });

  it("binds the PQRequestGateway to the LidoLocator", async () => {
    expect(await ctx.contracts.pqRequestGateway!.LOCATOR()).to.equal(ctx.contracts.locator.address);
  });

  it("has the PQRequestGateway not shut down", async () => {
    expect(await ctx.contracts.pqRequestGateway!.isShutdown()).to.be.false;
  });

  it("has WithdrawalVault at version 5", async () => {
    // A plain fork can be between the LIP-46 upgrade and the gateway upgrade
    const allowed = ctx.isScratch || toBool(process.env.UPGRADE) ? [5n] : [4n, 5n];

    expect(allowed).to.include(await ctx.contracts.withdrawalVault.getContractVersion());
  });

  it("deploys one PQRegistrationAdapter per plugged module with its sweep threshold", async () => {
    for (const { contract, moduleName, sweepThreshold } of PQ_REGISTRATION_ADAPTERS) {
      const module = ctx.modules.all.find(({ name }) => name === moduleName);
      const adapter = ctx.contracts[contract];

      expect(!!adapter, moduleName).to.equal(!!module);
      if (!adapter) continue;

      expect(await adapter.PQ_REQUEST_GATEWAY()).to.equal(ctx.contracts.pqRequestGateway!.address);
      expect(await adapter.STAKING_MODULE()).to.equal(module!.stakingModuleAddress);
      expect(await adapter.SWEEP_THRESHOLD()).to.equal(sweepThreshold);
    }
    // Only a scratch deployment can come without the staking modules
    if (!ctx.isScratch) {
      const adapters = PQ_REGISTRATION_ADAPTERS.flatMap(({ contract }) => ctx.contracts[contract] ?? []);
      expect(adapters).to.have.lengthOf(PQ_REGISTRATION_ADAPTERS.length);
    }
  });

  it("deploys the PQConsolidationAdapter only with CMv2, bound to CMv2", async () => {
    const { pqConsolidationAdapter } = ctx.contracts;
    expect(!!pqConsolidationAdapter).to.equal(!!ctx.modules.cmv2);
    if (!pqConsolidationAdapter) return;

    expect(await pqConsolidationAdapter.PQ_REQUEST_GATEWAY()).to.equal(ctx.contracts.pqRequestGateway!.address);
    expect(await pqConsolidationAdapter.STAKING_MODULE()).to.equal(ctx.modules.cmv2!.stakingModuleAddress);
  });

  it("gives every role to exactly its holders", async () => {
    const gateway = ctx.contracts.pqRequestGateway!;
    const { pqConsolidationAdapter } = ctx.contracts;
    const agent = (await ctx.getSigner("agent")).address;
    const committee = await getCommittee(ctx);
    const state = readNetworkState();
    const circuitBreaker = getAddress(Sk.circuitBreaker, state);
    // Scratch deployments have no ResealManager
    const resealManagers = ctx.isScratch ? [] : [getAddress(Sk.resealManager, state)];
    const registrationAdapters = PQ_REGISTRATION_ADAPTERS.flatMap(({ contract }) => ctx.contracts[contract] ?? []);
    const consolidationAdapters = pqConsolidationAdapter ? [pqConsolidationAdapter] : [];

    const expectHolders = async (
      contract: { address: string; getRoleMembers: (role: string) => Promise<string[]> },
      role: string,
      holders: string[],
    ) => expect([...(await contract.getRoleMembers(role))], `${role} on ${contract.address}`).to.have.members(holders);
    const addresses = (contracts: { address: string }[]) => contracts.map(({ address }) => address);

    for (const contract of [gateway, ...registrationAdapters, ...consolidationAdapters]) {
      await expectHolders(contract, ZeroHash, [agent]);
      await expectHolders(contract, await contract.PAUSE_ROLE(), [circuitBreaker, committee, ...resealManagers]);
      await expectHolders(contract, await contract.RESUME_ROLE(), [agent, ...resealManagers]);
    }
    await expectHolders(gateway, await gateway.ADD_PQ_REGISTRATION_REQUEST_ROLE(), addresses(registrationAdapters));
    await expectHolders(gateway, await gateway.ADD_PQ_CONSOLIDATION_REQUEST_ROLE(), addresses(consolidationAdapters));
    await expectHolders(gateway, await gateway.SHUTDOWN_ROLE(), [await getCircuitBreakerCommittee(ctx)]);
    for (const adapter of consolidationAdapters) {
      await expectHolders(adapter, await adapter.REGISTER_PQ_CONSOLIDATION_ROLE(), [committee]);
    }
  });
});
