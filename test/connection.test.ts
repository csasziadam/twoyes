/** The check that a host keeps a connection open, tried against a host that does and one that does not. */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocketServer } from "ws";
import { hold, serve } from "../deploy/connection.ts";

test("a host that keeps connections passes, and one that cuts them does not", async () => {
  const good = serve(0, "127.0.0.1");
  const bad = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  bad.on("connection", (socket) => setTimeout(() => socket.terminate(), 50));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const url = (address: unknown) => `ws://127.0.0.1:${(address as AddressInfo).port}`;
  try {
    assert.equal((await hold(url(good.address()), 200, 20)).survived, true);
    assert.equal((await hold(url(good.address()), 200)).survived, true);
    assert.deepEqual(await hold(url(bad.address()), 200, 20), {
      seconds: 0,
      survived: false,
      reason: "closed with code 1006",
    });
  } finally {
    good.closeAllConnections();
    good.close();
    bad.close();
  }
});
