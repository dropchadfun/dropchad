// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {DropFactoryV7} from "../src/DropFactoryV7.sol";
import {IDropFactoryV3} from "../src/IDropFactoryV3.sol";
import {IDropV1} from "../src/IDropV1.sol";
import {FeeOnTransferERC20} from "./FeeOnTransferERC20.sol";
import {MerkleHelper} from "./MerkleHelper.sol";

/// @notice The deployed V2 launch factory record, `getLaunchedToken`.
interface IPonsV2Factory {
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

    function getLaunchedToken(address token) external view returns (LaunchedToken memory);
}

/// @notice The deployed V1 launch factory record, `getLaunchedToken`.
interface IPonsV1Factory {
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

    function getLaunchedToken(address token) external view returns (LaunchedToken memory);
}

/// @notice The deployed V2 bonding curve, `buy`.
interface IPonsV2Curve {
    function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) external payable returns (uint256);
}

/// @notice A forge cheatcode the pinned forge-std does not declare yet.
interface IVmEvmVersion {
    function setEvmVersion(string calldata evm) external;
}

/// @title PonsForkDrop
/// @notice Robinhood mainnet fork. Real Pons coins through the deployed `DropFactoryV7`:
///         allow through the Safe and the timelock, create, fund, activate, claim, refund.
///         The amount sent in equals the amount paid out. A fee on transfer token stops at
///         `activate` with `Underfunded`. Skipped without `ROBINHOOD_MAINNET_RPC_URL`.
/// @dev Reads only. Nothing is sent to the real chain.
///      The public RPC keeps only recent state, so `FORK_BLOCK` goes stale. To refresh: set
///      `FORK_BLOCK` to `cast block-number`, then check each holder still has at least `TOTAL`
///      with `cast call <token> "balanceOf(address)(uint256)" <holder> --block <FORK_BLOCK>`.
///      If one does not, pick a plain wallet (no code) from the token's recent `Transfer` logs.
contract PonsForkDrop is Test {
    uint256 internal constant FORK_BLOCK = 116_676_871;

    DropFactoryV7 internal constant FACTORY = DropFactoryV7(0x6988AC05CB7cc0e638331CEB9608a728ACf708Af);
    address internal constant TIMELOCK = 0x8089bc02641DA493EB2e623D7Cde885C64a93427;
    address internal constant SAFE = 0xf7c7868c11E768c89B637835Af7738Eef90214FF;
    address internal constant RELAYER = 0xb2FBA2B3c804dEd12Edc4b46473baf228cfF9769;
    IPonsV2Factory internal constant PONS_V2 = IPonsV2Factory(0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e);

    /// @dev FOOK, Pons V2, graduated (phase 2), creator tax 880 bps.
    address internal constant GRADUATED = 0x3bc9b7336B687ea3235C70Dcee2E9cd729921045;
    address internal constant GRADUATED_HOLDER = 0xD38139050EF3494E4673036E7262A9C9f7db14aE;
    /// @dev NETWORK, Pons V2, on its curve (phase 0), creator tax 199 bps.
    address internal constant ON_CURVE = 0x0c1346549B330C00F103E36453603D9F09fc91A4;
    /// @dev PONS, Pons V1 legacy factory, allowed by its address.
    address internal constant PONS = 0x39dBED3a2bd333467115dE45665cC57F813C4571;
    address internal constant PONS_HOLDER = 0x638979B9Cd38b3841B5ecFc6559F2b19581B8793;
    IPonsV1Factory internal constant PONS_V1_LEGACY = IPonsV1Factory(0x0c37a24F5D23A486FA692d1500881d698B1F77a4);
    IPonsV1Factory internal constant PONS_V1 = IPonsV1Factory(0xA5aAb3F0c6EeadF30Ef1D3Eb997108E976351feB);
    /// @dev HMM, Pons V1 active, allowed by its address.
    address internal constant HMM = 0x7FE995a80075dF3Dc8Ae11A9b82c7FE4202CD87f;
    address internal constant HMM_HOLDER = 0xe935Edba229b31B65df30Bc1E214df5533969a1e;
    /// @dev BUN, Pons V2 graduated, creator tax 0, allowed by its address.
    address internal constant BUN = 0x07EBB29a38Fbcb41563817e5E19f2ceC619C90D2;
    address internal constant BUN_HOLDER = 0xf1848c062B6577c916AFDc97336Ba9B775b3de09;
    /// @dev CASHCAT, not from Pons, allowed by its address.
    address internal constant CASHCAT = 0x020bfC650A365f8BB26819deAAbF3E21291018b4;
    address internal constant CASHCAT_HOLDER = 0x0030BCbf185ebf9130768bB80Ba897e06850A8FF;

    uint256 internal constant AMOUNT_A = 1234.567_890_123_456_789_012 ether;
    uint256 internal constant AMOUNT_B = 765.432_109_876_543_210_988 ether;
    uint256 internal constant TOTAL = AMOUNT_A + AMOUNT_B;
    uint256 internal constant NATIVE_FEE = 0.0001 ether;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal refundTo = makeAddr("refund");

    uint256 private _salt;

    function setUp() public {
        string memory rpc = vm.envOr("ROBINHOOD_MAINNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc, FORK_BLOCK);
        // Pons contracts are built for cancun (PUSH0 and more); this suite runs paris.
        IVmEvmVersion(address(vm)).setEvmVersion("cancun");
        assertEq(block.chainid, 4663, "Robinhood mainnet");
        assertEq(FACTORY.owner(), TIMELOCK, "the timelock owns the factory");
        assertTrue(FACTORY.allowedCreator(RELAYER), "the relayer creates");
        assertFalse(FACTORY.paused(), "not paused");
    }

    function test_Fork_PonsV2Graduated_InEqualsOut() public {
        IPonsV2Factory.LaunchedToken memory r = PONS_V2.getLaunchedToken(GRADUATED);
        assertTrue(r.exists, "from Pons V2");
        assertEq(r.phase, 2, "graduated, pool created");
        assertEq(r.creatorTaxBps, 880, "creator tax");
        _runDrop(GRADUATED, GRADUATED_HOLDER);
    }

    function test_Fork_PonsV2OnCurve_InEqualsOut() public {
        IPonsV2Factory.LaunchedToken memory r = PONS_V2.getLaunchedToken(ON_CURVE);
        assertTrue(r.exists, "from Pons V2");
        assertEq(r.phase, 0, "on its curve");
        assertEq(r.creatorTaxBps, 199, "creator tax");
        assertEq(r.pairToken, address(0), "paired with ETH");

        // A real buy from the real curve, the way a user gets the coin before graduation.
        address buyer = makeAddr("curve buyer");
        vm.deal(buyer, 0.01 ether);
        vm.prank(buyer);
        uint256 bought = IPonsV2Curve(r.curve).buy{value: 0.01 ether}(0.01 ether, 0, buyer);
        console2.log("bought from the curve", bought);
        _runDrop(ON_CURVE, buyer);
    }

    function test_Fork_PonsV1Legacy_ByAddress_InEqualsOut() public {
        IPonsV1Factory.LaunchedToken memory r = PONS_V1_LEGACY.getLaunchedToken(PONS);
        assertTrue(r.exists, "from the Pons V1 legacy factory");
        assertLt(r.restrictionsEndBlock, block.number, "launch window over");
        _runDrop(PONS, PONS_HOLDER);
    }

    function test_Fork_PonsV1_Hmm_ByAddress_InEqualsOut() public {
        IPonsV1Factory.LaunchedToken memory r = PONS_V1.getLaunchedToken(HMM);
        assertTrue(r.exists, "from the Pons V1 active factory");
        assertLt(r.restrictionsEndBlock, block.number, "launch window over");
        _runDrop(HMM, HMM_HOLDER);
    }

    function test_Fork_PonsV2_Bun_ByAddress_InEqualsOut() public {
        IPonsV2Factory.LaunchedToken memory r = PONS_V2.getLaunchedToken(BUN);
        assertTrue(r.exists, "from Pons V2");
        assertEq(r.phase, 2, "graduated, pool created");
        _runDrop(BUN, BUN_HOLDER);
    }

    function test_Fork_Cashcat_ByAddress_InEqualsOut() public {
        _runDrop(CASHCAT, CASHCAT_HOLDER);
    }

    function test_Fork_FeeOnTransfer_Underfunded_ThenCancel() public {
        FeeOnTransferERC20 fee = new FeeOnTransferERC20();
        address funder = makeAddr("funder");
        fee.mint(funder, TOTAL);
        _allowThroughTimelock(address(fee));

        IDropV1 drop = _create(address(fee));
        vm.prank(funder);
        IERC20(address(fee)).transfer(address(drop), TOTAL);
        _payNativeFee(address(drop));

        uint256 held = fee.balanceOf(address(drop));
        console2.log("fee token, sent in", TOTAL);
        console2.log("fee token, held by the drop", held);
        assertLt(held, TOTAL, "the drop got less than was sent");

        vm.expectRevert(IDropV1.Underfunded.selector);
        drop.activate();

        vm.warp(block.timestamp + 1 hours + 1);
        drop.cancelUnfunded();
        console2.log("fee token, back to the refund address", fee.balanceOf(refundTo));
        assertEq(uint256(drop.status()), uint256(IDropV1.Status.Cancelled), "cancelled");
        assertEq(fee.balanceOf(address(drop)), 0, "nothing left in the drop");
        assertEq(refundTo.balance, NATIVE_FEE, "the ETH fee went back");
    }

    // -----------------------------------------------------------------------
    // helpers
    // -----------------------------------------------------------------------

    function _runDrop(address token, address holder) internal {
        IERC20 t = IERC20(token);
        uint256 supplyBefore = t.totalSupply();
        assertGe(t.balanceOf(holder), TOTAL, "the holder has enough");
        assertEq(holder.code.length, 0, "the holder is a plain wallet");

        _allowThroughTimelock(token);
        IDropV1 drop = _create(token);

        uint256 holderBefore = t.balanceOf(holder);
        vm.prank(holder);
        assertTrue(t.transfer(address(drop), TOTAL), "transfer returns true");
        uint256 sentIn = holderBefore - t.balanceOf(holder);
        uint256 held = t.balanceOf(address(drop));
        _payNativeFee(address(drop));

        uint256 feeRecipientEth = FACTORY.feeRecipient().balance;
        drop.activate();
        assertEq(uint256(drop.status()), uint256(IDropV1.Status.Active), "active");
        assertEq(FACTORY.feeRecipient().balance - feeRecipientEth, NATIVE_FEE, "ETH fee paid");

        drop.claim(0, alice, AMOUNT_A, _proof(address(drop), 0));
        uint256 claimed = t.balanceOf(alice);

        vm.warp(block.timestamp + 1 days + 1);
        drop.refund();
        uint256 refunded = t.balanceOf(refundTo);

        console2.log("sent in", sentIn);
        console2.log("held by the drop", held);
        console2.log("paid out, claim", claimed);
        console2.log("paid out, refund", refunded);
        console2.log("left in the drop", t.balanceOf(address(drop)));

        assertEq(sentIn, TOTAL, "sent in");
        assertEq(held, TOTAL, "held equals sent");
        assertEq(claimed, AMOUNT_A, "claim exact");
        assertEq(refunded, AMOUNT_B, "refund exact");
        assertEq(claimed + refunded, sentIn, "in equals out");
        assertEq(t.balanceOf(address(drop)), 0, "nothing left");
        assertEq(t.totalSupply(), supplyBefore, "no burn, no mint");
        assertEq(uint256(drop.status()), uint256(IDropV1.Status.Finalized), "finalized");
    }

    /// @dev The real path: the Safe schedules on the timelock, 48 hours pass, the Safe executes.
    function _allowThroughTimelock(address token) internal {
        TimelockController tl = TimelockController(payable(TIMELOCK));
        bytes memory data = abi.encodeCall(DropFactoryV7.setTokenAllowed, (token, true));
        bytes32 salt = bytes32(++_salt);
        uint256 delay = tl.getMinDelay();
        assertEq(delay, 48 hours, "48 hour delay");

        vm.prank(SAFE);
        tl.schedule(address(FACTORY), 0, data, bytes32(0), salt, delay);
        vm.warp(block.timestamp + delay);
        vm.prank(SAFE);
        tl.execute(address(FACTORY), 0, data, bytes32(0), salt);
        assertTrue(FACTORY.allowedToken(token), "allowed");
    }

    function _create(address token) internal returns (IDropV1 drop) {
        bytes32 commitment = keccak256(abi.encode("pons fork", token));
        address predicted = FACTORY.predictDrop(RELAYER, commitment, 1);

        IDropFactoryV3.CreateParams memory p = IDropFactoryV3.CreateParams({
            asset: token,
            merkleRoot: MerkleHelper.rootOf(_leaves(predicted)),
            manifestHash: keccak256("manifest"),
            totalEntitlements: TOTAL,
            leafCount: 2,
            refundRecipient: refundTo,
            creatorCommitment: commitment,
            nonce: 1,
            fundingPeriod: 1 hours,
            claimPeriod: 1 days,
            tokenFactory: address(0),
            nativeFee: NATIVE_FEE
        });
        vm.prank(RELAYER);
        drop = IDropV1(FACTORY.createDrop(p));
        assertEq(address(drop), predicted, "predicted address");
    }

    function _payNativeFee(address drop) internal {
        address payer = makeAddr("eth payer");
        vm.deal(payer, NATIVE_FEE);
        vm.prank(payer);
        (bool ok,) = drop.call{value: NATIVE_FEE}("");
        assertTrue(ok, "ETH fee in");
    }

    function _leaves(address drop) internal view returns (bytes32[] memory) {
        address[] memory r = new address[](2);
        uint256[] memory a = new uint256[](2);
        (r[0], a[0]) = (alice, AMOUNT_A);
        (r[1], a[1]) = (bob, AMOUNT_B);
        return MerkleHelper.leaves(drop, block.chainid, r, a);
    }

    function _proof(address drop, uint256 index) internal view returns (bytes32[] memory) {
        return MerkleHelper.proofOf(_leaves(drop), index);
    }
}
