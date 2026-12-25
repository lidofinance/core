import { ICircuitBreaker, WithdrawalsManagerProxy, WithdrawalVault } from "typechain-types";

import { encodeFunctionCall, ether, getAddress, impersonate, loadContract, makeTx, readNetworkState, Sk } from "lib";

const PQ_PAUSABLES = [
  Sk.pqRequestGateway,
  Sk.pqRegistrationAdapterCSM,
  Sk.pqRegistrationAdapterCSM0x02,
  Sk.pqRegistrationAdapterCM,
  Sk.pqConsolidationAdapter,
];

export async function skip(): Promise<boolean> {
  const address = getAddress(Sk.withdrawalVault, readNetworkState());
  const withdrawalVault = await loadContract<WithdrawalVault>("WithdrawalVault", address);
  return (await withdrawalVault.getContractVersion()) === 4n;
}

// Stands in for the upgrade vote on forks: the real one is a script in lidofinance/scripts
export async function main() {
  const state = readNetworkState();

  const agent = await impersonate(getAddress(Sk.appAgent, state), ether("100"));
  const circuitBreaker = await loadContract<ICircuitBreaker>(
    "ICircuitBreaker",
    getAddress(Sk.circuitBreaker, state),
    agent,
  );
  const circuitBreakerCommittee = state[Sk.gateSeal].sealingCommittee;
  for (const key of PQ_PAUSABLES) {
    await makeTx(circuitBreaker, "registerPauser", [getAddress(key, state), circuitBreakerCommittee], {
      from: agent.address,
    });
  }

  const proxyAddress = getAddress(Sk.withdrawalVault, state);
  const proxy = await loadContract<WithdrawalsManagerProxy>("WithdrawalsManagerProxy", proxyAddress);
  const admin = await impersonate(await proxy.proxy_getAdmin(), ether("100"));
  const proxyAsAdmin = await loadContract<WithdrawalsManagerProxy>("WithdrawalsManagerProxy", proxyAddress, admin);

  await makeTx(
    proxyAsAdmin,
    "proxy_upgradeTo",
    [
      state[Sk.withdrawalVault].implementation.address,
      await encodeFunctionCall("WithdrawalVault", "finalizeUpgrade_v4", []),
    ],
    { from: admin.address },
  );
}
