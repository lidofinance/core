import { ethers } from "hardhat";
import { DaoCall, executeScratchDecision } from "scripts/utils/scratch-governance";

import {
  Burner,
  StakingRouter,
  TriggerableWithdrawalsGateway,
  WithdrawalQueueERC721,
  WithdrawalsOracle,
} from "typechain-types";

import { loadContract } from "lib/contract";
import { makeTx } from "lib/deploy";
import { log } from "lib/log";
import { readNetworkState, Sk } from "lib/state-file";

const CIRCUIT_BREAKER_ABI = [
  "function getPauser(address _pausable) external view returns (address)",
  "function registerPauser(address _pausable, address _newPauser)",
];

export async function main() {
  const deployer = (await ethers.provider.getSigner()).address;
  const state = readNetworkState({ deployer });

  const lidoAddress = state[Sk.appLido].proxy.address;
  const agentAddress = state[Sk.appAgent].proxy.address;
  const nodeOperatorsRegistryAddress = state[Sk.appNodeOperatorsRegistry].proxy.address;
  const simpleDvtApp = state[Sk.appSimpleDvt].proxy.address;
  const circuitBreakerAddress = state[Sk.circuitBreaker].address;
  const burnerAddress = state[Sk.burner].proxy.address;
  const stakingRouterAddress = state[Sk.stakingRouter].proxy.address;
  const withdrawalQueueAddress = state[Sk.withdrawalQueueERC721].proxy.address;
  const accountingOracleAddress = state[Sk.accountingOracle].proxy.address;
  const accountingAddress = state[Sk.accounting].proxy.address;
  const withdrawalsOracleAddress = state[Sk.withdrawalsOracle].proxy.address;
  const depositSecurityModuleAddress = state[Sk.depositSecurityModule].address;
  const triggerableWithdrawalsGatewayAddress = state[Sk.triggerableWithdrawalsGateway].address;

  // StakingRouter
  const stakingRouter = await loadContract<StakingRouter>("StakingRouter", stakingRouterAddress);
  await makeTx(
    stakingRouter,
    "grantRole",
    [await stakingRouter.STAKING_MODULE_UNVETTING_ROLE(), depositSecurityModuleAddress],
    { from: deployer },
  );
  await makeTx(
    stakingRouter,
    "grantRole",
    [await stakingRouter.REPORT_EXITED_VALIDATORS_ROLE(), accountingOracleAddress],
    { from: deployer },
  );
  await makeTx(stakingRouter, "grantRole", [await stakingRouter.STAKING_MODULE_MANAGE_ROLE(), agentAddress], {
    from: deployer,
  });
  await makeTx(stakingRouter, "grantRole", [await stakingRouter.REPORT_REWARDS_MINTED_ROLE(), accountingAddress], {
    from: deployer,
  });

  // WithdrawalsOracle, WithdrawalQueue and TriggerableWithdrawalsGateway: the CircuitBreaker may pause them, with the
  // Agent as their pauser, as for the staking modules in 0140. On mainnet the vote registers the GateSeal committee.
  const withdrawalQueue = await loadContract<WithdrawalQueueERC721>("WithdrawalQueueERC721", withdrawalQueueAddress);
  if (circuitBreakerAddress) {
    const withdrawalsOracle = await loadContract<WithdrawalsOracle>("WithdrawalsOracle", withdrawalsOracleAddress);
    const triggerableWithdrawalsGateway = await loadContract<TriggerableWithdrawalsGateway>(
      "TriggerableWithdrawalsGateway",
      triggerableWithdrawalsGatewayAddress,
    );
    const circuitBreaker = new ethers.Contract(circuitBreakerAddress, CIRCUIT_BREAKER_ABI, ethers.provider);
    const registerPauserCalls: DaoCall[] = [];
    for (const pausable of [withdrawalsOracle, withdrawalQueue, triggerableWithdrawalsGateway]) {
      await makeTx(pausable, "grantRole", [await pausable.PAUSE_ROLE(), circuitBreakerAddress], { from: deployer });
      const pausableAddress = await pausable.getAddress();
      if (ethers.getAddress(await circuitBreaker.getPauser(pausableAddress)) !== ethers.getAddress(agentAddress)) {
        registerPauserCalls.push({
          to: circuitBreakerAddress,
          data: circuitBreaker.interface.encodeFunctionData("registerPauser", [pausableAddress, agentAddress]),
        });
      }
    }
    // The Agent is the CircuitBreaker admin, so only it registers pausers
    if (registerPauserCalls.length > 0) {
      await executeScratchDecision(
        { description: "Scratch CircuitBreaker pausers of the core", agent: registerPauserCalls },
        state,
      );
    }
  } else {
    log(`CircuitBreaker is not specified or deployed: skipping its PAUSE_ROLE and pausers of the core contracts`);
    log.emptyLine();
  }

  await makeTx(withdrawalQueue, "grantRole", [await withdrawalQueue.FINALIZE_ROLE(), lidoAddress], {
    from: deployer,
  });

  await makeTx(withdrawalQueue, "grantRole", [await withdrawalQueue.ORACLE_ROLE(), accountingOracleAddress], {
    from: deployer,
  });

  // Burner
  const burner = await loadContract<Burner>("Burner", burnerAddress);
  const requestBurnSharesRole = await burner.REQUEST_BURN_SHARES_ROLE();
  // NB: REQUEST_BURN_SHARES_ROLE is already granted to Lido in Burner constructor
  // TODO: upon TW upgrade NOR dont need the role anymore
  await makeTx(burner, "grantRole", [requestBurnSharesRole, nodeOperatorsRegistryAddress], {
    from: deployer,
  });
  await makeTx(burner, "grantRole", [requestBurnSharesRole, simpleDvtApp], {
    from: deployer,
  });
  await makeTx(burner, "grantRole", [requestBurnSharesRole, accountingAddress], {
    from: deployer,
  });
}
