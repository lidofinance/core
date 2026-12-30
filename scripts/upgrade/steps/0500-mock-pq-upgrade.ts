import { ICircuitBreaker, WithdrawalsManagerProxy, WithdrawalVault } from "typechain-types";

import { encodeFunctionCall, ether, getAddress, impersonate, loadContract, makeTx, readNetworkState, Sk } from "lib";

const PQ_PAUSABLES = [
  Sk.pqRequestGateway,
  Sk.pqRegistrationAdapterCSM,
  Sk.pqRegistrationAdapterCSM0x02,
  Sk.pqRegistrationAdapterCM,
  Sk.pqConsolidationAdapter,
];

// A fixed limit rather than the node's estimate: a registration stores the timestamp of its block, so it costs more
// than the estimate if the block is mined one second later. About 110k gas is used.
const REGISTER_PAUSER_GAS_LIMIT = 500_000n;

// Stands in for the upgrade vote on forks: the real one is a script in lidofinance/scripts.
// It has no `skip()`: every action checks the chain, so a rerun after a redeployment enacts the new contracts.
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
    const pausable = getAddress(key, state);
    if ((await circuitBreaker.getPauser(pausable)) === circuitBreakerCommittee) continue;
    await makeTx(circuitBreaker, "registerPauser", [pausable, circuitBreakerCommittee], {
      from: agent.address,
      gasLimit: REGISTER_PAUSER_GAS_LIMIT,
    });
  }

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
