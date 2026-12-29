// SPDX-FileCopyrightText: 2026 Lido <info@lido.fi>
// SPDX-License-Identifier: GPL-3.0

// See contracts/COMPILERS.md
// solhint-disable-next-line lido/fixed-compiler-version
pragma solidity ^0.8.25;

/// @dev The tiebreaker part of DualGovernance; its `Duration` type is a uint32.
interface IDualGovernanceTiebreaker {
    struct TiebreakerDetails {
        bool isTie;
        address tiebreakerCommittee;
        uint32 tiebreakerActivationTimeout;
        address[] sealableWithdrawalBlockers;
    }

    function addTiebreakerSealableWithdrawalBlocker(address sealableWithdrawalBlocker) external;

    function removeTiebreakerSealableWithdrawalBlocker(address sealableWithdrawalBlocker) external;

    function getTiebreakerDetails() external view returns (TiebreakerDetails memory);
}
