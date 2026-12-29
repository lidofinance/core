// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

// See contracts/COMPILERS.md
// solhint-disable-next-line lido/fixed-compiler-version
pragma solidity ^0.8.25;

/// @dev Factory changes are gated by the Easy Track admin role, which the Aragon Voting holds, not the Agent.
interface IEasyTrack {
    function removeEVMScriptFactory(address evmScriptFactory) external;
}
