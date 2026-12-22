import { expect } from "chai";
import { ethers } from "hardhat";

import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

import { ActiveRebalancingConfigManager, OracleDaemonConfig } from "typechain-types";

import { en0x, ether, impersonate, loadContract } from "lib";
import { getProtocolContext, ProtocolContext } from "lib/protocol";
import { LoadedContract } from "lib/protocol/types";
import { getAddressValidated, readNetworkState, Sk } from "lib/state-file";

import { Snapshot } from "test/suite";

// Curated Module Committee multisig (CMC) by chain id: the immutable manager deployed for the SR phase 2 vote (LIP-38).
// Forks only: a scratch deploy has no CMC, so the Agent is the manager there unless a committee is configured.
const CURATED_MODULE_COMMITTEE: Record<string, string> = {
  "1": "0x2570e0b22AD904501dfB0d49575991ACB801dD91",
  "560048": "0x84DffcfB232594975C608DE92544Ff239a24c9E9",
};

type NumericSetter =
  | "setRateLimit"
  | "setOperatorExcessBP"
  | "setModuleExcessBP"
  | "setGracePeriodEpochs"
  | "setMaxEthInTransit";
type BoundsName = "rateLimit" | "operatorExcessBP" | "moduleExcessBP" | "gracePeriodEpochs" | "maxEthInTransit";

const NUMERIC_KEYS: { key: string; setter: NumericSetter; bounds: BoundsName }[] = [
  { key: "ACTIVE_REBALANCING_RATE_LIMIT", setter: "setRateLimit", bounds: "rateLimit" },
  { key: "ACTIVE_REBALANCING_OPERATOR_EXCESS_BP", setter: "setOperatorExcessBP", bounds: "operatorExcessBP" },
  { key: "ACTIVE_REBALANCING_MODULE_EXCESS_BP", setter: "setModuleExcessBP", bounds: "moduleExcessBP" },
  { key: "ACTIVE_REBALANCING_GRACE_PERIOD_EPOCHS", setter: "setGracePeriodEpochs", bounds: "gracePeriodEpochs" },
  { key: "ACTIVE_REBALANCING_MAX_ETH_IN_TRANSIT", setter: "setMaxEthInTransit", bounds: "maxEthInTransit" },
];

describe("Integration: ActiveRebalancingConfigManager", () => {
  let ctx: ProtocolContext;
  let originalSnapshot: string;
  let snapshot: string;

  let daemonConfig: LoadedContract<OracleDaemonConfig>;
  let manager: ActiveRebalancingConfigManager;
  let committee: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;

  before(async function () {
    ctx = await getProtocolContext();
    originalSnapshot = await Snapshot.take();

    // Deployed by the scratch deploy and by the SR phase 2 upgrade; absent on a fork without the upgrade
    const managerAddress = getAddressValidated(Sk.activeRebalancingConfigManager, readNetworkState());
    if (!managerAddress || (await ethers.provider.getCode(managerAddress)) === "0x") {
      return this.skip();
    }

    [stranger] = await ethers.getSigners();
    daemonConfig = ctx.contracts.oracleDaemonConfig;
    manager = await loadContract<ActiveRebalancingConfigManager>("ActiveRebalancingConfigManager", managerAddress);
    committee = await impersonate(await manager.MANAGER(), ether("10"));
  });

  beforeEach(async () => (snapshot = await Snapshot.take()));

  afterEach(async () => await Snapshot.restore(snapshot));

  after(async () => await Snapshot.restore(originalSnapshot));

  it("is the CONFIG_MANAGER_ROLE holder of the OracleDaemonConfig", async () => {
    expect(await manager.ORACLE_DAEMON_CONFIG()).to.equal(await daemonConfig.getAddress());
    expect(await daemonConfig.hasRole(await daemonConfig.CONFIG_MANAGER_ROLE(), manager)).to.equal(true);
  });

  it("has the CMC as its manager, or the configured committee on a scratch deploy", async function () {
    const managerAddress = await manager.MANAGER();
    if (ctx.isScratch) {
      // Scratch 0083 uses the configured committee, and the Agent without one
      const configured = readNetworkState()[Sk.activeRebalancingConfigManager]?.deployParameters?.committee;
      expect(managerAddress).to.equal(configured ?? (await ctx.getSigner("agent")).address);
      return;
    }

    const { chainId } = await ethers.provider.getNetwork();
    const curatedModuleCommittee = CURATED_MODULE_COMMITTEE[chainId.toString()];
    if (!curatedModuleCommittee) return this.skip();

    expect(managerAddress).to.equal(curatedModuleCommittee);
  });

  it("rejects a caller other than the manager", async () => {
    await expect(manager.connect(stranger).setEnabled(true))
      .to.be.revertedWithCustomError(manager, "SenderNotManager")
      .withArgs(stranger.address);
  });

  it("lets the committee switch Phase 3 on and off", async () => {
    const wasEnabled = BigInt(await daemonConfig.get("ACTIVE_REBALANCING_ENABLED")) === 1n;

    await manager.connect(committee).setEnabled(!wasEnabled);
    expect(await daemonConfig.get("ACTIVE_REBALANCING_ENABLED")).to.equal(en0x(wasEnabled ? 0n : 1n));

    await manager.connect(committee).setEnabled(wasEnabled);
    expect(await daemonConfig.get("ACTIVE_REBALANCING_ENABLED")).to.equal(en0x(wasEnabled ? 1n : 0n));
  });

  for (const { key, setter, bounds } of NUMERIC_KEYS) {
    it(`keeps ${key} within its bounds`, async () => {
      const { min, max } = (await manager.getBounds())[bounds];
      const current = BigInt(await daemonConfig.get(key));

      await expect(manager.connect(committee)[setter](max + 1n))
        .to.be.revertedWithCustomError(manager, "ValueOutOfBounds")
        .withArgs(key, max + 1n, min, max);
      if (min > 0n) {
        await expect(manager.connect(committee)[setter](min - 1n))
          .to.be.revertedWithCustomError(manager, "ValueOutOfBounds")
          .withArgs(key, min - 1n, min, max);
      }

      // Any bound that differs from the live value is a valid update; pinned bounds equal to it leave none
      const target = [max, min].find((value) => value !== current);
      if (target === undefined) return;

      await expect(manager.connect(committee)[setter](target))
        .to.emit(daemonConfig, "ConfigValueUpdated")
        .withArgs(key, en0x(target));
      expect(await daemonConfig.get(key)).to.equal(en0x(target));
    });
  }
});
