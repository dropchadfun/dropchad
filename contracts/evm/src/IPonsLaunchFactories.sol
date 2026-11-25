// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title IPonsV1LaunchFactory
/// @notice The one view the Pons V1 active factory offers to prove a token is its own.
///         `docs/SPEC.md` 12.2.1 and R12.27. The record layout is the verified source's
///         `ILaunchpad.LaunchedToken`, 13 fields: `deployer` is field 2, `exists` field 12.
interface IPonsV1LaunchFactory {
    struct LaunchedToken {
        address token;
        address deployer;
        address pairedToken;
        address positionManager;
        uint256 positionId;
        uint256 dexId;
        uint256 launchConfigId;
        uint256 restrictionsEndBlock;
        uint256 supply;
        bool isToken0;
        uint24 poolFee;
        bool exists;
        uint256 initialBuyAmount;
    }

    /// @notice The record written at launch; all zero for a token this factory did not launch.
    function getLaunchedToken(address token) external view returns (LaunchedToken memory);
}

/// @title IPonsV2LaunchFactory
/// @notice The one view the Pons V2 factory offers to prove a token is its own.
///         `docs/SPEC.md` 12.2.1 and R12.27. The record layout is the verified source's
///         `ILaunchpadV2.LaunchedToken`, 15 fields: `deployer` is field 3, `exists` field 15.
///         `phase` is the source's `GraduationPhase` enum, ABI encoded as a `uint8`.
interface IPonsV2LaunchFactory {
    struct LaunchedToken {
        address token;
        address curve;
        address deployer;
        address creatorFeeRecipient;
        address pairToken;
        uint256 graduationThreshold;
        uint24 poolFee;
        int24 tickSpacing;
        uint16 creatorTaxBps;
        bool buybackEnabled;
        uint8 phase;
        uint256 sweptQuote;
        uint256 sweptTokens;
        uint256 sweptAt;
        bool exists;
    }

    /// @notice The record written at launch; all zero for a token this factory did not launch.
    function getLaunchedToken(address token) external view returns (LaunchedToken memory);
}
