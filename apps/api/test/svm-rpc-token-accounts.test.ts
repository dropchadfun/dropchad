/**
 * `getTokenAccountsByOwner`, the tenth read of the Solana RPC client: the token accounts one
 * owner holds under one token program, decoded as `getAccountInfo` does.
 * It goes through the same call path, so the retry holds for it too.
 */
import { describe, expect, it } from "vitest";

import { pubkeyFromBase58, pubkeyToBase58 } from "../src/chain/svm/pubkey.js";
import { createSvmRpc, RpcError } from "../src/chain/svm/rpc.js";

const OWNER = new Uint8Array(32).fill(7);
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ACCOUNT_A = pubkeyToBase58(new Uint8Array(32).fill(8));
const ACCOUNT_B = pubkeyToBase58(new Uint8Array(32).fill(9));

/** A fetch that plays the given answers in order and keeps every request body. */
function script(answers: ReadonlyArray<() => Promise<Response>>) {
  const bodies: unknown[] = [];
  const fetchImpl = ((_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(init?.body as string));
    const next = answers[bodies.length - 1];
    if (next === undefined) throw new Error("more calls than answers");
    return next();
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies };
}

const json = (body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body)));
const status = (code: number) => () => Promise.resolve(new Response("", { status: code }));
const answer = (value: unknown) =>
  json({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value } });

const tokenAccount = (pubkey: string, lamports: number, bytes: number) => ({
  pubkey,
  account: {
    lamports,
    owner: TOKEN_PROGRAM,
    data: [Buffer.from(new Uint8Array(bytes).fill(1)).toString("base64"), "base64"],
    executable: false,
    rentEpoch: 0,
    space: bytes,
  },
});

describe("getTokenAccountsByOwner (W20.50)", () => {
  it("asks for the owner's accounts of one token program, base64, at the commitment", async () => {
    const { fetchImpl, bodies } = script([answer([])]);
    const rpc = createSvmRpc({ url: "https://rpc.invalid", fetchImpl });
    expect(
      await rpc.getTokenAccountsByOwner(OWNER, pubkeyFromBase58(TOKEN_PROGRAM), "confirmed"),
    ).toEqual([]);
    expect(bodies).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "getTokenAccountsByOwner",
        params: [
          pubkeyToBase58(OWNER),
          { programId: TOKEN_PROGRAM },
          { encoding: "base64", commitment: "confirmed" },
        ],
      },
    ]);
  });

  it("decodes each account with its address", async () => {
    const { fetchImpl } = script([
      answer([tokenAccount(ACCOUNT_A, 2_039_280, 165), tokenAccount(ACCOUNT_B, 2_074_080, 170)]),
    ]);
    const rpc = createSvmRpc({ url: "https://rpc.invalid", fetchImpl });
    const found = await rpc.getTokenAccountsByOwner(
      OWNER,
      pubkeyFromBase58(TOKEN_PROGRAM),
      "confirmed",
    );
    expect(found.map((f) => pubkeyToBase58(f.pubkey))).toEqual([ACCOUNT_A, ACCOUNT_B]);
    expect(found.map((f) => f.account.lamports)).toEqual([2_039_280n, 2_074_080n]);
    expect(found.map((f) => pubkeyToBase58(f.account.owner))).toEqual([
      TOKEN_PROGRAM,
      TOKEN_PROGRAM,
    ]);
    expect(found.map((f) => f.account.data.length)).toEqual([165, 170]);
  });

  it("an answer that is not a list is an error", async () => {
    const { fetchImpl } = script([answer(null)]);
    const rpc = createSvmRpc({ url: "https://rpc.invalid", fetchImpl });
    await expect(
      rpc.getTokenAccountsByOwner(OWNER, pubkeyFromBase58(TOKEN_PROGRAM), "confirmed"),
    ).rejects.toThrow(/getTokenAccountsByOwner/);
  });

  it("a JSON-RPC error answer is an RpcError", async () => {
    const { fetchImpl } = script([
      json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid param" } }),
    ]);
    const rpc = createSvmRpc({ url: "https://rpc.invalid", fetchImpl });
    await expect(
      rpc.getTokenAccountsByOwner(OWNER, pubkeyFromBase58(TOKEN_PROGRAM), "confirmed"),
    ).rejects.toBeInstanceOf(RpcError);
  });

  it("http 429 once: tried once more, as every call", async () => {
    const { fetchImpl, bodies } = script([status(429), answer([])]);
    const rpc = createSvmRpc({ url: "https://rpc.invalid", fetchImpl });
    expect(
      await rpc.getTokenAccountsByOwner(OWNER, pubkeyFromBase58(TOKEN_PROGRAM), "confirmed"),
    ).toEqual([]);
    expect(bodies).toHaveLength(2);
  });
});
