/**
 * Preloaded into a CLI child (`node --import`): any socket or DNS lookup is
 * written to $NET_LOG and refused, so a test can prove that a run sent nothing.
 */
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";

const refuse = (what) => {
  fs.appendFileSync(process.env.NET_LOG, `${what}\n`);
  throw new Error(`network use refused by the test: ${what}`);
};
net.Socket.prototype.connect = () => refuse("connect");
dns.lookup = (host) => refuse(`lookup ${host}`);
