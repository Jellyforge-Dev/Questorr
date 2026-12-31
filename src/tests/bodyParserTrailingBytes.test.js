import { afterEach, beforeEach, expect, it } from "vitest";
import express from "express";
import net from "node:net";
import zlib from "node:zlib";

// GHSA-27r3-jxmh-p828: bytes arriving after a compressed body had been read
// raised an uncaught exception, which ends the Questorr process.
let server;
let uncaught;
let previousListeners;
const recordUncaught = (err) => uncaught.push(err.message);

beforeEach(async () => {
  uncaught = [];
  previousListeners = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", recordUncaught);

  const app = express();
  app.use(express.json());
  app.post("/seerr-webhook", (req, res) => res.json(req.body));
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
});

afterEach(async () => {
  process.removeListener("uncaughtException", recordUncaught);
  previousListeners.forEach((listener) => process.on("uncaughtException", listener));
  await new Promise((resolve) => server.close(resolve));
});

it("survives extra bytes after a compressed JSON body", async () => {
  const chunk = (data) => Buffer.concat([Buffer.from(`${data.length.toString(16)}\r\n`), data, Buffer.from("\r\n")]);
  const body = Buffer.concat([zlib.gzipSync('{"subject":"Dune"}'), Buffer.alloc(4)]);

  const response = await new Promise((resolve, reject) => {
    const socket = net.connect(server.address().port, "127.0.0.1", () => {
      socket.write(
        "POST /seerr-webhook HTTP/1.1\r\nHost: test\r\nContent-Type: application/json\r\n" +
        "Content-Encoding: gzip\r\nTransfer-Encoding: chunked\r\n\r\n"
      );
      socket.write(chunk(body));
    });
    socket.on("error", reject);
    socket.once("data", (data) => {
      socket.write(Buffer.concat([chunk(Buffer.from("zzzz")), Buffer.from("0\r\n\r\n")]));
      setTimeout(() => { socket.destroy(); resolve(String(data)); }, 200);
    });
  });

  expect(response).toContain("200 OK");
  expect(response).toContain('{"subject":"Dune"}');
  expect(uncaught).toEqual([]);
});
