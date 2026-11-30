import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createCaladriusServer } from "./createServer.js";

await serveStdio(() => createCaladriusServer());
