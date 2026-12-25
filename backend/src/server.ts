import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { prisma } from "./db/client.js";
import { OrderLifecycleSimulator } from "./services/simulator.service.js";

const env = getEnv();
const app = createApp(prisma);
const simulator = new OrderLifecycleSimulator(prisma, env.ORDER_SIM_INTERVAL_MS);

const server = app.listen(env.PORT, () => {
  console.log(`Twiggy Commerce API listening on http://localhost:${env.PORT}`);
  simulator.start();
});

async function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down Twiggy Commerce API...`);
  simulator.stop();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
