import { ZeroAddress } from "ethers";

import { ICircuitBreaker, LidoLocator, WithdrawalsManagerProxy, WithdrawalVault } from "typechain-types";

import { encodeFunctionCall, ether, getAddress, impersonate, loadContract, makeTx, readNetworkState, Sk } from "lib";

// A fixed limit rather than the node's estimate, see `0500-mock-pq-upgrade`
const REGISTER_PAUSER_GAS_LIMIT = 500_000n;

export async function skip(): Promise<boolean> {
  const state = readNetworkState();
  const proxy = await loadContract<WithdrawalsManagerProxy>(
    "WithdrawalsManagerProxy",
    getAddress(Sk.withdrawalVault, state),
  );
  return (await proxy.implementation()) === state[Sk.withdrawalVault].implementation.address;
}

// Stands in for the upgrade vote on forks: the real one is a script in lidofinance/depot.
// A rerun after a redeployment enacts the new contracts.
export async function main() {
  const state = readNetworkState();

  const proxyAddress = getAddress(Sk.withdrawalVault, state);
  const proxy = await loadContract<WithdrawalsManagerProxy>("WithdrawalsManagerProxy", proxyAddress);
  const withdrawalVault = await loadContract<WithdrawalVault>("WithdrawalVault", proxyAddress);
  const isFinalized = (await withdrawalVault.getContractVersion()) >= 5n;
  const setupCalldata = isFinalized ? "0x" : await encodeFunctionCall("WithdrawalVault", "finalizeUpgrade_v5", []);

  const admin = await impersonate(await proxy.proxy_getAdmin(), ether("100"));
  const proxyAsAdmin = await loadContract<WithdrawalsManagerProxy>("WithdrawalsManagerProxy", proxyAddress, admin);
  await makeTx(proxyAsAdmin, "proxy_upgradeTo", [state[Sk.withdrawalVault].implementation.address, setupCalldata], {
    from: admin.address,
  });

  const agent = await impersonate(getAddress(Sk.appAgent, state), ether("100"));
  const circuitBreaker = await loadContract<ICircuitBreaker>(
    "ICircuitBreaker",
    getAddress(Sk.circuitBreaker, state),
    agent,
  );
  // The locator keeps the previous gateway
  const locator = await loadContract<LidoLocator>("LidoLocator", getAddress(Sk.lidoLocator, state));
  const registrations = [
    [getAddress(Sk.triggerableWithdrawalsGateway, state), state[Sk.gateSeal].sealingCommittee],
    [await locator.triggerableWithdrawalsGateway(), ZeroAddress],
  ];
  for (const registration of registrations) {
    await makeTx(circuitBreaker, "registerPauser", registration, {
      from: agent.address,
      gasLimit: REGISTER_PAUSER_GAS_LIMIT,
    });
  }
}
