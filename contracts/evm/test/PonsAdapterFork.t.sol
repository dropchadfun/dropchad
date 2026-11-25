// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {DropFactoryV7} from "../src/DropFactoryV7.sol";
import {IDropFactoryV3} from "../src/IDropFactoryV3.sol";
import {IDropV1} from "../src/IDropV1.sol";
import {IPonsV2LaunchFactory} from "../src/IPonsLaunchFactories.sol";
import {PonsV1Adapter} from "../src/PonsV1Adapter.sol";
import {PonsV2Adapter} from "../src/PonsV2Adapter.sol";
import {MerkleHelper} from "./MerkleHelper.sol";
import {MockERC20} from "./MockERC20.sol";

/// @notice The deployed V2 factory's launch call and fee.
interface IPonsV2Launch {
    struct Socials {
        string twitter;
        string telegram;
        string discord;
        string website;
        string farcaster;
    }

    struct TokenParams {
        string name;
        string symbol;
        string logo;
        string description;
        Socials socials;
        address creatorFeeRecipient;
        uint16 creatorTaxBps;
        bool buybackEnabled;
        bytes32 expectedEconomics;
        bytes32 salt;
    }

    function launchFee() external view returns (uint256);

    function launchToken(TokenParams calldata params, uint256 launchConfigId, address pairToken)
        external
        payable
        returns (address token, address curve);
}

/// @notice The deployed V2 bonding curve, `buy`.
interface IPonsV2CurveBuy {
    function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) external payable returns (uint256);
}

/// @notice A forge cheatcode the pinned forge-std does not declare yet.
interface IVmEvmVersion {
    function setEvmVersion(string calldata evm) external;
}

/// @notice A token that only claims to be from Pons: it answers the Pons token views.
contract FakePonsToken is MockERC20 {
    address public immutable launchFactory;
    address public immutable deployer;
    address public immutable curve;

    constructor(address factory_, address deployer_, address curve_) MockERC20("Fake Pons", "FAKE", 18) {
        launchFactory = factory_;
        deployer = deployer_;
        curve = curve_;
    }
}

/// @title PonsAdapterFork
/// @notice Robinhood mainnet fork. The adapters deployed on the
///         fork, both Pons factories allowed through the Safe and the timelock in one batch,
///         then real Pons coins through `createDrop` with `tokenFactory` set: create, fund,
///         activate, claim, refund, amount in equals claim plus refund. A fake token is refused.
///         Skipped without `ROBINHOOD_MAINNET_RPC_URL`.
/// @dev Reads only. Nothing is sent to the real chain.
///      The public RPC keeps only recent state, so `FORK_BLOCK` goes stale. To refresh: set
///      `FORK_BLOCK` to `cast block-number`, set `RECENT_COIN` to a V2 coin from a
///      `TokenLaunched` log in the hour before it, and check `HMM_HOLDER` still holds `TOTAL`.
contract PonsAdapterFork is Test {
    uint256 internal constant FORK_BLOCK = 116_717_441;

    DropFactoryV7 internal constant FACTORY = DropFactoryV7(0x6988AC05CB7cc0e638331CEB9608a728ACf708Af);
    address internal constant TIMELOCK = 0x8089bc02641DA493EB2e623D7Cde885C64a93427;
    address internal constant SAFE = 0xf7c7868c11E768c89B637835Af7738Eef90214FF;
    address internal constant RELAYER = 0xb2FBA2B3c804dEd12Edc4b46473baf228cfF9769;
    address internal constant PONS_V2 = 0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e;
    address internal constant PONS_V1 = 0xA5aAb3F0c6EeadF30Ef1D3Eb997108E976351feB;

    /// @dev A V2 coin launched at block 116,716,298, on its curve, creator tax 300 bps.
    address internal constant RECENT_COIN = 0x01db7687276EAe013F287edcb904960116462357;
    /// @dev HMM, a V1 active coin, and a plain wallet that holds it.
    address internal constant HMM = 0x7FE995a80075dF3Dc8Ae11A9b82c7FE4202CD87f;
    address internal constant HMM_HOLDER = 0xe935Edba229b31B65df30Bc1E214df5533969a1e;

    uint256 internal constant AMOUNT_A = 1234.567_890_123_456_789_012 ether;
    uint256 internal constant AMOUNT_B = 765.432_109_876_543_210_988 ether;
    uint256 internal constant TOTAL = AMOUNT_A + AMOUNT_B;
    uint256 internal constant NATIVE_FEE = 0.0001 ether;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal refundTo = makeAddr("refund");

    PonsV2Adapter internal v2Adapter;
    PonsV1Adapter internal v1Adapter;
    uint256 private _nonce;

    function setUp() public {
        string memory rpc = vm.envOr("ROBINHOOD_MAINNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc, FORK_BLOCK);
        // Pons contracts are built for cancun (PUSH0 and more); this suite runs paris.
        IVmEvmVersion(address(vm)).setEvmVersion("cancun");
        assertEq(block.chainid, 4663, "Robinhood mainnet");
        assertEq(FACTORY.owner(), TIMELOCK, "the timelock owns the factory");

        v2Adapter = new PonsV2Adapter(PONS_V2);
        v1Adapter = new PonsV1Adapter(PONS_V1);
    }

    // -----------------------------------------------------------------------
    // before the batch
    // -----------------------------------------------------------------------

    function test_Fork_BeforeTheBatch_FactoryNotAllowed() public {
        assertTrue(v2Adapter.isTokenFromFactory(RECENT_COIN), "a Pons coin");
        (IDropFactoryV3.CreateParams memory p,) = _buildParams(RECENT_COIN, PONS_V2);
        vm.prank(RELAYER);
        vm.expectRevert(IDropFactoryV3.FactoryNotAllowed.selector);
        FACTORY.createDrop(p);
    }

    // -----------------------------------------------------------------------
    // after the batch
    // -----------------------------------------------------------------------

    function test_Fork_Batch_AllowsBothFactories() public {
        _allowBothThroughTimelock();
        assertTrue(FACTORY.allowedTokenFactory(PONS_V2), "V2 allowed");
        assertTrue(FACTORY.allowedTokenFactory(PONS_V1), "V1 allowed");
        assertEq(FACTORY.tokenFactoryAdapter(PONS_V2), address(v2Adapter), "V2 adapter");
        assertEq(FACTORY.tokenFactoryAdapter(PONS_V1), address(v1Adapter), "V1 adapter");
    }

    /// @dev A coin launched on the fork through the real V2 factory, bought in its first
    ///      second, inside the snipe window, then dropped.
    function test_Fork_V2_CoinLaunchedOnTheFork_InEqualsOut() public {
        _allowBothThroughTimelock();

        address launcher = makeAddr("launcher");
        uint256 fee = IPonsV2Launch(PONS_V2).launchFee();
        vm.deal(launcher, fee);
        vm.prank(launcher);
        (address token, address curve) = IPonsV2Launch(PONS_V2).launchToken{value: fee}(_params(), 0, address(0));
        assertTrue(v2Adapter.isTokenFromFactory(token), "the new coin is from Pons V2");
        assertEq(v2Adapter.getTokenDeployer(token), launcher, "its deployer");

        address buyer = makeAddr("snipe second buyer");
        vm.deal(buyer, 0.01 ether);
        vm.prank(buyer);
        uint256 bought = IPonsV2CurveBuy(curve).buy{value: 0.01 ether}(0.01 ether, 0, buyer);
        console2.log("bought in the launch second", bought);

        _runDrop(token, PONS_V2, buyer);
    }

    function test_Fork_V2_CoinLaunchedWithinTheHour_InEqualsOut() public {
        _allowBothThroughTimelock();
        IPonsV2LaunchFactory.LaunchedToken memory r = IPonsV2LaunchFactory(PONS_V2).getLaunchedToken(RECENT_COIN);
        assertTrue(r.exists, "from Pons V2");
        assertEq(r.phase, 0, "on its curve");

        address buyer = makeAddr("curve buyer");
        vm.deal(buyer, 0.01 ether);
        vm.prank(buyer);
        IPonsV2CurveBuy(r.curve).buy{value: 0.01 ether}(0.01 ether, 0, buyer);

        _runDrop(RECENT_COIN, PONS_V2, buyer);
    }

    function test_Fork_V1_Hmm_InEqualsOut() public {
        _allowBothThroughTimelock();
        assertTrue(v1Adapter.isTokenFromFactory(HMM), "from Pons V1 active");
        _runDrop(HMM, PONS_V1, HMM_HOLDER);
    }

    function test_Fork_PerFactory_EachCoinOnlyOnItsOwnAdapter() public view {
        assertFalse(v1Adapter.isTokenFromFactory(RECENT_COIN), "V2 coin, V1 adapter");
        assertFalse(v2Adapter.isTokenFromFactory(HMM), "V1 coin, V2 adapter");
    }

    function test_Fork_FakePonsToken_Refused() public {
        _allowBothThroughTimelock();
        FakePonsToken fake = new FakePonsToken(PONS_V2, makeAddr("someone"), makeAddr("a curve"));
        assertEq(fake.launchFactory(), PONS_V2, "it claims Pons V2");
        assertFalse(v2Adapter.isTokenFromFactory(address(fake)), "the adapter says no");

        (IDropFactoryV3.CreateParams memory p,) = _buildParams(address(fake), PONS_V2);
        vm.prank(RELAYER);
        vm.expectRevert(IDropFactoryV3.TokenNotFromFactory.selector);
        FACTORY.createDrop(p);
    }

    // -----------------------------------------------------------------------
    // helpers
    // -----------------------------------------------------------------------

    function _runDrop(address token, address tokenFactory, address holder) internal {
        IERC20 t = IERC20(token);
        uint256 supplyBefore = t.totalSupply();
        assertGe(t.balanceOf(holder), TOTAL, "the holder has enough");
        assertFalse(FACTORY.allowedToken(token), "not on the address list");

        IDropV1 drop = _create(token, tokenFactory);

        uint256 holderBefore = t.balanceOf(holder);
        vm.prank(holder);
        assertTrue(t.transfer(address(drop), TOTAL), "transfer returns true");
        uint256 sentIn = holderBefore - t.balanceOf(holder);
        uint256 held = t.balanceOf(address(drop));
        _payNativeFee(address(drop));

        drop.activate();
        drop.claim(0, alice, AMOUNT_A, MerkleHelper.proofOf(_leaves(address(drop)), 0));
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

    /// @dev The real path, one batch: the Safe schedules both on the timelock, 48 hours pass,
    ///      the Safe executes.
    function _allowBothThroughTimelock() internal {
        TimelockController tl = TimelockController(payable(TIMELOCK));
        address[] memory targets = new address[](2);
        uint256[] memory values = new uint256[](2);
        bytes[] memory payloads = new bytes[](2);
        targets[0] = address(FACTORY);
        targets[1] = address(FACTORY);
        payloads[0] = abi.encodeCall(DropFactoryV7.setTokenFactoryAllowed, (PONS_V2, address(v2Adapter), true));
        payloads[1] = abi.encodeCall(DropFactoryV7.setTokenFactoryAllowed, (PONS_V1, address(v1Adapter), true));
        bytes32 salt = keccak256("pons adapters fork");
        uint256 delay = tl.getMinDelay();

        vm.prank(SAFE);
        tl.scheduleBatch(targets, values, payloads, bytes32(0), salt, delay);
        vm.warp(block.timestamp + delay);
        vm.prank(SAFE);
        tl.executeBatch(targets, values, payloads, bytes32(0), salt);
    }

    function _create(address token, address tokenFactory) internal returns (IDropV1 drop) {
        (IDropFactoryV3.CreateParams memory p, address predicted) = _buildParams(token, tokenFactory);
        vm.prank(RELAYER);
        drop = IDropV1(FACTORY.createDrop(p));
        assertEq(address(drop), predicted, "predicted address");
    }

    /// @dev The create params and the predicted drop, read before any `expectRevert`.
    function _buildParams(address token, address tokenFactory)
        internal
        returns (IDropFactoryV3.CreateParams memory p, address predicted)
    {
        bytes32 commitment = keccak256(abi.encode("pons adapter fork", token, ++_nonce));
        predicted = FACTORY.predictDrop(RELAYER, commitment, 1);
        p = IDropFactoryV3.CreateParams({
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
            tokenFactory: tokenFactory,
            nativeFee: NATIVE_FEE
        });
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

    function _params() internal pure returns (IPonsV2Launch.TokenParams memory) {
        return IPonsV2Launch.TokenParams({
            name: "Fork Coin",
            symbol: "FORK",
            logo: "",
            description: "",
            socials: IPonsV2Launch.Socials("", "", "", "", ""),
            creatorFeeRecipient: address(0),
            creatorTaxBps: 0,
            buybackEnabled: false,
            expectedEconomics: bytes32(0),
            salt: keccak256("fork coin")
        });
    }
}
