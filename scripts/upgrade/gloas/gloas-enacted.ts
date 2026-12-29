import { ethers } from "hardhat";

import { getAddress, log, readNetworkState, Sk } from "lib";

/**
 * Whether the network already runs the Gloas upgrade: the ConsolidationGateway that the live locator lists has
 * `GLOAS_SLOT`, and the gateway before the upgrade has no such getter. On such a network (Hoodi since the Gloas
 * vote of 2026-12-11) the Gloas steps skip, so the later steps run on the live Gloas contracts.
 *
 * @dev Keyed on the chain, not on the state file: `Sk.upgradeTemplate` may hold the finished template of an earlier
 *      release, as on mainnet with SRv3. Any failure of the call counts as "not enacted", so the steps run.
 */
export async function isGloasUpgradeEnacted(): Promise<boolean> {
  const state = readNetworkState();
  const locator = new ethers.Contract(
    getAddress(Sk.lidoLocator, state),
    ["function consolidationGateway() view returns (address)"],
    ethers.provider,
  );
  const gateway = new ethers.Contract(
    await locator.consolidationGateway(),
    ["function GLOAS_SLOT() view returns (uint256)"],
    ethers.provider,
  );
  try {
    const gloasSlot = await gateway.GLOAS_SLOT();
    log(`The Gloas upgrade is enacted: the live ConsolidationGateway has GLOAS_SLOT ${gloasSlot}`);
    return true;
  } catch {
    return false;
  }
}
