const { Client, GatewayIntentBits, EmbedBuilder, PermissionsBitField, AuditLogEvent, ChannelType } = require('discord.js');
require('dotenv').config();
const express = require('express');

const app = express();
const PORT = process.env.PORT || 5000;

// --- SECURITY SYSTEM CONFIGURATION ---
const CHANNEL_DELETE_THRESHOLD = 5;
const CHANNEL_DELETE_INTERVAL = 10000;
const channelDeleteEvents = new Map(); // executorId -> timestamp[]

const spamDetection = new Map();
const SPAM_THRESHOLD = 6;
const SPAM_INTERVAL = 5000;
const SPAM_WARN_COOLDOWN = 30000;

const pingSpamDetection = new Map();
const PING_THRESHOLD = 5;
const PING_WARN_COOLDOWN = 30000;

const MOD_LOG_CHANNEL_ID = '1398674141036679321';

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildModeration,
    ]
});

async function sendModLogEmbed(guild, description, fields = [], color = 'Red') {
    const logChannel = guild.channels.cache.get(MOD_LOG_CHANNEL_ID);
    if (logChannel && logChannel.permissionsFor(client.user).has(PermissionsBitField.Flags.SendMessages)) {
        const embed = new EmbedBuilder()
            .setColor(color)
            .setTitle('Moderation Log')
            .setDescription(description)
            .setTimestamp()
            .setFooter({ text: 'Automod Action' });
        if (fields.length > 0) embed.addFields(fields);
        try {
            await logChannel.send({ embeds: [embed] });
        } catch (error) {
            console.error('Failed to send mod log:', error);
        }
    }
}

client.once('ready', () => {
    console.log(`✅ Bot is online! Logged in as ${client.user.tag}`);
});

// --- MASS CHANNEL DELETION ---
client.on('channelDelete', async channel => {
    if (!channel.guild) return;
    const now = Date.now();
    try {
        const auditLogs = await channel.guild.fetchAuditLogs({ type: AuditLogEvent.ChannelDelete, limit: 1 });
        const entry = auditLogs.entries.first();
        if (!entry || entry.target.id !== channel.id || now - entry.createdTimestamp > 5000) return;

        const executor = entry.executor;
        if (executor.id === client.user.id || executor.id === channel.guild.ownerId) return;

        let timestamps = channelDeleteEvents.get(executor.id) || [];
        timestamps = timestamps.filter(t => now - t < CHANNEL_DELETE_INTERVAL);
        timestamps.push(now);
        channelDeleteEvents.set(executor.id, timestamps);

        if (timestamps.length >= CHANNEL_DELETE_THRESHOLD) {
            const member = await channel.guild.members.fetch(executor.id).catch(() => null);
            let actionTaken = 'Manual intervention needed';
            if (member) {
                if (member.bannable) {
                    await member.ban({ reason: 'Mass channel deletion detected' });
                    actionTaken = `Banned ${executor.tag}`;
                } else if (member.kickable) {
                    await member.kick('Mass channel deletion detected');
                    actionTaken = `Kicked ${executor.tag}`;
                }
            }
            await sendModLogEmbed(channel.guild, 'Mass Channel Deletion Detected', [
                { name: 'Executor', value: `${executor.tag} (${executor.id})`, inline: true },
                { name: 'Count', value: `${timestamps.length}`, inline: true },
                { name: 'Action', value: actionTaken }
            ], 'DarkRed');
            channelDeleteEvents.delete(executor.id);
        }
    } catch (e) { console.error(e); }
});

// --- MESSAGE & PING SPAM ---
client.on('messageCreate', async message => {
    if (message.author.bot || !message.guild) return;
    const now = Date.now();
    const userId = message.author.id;

    // Ping Spam
    const totalMentions = message.mentions.users.size + message.mentions.roles.size + (message.mentions.everyone ? 1 : 0);
    if (totalMentions >= PING_THRESHOLD) {
        let data = pingSpamDetection.get(userId) || { lastWarned: 0 };
        if (message.deletable) await message.delete().catch(() => {});
        if (now - data.lastWarned > PING_WARN_COOLDOWN) {
            const warn = await message.channel.send(`${message.author}, please do not excessively ping!`);
            setTimeout(() => warn.delete().catch(() => {}), 5000);
            data.lastWarned = now;
            pingSpamDetection.set(userId, data);
        }
        await sendModLogEmbed(message.guild, 'Ping Spam Detected', [
            { name: 'User', value: `${message.author.tag}`, inline: true },
            { name: 'Mentions', value: `${totalMentions}`, inline: true }
        ], 'Orange');
        return;
    }

    // Message Spam
    let spamData = spamDetection.get(userId) || { messages: [], lastWarned: 0 };
    spamData.messages = spamData.messages.filter(m => now - m.timestamp < SPAM_INTERVAL);
    spamData.messages.push({ timestamp: now, id: message.id });
    spamDetection.set(userId, spamData);

    if (spamData.messages.length >= SPAM_THRESHOLD) {
        const ids = spamData.messages.map(m => m.id);
        await message.channel.bulkDelete(ids, true).catch(() => {});
        if (now - spamData.lastWarned > SPAM_WARN_COOLDOWN) {
            const warn = await message.channel.send(`${message.author}, please stop spamming!`);
            setTimeout(() => warn.delete().catch(() => {}), 5000);
            spamData.lastWarned = now;
        }
        await sendModLogEmbed(message.guild, 'Message Spam Detected', [
            { name: 'User', value: `${message.author.tag}`, inline: true },
            { name: 'Count', value: `${spamData.messages.length}`, inline: true }
        ], 'Orange');
        spamData.messages = [];
        spamDetection.set(userId, spamData);
    }

    // Commands
    if (message.content.toLowerCase() === '!ping') message.reply('Pong!');
});

app.get('/', (req, res) => res.send('Bot is running!'));
app.listen(PORT, '0.0.0.0', () => console.log(`Server on ${PORT}`));
client.login(process.env.DISCORD_TOKEN);
