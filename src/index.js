import http from 'node:http';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { config, validateConfig } from './config.js';
import {
  handlePay,
  handlePriority,
  handlePurge,
  handleQueue,
  registerCommands,
} from './commands.js';
import { QueueService } from './queue.js';
import { createQueueStore } from './queue-store.js';
import { checkOrderChannel, registerTicketHandlers } from './tickets.js';

try {
  validateConfig();
} catch (error) {
  console.error(`[config] ${error.message}`);
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

const queueService = new QueueService({
  client,
  channelId: config.queueChannelId,
  color: config.embedColor,
  store: createQueueStore(),
});

registerTicketHandlers(client, queueService);
registerCommands(client);

// Render (and similar PaaS hosts) provide a PORT and expect the service to
// answer HTTP health checks. The bot itself needs no web traffic.
const port = Number(process.env.PORT);
let healthServer = null;

if (Number.isInteger(port) && port > 0) {
  healthServer = http.createServer((request, response) => {
    if (request.url === '/' || request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ ok: true, bot: client.isReady() ? 'ready' : 'starting' }),
      );
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('Not found');
  });

  healthServer.listen(port, '0.0.0.0', () => {
    console.log(`[http] Health server listening on port ${port}`);
  });
}

client.on(Events.InteractionCreate, (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === 'purge') {
    void handlePurge(interaction);
  } else if (interaction.commandName === 'priority') {
    void handlePriority(interaction, queueService);
  } else if (interaction.commandName === 'queue') {
    void handleQueue(interaction, queueService);
  } else if (interaction.commandName === 'pay') {
    void handlePay(interaction);
  }
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[ready] Logged in as ${readyClient.user.tag}`);
  console.log(`[ready] Watching for channels matching ${config.ticketChannelPattern}`);
  await checkOrderChannel(readyClient);
  await queueService.init();
});

client.on(Events.Error, (error) => {
  console.error('[client error]', error);
});

process.on('unhandledRejection', (reason) => {
  console.error('[unhandled rejection]', reason);
});

async function shutdown(signal) {
  console.log(`[shutdown] ${signal} received, disconnecting…`);
  await client.destroy();
  healthServer?.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

client.login(config.token).catch((error) => {
  console.error(`[login] ${error.message}`);
  process.exitCode = 1;
});
