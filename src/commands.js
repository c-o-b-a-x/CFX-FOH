import {
  ApplicationCommandOptionType,
  ChannelType,
  Events,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { config } from './config.js';
import { buildPaymentEmbed, buildQueueEmbed } from './messages.js';

const MAX_PURGE = 1_000;
const BULK_LIMIT = 100;
const MAX_BULK_AGE_MS = 14 * 24 * 60 * 60 * 1_000;

export const purgeCommand = new SlashCommandBuilder()
  .setName('purge')
  .setDescription('Bulk delete recent messages in a channel')
  .setContexts(InteractionContextType.Guild)
  .addIntegerOption((option) =>
    option
      .setName('amount')
      .setDescription('Number of messages to delete (1-1000)')
      .setRequired(true)
      .setMinValue(1)
      .setMaxValue(MAX_PURGE),
  )
  .addChannelOption((option) =>
    option
      .setName('channel')
      .setDescription('Channel to purge (defaults to this channel)')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
  );

export const priorityCommand = new SlashCommandBuilder()
  .setName('priority')
  .setDescription('Manage queue priority for customers')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('add')
      .setDescription('Give a customer queue priority')
      .addUserOption((option) =>
        option.setName('user').setDescription('The customer').setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('remove')
      .setDescription('Remove a customer’s queue priority')
      .addUserOption((option) =>
        option.setName('user').setDescription('The customer').setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand.setName('list').setDescription('List customers with priority'),
  );

export const queueCommand = new SlashCommandBuilder()
  .setName('queue')
  .setDescription('Manage the order queue')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('remove')
      .setDescription('Remove a customer from the queue')
      .addUserOption((option) =>
        option.setName('user').setDescription('The customer').setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand.setName('refresh').setDescription('Refresh the queue embed'),
  )
  .addSubcommand((subcommand) =>
    subcommand.setName('list').setDescription('Show the current queue'),
  );

export const payCommand = new SlashCommandBuilder()
  .setName('pay')
  .setDescription('Show the payment methods for your order')
  .setContexts(InteractionContextType.Guild);

export function registerCommands(client) {
  const commands = [purgeCommand, priorityCommand, queueCommand, payCommand];

  const registerForGuild = async (guild) => {
    try {
      await guild.commands.set(commands);
      console.log(`[commands] Registered /purge, /priority, /queue and /pay in ${guild.name}`);
    } catch (error) {
      console.error(
        `[commands] Could not register commands in ${guild.name}: ${error.message}. ` +
          'Re-invite the bot with the applications.commands scope.',
      );
    }
  };

  client.once(Events.ClientReady, (readyClient) => {
    for (const guild of readyClient.guilds.cache.values()) {
      void registerForGuild(guild);
    }
  });

  client.on(Events.GuildCreate, (guild) => {
    void registerForGuild(guild);
  });
}

export async function handlePurge(interaction) {
  if (!config.purgeAllowedUserIds.includes(interaction.user.id)) {
    await interaction
      .reply({
        content: 'You are not allowed to use this command.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  if (!interaction.inGuild() || !interaction.guild) {
    await interaction
      .reply({
        content: 'This command only works inside a server.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  const amount = interaction.options.getInteger('amount', true);
  const selectedChannel = interaction.options.getChannel('channel');
  const targetChannel = selectedChannel ?? interaction.channel;

  if (!targetChannel || !targetChannel.isTextBased() || !('bulkDelete' in targetChannel)) {
    await interaction
      .reply({
        content: 'That channel does not support bulk deleting messages.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  const me = interaction.guild.members.me ?? (await interaction.guild.members.fetchMe());
  const permissions = targetChannel.permissionsFor(me);

  if (!permissions?.has(PermissionFlagsBits.ManageMessages)) {
    await interaction
      .reply({
        content: `I need the **Manage Messages** permission in ${targetChannel} to delete messages there.`,
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  if (!permissions.has(PermissionFlagsBits.ReadMessageHistory)) {
    await interaction
      .reply({
        content: `I need the **Read Message History** permission in ${targetChannel} to find messages to delete.`,
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await purgeMessages(targetChannel, amount);
    await interaction.editReply({ content: buildResultMessage(targetChannel, amount, result) });
    console.log(
      `[purge] ${interaction.user.tag} deleted ${result.deleted} message(s) in #${targetChannel.name}`,
    );
  } catch (error) {
    console.error(`[purge] Failed in #${targetChannel.name}: ${error.message}`);
    await interaction
      .editReply({ content: `Purge failed: ${error.message}` })
      .catch(() => {});
  }
}

export async function handlePriority(interaction, queueService) {
  if (await denyIfNotQueueAdmin(interaction)) return;
  if (await queueUnavailable(interaction, queueService)) return;

  const subcommand = interaction.options.getSubcommand();

  if (subcommand === 'list') {
    const { queued, reserved } = queueService.getPrioritySummary();
    const lines = [];

    if (queued.length > 0) {
      lines.push('**Priority customers in the queue**');
      for (const item of queued.slice(0, 25)) {
        lines.push(`⭐ **#${item.position}** <@${item.entry.userId}>`);
      }
      if (queued.length > 25) lines.push(`…and ${queued.length - 25} more.`);
    }

    if (reserved.length > 0) {
      if (lines.length > 0) lines.push('');
      lines.push('**Priority granted (not queued yet)**');
      const shown = reserved.slice(0, 25).map((id) => `<@${id}>`);
      if (reserved.length > 25) shown.push(`…and ${reserved.length - 25} more.`);
      lines.push(shown.join(', '));
    }

    if (lines.length === 0) lines.push('No customers have queue priority yet.');

    await interaction
      .reply({
        content: lines.join('\n'),
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const user = interaction.options.getUser('user', true);
    if (user.bot) {
      await interaction.editReply({
        content: 'Bots cannot be queued.',
        allowedMentions: { parse: [] },
      });
      return;
    }

    if (subcommand === 'add') {
      const result = await queueService.addPriority(user.id);
      let content;
      if (!result?.added) {
        content = `${user} already has queue priority.`;
      } else if (result.queued) {
        content = `⭐ Priority granted to ${user}. They are now **#${result.position}** in the queue, after the existing priority customers.`;
      } else {
        content =
          `⭐ Priority granted to ${user}. They are not in the queue yet; when they order, ` +
          'they will be placed after the current priority customers.';
      }
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
      return;
    }

    if (subcommand === 'remove') {
      const result = await queueService.removePriority(user.id);
      let content;
      if (!result?.removed) {
        content = `${user} does not have queue priority.`;
      } else if (result.queued) {
        content = `Priority removed from ${user}. They moved to **#${result.position}** at the front of the normal queue.`;
      } else {
        content = `Priority removed from ${user}.`;
      }
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
    }
  } catch (error) {
    console.error(`[priority] ${interaction.user.tag}: ${error.message}`);
    await interaction
      .editReply({
        content: `Could not update priority: ${error.message}`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }
}

export async function handleQueue(interaction, queueService) {
  if (await denyIfNotQueueAdmin(interaction)) return;
  if (await queueUnavailable(interaction, queueService)) return;

  const subcommand = interaction.options.getSubcommand();

  if (subcommand === 'list') {
    const snapshot = queueService.getSnapshot();
    const embed = buildQueueEmbed({
      color: config.embedColor,
      entries: snapshot.entries,
      priorityUserIds: snapshot.priorityUserIds,
      updatedAt: snapshot.updatedAt,
    });

    await interaction
      .reply({
        embeds: [embed],
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    if (subcommand === 'refresh') {
      await queueService.refreshNow();
      await interaction.editReply({ content: 'Queue refreshed.', allowedMentions: { parse: [] } });
      return;
    }

    if (subcommand === 'remove') {
      const user = interaction.options.getUser('user', true);
      const result = await queueService.removeUser(user.id);
      const content = result?.removed
        ? `Removed ${user} from the queue.${result.priority ? ' Their priority is still active for future orders.' : ''}`
        : `${user} is not in the queue.`;
      await interaction.editReply({ content, allowedMentions: { parse: [] } });
    }
  } catch (error) {
    console.error(`[queue] ${interaction.user.tag}: ${error.message}`);
    await interaction
      .editReply({
        content: `Could not update the queue: ${error.message}`,
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }
}

export async function handlePay(interaction) {
  const embed = buildPaymentEmbed({
    color: config.embedColor,
    cashappTag: config.cashappTag,
  });

  await interaction
    .reply({ embeds: [embed], allowedMentions: { parse: [] } })
    .catch(() => {});
}

async function denyIfNotQueueAdmin(interaction) {  if (!interaction.inGuild()) {
    await interaction
      .reply({
        content: 'This command only works inside a server.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return true;
  }

  if (!config.queueAdminUserIds.includes(interaction.user.id)) {
    await interaction
      .reply({
        content: 'You are not allowed to use this command.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return true;
  }

  return false;
}

async function queueUnavailable(interaction, queueService) {
  if (!queueService?.enabled) {
    await interaction
      .reply({
        content:
          'The queue is not configured. Set QUEUE_CHANNEL_ID (or ORDER_CHANNEL_ID) on the host.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return true;
  }

  if (!queueService.ready) {
    await interaction
      .reply({
        content: 'Queue storage is unavailable right now. Check the bot logs and restart the service.',
        flags: MessageFlags.Ephemeral,
      })
      .catch(() => {});
    return true;
  }

  return false;
}

/**
 * Deletes up to `amount` recent messages. Discord only bulk-deletes messages
 * younger than 14 days, so older ones are counted and left alone.
 */
export async function purgeMessages(channel, amount) {
  const cutoff = Date.now() - MAX_BULK_AGE_MS;
  let deleted = 0;
  let skippedOld = 0;
  let failed = 0;
  let before;

  while (deleted + skippedOld < amount) {
    const want = Math.min(BULK_LIMIT, amount - deleted - skippedOld);
    const batch = await channel.messages.fetch({
      limit: want,
      ...(before ? { before } : {}),
    });

    if (batch.size === 0) break;

    const messages = [...batch.values()];
    before = messages.at(-1).id;

    const deletable = messages.filter((message) => message.createdTimestamp > cutoff);
    skippedOld += messages.length - deletable.length;

    if (deletable.length === 0) break;

    try {
      if (deletable.length === 1) {
        await deletable[0].delete();
        deleted += 1;
      } else {
        const removed = await channel.bulkDelete(deletable, false);
        deleted += removed.size;
      }
    } catch {
      // One undeletable message should not block the rest of the batch.
      for (const message of deletable) {
        try {
          await message.delete();
          deleted += 1;
        } catch {
          failed += 1;
        }
      }
    }

    if (batch.size < want) break;
  }

  return { deleted, skippedOld, failed };
}

function buildResultMessage(channel, amount, { deleted, skippedOld, failed }) {
  const lines = [
    `Deleted **${deleted}** message${deleted === 1 ? '' : 's'} in ${channel} (requested ${amount}).`,
  ];

  if (skippedOld > 0) {
    lines.push(
      `${skippedOld} message${skippedOld === 1 ? ' was' : 's were'} older than Discord's 14-day bulk delete limit and were skipped.`,
    );
  }
  if (failed > 0) {
    lines.push(`${failed} message${failed === 1 ? '' : 's'} could not be deleted.`);
  }

  return lines.join('\n');
}
