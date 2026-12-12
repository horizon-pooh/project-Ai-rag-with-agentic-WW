import { config, populate } from "dotenv";
import { readDataSource } from "./database.config.js";

const local = config({ path: ".env", processEnv: {}, quiet: true }).parsed ?? {};
const runtime = Object.fromEntries(Object.entries(local).filter(([key]) =>
  !/^(?:MIGRATION_|CONSOLE_MIGRATION_|CONSOLE_WORKER_|EMBEDDING_WORKER_|SEARCH_PEER_)/.test(key)));
populate(process.env, runtime);

const parsePort = (value: string | undefined): number => {
  const port = Number(value ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("PORT must be a valid port number");
  return port;
};

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  host: process.env.HOST ?? "127.0.0.1",
  port: parsePort(process.env.PORT),
  dataSource: readDataSource(process.env.DATA_SOURCE),
} as const;
