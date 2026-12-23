# Deploy Lido protocol middleware from scratch

## TL;DR

```shell
# Start a local Ethereum node
anvil -p 8555 --base-fee 0 --gas-price 0

# In a separate terminal, run the deployment script
bash scripts/dao-local-deploy.sh
```

## Requirements

Same as for the rest of the repo, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## General Information

The repository contains bash scripts for deploying the DAO across various environments:

- Local Node Deployment - `scripts/dao-local-deploy.sh` (Supports Ganache, Anvil, Hardhat Network, and other local
  Ethereum nodes)

The protocol requires configuration of numerous parameters for a scratch deployment. The default configurations are
stored in JSON files named `deployed-<deploy env>-defaults.json`, where `<deploy env>` represents the target
environment. Currently, a single default configuration file exists: `testnet-defaults.json`, which is tailored
for testnet deployments. This configuration differs from the mainnet setup, featuring shorter vote durations and more
frequent oracle report cycles, among other adjustments.

> [!NOTE]
> Some parameters in the default configuration file are intentionally set to `null`, indicating that they require
> further specification during the deployment process.

The deployment script performs the following steps regarding configuration:

1. Copies the appropriate default configuration file (e.g., `testnet-defaults.json`) to a new file named
   `deployed-<network name>.json`, where `<network name>` corresponds to a network configuration defined in
   `hardhat.config.js`.

2. Populates the `deployed-<network name>.json` file with specific contract addresses and transaction hashes as the
   deployment progresses.

Detailed information for each setup is provided in the sections below.

> [!NOTE]
> Aragon UI for Lido DAO is to be deprecated and replaced by a custom solution, thus not included in the deployment
> script, see https://research.lido.fi/t/discontinuation-of-aragon-ui-use/7992.

### Deployment Steps

A detailed overview of the deployment script's process:

- Prepare `deployed-<network name>.json` file
  - Copied from `testnet-defaults.json`
  - Enhanced with environment variable values, e.g., `DEPLOYER`
  - Progressively updated with deployed contract information
- (optional) Deploy DepositContract
  - Skipped if DepositContract address is pre-specified
- (optional) Deploy ENS
  - Skipped if ENS Registry address is pre-specified
- Deploy Aragon framework environment
- Deploy standard Aragon apps contracts (e.g., `Agent`, `Voting`)
- Deploy `LidoTemplate` contract
  - Auxiliary contract for DAO configuration
- Deploy Lido custom Aragon apps implementations (bases) for `Lido`, `NodeOperatorsRegistry`
- Register Lido APM name in ENS
- Deploy Aragon package manager contract `APMRegistry` (via `LidoTemplate`)
- Deploy Lido custom Aragon apps repo contracts (via `LidoTemplate`)
- Deploy Lido DAO (via `LidoTemplate`)
- Issue DAO tokens (via `LidoTemplate`)
- Deploy non-Aragon Lido contracts: `OracleDaemonConfig`, `LidoLocator`, `OracleReportSanityChecker`, `EIP712StETH`,
  `WstETH`, `WithdrawalQueueERC721`, `WithdrawalVault`, `LidoExecutionLayerRewardsVault`, `StakingRouter`,
  `DepositSecurityModule`, `AccountingOracle`, `HashConsensus` for AccountingOracle, `WithdrawalsOracle`,
  `HashConsensus` for WithdrawalsOracle, `Burner`
- Finalize Lido DAO deployment: issue unvested LDO tokens, set Aragon permissions, register Lido DAO name in Aragon ID
  (via `LidoTemplate`)
- Initialize non-Aragon Lido contracts
- Set parameters of `OracleDaemonConfig`
- (optional) Deploy Dual Governance from the external `dual-governance` repo
  - Only with a `[dualGovernance]` section in the scratch deploy params, see
    [Deployment With Dual Governance](#deployment-with-dual-governance)
- Setup non-Aragon permissions
- (optional) Deploy CSM and CMv2 from the external `community-staking-module` repo
  - Skipped on the in-memory Hardhat network and with `SKIP_STAKING_MODULES=true`, see
    [Deployment Without CSM and CMv2](#deployment-without-csm-and-cmv2)
- Plug staking modules: NodeOperatorsRegistry as Curated, SimpleDVT, and CSM/CMv2 if they were deployed
- Transfer all admin roles from deployer to `Agent`
  - OpenZeppelin admin roles: `Burner`, `HashConsensus` for `AccountingOracle`, `HashConsensus` for
    `WithdrawalsOracle`, `StakingRouter`, `AccountingOracle`, `WithdrawalsOracle`, `WithdrawalQueueERC721`,
    `OracleDaemonConfig`
  - OssifiableProxy admin roles: `LidoLocator`, `StakingRouter`, `AccountingOracle`, `WithdrawalsOracle`,
    `WithdrawalQueueERC721`
  - `DepositSecurityModule` owner
- (optional) Launch Dual Governance: the Agent's `RUN_SCRIPT_ROLE` and `EXECUTE_ROLE` move from `Voting` to the Dual
  Governance admin executor, and the `ResealManager` may pause and resume `WithdrawalQueueERC721` and
  `WithdrawalsOracle`

## Deployment Environments

### Local Deployment

This section describes how to deploy the DAO to a local development node (such as Anvil, Hardhat, or Ganache) running
at http://127.0.0.1:8555.

The deployment process utilizes the default test account `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`, which is derived
from the standard mnemonic phrase: `test test test test test test test test test test test junk`

To ensure a successful deployment, configure your local node with the default test accounts associated with this
mnemonic.

Follow these steps for local deployment:

1. Run `yarn install` (ensure repo dependencies are installed)
2. Run the node on port 8555 (for the commands, see subsections below)
3. Run the script `bash scripts/dao-local-deploy.sh` from root repo directory
4. Check out the artifacts in `deployed-local.json`

#### Supported Local Nodes

##### Anvil

```shell
anvil -p 8555 --mnemonic "test test test test test test test test test test test junk" --base-fee 0 --gas-price 0
```

##### Hardhat Node

```shell
yarn hardhat node
```

### Testnet Deployment

To do a testnet deployment, the following parameters must be set up via env variables:

- `DEPLOYER`. The deployer address. The deployer must own its private key. To ensure proper operation, it should have an
  adequate amount of ether. The total deployment gas cost is approximately 120,000,000 gas, and this cost can vary based
  on whether specific components of the environment, such as the DepositContract, are deployed or not.
- `RPC_URL`. Address of the Ethereum RPC node to use, e.g.: `https://<network>.infura.io/v3/<yourProjectId>`
- `GENESIS_FORK_VERSION`. Genesis fork version of the network to use, e.g. `0x00000000` for Mainnet, `0x90000069` for Sepolia,
  `0x10000910` for Hoodi. Used to properly calculate the deposit domain for the network. Required on every chain except
  chainId `1` (Mainnet, also the CI scratch node) and `31337` (local Hardhat/Anvil nodes), where it defaults to
  `0x00000000`.
- `GAS_PRIORITY_FEE`. Gas priority fee. By default set to `2`
- `GAS_MAX_FEE`. Gas max fee. By default set to `100`
- `WITHDRAWAL_QUEUE_BASE_URI`. BaseURI for WithdrawalQueueERC721. By default not set (left an empty string)
- `DSM_PREDEFINED_ADDRESS`. Address to use instead of deploying `DepositSecurityModule` or `null` otherwise. If used,
  the deposits can be made by calling `Lido.deposit` from the address.

Also you need to specify `DEPLOYER` private key in `accounts.json` under `/eth/<network>` like `"<network>": ["<key>"]`. See
`accounts.sample.json` for an example.

To start the deployment, run (the env variables must already be defined) from the root repo directory, e.g.:

```shell
bash scripts/scratch/dao-<network>-deploy.sh
```

Deployment artifacts information will be stored in `deployed-<network>.json`.

### Deployment Without CSM and CMv2

CSM and CMv2 live in the [community-staking-module](https://github.com/lidofinance/community-staking-module) repo and
are deployed from there. The default steps file `scripts/scratch/steps.json` includes step
`0135-deploy-staking-modules`, which clones that repo (`develop` branch) and deploys both modules with parameters taken
from the core deployment state. It exists so the integration tests in this repo get a protocol with all modules.

For environments where CSM and CMv2 are deployed by their own flow (e.g. devnets), skip step 0135:

```shell
SKIP_STAKING_MODULES=true
```

The skip takes effect only with `ALLOW_SKIP_STEPS=true`, which `scripts/utils/migration-env.sh` sets by default, so it
works for deployments run via `scripts/dao-deploy.sh`. Step `0140-plug-staking-modules` then plugs only
NodeOperatorsRegistry and SimpleDVT. Adding CSM and CMv2 to `StakingRouter` and activating them is left to their
deployment flow.

> [!IMPORTANT]
> The `ConsolidationMigrator` is deployed with immutable source and target module ids (`[consolidationMigrator]` in
> the scratch deploy params, by default `1` for NodeOperatorsRegistry and `4` for CMv2). When the modules are added
> separately, keep the order NodeOperatorsRegistry, SimpleDVT, CSM, CMv2, or set
> `CONSOLIDATION_MIGRATOR_SOURCE_MODULE_ID` and `CONSOLIDATION_MIGRATOR_TARGET_MODULE_ID` before the deployment.
> The target id also sets the immutable CMv2 module id of the `ConsolidationController`.
> Without step 0135 nothing checks the actual CMv2 id.

### Deployment With Dual Governance

Scratch deploys [Dual Governance](https://github.com/lidofinance/dual-governance) when its deploy params have a
`[dualGovernance]` section. Step `0125-deploy-dual-governance` deploys it from a pinned commit. `Voting` is the admin
proposer, the proposals canceller and the emergency governance proposer, as on mainnet. The deployer holds the
committee roles. Step `0160-launch-dual-governance` then puts the `Agent` under Dual Governance, as the mainnet launch
vote did. After it, every action of the `Agent` needs a Dual Governance proposal. Without the section both steps do
nothing and the `Agent` stays under `Voting`.

`scripts/scratch/deploy-params-dual-governance.toml` holds such a section with short delays for test networks. Append
it to a deploy params file:

```shell
cat scripts/scratch/deploy-params-testnet.toml scripts/scratch/deploy-params-dual-governance.toml > .local/deploy-params-dual-governance.toml
SCRATCH_DEPLOY_CONFIG=.local/deploy-params-dual-governance.toml
```

`yarn test:integration:scratch:dual-governance` deploys scratch this way and runs
`test/integration/dual-governance/dual-governance.integration.ts`. The same test also runs on mainnet and Hoodi forks,
where Dual Governance is live, and skips on a scratch deployment without it.

## Post-Deployment Tasks

### Publishing Sources to Etherscan

```shell
yarn verify:deployed --network <network> (--file <path-to-deployed-json>)
```

#### Issues with verification of part of the contracts deployed from factories

There are some contracts deployed from other contracts for which automatic hardhat etherscan verification fails:

- `AppProxyUpgradeable` of multiple contracts (`app:lido`, `app:node-operators-registry`, `app:oracle`,
  `app:voting`, ...)
- `KernelProxy` -- proxy for `Kernel`
- `AppProxyPinned` -- proxy for `EVMScriptRegistry`
- `MiniMeToken` -- LDO token
- `CallsScript` -- Aragon internal contract
- `EVMScriptRegistry` -- Aragon internal contract

The workaround used during Holesky deployment is to deploy auxiliary instances of these contracts standalone and verify
them via hardhat Etherscan plugin. After this Etherscan will mark the target contracts as verified by "Similar Match
Source Code".

Note that some contracts require additional auxiliary contracts to be deployed. Namely, the constructor of
`AppProxyPinned` depends on proxy implementation ("base" in Aragon terms) contract with `initialize()` function and
`Kernel` contract, which must return the implementation by call `kernel().getApp(KERNEL_APP_BASES_NAMESPACE, _appId)`.
See `@aragon/os/contracts/apps/AppProxyBase.sol` for the details.

### Initialization to Fully Operational State

In order to make the protocol fully operational, the following additional steps are required:

- add oracle committee members to `HashConsensus` contracts for `AccountingOracle` and `WithdrawalsOracle`:
  `HashConsensus.addMember`;
- initialize initial epoch for `HashConsensus` contracts for `AccountingOracle` and `WithdrawalsOracle`:
  `HashConsensus.updateInitialEpoch`;
- add guardians to `DepositSecurityModule`: `DepositSecurityModule.addGuardians`;
- resume protocol: `Lido.resume`;
- resume WithdrawalQueue: `WithdrawalQueueERC721.resume`;
- add at least one Node Operator: `NodeOperatorsRegistry.addNodeOperator`;
- add validator keys to the Node Operators: `NodeOperatorsRegistry.addSigningKeys`;
- set staking limits for the Node Operators: `NodeOperatorsRegistry.setNodeOperatorStakingLimit`.

> [!NOTE]
> Some of these actions require prior granting of the required roles, e.g. `STAKING_MODULE_MANAGE_ROLE` for
> `StakingRouter.addStakingModule`:

```js
await stakingRouter.grantRole(STAKING_MODULE_MANAGE_ROLE, agent.address, { from: agent.address });
await stakingRouter.addStakingModule(
  state.nodeOperatorsRegistry.deployParameters.stakingModuleTypeId,
  nodeOperatorsRegistry.address,
  NOR_STAKING_MODULE_STAKE_SHARE_LIMIT_BP,
  NOR_STAKING_MODULE_PRIORITY_EXIT_SHARE_THRESHOLD_BP,
  NOR_STAKING_MODULE_MODULE_FEE_BP,
  NOR_STAKING_MODULE_TREASURY_FEE_BP,
  NOR_STAKING_MODULE_MAX_DEPOSITS_PER_BLOCK,
  NOR_STAKING_MODULE_MIN_DEPOSIT_BLOCK_DISTANCE,
  { from: agent.address },
);
await stakingRouter.renounceRole(STAKING_MODULE_MANAGE_ROLE, agent.address, { from: agent.address });
```

## Protocol Parameters

This section describes part of the parameters and their values used during deployment. The values are specified in
`testnet-defaults.json`.

### OracleDaemonConfig

```python
# Parameters related to "bunker mode"
# See https://research.lido.fi/t/withdrawals-for-lido-on-ethereum-bunker-mode-design-and-implementation/3890/4
# and https://snapshot.org/#/lido-snapshot.eth/proposal/0xa4eb1220a15d46a1825d5a0f44de1b34644d4aa6bb95f910b86b29bb7654e330
# NB: BASE_REWARD_FACTOR: https://ethereum.github.io/consensus-specs/specs/phase0/beacon-chain/#rewards-and-penalties
NORMALIZED_CL_REWARD_PER_EPOCH = 64
NORMALIZED_CL_REWARD_MISTAKE_RATE_BP = 1000  # 10%
REBASE_CHECK_NEAREST_EPOCH_DISTANCE = 1
REBASE_CHECK_DISTANT_EPOCH_DISTANCE = 23  # 10% of AO 225 epochs frame
VALIDATOR_DELAYED_TIMEOUT_IN_SLOTS = 7200  # 1 day

# See https://snapshot.org/#/lido-snapshot.eth/proposal/0xa4eb1220a15d46a1825d5a0f44de1b34644d4aa6bb95f910b86b29bb7654e330 for "Requirement not be considered Delinquent"
VALIDATOR_DELINQUENT_TIMEOUT_IN_SLOTS = 28800  # 4 days

# See "B.3.I" of https://snapshot.org/#/lido-snapshot.eth/proposal/0xa4eb1220a15d46a1825d5a0f44de1b34644d4aa6bb95f910b86b29bb7654e330
NODE_OPERATOR_NETWORK_PENETRATION_THRESHOLD_BP = 100  # 1% network penetration for a single NO

# Time period of historical observations used for prediction of the rewards amount
# see https://research.lido.fi/t/withdrawals-for-lido-on-ethereum-bunker-mode-design-and-implementation/3890/4
PREDICTION_DURATION_IN_SLOTS = 50400  # 7 days

# Max period of delay for requests finalization in case of bunker due to negative rebase
# twice min governance response time - 3 days voting duration
FINALIZATION_MAX_NEGATIVE_REBASE_EPOCH_SHIFT = 1350  # 6 days
```
