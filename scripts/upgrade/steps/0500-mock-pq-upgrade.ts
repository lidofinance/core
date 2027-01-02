import { WithdrawalsManagerProxy, WithdrawalVault } from "typechain-types";

import { encodeFunctionCall, ether, getAddress, impersonate, loadContract, makeTx, readNetworkState, Sk } from "lib";

// Stands in for the upgrade vote on forks: the real one is a script in lidofinance/scripts.
// It has no `skip()`: it checks the chain itself, so a rerun after a redeployment enacts the new implementation.
export async function main() {
  const state = readNetworkState();

  const proxyAddress = getAddress(Sk.withdrawalVault, state);
  const implementation = state[Sk.withdrawalVault].implementation.address;
  const proxy = await loadContract<WithdrawalsManagerProxy>("WithdrawalsManagerProxy", proxyAddress);
  // The Gloas vote installs and finalizes the same implementation where Gloas is not enacted yet
  if ((await proxy.implementation()) === implementation) return;

  const withdrawalVault = await loadContract<WithdrawalVault>("WithdrawalVault", proxyAddress);
  const isFinalized = (await withdrawalVault.getContractVersion()) >= 4n;
  const setupCalldata = isFinalized
    ? "0x"
    : await encodeFunctionCall("WithdrawalVault__LIP46", "finalizeUpgrade_v4", []);

  const admin = await impersonate(await proxy.proxy_getAdmin(), ether("100"));
  const proxyAsAdmin = await loadContract<WithdrawalsManagerProxy>("WithdrawalsManagerProxy", proxyAddress, admin);
  await makeTx(proxyAsAdmin, "proxy_upgradeTo", [implementation, setupCalldata], { from: admin.address });
}
